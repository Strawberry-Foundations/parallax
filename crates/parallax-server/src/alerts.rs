use std::collections::HashMap;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use parallax_core::ControlMessage;
use tracing::{debug, info, warn};
use uuid::Uuid;

use crate::db::{self, AlertRuleRecord};
use crate::state::{AppState, FiringAlert};

const COOLDOWN: Duration = Duration::from_secs(300);

pub async fn send_webhook(
    client: &reqwest::Client,
    rule: &AlertRuleRecord,
    title: &str,
    message: &str,
) -> anyhow::Result<()> {
    let req = match rule.webhook_type.as_str() {
        "discord" => client.post(&rule.webhook_url).json(&serde_json::json!({
            "content": format!("**{title}**\n{message}")
        })),
        "ntfy" => client
            .post(&rule.webhook_url)
            .header("Title", title)
            .body(message.to_string()),
        "gotify" => client.post(&rule.webhook_url).json(&serde_json::json!({
            "title": title,
            "message": message,
            "priority": 7
        })),
        _ => client.post(&rule.webhook_url).json(&serde_json::json!({
            "service": "parallax",
            "rule": rule.name,
            "metric": rule.metric,
            "title": title,
            "message": message,
            "timestamp": Utc::now().to_rfc3339(),
        })),
    };

    let resp = req.timeout(Duration::from_secs(10)).send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("webhook returned HTTP {}", resp.status());
    }
    Ok(())
}

