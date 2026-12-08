use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Context};
use parallax_core::ControlMessage;
use sha2::{Digest, Sha256};
use tokio::process::Command;
use tracing::{error, info, warn};

fn backup_and_marker_paths() -> anyhow::Result<(PathBuf, PathBuf, PathBuf)> {
    let current_exe = std::env::current_exe().context("failed to determine current_exe path")?;
    let backup_path = current_exe.with_extension("bak");
    let marker_path = current_exe.with_extension("pending_update");
    Ok((current_exe, backup_path, marker_path))
}

/// Called as soon as `ServerWelcome` succeeds: confirms the new binary is healthy
/// and clears the `.pending_update` rollback marker.
pub fn confirm_update_healthy() {
    if let Ok((_, _, marker_path)) = backup_and_marker_paths() {
        if marker_path.exists() {
            let _ = std::fs::remove_file(&marker_path);
            info!("self-update health check passed; cleared pending_update marker");
        }
    }
}

/// On agent startup: if a `.pending_update` marker exists from a recent self-update,
/// waits 25 seconds for a successful `ServerWelcome` handshake. If none occurs,
/// automatically restores `parallax-agent.bak` and restarts the service.
pub fn spawn_rollback_watchdog(handshake_ok: Arc<AtomicBool>) {
    let Ok((current_exe, backup_path, marker_path)) = backup_and_marker_paths() else {
        return;
    };
    if !marker_path.exists() || !backup_path.exists() {
        return;
    }

    warn!(
        backup = %backup_path.display(),
        "pending_update marker detected; armed 25s rollback watchdog"
    );

    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(25)).await;
        if handshake_ok.load(Ordering::SeqCst) {
            return;
        }

        error!("new agent binary failed to complete handshake within 25s — rolling back to .bak!");
        if let Err(err) = tokio::fs::copy(&backup_path, &current_exe).await {
            error!("rollback copy failed: {err}");
            return;
        }
        let _ = tokio::fs::remove_file(&marker_path).await;

        #[cfg(target_os = "linux")]
        {
            let _ = Command::new("systemctl")
                .args(["restart", "parallax-agent"])
                .status()
                .await;
        }
        std::process::exit(42);
    });
}

/// Downloads a new `parallax-agent` binary, verifies its SHA-256 digest, saves a `.bak`
/// backup of the current binary + `.pending_update` marker, atomically replaces the
/// running executable, and triggers a systemd restart when available.
pub async fn perform_self_update(
    download_url: String,
    expected_sha256: String,
    target_version: String,
) -> ControlMessage {
    match update_inner(&download_url, &expected_sha256, &target_version).await {
        Ok(msg) => {
            info!(version = %target_version, "{msg}");
            ControlMessage::AgentUpdateStatus {
                target_version,
                success: true,
                message: msg,
            }
        }
        Err(err) => {
            warn!(version = %target_version, "self-update failed: {err:#}");
            ControlMessage::AgentUpdateStatus {
                target_version,
                success: false,
                message: format!("{err:#}"),
            }
        }
    }
}

async fn update_inner(
    download_url: &str,
    expected_sha256: &str,
    target_version: &str,
) -> anyhow::Result<String> {
    let expected = expected_sha256.trim().to_ascii_lowercase();
    if expected.len() != 64 || !expected.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(anyhow!("invalid expected SHA-256 digest"));
    }

    info!(url = %download_url, version = %target_version, "downloading agent update");
    let client = reqwest::Client::new();
    let resp = client
        .get(download_url)
        .send()
        .await
        .with_context(|| format!("failed to GET {download_url}"))?;

    if !resp.status().is_success() {
        return Err(anyhow!("download failed with HTTP {}", resp.status()));
    }

    let bytes = resp.bytes().await.context("failed to read binary body")?;

    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let actual = hex::encode(hasher.finalize());
    if actual != expected {
        return Err(anyhow!(
            "SHA-256 mismatch: expected {expected}, got {actual}"
        ));
    }

    let (current_exe, backup_path, marker_path) = backup_and_marker_paths()?;
    let staged_path = current_exe.with_extension("new");

    // 1. Preserve current working binary as `.bak` for automatic rollback.
    tokio::fs::copy(&current_exe, &backup_path)
        .await
        .with_context(|| format!("failed to create backup {}", backup_path.display()))?;

    // 2. Write and chmod staged binary.
    tokio::fs::write(&staged_path, &bytes)
        .await
        .with_context(|| format!("failed to write staged binary {}", staged_path.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = std::fs::Permissions::from_mode(0o755);
        tokio::fs::set_permissions(&staged_path, perms).await?;
    }

    // 3. Arm rollback marker and atomically replace binary.
    tokio::fs::write(&marker_path, target_version.as_bytes()).await?;
    tokio::fs::rename(&staged_path, &current_exe)
        .await
        .with_context(|| format!("failed to replace binary {}", current_exe.display()))?;

    #[cfg(target_os = "linux")]
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let _ = Command::new("systemctl")
            .args(["restart", "parallax-agent"])
            .status()
            .await;
    });

    Ok(format!(
        "verified SHA-256 ({}...), backed up .bak, and installed version {target_version}",
        &actual[..12]
    ))
}
