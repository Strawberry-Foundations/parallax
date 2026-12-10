use std::collections::HashMap;
use std::time::{Duration, Instant};

use parallax_core::{BuiltinCheck, ControlMessage, NodeSummary};
use tokio::sync::oneshot;
use tracing::{debug, info};
use uuid::Uuid;

use crate::db::{self, NodeCheckRecord};
use crate::state::AppState;

fn check_applies_to_node(chk: &NodeCheckRecord, node: &NodeSummary) -> bool {
    if chk.node_id == Some(node.id) {
        return true;
    }
    if chk.node_id.is_none() {
        if let Some(ref tag) = chk.tag {
            return node.tags.iter().any(|nt| nt.eq_ignore_ascii_case(tag));
        }
        if let Some(site_id) = chk.site_id {
            return node.site_id.or(node.group_id) == Some(site_id);
        }
        return true;
    }
    false
}

async fn run_ephemeral_script(
    state: &AppState,
    node_id: Uuid,
    command: String,
    shell: Option<String>,
    timeout_secs: u64,
    signature: Option<String>,
) -> Option<(i32, String, String)> {
    let agent = state.agents.read().await.get(&node_id).cloned()?;
    let run_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_scripts.write().await.insert(run_id, tx);

    if agent
        .control_tx
        .send(ControlMessage::RunScript {
            run_id,
            command,
            shell,
            args: Vec::new(),
            env_vars: Vec::new(),
            timeout_secs: Some(timeout_secs),
            signature,
        })
        .await
        .is_err()
    {
        state.pending_scripts.write().await.remove(&run_id);
        return None;
    }

    match tokio::time::timeout(Duration::from_secs(timeout_secs + 5), rx).await {
        Ok(Ok(res)) => Some((res.exit_code, res.stdout, res.stderr)),
        _ => {
            state.pending_scripts.write().await.remove(&run_id);
            None
        }
    }
}

async fn run_builtin_check(
    state: &AppState,
    node_id: Uuid,
    check: BuiltinCheck,
    timeout_secs: u64,
) -> Option<(i32, String, String)> {
    let agent = state.agents.read().await.get(&node_id).cloned()?;
    let run_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_scripts.write().await.insert(run_id, tx);

    if agent
        .control_tx
        .send(ControlMessage::RunCheck { run_id, check })
        .await
        .is_err()
    {
        state.pending_scripts.write().await.remove(&run_id);
        return None;
    }

    match tokio::time::timeout(Duration::from_secs(timeout_secs + 5), rx).await {
        Ok(Ok(res)) => Some((res.exit_code, res.stdout, res.stderr)),
        _ => {
            state.pending_scripts.write().await.remove(&run_id);
            None
        }
    }
}

