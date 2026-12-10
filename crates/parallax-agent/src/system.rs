use std::collections::HashSet;
use std::time::Duration;

use parallax_core::{
    ControlMessage, DiskPartitionInfo, HostDetails, NetInterfaceInfo, ProcessInfo, SystemdUnitInfo,
};
use sysinfo::{Disks, Networks, Pid, ProcessesToUpdate, Signal, System};
use tokio::process::Command;
use uuid::Uuid;

pub async fn fetch_processes_and_services(
    request_id: Uuid,
    limit: usize,
) -> ControlMessage {
    let limit = limit.clamp(10, 200);

    // Run blocking sysinfo snapshot on a blocking thread with a brief CPU delta window
    let processes = tokio::task::spawn_blocking(move || {
        let Ok(mut sys) = System::new() else {
            return Vec::new();
        };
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
        let Ok(mut sys) = System::new() else {
            return (false, "Failed to initialize system info".to_string());
        };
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

/// Collect rich hardware, OS, disk partitions, network interfaces, and pending OS package updates.
pub async fn collect_host_details() -> HostDetails {
    let base = tokio::task::spawn_blocking(|| {
        let Ok(mut sys) = System::new_all() else {
            return HostDetails::default();
        };
        sys.refresh_all();
        let disks_obj = Disks::new_with_refreshed_list()
            .unwrap_or_else(|_| Disks::new().expect("sysinfo Disks::new"));
        let networks_obj = Networks::new_with_refreshed_list()
            .unwrap_or_else(|_| Networks::new().expect("sysinfo Networks::new"));

        let cpus = sys.cpus();
        let cpu_brand = cpus
            .first()
            .map(|c| c.brand().trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| std::env::consts::ARCH.to_string());
        let cpu_freq_mhz = cpus.first().map(|c| c.frequency()).unwrap_or(0);
        let cpu_threads = cpus.len();
        let cpu_cores = System::physical_core_count().unwrap_or(cpu_threads);
        let kernel_version = System::kernel_version().unwrap_or_else(|_| "unknown".to_string());
        let os_pretty = System::long_os_version()
            .or_else(|_| System::name())
            .unwrap_or_else(|_| std::env::consts::OS.to_string());

        let mut seen_mounts = HashSet::new();
        let mut disks = Vec::new();
        for d in disks_obj.iter() {
            let total = d.total_space();
            if total == 0 {
                continue;
            }
            let mount = d.mount_point().to_string_lossy().into_owned();
            if !seen_mounts.insert(mount.clone()) {
                continue;
            }
            disks.push(DiskPartitionInfo {
                name: d.name().to_string_lossy().into_owned(),
                mount_point: mount,
                fs_type: d.file_system().to_string_lossy().into_owned(),
                used_bytes: total.saturating_sub(d.available_space()),
                total_bytes: total,
            });
        }
        disks.sort_by(|a, b| a.mount_point.cmp(&b.mount_point));

        let mut net_interfaces = Vec::new();
        for (iface, data) in networks_obj.iter() {
            let iface_name = iface.to_string_lossy();
            if iface_name == "lo" || iface_name.starts_with("lo0") {
                continue;
            }
            let ips: Vec<String> = data
                .ip_networks()
                .iter()
                .map(|n| n.addr.to_string())
                .collect();
            net_interfaces.push(NetInterfaceInfo {
                name: iface_name.into_owned(),
                mac: data.mac_address().to_string(),
                ips,
            });
        }
        net_interfaces.sort_by(|a, b| a.name.cmp(&b.name));

        HostDetails {
            cpu_brand,
            cpu_cores,
            cpu_threads,
            cpu_freq_mhz,
            kernel_version,
            os_pretty,
            total_memory_bytes: sys.total_memory(),
            total_swap_bytes: sys.total_swap(),
            boot_time: System::boot_time().unwrap_or(0),
            disks,
            net_interfaces,
            package_manager: None,
            pending_updates_count: None,
            pending_updates_sample: Vec::new(),
        }
    })
    .await
    .unwrap_or_default();

    let (pkg_mgr, count, sample) = check_os_updates_impl().await;
    HostDetails {
        package_manager: pkg_mgr,
        pending_updates_count: count,
        pending_updates_sample: sample,
        ..base
    }
}

async fn check_os_updates_impl() -> (Option<String>, Option<u32>, Vec<String>) {
    #[cfg(target_os = "windows")]
    {
        if let Ok(out) = Command::new("winget")
            .args(["upgrade", "--accept-source-agreements"])
            .output()
            .await
        {
            if out.status.success() {
                let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .filter(|l| l.contains('.') && !l.starts_with('-') && !l.contains("Name "))
                    .map(|l| l.trim().to_string())
                    .collect();
                let count = lines.len() as u32;
                return (
                    Some("winget".to_string()),
                    Some(count),
                    lines.into_iter().take(25).collect(),
                );
            }
        }
        return (None, None, Vec::new());
    }

    #[cfg(not(target_os = "windows"))]
    {
        // 1. Arch / CachyOS / Manjaro: checkupdates (safe, no root needed) or pacman -Qu
        if std::path::Path::new("/usr/bin/checkupdates").exists() {
            if let Ok(out) = Command::new("checkupdates").output().await {
                let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .map(String::from)
                    .collect();
                let count = lines.len() as u32;
                return (
                    Some("pacman".to_string()),
                    Some(count),
                    lines.into_iter().take(25).collect(),
                );
            }
        }
        if std::path::Path::new("/usr/bin/pacman").exists() {
            if let Ok(out) = Command::new("pacman").args(["-Qu"]).output().await {
                let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .map(String::from)
                    .collect();
                let count = lines.len() as u32;
                return (
                    Some("pacman".to_string()),
                    Some(count),
                    lines.into_iter().take(25).collect(),
                );
            }
        }
        // 2. Debian / Ubuntu / Raspberry Pi OS: apt list --upgradable
        if std::path::Path::new("/usr/bin/apt").exists() {
            if let Ok(out) = Command::new("apt")
                .args(["list", "--upgradable"])
                .env("LANG", "C")
                .output()
                .await
            {
                let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .filter(|l| l.contains('/') && !l.starts_with("Listing"))
                    .map(|l| l.trim().to_string())
                    .collect();
                let count = lines.len() as u32;
                return (
                    Some("apt".to_string()),
                    Some(count),
                    lines.into_iter().take(25).collect(),
                );
            }
        }
        // 3. Fedora / RHEL / Rocky: dnf check-update
        if std::path::Path::new("/usr/bin/dnf").exists() {
            if let Ok(out) = Command::new("dnf").args(["check-update", "-q"]).output().await {
                let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty() && !l.starts_with("Last metadata"))
                    .map(String::from)
                    .collect();
                let count = lines.len() as u32;
                return (
                    Some("dnf".to_string()),
                    Some(count),
                    lines.into_iter().take(25).collect(),
                );
            }
        }
        (None, None, Vec::new())
    }
}

pub async fn run_os_updates(request_id: Uuid) -> ControlMessage {
    #[cfg(target_os = "windows")]
    let res = Command::new("winget")
        .args([
            "upgrade",
            "--all",
            "--silent",
            "--accept-package-agreements",
            "--accept-source-agreements",
        ])
        .output()
        .await;

    #[cfg(not(target_os = "windows"))]
    let res = if std::path::Path::new("/usr/bin/pacman").exists() {
        Command::new("pacman")
            .args(["-Syu", "--noconfirm"])
            .output()
            .await
    } else if std::path::Path::new("/usr/bin/apt-get").exists() {
        Command::new("sh")
            .args([
                "-c",
                "DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y",
            ])
            .output()
            .await
    } else if std::path::Path::new("/usr/bin/dnf").exists() {
        Command::new("dnf").args(["upgrade", "-y"]).output().await
    } else {
        return ControlMessage::ActionResult {
            request_id,
            success: false,
            message: "No supported package manager (pacman/apt/dnf) found".to_string(),
        };
    };

    match res {
        Ok(out) if out.status.success() => ControlMessage::ActionResult {
            request_id,
            success: true,
            message: "OS-Updates erfolgreich installiert".to_string(),
        },
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            ControlMessage::ActionResult {
                request_id,
                success: false,
                message: format!(
                    "Update fehlgeschlagen (exit {:?}): {}",
                    out.status.code(),
                    detail.chars().take(220).collect::<String>()
                ),
            }
        }
        Err(err) => ControlMessage::ActionResult {
            request_id,
            success: false,
            message: format!("Update-Befehl konnte nicht gestartet werden: {err}"),
        },
    }
}

async fn run_diag_cmd(program: &str, args: &[&str], max_chars: usize) -> String {
    let timed = tokio::time::timeout(
        std::time::Duration::from_secs(6),
        Command::new(program).args(args).output(),
    )
    .await;
    match timed {
        Ok(Ok(out)) => {
            let mut text = String::from_utf8_lossy(&out.stdout).into_owned();
            let err = String::from_utf8_lossy(&out.stderr);
            if !err.trim().is_empty() {
                if !text.is_empty() && !text.ends_with('\n') {
                    text.push('\n');
                }
                text.push_str(&err);
            }
            if text.len() > max_chars {
                text.truncate(max_chars);
                text.push_str("\n... [truncated]\n");
            }
            text
        }
        Ok(Err(err)) => format!("[unavailable: {err}]\n"),
        Err(_) => "[timed out]\n".to_string(),
    }
}

/// Collects a read-only diagnostic bundle without executing arbitrary shell code.
pub async fn collect_support_bundle(request_id: Uuid) -> ControlMessage {
    let now = chrono::Utc::now().to_rfc3339();
    let mut bundle = format!("# Parallax Diagnostic Support Bundle\nGenerated: {now}\n\n");

    #[cfg(not(windows))]
    let sections: &[(&str, &str, &[&str], usize)] = &[
        ("System (uname -a)", "uname", &["-a"], 1024),
        ("Uptime & Load", "uptime", &[], 1024),
        ("Disk Usage (df -h)", "df", &["-h"], 16_384),
        ("Memory (free -h)", "free", &["-h"], 4096),
        ("Network Interfaces (ip a)", "ip", &["a"], 32_768),
        ("Listening Ports (ss -tulpn)", "ss", &["-tulpn"], 32_768),
        ("Failed Services", "systemctl", &["--failed", "--no-pager"], 16_384),
        ("Journalctl (last 150 lines)", "journalctl", &["-n", "150", "--no-pager"], 65_536),
        ("Kernel Ring Buffer (dmesg)", "dmesg", &["-T", "--level=err,warn"], 32_768),
    ];

    #[cfg(windows)]
    let sections: &[(&str, &str, &[&str], usize)] = &[
        ("System Info", "systeminfo", &[], 16_384),
        ("Network Config", "ipconfig", &["/all"], 32_768),
        ("Listening Ports", "netstat", &["-ano"], 32_768),
    ];

    for (title, prog, args, limit) in sections {
        bundle.push_str(&format!("===== {title} =====\n"));
        bundle.push_str(&run_diag_cmd(prog, args, *limit).await);
        if !bundle.ends_with('\n') {
            bundle.push('\n');
        }
        bundle.push('\n');
    }

    ControlMessage::ActionResult {
        request_id,
        success: true,
        message: bundle,
    }
}