pub fn spawn_alert_evaluator(state: AppState) {
    tokio::spawn(async move {
        let client = reqwest::Client::new();
        let mut last_fired: HashMap<(Uuid, Uuid), Instant> = HashMap::new();
        let mut ticker = tokio::time::interval(Duration::from_secs(15));

        loop {
            ticker.tick().await;
            let rules = match db::list_alert_rules(&state.db).await {
                Ok(r) => r,
                Err(err) => {
                    debug!("alert evaluator failed to load rules: {err}");
                    continue;
                }
            };
            if rules.is_empty() {
                state.firing_alerts.write().await.clear();
                continue;
            }

            let nodes = match db::list_nodes(&state.db).await {
                Ok(n) => n,
                Err(_) => continue,
            };
            let agents = state.agents.read().await.clone();
            let now = Instant::now();
            let now_rfc3339 = Utc::now().to_rfc3339();
            let mut currently_firing: Vec<FiringAlert> = Vec::new();

            for rule in rules.into_iter().filter(|r| r.enabled) {
                for node in &nodes {
                    if let Some(rule_site) = rule.site_id {
                        if node.site_id != Some(rule_site) {
                            continue;
                        }
                    }
                    // Suppress alerts while node is in an active maintenance window.
                    if let Some(ref until) = node.maintenance_until {
                        if let Ok(dt) = DateTime::parse_from_rfc3339(until) {
                            if dt.with_timezone(&Utc) > Utc::now() {
                                continue;
                            }
                        }
                    }

                    let connected = agents.get(&node.id);
                    let triggered_msg: Option<String> = match rule.metric.as_str() {
                        "offline" => {
                            if connected.is_none() {
                                if let Some(ref ls) = node.last_seen {
                                    if let Ok(dt) = DateTime::parse_from_rfc3339(ls) {
                                        let offline_secs =
                                            (Utc::now() - dt.with_timezone(&Utc)).num_seconds();
                                        if offline_secs as f64 >= rule.threshold {
                                            Some(format!(
                                                "Node '{}' has been offline for {}s (threshold: {}s)",
                                                node.hostname, offline_secs, rule.threshold as i64
                                            ))
                                        } else {
                                            None
                                        }
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        }
                        "cpu" => connected
                            .and_then(|a| a.latest_telemetry.as_ref())
                            .and_then(|t| {
                                if (t.cpu_usage_percent as f64) >= rule.threshold {
                                    Some(format!(
                                        "Node '{}' CPU usage is {:.1}% (threshold: {:.0}%)",
                                        node.hostname, t.cpu_usage_percent, rule.threshold
                                    ))
                                } else {
                                    None
                                }
                            }),
                        "ram" => connected
                            .and_then(|a| a.latest_telemetry.as_ref())
                            .and_then(|t| {
                                if t.memory_total_bytes == 0 {
                                    return None;
                                }
                                let pct = (t.memory_used_bytes as f64 / t.memory_total_bytes as f64)
                                    * 100.0;
                                if pct >= rule.threshold {
                                    Some(format!(
                                        "Node '{}' RAM usage is {:.1}% (threshold: {:.0}%)",
                                        node.hostname, pct, rule.threshold
                                    ))
                                } else {
                                    None
                                }
                            }),
                        "disk" => connected
                            .and_then(|a| a.latest_telemetry.as_ref())
                            .and_then(|t| {
                                if t.disk_total_bytes == 0 {
                                    return None;
                                }
                                let pct = (t.disk_used_bytes as f64 / t.disk_total_bytes as f64)
                                    * 100.0;
                                if pct >= rule.threshold {
                                    Some(format!(
                                        "Node '{}' Disk usage is {:.1}% (threshold: {:.0}%)",
                                        node.hostname, pct, rule.threshold
                                    ))
                                } else {
                                    None
                                }
                            }),
                        _ => None,
                    };

                    if let Some(msg) = triggered_msg {
                        currently_firing.push(FiringAlert {
                            rule_id: rule.id,
                            rule_name: rule.name.clone(),
                            metric: rule.metric.clone(),
                            threshold: rule.threshold,
                            node_id: node.id,
                            hostname: node.hostname.clone(),
                            message: msg.clone(),
                            fired_at: now_rfc3339.clone(),
                        });
                        let key = (rule.id, node.id);
                        if let Some(&prev) = last_fired.get(&key) {
                            if now.duration_since(prev) < COOLDOWN {
                                continue;
                            }
                        }
                        last_fired.insert(key, now);
                        let title = format!("Parallax Alert: {}", rule.name);
                        if !rule.webhook_url.trim().is_empty() {
                            match send_webhook(&client, &rule, &title, &msg).await {
                                Ok(()) => {
                                    info!(rule = %rule.name, node = %node.hostname, "alert webhook fired");
                                }
                                Err(err) => {
                                    warn!(rule = %rule.name, node = %node.hostname, "alert webhook failed: {err}");
                                }
                            }
                        }

                        // Auto-Remediation (Self-Healing): run linked script/command on online node
                        if let Some(agent) = connected {
                            let rem_cmd = rule
                                .remediation_command
                                .as_deref()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(String::from);
                            if let Some(cmd) = rem_cmd {
                                let run_id = Uuid::new_v4();
                                let _ = db::insert_script_run(
                                    &state.db,
                                    run_id,
                                    rule.remediation_script_id,
                                    node.id,
                                    &cmd,
                                )
                                .await;
                                let linked_sig = if let Some(sid) = rule.remediation_script_id {
                                    db::get_script(&state.db, sid)
                                        .await
                                        .ok()
                                        .flatten()
                                        .and_then(|s| {
                                            if s.content == cmd {
                                                s.signature
                                            } else {
                                                None
                                            }
                                        })
                                } else {
                                    None
                                };
                                if agent
                                    .control_tx
                                    .send(ControlMessage::RunScript {
                                        run_id,
                                        command: cmd.clone(),
                                        shell: None,
                                        args: Vec::new(),
                                        env_vars: Vec::new(),
                                        timeout_secs: Some(120),
                                        signature: linked_sig,
                                    })
                                    .await
                                    .is_ok()
                                {
                                    info!(
                                        rule = %rule.name,
                                        node = %node.hostname,
                                        "dispatched auto-remediation script"
                                    );
                                    db::write_audit_log(
                                        &state.db,
                                        None,
                                        "auto-remediation",
                                        "alert.remediate",
                                        &node.hostname,
                                        None,
                                        &format!("rule={} cmd={}", rule.name, cmd),
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                }
            }

            *state.firing_alerts.write().await = currently_firing;
        }
    });
}
