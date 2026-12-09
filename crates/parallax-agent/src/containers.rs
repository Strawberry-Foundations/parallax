use std::collections::HashMap;

use parallax_core::{ContainerInfo, ControlMessage};
use tokio::process::Command;
use uuid::Uuid;

async fn detect_runtime() -> Option<&'static str> {
    for bin in ["docker", "podman"] {
        if let Ok(out) = Command::new(bin).args(["version", "--format", "{{.Client.Version}}"]).output().await {
            if out.status.success() {
                return Some(bin);
            }
        }
    }
    None
}

fn is_valid_container_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && !id.starts_with('-')
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

pub async fn fetch_containers(request_id: Uuid) -> ControlMessage {
    let Some(runtime) = detect_runtime().await else {
        return ControlMessage::ContainersList {
            request_id,
            runtime: None,
            containers: Vec::new(),
        };
    };

    let ps_out = Command::new(runtime)
        .args([
            "ps",
            "-a",
            "--no-trunc",
            "--format",
            "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}",
        ])
        .output()
        .await;

    let Ok(out) = ps_out else {
        return ControlMessage::ContainersList {
            request_id,
            runtime: Some(runtime.to_string()),
            containers: Vec::new(),
        };
    };

    if !out.status.success() {
        return ControlMessage::ContainersList {
            request_id,
            runtime: Some(runtime.to_string()),
            containers: Vec::new(),
        };
    }

    // Best-effort live stats (CPU% & MemUsage) for running containers
    let mut stats_map: HashMap<String, (String, String)> = HashMap::new();
    if let Ok(stats_out) = Command::new(runtime)
        .args([
            "stats",
            "--no-stream",
            "--no-trunc",
            "--format",
            "{{.ID}}\t{{.CPUPerc}}\t{{.MemUsage}}",
        ])
        .output()
        .await
    {
        if stats_out.status.success() {
            let txt = String::from_utf8_lossy(&stats_out.stdout);
            for line in txt.lines() {
                let mut cols = line.split('\t');
                let Some(id) = cols.next() else { continue };
                let cpu = cols.next().unwrap_or("").trim().to_string();
                let mem = cols.next().unwrap_or("").trim().to_string();
                let short_id: String = id.trim().chars().take(12).collect();
                stats_map.insert(short_id, (cpu, mem));
            }
        }
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut containers = Vec::new();
    for line in stdout.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() < 5 {
            continue;
        }
        let short_id: String = parts[0].trim().chars().take(12).collect();
        let (cpu_percent, mem_usage) = stats_map
            .get(&short_id)
            .cloned()
            .unwrap_or_else(|| ("—".to_string(), "—".to_string()));

        containers.push(ContainerInfo {
            id: short_id,
            name: parts[1].trim().trim_start_matches('/').to_string(),
            image: parts[2].trim().to_string(),
            state: parts[3].trim().to_lowercase(),
            status: parts[4].trim().to_string(),
            ports: parts.get(5).copied().unwrap_or("").trim().to_string(),
            cpu_percent,
            mem_usage,
            runtime: runtime.to_string(),
        });
    }

    ControlMessage::ContainersList {
        request_id,
        runtime: Some(runtime.to_string()),
        containers,
    }
}

pub async fn handle_container_action(
    request_id: Uuid,
    container_id: String,
    action: String,
) -> ControlMessage {
    if !is_valid_container_id(&container_id) {
        return ControlMessage::ActionResult {
            request_id,
            success: false,
            message: format!("Invalid container ID: {container_id}"),
        };
    }

    let valid_action = match action.as_str() {
        "start" | "stop" | "restart" => action.as_str(),
        _ => {
            return ControlMessage::ActionResult {
                request_id,
                success: false,
                message: format!("Unsupported container action: {action}"),
            };
        }
    };

    let Some(runtime) = detect_runtime().await else {
        return ControlMessage::ActionResult {
            request_id,
            success: false,
            message: "Neither docker nor podman is available on this host".to_string(),
        };
    };

    match Command::new(runtime)
        .args([valid_action, &container_id])
        .output()
        .await
    {
        Ok(out) if out.status.success() => ControlMessage::ActionResult {
            request_id,
            success: true,
            message: format!("{runtime} {valid_action} {container_id}: OK"),
        },
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            ControlMessage::ActionResult {
                request_id,
                success: false,
                message: if stderr.is_empty() {
                    format!("{runtime} {valid_action} failed")
                } else {
                    stderr
                },
            }
        }
        Err(err) => ControlMessage::ActionResult {
            request_id,
            success: false,
            message: format!("Failed to invoke {runtime}: {err}"),
        },
    }
}

pub async fn fetch_container_logs(
    request_id: Uuid,
    container_id: String,
    tail: usize,
) -> ControlMessage {
    if !is_valid_container_id(&container_id) {
        return ControlMessage::AgentLogs {
            request_id,
            lines: vec![format!("Invalid container ID: {container_id}")],
        };
    }
    let Some(runtime) = detect_runtime().await else {
        return ControlMessage::AgentLogs {
            request_id,
            lines: vec!["Neither docker nor podman is available".to_string()],
        };
    };

    let tail_str = tail.clamp(10, 500).to_string();
    match Command::new(runtime)
        .args(["logs", "--tail", &tail_str, "--timestamps", &container_id])
        .output()
        .await
    {
        Ok(out) => {
            let mut combined = String::from_utf8_lossy(&out.stdout).into_owned();
            let err_str = String::from_utf8_lossy(&out.stderr);
            if !err_str.is_empty() {
                if !combined.is_empty() && !combined.ends_with('\n') {
                    combined.push('\n');
                }
                combined.push_str(&err_str);
            }
            let lines = combined.lines().map(|l| l.to_string()).collect();
            ControlMessage::AgentLogs { request_id, lines }
        }
        Err(err) => ControlMessage::AgentLogs {
            request_id,
            lines: vec![format!("Failed to read container logs: {err}")],
        },
    }
}
