use parallax_core::ControlMessage;
use tokio::process::Command;
use tracing::info;
use uuid::Uuid;

/// Cap script output at 1 MiB per stream so runaway commands (e.g. `yes` or 500MB logs)
/// never starve the multiplexed control stream or exhaust memory.
const MAX_OUTPUT_BYTES: usize = 1024 * 1024;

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

pub async fn execute_script(run_id: Uuid, command: String) -> ControlMessage {
    info!(run_id = %run_id, command = %command, "executing script command");

    #[cfg(windows)]
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-Command", &command])
        .output()
        .await;

    #[cfg(not(windows))]
    let output = Command::new("/bin/sh").args(["-c", &command]).output().await;

    match output {
        Ok(out) => ControlMessage::ScriptResult {
            run_id,
            stdout: truncate_utf8(&out.stdout),
            stderr: truncate_utf8(&out.stderr),
            exit_code: out.status.code().unwrap_or(-1),
        },
        Err(err) => ControlMessage::ScriptResult {
            run_id,
            stdout: String::new(),
            stderr: format!("failed to spawn command: {err}"),
            exit_code: -1,
        },
    }
}
