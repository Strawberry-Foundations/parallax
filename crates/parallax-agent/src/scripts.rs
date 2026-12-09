use std::time::{Duration, Instant};

use parallax_core::{ControlMessage, ScriptEnvVar};
use tokio::process::Command;
use tracing::info;
use uuid::Uuid;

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
) -> ControlMessage {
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
            let mut c = {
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
