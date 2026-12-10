use std::time::{Duration, Instant};

use parallax_core::{signing, BuiltinCheck, ControlMessage, ScriptEnvVar};
use tokio::net::TcpStream;
use tokio::process::Command;
use tracing::{info, warn};
use uuid::Uuid;

use crate::policy::ScriptsPolicy;

/// Cap script output at 1 MiB per stream so runaway commands (e.g. `yes` or 500MB logs)
/// never starve the multiplexed control stream or exhaust memory.
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
const DEFAULT_TIMEOUT_SECS: u64 = 60;
const MAX_TIMEOUT_SECS: u64 = 3600;

fn truncate_utf8(bytes: &[u8]) -> String {
    if bytes.len() <= MAX_OUTPUT_BYTES {
        String::from_utf8_lossy(bytes).into_owned()
    } else {
        let mut s = String::from_utf8_lossy(&bytes[..MAX_OUTPUT_BYTES]).into_owned();
        s.push_str(&format!(
            "\n... [parallax: output truncated at {} bytes; total {} bytes]",
            MAX_OUTPUT_BYTES,
            bytes.len()
        ));
        s
    }
}

pub async fn execute_script(
    run_id: Uuid,
    command: String,
    shell: Option<String>,
    args: Vec<String>,
    env_vars: Vec<ScriptEnvVar>,
    timeout_secs: Option<u64>,
    signature: Option<String>,
    policy: &ScriptsPolicy,
) -> ControlMessage {
    if !policy.enabled {
        warn!(run_id = %run_id, "rejected script execution: disabled by local agent policy");
        return ControlMessage::ScriptResult {
            run_id,
            stdout: String::new(),
            stderr: "Script execution is disabled by this client's local policy (/etc/parallax/policy.toml). Enable [scripts] enabled = true and configure trusted_keys locally."
                .to_string(),
            exit_code: 126,
            duration_ms: Some(0),
        };
    }

    if !policy.allow_unsigned {
        let Some(sig) = signature.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
            warn!(run_id = %run_id, "rejected unsigned script: local policy requires Ed25519 signature");
            return ControlMessage::ScriptResult {
                run_id,
                stdout: String::new(),
                stderr: "Script rejected: missing Ed25519 signature. Sign this script offline with `parallax-cli sign` and add the public key to /etc/parallax/policy.toml."
                    .to_string(),
                exit_code: 126,
                duration_ms: Some(0),
            };
        };

        if let Err(reason) =
            signing::verify_script_signature(&policy.trusted_keys, shell.as_deref(), &command, sig)
        {
            warn!(run_id = %run_id, reason = %reason, "rejected script with invalid signature");
            return ControlMessage::ScriptResult {
                run_id,
                stdout: String::new(),
                stderr: format!("Script signature verification failed: {reason}"),
                exit_code: 126,
                duration_ms: Some(0),
            };
        }
    }

    let shell_kind = shell
        .as_deref()
        .unwrap_or(if cfg!(windows) { "powershell" } else { "bash" })
        .trim()
        .to_ascii_lowercase();
    let timeout_s = timeout_secs
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .clamp(1, MAX_TIMEOUT_SECS);

    info!(
        run_id = %run_id,
        shell = %shell_kind,
        timeout_secs = timeout_s,
        args_count = args.len(),
        signed = signature.is_some(),
        "executing script"
    );

    let mut cmd = match shell_kind.as_str() {
        "python" | "python3" | "py" => {
            let bin = if cfg!(windows) { "python" } else { "python3" };
            let mut c = Command::new(bin);
            c.arg("-c").arg(&command);
            for a in &args {
                c.arg(a);
            }
            c
        }
        "powershell" | "pwsh" => {
            let bin = if cfg!(windows) {
                "powershell.exe"
            } else {
                "pwsh"
            };
            let mut c = Command::new(bin);
            c.args(["-NoProfile", "-NonInteractive", "-Command", &command]);
            for a in &args {
                c.arg(a);
            }
            c
        }
        "sh" => {
            let mut c = Command::new("/bin/sh");
            c.arg("-c").arg(&command).arg("parallax-script");
            for a in &args {
                c.arg(a);
            }
            c
        }
        _ => {
            #[cfg(windows)]
            let c = {
                let mut c = Command::new("powershell.exe");
                c.args(["-NoProfile", "-NonInteractive", "-Command", &command]);
                for a in &args {
                    c.arg(a);
                }
                c
            };
            #[cfg(not(windows))]
            let c = {
                let mut c = Command::new("/bin/bash");
                c.arg("-c").arg(&command).arg("parallax-script");
                for a in &args {
                    c.arg(a);
                }
                c
            };
            c
        }
    };

    for ev in &env_vars {
        let k = ev.key.trim();
        if !k.is_empty() {
            cmd.env(k, &ev.value);
        }
    }
    cmd.kill_on_drop(true);

    let started = Instant::now();
    let timed = tokio::time::timeout(Duration::from_secs(timeout_s), cmd.output()).await;
    let duration_ms = started.elapsed().as_millis() as u64;

    match timed {
        Ok(Ok(out)) => ControlMessage::ScriptResult {
            run_id,
            stdout: truncate_utf8(&out.stdout),
            stderr: truncate_utf8(&out.stderr),
            exit_code: out.status.code().unwrap_or(-1),
            duration_ms: Some(duration_ms),
        },
        Ok(Err(err)) => ControlMessage::ScriptResult {
            run_id,
            stdout: String::new(),
            stderr: format!("failed to spawn shell '{shell_kind}': {err}"),
            exit_code: -1,
            duration_ms: Some(duration_ms),
        },
        Err(_) => ControlMessage::ScriptResult {
            run_id,
            stdout: String::new(),
            stderr: format!("script timed out after {timeout_s}s"),
            exit_code: 124,
            duration_ms: Some(duration_ms),
        },
    }
}

