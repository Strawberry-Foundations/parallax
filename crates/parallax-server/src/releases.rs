use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{anyhow, Context};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tracing::info;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseArtifact {
    pub os: String,
    pub arch: String,
    pub version: String,
    pub filename: String,
    pub sha256: String,
    pub size: u64,
    pub uploaded_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ReleaseManifest {
    pub latest_version: Option<String>,
    pub updated_at: Option<String>,
    /// Keyed by "{os}/{arch}", e.g. "linux/x86_64", "linux/aarch64", "windows/x86_64".
    pub artifacts: HashMap<String, ReleaseArtifact>,
}

pub fn normalize_os(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "linux" => Some("linux"),
        "windows" | "win" | "win32" => Some("windows"),
        "darwin" | "macos" => Some("macos"),
        _ => None,
    }
}

pub fn normalize_arch(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "x86_64" | "amd64" | "x64" => Some("x86_64"),
        "aarch64" | "arm64" => Some("aarch64"),
        _ => None,
    }
}

pub fn infer_os_from_os_info(os_info: &str) -> &'static str {
    let lower = os_info.to_ascii_lowercase();
    if lower.contains("windows") {
        "windows"
    } else if lower.contains("macos") || lower.contains("darwin") {
        "macos"
    } else {
        "linux"
    }
}

pub fn artifact_key(os: &str, arch: &str) -> Option<String> {
    let o = normalize_os(os)?;
    let a = normalize_arch(arch)?;
    Some(format!("{o}/{a}"))
}

pub fn artifact_filename(os: &str, arch: &str) -> String {
    if os == "windows" {
        format!("parallax-agent-{os}-{arch}.exe")
    } else {
        format!("parallax-agent-{os}-{arch}")
    }
}

fn manifest_path(releases_dir: &Path) -> PathBuf {
    releases_dir.join("manifest.json")
}