pub async fn evaluate_check_for_node(
    state: &AppState,
    chk: &NodeCheckRecord,
    node: &NodeSummary,
) {
    match chk.check_type.as_str() {
        "disk" => {
            let mount = chk.target.trim();
            let disks = node
                .host_details
                .as_ref()
                .map(|d| d.disks.as_slice())
                .unwrap_or(&[]);
            if let Some(part) = disks
                .iter()
                .find(|d| d.mount_point.eq_ignore_ascii_case(mount))
            {
                let pct = if part.total_bytes > 0 {
                    (part.used_bytes as f64 / part.total_bytes as f64) * 100.0
                } else {
                    0.0
                };
                let (status, msg) = if pct >= chk.crit_threshold {
                    (
                        "fail",
                        format!("{mount} at {pct:.1}% (>= {:.0}% critical)", chk.crit_threshold),
                    )
                } else if pct >= chk.warn_threshold {
                    (
                        "warn",
                        format!("{mount} at {pct:.1}% (>= {:.0}% warning)", chk.warn_threshold),
                    )
                } else {
                    ("pass", format!("{mount} at {pct:.1}% (OK)"))
                };
                let _ = db::upsert_check_result(&state.db, chk.id, node.id, status, &msg, "").await;
            } else {
                let _ = db::upsert_check_result(
                    &state.db,
                    chk.id,
                    node.id,
                    "warn",
                    &format!("Mountpoint '{mount}' not reported yet"),
                    "",
                )
                .await;
            }
        }
        "service" => {
            let unit = chk.target.trim();
            let supports_builtin = state
                .agents
                .read()
                .await
                .get(&node.id)
                .map(|a| a.agent_policy.is_some())
                .unwrap_or(false);
            let probe = if supports_builtin {
                run_builtin_check(
                    state,
                    node.id,
                    BuiltinCheck::ServiceActive {
                        unit: unit.to_string(),
                    },
                    15,
                )
                .await
            } else {
                let safe_unit = unit.replace('\'', "");
                let cmd = format!(
                    "if command -v systemctl >/dev/null 2>&1; then systemctl is-active '{safe_unit}'; else echo 'systemd unavailable'; exit 2; fi"
                );
                run_ephemeral_script(state, node.id, cmd, Some("bash".to_string()), 15, None).await
            };
            if let Some((code, stdout, stderr)) = probe {
                let out = format!("{stdout}{stderr}").trim().to_string();
                if code == 0 {
                    let _ = db::upsert_check_result(
                        &state.db,
                        chk.id,
                        node.id,
                        "pass",
                        &format!("Service '{unit}' is active"),
                        &out,
                    )
                    .await;
                } else if chk.auto_restart {
                    info!(node = %node.hostname, unit, "service check failed; attempting auto-restart");
                    let safe_unit = unit.replace('\'', "");
                    let restart_cmd = format!(
                        "systemctl restart '{safe_unit}' && systemctl is-active '{safe_unit}'"
                    );
                    if let Some((rc, r_out, r_err)) = run_ephemeral_script(
                        state,
                        node.id,
                        restart_cmd,
                        Some("bash".to_string()),
                        30,
                        None,
                    )
                    .await
                    {
                        let combined = format!("{r_out}{r_err}").trim().to_string();
                        if rc == 0 {
                            let _ = db::upsert_check_result(
                                &state.db,
                                chk.id,
                                node.id,
                                "warn",
                                &format!("Service '{unit}' was down — auto-restarted OK"),
                                &combined,
                            )
                            .await;
                        } else {
                            let _ = db::upsert_check_result(
                                &state.db,
                                chk.id,
                                node.id,
                                "fail",
                                &format!("Service '{unit}' down; auto-restart failed"),
                                &combined,
                            )
                            .await;
                        }
                    }
                } else {
                    let _ = db::upsert_check_result(
                        &state.db,
                        chk.id,
                        node.id,
                        "fail",
                        &format!("Service '{unit}' is not active ({out})"),
                        &out,
                    )
                    .await;
                }
            }
        }
        "port" => {
            let target = chk.target.trim();
            let (host, port_str) = target.rsplit_once(':').unwrap_or(("127.0.0.1", target));
            let safe_host = host.replace('\'', "");
            let safe_port = port_str.replace('\'', "");
            let supports_builtin = state
                .agents
                .read()
                .await
                .get(&node.id)
                .map(|a| a.agent_policy.is_some())
                .unwrap_or(false);
            let probe = if supports_builtin {
                if let Ok(port_num) = port_str.trim().parse::<u16>() {
                    run_builtin_check(
                        state,
                        node.id,
                        BuiltinCheck::TcpConnect {
                            host: host.trim().to_string(),
                            port: port_num,
                            timeout_ms: Some(4000),
                        },
                        10,
                    )
                    .await
                } else {
                    Some((1, String::new(), format!("invalid port '{port_str}'")))
                }
            } else {
                let cmd = format!(
                    "timeout 4 bash -c 'cat < /dev/null > /dev/tcp/{safe_host}/{safe_port}' 2>&1 && echo 'OPEN {safe_host}:{safe_port}'"
                );
                run_ephemeral_script(state, node.id, cmd, Some("bash".to_string()), 10, None).await
            };
            if let Some((code, stdout, stderr)) = probe {
                let out = format!("{stdout}{stderr}").trim().to_string();
                let (status, msg) = if code == 0 {
                    ("pass", format!("{safe_host}:{safe_port} reachable"))
                } else {
                    ("fail", format!("{safe_host}:{safe_port} unreachable"))
                };
                let _ = db::upsert_check_result(&state.db, chk.id, node.id, status, &msg, &out).await;
            }
        }
        "script" => {
            let (cmd, shell, timeout, sig) = if let Some(sid) = chk.script_id {
                if let Ok(Some(s)) = db::get_script(&state.db, sid).await {
                    (s.content, Some(s.shell), s.timeout_secs, s.signature)
                } else {
                    (chk.target.clone(), Some("bash".to_string()), 60, None)
                }
            } else {
                (chk.target.clone(), Some("bash".to_string()), 60, None)
            };

            if let Some((code, stdout, stderr)) =
                run_ephemeral_script(state, node.id, cmd, shell, timeout, sig).await
            {
                let out = format!("{stdout}\n{stderr}").trim().to_string();
                let (status, msg) = match code {
                    0 => ("pass", "Exit 0 (OK)".to_string()),
                    1 => ("warn", "Exit 1 (Warning)".to_string()),
                    other => ("fail", format!("Exit {other} (Error)")),
                };
                let _ = db::upsert_check_result(&state.db, chk.id, node.id, status, &msg, &out).await;
            }
        }
        _ => {}
    }
}

