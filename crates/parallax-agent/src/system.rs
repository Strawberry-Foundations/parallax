use std::time::Duration;

use parallax_core::{ControlMessage, ProcessInfo, SystemdUnitInfo};
use sysinfo::{Pid, ProcessesToUpdate, Signal, System};
use tokio::process::Command;
use uuid::Uuid;

pub async fn fetch_processes_and_services(
    request_id: Uuid,
    limit: usize,
) -> ControlMessage {
    let limit = limit.clamp(10, 200);

    // Run blocking sysinfo snapshot on a blocking thread with a brief CPU delta window
    let processes = tokio::task::spawn_blocking(move || {
        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        std::thread::sleep(Duration::from_millis(180));
        sys.refresh_processes(ProcessesToUpdate::All, true);

        let mut list: Vec<ProcessInfo> = sys
            .processes()
            .iter()
            .map(|(pid, proc_)| {
                let cmd_parts: Vec<String> = proc_
                    .cmd()
                    .iter()
                    .map(|s| s.to_string_lossy().into_owned())
                    .collect();
                let mut cmd = cmd_parts.join(" ");
                if cmd.len() > 160 {
                    cmd.truncate(160);
                }
                ProcessInfo {
                    pid: pid.as_u32(),
                    name: proc_.name().to_string_lossy().into_owned(),
                    cpu_percent: proc_.cpu_usage(),
                    memory_bytes: proc_.memory(),
                    status: format!("{:?}", proc_.status()),
                    cmd,
                }
            })
            .collect();

        list.sort_by(|a, b| {
            b.cpu_percent
                .partial_cmp(&a.cpu_percent)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.memory_bytes.cmp(&a.memory_bytes))
        });
        list.truncate(limit);
        list
    })
    .await
    .unwrap_or_default();

    let (services, systemd_available) = list_systemd_services().await;

    ControlMessage::ProcessesAndServices {
        request_id,
        processes,
        services,
        systemd_available,
    }
}

async fn list_systemd_services() -> (Vec<SystemdUnitInfo>, bool) {
    let output = Command::new("systemctl")
        .args([
            "list-units",
            "--type=service",
            "--all",
            "--no-pager",
            "--no-legend",
            "--plain",
        ])
        .output()
        .await;

    let Ok(out) = output else {
        return (Vec::new(), false);
    };

    if !out.status.success() {
        return (Vec::new(), false);
    }

    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut units = Vec::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Format: UNIT LOAD ACTIVE SUB DESCRIPTION...
        let mut parts = trimmed.split_whitespace();
        let Some(name) = parts.next() else { continue };
        let Some(load_state) = parts.next() else { continue };
        let Some(active_state) = parts.next() else { continue };
        let Some(sub_state) = parts.next() else { continue };
        let description = parts.collect::<Vec<_>>().join(" ");

        units.push(SystemdUnitInfo {
            name: name.to_string(),
            load_state: load_state.to_string(),
            active_state: active_state.to_string(),
            sub_state: sub_state.to_string(),
            description,
        });
    }

    (units, true)
}

pub async fn kill_process(request_id: Uuid, pid: u32, force: bool) -> ControlMessage {
    if pid <= 1 {
        return ControlMessage::ActionResult {
            request_id,
            success: false,
            message: "Refusing to terminate PID <= 1".to_string(),
        };
    }

    let result = tokio::task::spawn_blocking(move || {
        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        let Some(proc_) = sys.process(Pid::from_u32(pid)) else {
            return (false, format!("Process PID {pid} not found"));
        };
        let sig = if force { Signal::Kill } else { Signal::Term };
        if proc_.kill_with(sig).unwrap_or(false) {
            (
                true,
                format!(
                    "Sent {} to PID {pid} ({})",
                    if force { "SIGKILL" } else { "SIGTERM" },
                    proc_.name().to_string_lossy()
                ),
            )
        } else if proc_.kill() {
            (true, format!("Terminated PID {pid}"))
        } else {
            (
                false,
                format!("Failed to terminate PID {pid} (insufficient permissions?)"),
            )
        }
    })
    .await
    .unwrap_or_else(|e| (false, format!("Task error: {e}")));

    ControlMessage::ActionResult {
        request_id,
        success: result.0,
        message: result.1,
    }
}

fn is_valid_unit_name(unit: &str) -> bool {
    !unit.is_empty()
        && unit.len() <= 160
        && !unit.starts_with('-')
        && unit.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '@' | ':')
        })
}

pub async fn handle_service_action(
    request_id: Uuid,
    unit: String,
    action: String,
) -> ControlMessage {
    if !is_valid_unit_name(&unit) {
        return ControlMessage::ActionResult {
            request_id,
            success: false,
            message: format!("Invalid unit name: {unit}"),
        };
    }

    let valid_action = match action.as_str() {
        "start" | "stop" | "restart" | "reload" => action.as_str(),
        _ => {
            return ControlMessage::ActionResult {
                request_id,
                success: false,
                message: format!("Unsupported service action: {action}"),
            };
        }
    };

    let output = Command::new("systemctl")
        .args([valid_action, &unit])
        .output()
        .await;

    match output {
        Ok(out) if out.status.success() => ControlMessage::ActionResult {
            request_id,
            success: true,
            message: format!("systemctl {valid_action} {unit}: OK"),
        },
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            ControlMessage::ActionResult {
                request_id,
                success: false,
                message: if stderr.is_empty() {
                    format!("systemctl {valid_action} {unit} failed (exit {:?})", out.status.code())
                } else {
                    stderr
                },
            }
        }
        Err(err) => ControlMessage::ActionResult {
            request_id,
            success: false,
            message: format!("Failed to invoke systemctl: {err}"),
        },
    }
}

pub async fn handle_power_action(request_id: Uuid, action: String) -> ControlMessage {
    let (cmd, args): (&str, Vec<&str>) = match action.as_str() {
        "reboot" => {
            #[cfg(target_os = "windows")]
            {
                ("shutdown", vec!["/r", "/t", "2"])
            }
            #[cfg(not(target_os = "windows"))]
            {
                ("systemctl", vec!["reboot"])
            }
        }
        "shutdown" => {
            #[cfg(target_os = "windows")]
            {
                ("shutdown", vec!["/s", "/t", "2"])
            }
            #[cfg(not(target_os = "windows"))]
            {
                ("systemctl", vec!["poweroff"])
            }
        }
        _ => {
            return ControlMessage::ActionResult {
                request_id,
                success: false,
                message: format!("Unsupported power action: {action}"),
            };
        }
    };

    // Spawn delayed execution so the agent has a moment to send ActionResult back cleanly.
    let action_label = action.clone();
    let cmd_owned = cmd.to_string();
    let args_owned: Vec<String> = args.into_iter().map(String::from).collect();

    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(600)).await;
        let res = Command::new(&cmd_owned).args(&args_owned).status().await;
        if res.is_err() {
            #[cfg(not(target_os = "windows"))]
            {
                let fallback = if action_label == "reboot" {
                    vec!["-r", "now"]
                } else {
                    vec!["-h", "now"]
                };
                let _ = Command::new("shutdown").args(fallback).status().await;
            }
        }
    });

    ControlMessage::ActionResult {
        request_id,
        success: true,
        message: format!("Power action '{action}' scheduled"),
    }
}