pub async fn load_manifest(releases_dir: &Path) -> ReleaseManifest {
    let path = manifest_path(releases_dir);
    let Ok(bytes) = tokio::fs::read(&path).await else {
        return ReleaseManifest::default();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

pub async fn save_manifest(releases_dir: &Path, manifest: &ReleaseManifest) -> anyhow::Result<()> {
    tokio::fs::create_dir_all(releases_dir).await?;
    let path = manifest_path(releases_dir);
    let tmp = releases_dir.join("manifest.json.tmp");
    let json = serde_json::to_vec_pretty(manifest)?;
    tokio::fs::write(&tmp, json).await?;
    tokio::fs::rename(&tmp, &path).await?;
    Ok(())
}

pub fn compute_sha256(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// Stores an uploaded agent binary into `releases_dir` and updates `manifest.json`.
pub async fn store_artifact(
    releases_dir: &Path,
    os_raw: &str,
    arch_raw: &str,
    version: &str,
    bytes: &[u8],
) -> anyhow::Result<ReleaseArtifact> {
    let os = normalize_os(os_raw).ok_or_else(|| anyhow!("unsupported os: {os_raw}"))?;
    let arch = normalize_arch(arch_raw).ok_or_else(|| anyhow!("unsupported arch: {arch_raw}"))?;
    let ver = version.trim().trim_start_matches('v');
    if ver.is_empty() {
        return Err(anyhow!("version must not be empty"));
    }

    tokio::fs::create_dir_all(releases_dir).await?;
    let filename = artifact_filename(os, arch);
    let dest = releases_dir.join(&filename);
    let tmp = releases_dir.join(format!("{filename}.tmp"));

    tokio::fs::write(&tmp, bytes)
        .await
        .with_context(|| format!("failed to write {}", tmp.display()))?;
    tokio::fs::rename(&tmp, &dest)
        .await
        .with_context(|| format!("failed to rename {} -> {}", tmp.display(), dest.display()))?;

    let sha256 = compute_sha256(bytes);
    let now = Utc::now().to_rfc3339();
    let artifact = ReleaseArtifact {
        os: os.to_string(),
        arch: arch.to_string(),
        version: ver.to_string(),
        filename,
        sha256,
        size: bytes.len() as u64,
        uploaded_at: now.clone(),
    };

    let mut manifest = load_manifest(releases_dir).await;
    manifest.latest_version = Some(ver.to_string());
    manifest.updated_at = Some(now);
    manifest
        .artifacts
        .insert(format!("{os}/{arch}"), artifact.clone());
    save_manifest(releases_dir, &manifest).await?;

    info!(
        os,
        arch,
        version = ver,
        sha256 = %artifact.sha256,
        size = artifact.size,
        "stored agent release artifact"
    );
    Ok(artifact)
}

pub async fn resolve_artifact_file(
    releases_dir: &Path,
    os_raw: &str,
    arch_raw: &str,
) -> Option<(ReleaseArtifact, PathBuf)> {
    let key = artifact_key(os_raw, arch_raw)?;
    let manifest = load_manifest(releases_dir).await;
    let art = manifest.artifacts.get(&key)?.clone();
    let path = releases_dir.join(&art.filename);
    if tokio::fs::metadata(&path).await.is_ok() {
        Some((art, path))
    } else {
        None
    }
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    assets: Vec<GitHubAsset>,
}

#[derive(Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

fn map_github_asset(name: &str) -> Option<(&'static str, &'static str)> {
    let lower = name.to_ascii_lowercase();
    if !lower.starts_with("parallax-agent") {
        return None;
    }
    if lower.contains("x86_64-unknown-linux") || lower.contains("linux-x86_64") || lower.contains("linux-amd64") {
        Some(("linux", "x86_64"))
    } else if lower.contains("aarch64-unknown-linux") || lower.contains("linux-aarch64") || lower.contains("linux-arm64") {
        Some(("linux", "aarch64"))
    } else if lower.contains("windows") || lower.ends_with(".exe") {
        Some(("windows", "x86_64"))
    } else {
        None
    }
}

/// Downloads the latest GitHub Release assets + optional `SHA256SUMS.txt` into `releases_dir`.
pub async fn sync_from_github(
    releases_dir: &Path,
    repo: &str,
    github_token: Option<&str>,
) -> anyhow::Result<ReleaseManifest> {
    let repo = repo.trim().trim_matches('/');
    if !repo.contains('/') {
        return Err(anyhow!("invalid GitHub repo format (expected owner/repo)"));
    }

    let client = reqwest::Client::builder()
        .user_agent("parallax-server")
        .build()?;

    let api_url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let mut req = client.get(&api_url);
    if let Some(tok) = github_token.filter(|t| !t.trim().is_empty()) {
        req = req.bearer_auth(tok.trim());
    }

    let resp = req
        .send()
        .await
        .with_context(|| format!("failed to query GitHub releases at {api_url}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!("GitHub API returned HTTP {}", resp.status()));
    }
    let release: GitHubRelease = resp.json().await?;
    let version = release.tag_name.trim_start_matches('v').to_string();

    // Load optional SHA256SUMS.txt to verify downloaded binaries.
    let mut expected_sums: HashMap<String, String> = HashMap::new();
    if let Some(sums_asset) = release
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("SHA256SUMS.txt"))
    {
        let mut sreq = client.get(&sums_asset.browser_download_url);
        if let Some(tok) = github_token.filter(|t| !t.trim().is_empty()) {
            sreq = sreq.bearer_auth(tok.trim());
        }
        if let Ok(sresp) = sreq.send().await {
            if let Ok(text) = sresp.text().await {
                for line in text.lines() {
                    let mut parts = line.split_whitespace();
                    if let (Some(hash), Some(file)) = (parts.next(), parts.next()) {
                        expected_sums.insert(
                            file.trim_start_matches('*').to_string(),
                            hash.to_ascii_lowercase(),
                        );
                    }
                }
            }
        }
    }

    let mut synced = 0usize;
    for asset in &release.assets {
        let Some((os, arch)) = map_github_asset(&asset.name) else {
            continue;
        };
        let mut areq = client.get(&asset.browser_download_url);
        if let Some(tok) = github_token.filter(|t| !t.trim().is_empty()) {
            areq = areq.bearer_auth(tok.trim());
        }
        let aresp = areq.send().await?;
        if !aresp.status().is_success() {
            return Err(anyhow!(
                "failed to download asset {}: HTTP {}",
                asset.name,
                aresp.status()
            ));
        }
        let bytes = aresp.bytes().await?;
        let actual_sha = compute_sha256(&bytes);
        if let Some(expected) = expected_sums.get(&asset.name) {
            if expected != &actual_sha {
                return Err(anyhow!(
                    "SHA-256 mismatch for {}: expected {}, got {}",
                    asset.name,
                    expected,
                    actual_sha
                ));
            }
        }
        store_artifact(releases_dir, os, arch, &version, &bytes).await?;
        synced += 1;
    }

    if synced == 0 {
        return Err(anyhow!(
            "release {} contained no matching parallax-agent assets",
            release.tag_name
        ));
    }

    Ok(load_manifest(releases_dir).await)
}
