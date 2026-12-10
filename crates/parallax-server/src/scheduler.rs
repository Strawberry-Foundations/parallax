use std::time::Duration;

use chrono::{DateTime, Datelike, Timelike, Utc};
use parallax_core::ControlMessage;
use tracing::{debug, info};
use uuid::Uuid;

use crate::db::{self, ScheduledJobRecord};
use crate::state::AppState;

fn field_matches(expr: &str, value: u32) -> bool {
    let expr = expr.trim();
    if expr == "*" {
        return true;
    }
    for part in expr.split(',') {
        let part = part.trim();
        if let Some(step_str) = part.strip_prefix("*/") {
            if let Ok(step) = step_str.parse::<u32>() {
                if step > 0 && value.is_multiple_of(step) {
                    return true;
                }
            }
        } else if let Some((start_s, end_s)) = part.split_once('-') {
            if let (Ok(start), Ok(end)) = (start_s.parse::<u32>(), end_s.parse::<u32>()) {
                if value >= start && value <= end {
                    return true;
                }
            }
        } else if let Ok(exact) = part.parse::<u32>() {
            if value == exact {
                return true;
            }
        }
    }
    false
}

/// Standard 5-field cron expression check: `minute hour day-of-month month day-of-week` (UTC).
pub fn cron_matches(cron_expr: &str, dt: DateTime<Utc>) -> bool {
    let fields: Vec<&str> = cron_expr.split_whitespace().collect();
    if fields.len() != 5 {
        return false;
    }
    let dow = dt.weekday().num_days_from_sunday(); // 0 = Sunday .. 6 = Saturday
    field_matches(fields[0], dt.minute())
        && field_matches(fields[1], dt.hour())
        && field_matches(fields[2], dt.day())
        && field_matches(fields[3], dt.month())
        && (field_matches(fields[4], dow) || (dow == 0 && field_matches(fields[4], 7)))
}

pub async fn execute_scheduled_job(state: &AppState, job: &ScheduledJobRecord) -> usize {
    let nodes = match db::list_nodes(&state.db).await {
        Ok(n) => n,
        Err(_) => return 0,
    };
    let agents = state.agents.read().await.clone();

    // Load linked script metadata if script_id is set (for default_args & env_vars).
    let linked_script = if let Some(sid) = job.script_id {
        db::get_script(&state.db, sid).await.ok().flatten()
    } else {
        None
    };
    let effective_args = linked_script
        .as_ref()
        .map(|s| s.default_args.clone())
        .unwrap_or_default();
    let effective_env = linked_script
        .as_ref()
        .map(|s| s.env_vars.clone())
        .unwrap_or_default();
    let effective_shell = linked_script
        .as_ref()
        .map(|s| s.shell.clone())
        .unwrap_or_else(|| job.shell.clone());
    let effective_timeout = linked_script
        .as_ref()
        .map(|s| s.timeout_secs)
        .unwrap_or(job.timeout_secs);

    let mut dispatched = 0usize;
    let mut queued = 0usize;

    for node in nodes {
        let matches_id = job.target_node_ids.contains(&node.id.to_string());
        let matches_tag = !job.target_tags.is_empty()
            && job
                .target_tags
                .iter()
                .any(|t| node.tags.iter().any(|nt| nt.eq_ignore_ascii_case(t)));
        let matches_site = job.site_id.is_some() && job.site_id == node.site_id.or(node.group_id);
        let match_all = job.target_node_ids.is_empty()
            && job.target_tags.is_empty()
            && job.site_id.is_none();

        if !(match_all || matches_id || matches_tag || matches_site) {
            continue;
        }

        if let Some(agent) = agents.get(&node.id) {
            let run_id = Uuid::new_v4();
            let _ = db::insert_script_run(
                &state.db,
                run_id,
                job.script_id,
                node.id,
                &job.command,
            )
            .await;
            let linked_sig = if let Some(sid) = job.script_id {
                db::get_script(&state.db, sid)
                    .await
                    .ok()
                    .flatten()
                    .and_then(|s| {
                        if s.content == job.command {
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
                    command: job.command.clone(),
                    shell: Some(effective_shell.clone()),
                    args: effective_args.clone(),
                    env_vars: effective_env.clone(),
                    timeout_secs: Some(effective_timeout),
                    signature: linked_sig,
                })
                .await
                .is_ok()
            {
                dispatched += 1;
            }
        } else if job.run_if_offline
            && db::enqueue_pending_task(
                &state.db,
                node.id,
                job.script_id,
                Some(job.id),
                &job.name,
                &job.command,
                &effective_shell,
                &effective_args,
                &effective_env,
                effective_timeout,
            )
            .await
            .is_ok()
            {
                queued += 1;
            }
    }

    let status_msg = if queued > 0 {
        format!("dispatched to {dispatched} online, queued for {queued} offline node(s)")
    } else {
        format!("dispatched to {dispatched} online node(s)")
    };
    let _ = db::record_scheduled_job_run(&state.db, job.id, &status_msg).await;
    db::write_audit_log(
        &state.db,
        None,
        "scheduler",
        "cron.run",
        &job.name,
        None,
        &status_msg,
    )
    .await;

    dispatched + queued
}

/// Drains and dispatches any queued offline tasks when an agent reconnects.
pub async fn drain_pending_tasks_for_node(state: &AppState, node_id: Uuid) -> usize {
    let tasks = match db::take_pending_tasks_for_node(&state.db, node_id).await {
        Ok(t) if !t.is_empty() => t,
        _ => return 0,
    };
    let agent = match state.agents.read().await.get(&node_id).cloned() {
        Some(a) => a,
        None => return 0,
    };

    let mut sent = 0usize;
    for task in tasks {
        let run_id = Uuid::new_v4();
        let _ = db::insert_script_run(
            &state.db,
            run_id,
            task.script_id,
            node_id,
            &task.command,
        )
        .await;
        let linked_sig = if let Some(sid) = task.script_id {
            db::get_script(&state.db, sid)
                .await
                .ok()
                .flatten()
                .and_then(|s| {
                    if s.content == task.command {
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
                command: task.command,
                shell: Some(task.shell),
                args: task.args,
                env_vars: task.env_vars,
                timeout_secs: Some(task.timeout_secs),
                signature: linked_sig,
            })
            .await
            .is_ok()
        {
            sent += 1;
        }
    }

    if sent > 0 {
        info!(node_id = %node_id, count = sent, "dispatched queued offline tasks upon reconnect");
    }
    sent
}

pub fn spawn_cron_scheduler(state: AppState) {
    tokio::spawn(async move {
        let mut last_minute_key = String::new();
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        loop {
            interval.tick().await;
            let now = Utc::now();
            let minute_key = now.format("%Y-%m-%d %H:%M").to_string();
            if minute_key == last_minute_key {
                continue;
            }
            last_minute_key = minute_key;

            let jobs = match db::list_scheduled_jobs(&state.db).await {
                Ok(j) => j,
                Err(_) => continue,
            };
            for job in jobs {
                if !job.enabled {
                    continue;
                }
                if cron_matches(&job.cron_expr, now) {
                    debug!(job = %job.name, cron = %job.cron_expr, "cron match triggered");
                    let dispatched = execute_scheduled_job(&state, &job).await;
                    info!(job = %job.name, dispatched, "executed scheduled job");
                }
            }
        }
    });
}
