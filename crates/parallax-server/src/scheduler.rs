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
                if step > 0 && value % step == 0 {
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

    let mut targets = Vec::new();
    for node in nodes {
        if !agents.contains_key(&node.id) {
            continue;
        }
        let matches_id = job.target_node_ids.contains(&node.id.to_string());
        let matches_tag = !job.target_tags.is_empty()
            && job
                .target_tags
                .iter()
                .any(|t| node.tags.iter().any(|nt| nt.eq_ignore_ascii_case(t)));
        let match_all = job.target_node_ids.is_empty() && job.target_tags.is_empty();
        if match_all || matches_id || matches_tag {
            targets.push(node.id);
        }
    }

    let mut dispatched = 0usize;
    for node_id in targets {
        if let Some(agent) = agents.get(&node_id) {
            let run_id = Uuid::new_v4();
            let _ = db::insert_script_run(
                &state.db,
                run_id,
                job.script_id,
                node_id,
                &job.command,
            )
            .await;
            if agent
                .control_tx
                .send(ControlMessage::RunScript {
                    run_id,
                    command: job.command.clone(),
                })
                .await
                .is_ok()
            {
                dispatched += 1;
            }
        }
    }

    let status_msg = format!("dispatched to {dispatched} online node(s)");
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

    dispatched
}

pub fn spawn_cron_scheduler(state: AppState) {
    tokio::spawn(async move {
        let mut last_minute_key: i64 = -1;
        let mut ticker = tokio::time::interval(Duration::from_secs(20));

        loop {
            ticker.tick().await;
            let now = Utc::now();
            let minute_key = now.timestamp() / 60;
            if minute_key == last_minute_key {
                continue;
            }
            last_minute_key = minute_key;

            let jobs = match db::list_scheduled_jobs(&state.db).await {
                Ok(j) => j,
                Err(err) => {
                    debug!("cron scheduler failed to list jobs: {err}");
                    continue;
                }
            };

            for job in jobs.into_iter().filter(|j| j.enabled) {
                if cron_matches(&job.cron_expr, now) {
                    info!(job = %job.name, cron = %job.cron_expr, "triggering scheduled cron job");
                    let st = state.clone();
                    tokio::spawn(async move {
                        execute_scheduled_job(&st, &job).await;
                    });
                }
            }
        }
    });
}