fn is_valid_systemd_unit(unit: &str) -> bool {
    !unit.is_empty()
        && unit.len() <= 200
        && !unit.starts_with('-')
        && unit
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'@' | b':'))
}

/// Executes a typed, built-in monitoring check without invoking a shell.
/// Works even when `[scripts] enabled = false`.
pub async fn execute_builtin_check(run_id: Uuid, check: BuiltinCheck) -> ControlMessage {
    let started = Instant::now();
    match check {
        BuiltinCheck::ServiceActive { unit } => {
            let unit = unit.trim();
            if !is_valid_systemd_unit(unit) {
                return ControlMessage::ScriptResult {
                    run_id,
                    stdout: String::new(),
                    stderr: format!("invalid systemd unit name '{unit}'"),
                    exit_code: 2,
                    duration_ms: Some(started.elapsed().as_millis() as u64),
                };
            }
            let out = tokio::time::timeout(
                Duration::from_secs(10),
                Command::new("systemctl").args(["is-active", unit]).output(),
            )
            .await;
            let duration_ms = started.elapsed().as_millis() as u64;
            match out {
                Ok(Ok(o)) => ControlMessage::ScriptResult {
                    run_id,
                    stdout: truncate_utf8(&o.stdout),
                    stderr: truncate_utf8(&o.stderr),
                    exit_code: o.status.code().unwrap_or(-1),
                    duration_ms: Some(duration_ms),
                },
                Ok(Err(err)) => ControlMessage::ScriptResult {
                    run_id,
                    stdout: String::new(),
                    stderr: format!("systemctl unavailable: {err}"),
                    exit_code: 2,
                    duration_ms: Some(duration_ms),
                },
                Err(_) => ControlMessage::ScriptResult {
                    run_id,
                    stdout: String::new(),
                    stderr: "systemctl is-active timed out".to_string(),
                    exit_code: 124,
                    duration_ms: Some(duration_ms),
                },
            }
        }
        BuiltinCheck::TcpConnect {
            host,
            port,
            timeout_ms,
        } => {
            let timeout = Duration::from_millis(timeout_ms.unwrap_or(3000).clamp(200, 15_000));
            let addr = format!("{}:{}", host.trim(), port);
            let res = tokio::time::timeout(timeout, TcpStream::connect(&addr)).await;
            let duration_ms = started.elapsed().as_millis() as u64;
            match res {
                Ok(Ok(_stream)) => ControlMessage::ScriptResult {
                    run_id,
                    stdout: format!("{addr} reachable"),
                    stderr: String::new(),
                    exit_code: 0,
                    duration_ms: Some(duration_ms),
                },
                Ok(Err(err)) => ControlMessage::ScriptResult {
                    run_id,
                    stdout: String::new(),
                    stderr: format!("{addr} unreachable: {err}"),
                    exit_code: 1,
                    duration_ms: Some(duration_ms),
                },
                Err(_) => ControlMessage::ScriptResult {
                    run_id,
                    stdout: String::new(),
                    stderr: format!("{addr} timed out after {}ms", timeout.as_millis()),
                    exit_code: 1,
                    duration_ms: Some(duration_ms),
                },
            }
        }
    }
}