pub async fn run_check_now(state: &AppState, check_id: Uuid) -> usize {
    let checks = match db::list_checks(&state.db).await {
        Ok(c) => c,
        Err(_) => return 0,
    };
    let Some(chk) = checks.into_iter().find(|c| c.id == check_id) else {
        return 0;
    };
    let nodes = match db::list_nodes(&state.db).await {
        Ok(n) => n,
        Err(_) => return 0,
    };
    let online_ids: std::collections::HashSet<Uuid> =
        state.agents.read().await.keys().copied().collect();

    let mut count = 0usize;
    for node in nodes {
        if !online_ids.contains(&node.id) {
            continue;
        }
        if check_applies_to_node(&chk, &node) {
            evaluate_check_for_node(state, &chk, &node).await;
            count += 1;
        }
    }
    count
}

pub fn spawn_check_worker(state: AppState) {
    tokio::spawn(async move {
        let mut last_run: HashMap<(Uuid, Uuid), Instant> = HashMap::new();
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        loop {
            interval.tick().await;
            let checks = match db::list_checks(&state.db).await {
                Ok(c) => c,
                Err(_) => continue,
            };
            if checks.is_empty() {
                continue;
            }
            let nodes = match db::list_nodes(&state.db).await {
                Ok(n) => n,
                Err(_) => continue,
            };
            let online_ids: std::collections::HashSet<Uuid> =
                state.agents.read().await.keys().copied().collect();

            let now = Instant::now();
            for chk in &checks {
                if !chk.enabled {
                    continue;
                }
                let min_gap = Duration::from_secs(chk.interval_secs.max(30) as u64);
                for node in &nodes {
                    if !online_ids.contains(&node.id) || !check_applies_to_node(chk, node) {
                        continue;
                    }
                    let key = (chk.id, node.id);
                    if let Some(prev) = last_run.get(&key) {
                        if now.duration_since(*prev) < min_gap {
                            continue;
                        }
                    }
                    last_run.insert(key, now);
                    debug!(check = %chk.name, node = %node.hostname, "evaluating node check");
                    let st = state.clone();
                    let chk_cloned = chk.clone();
                    let node_cloned = node.clone();
                    tokio::spawn(async move {
                        evaluate_check_for_node(&st, &chk_cloned, &node_cloned).await;
                    });
                }
            }
        }
    });
}
