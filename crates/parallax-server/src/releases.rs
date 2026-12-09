use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{anyhow, Context};
use chrono::Utc;
use flate2::read::DeflateDecoder;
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
    #[serde(alias = "size")]
    pub size_bytes: u64,
    pub uploaded_at: String,
    #[serde(default = "default_source")]
    pub source: String,
}

fn default_source() -> String {
    "upload".to_string()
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

fn read_u16_le(buf: &[u8], off: usize) -> Option<u16> {
    let slice: [u8; 2] = buf.get(off..off + 2)?.try_into().ok()?;
    Some(u16::from_le_bytes(slice))
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let slice: [u8; 4] = buf.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(slice))
}

/// Extracts the `parallax-agent` binary (or largest executable entry) from a ZIP archive in memory.
/// Supports Stored (0) and Deflate (8) compression methods.
pub fn extract_agent_from_zip(zip_bytes: &[u8]) -> anyhow::Result<Vec<u8>> {
    if zip_bytes.len() < 22 {
        return Err(anyhow!("invalid ZIP archive (too small)"));
    }

    // Locate End of Central Directory (PK\x05\x06) searching backwards.
    let min_eocd = zip_bytes.len().saturating_sub(65557);
    let mut eocd_pos = None;
    for pos in (min_eocd..=zip_bytes.len() - 22).rev() {
        if zip_bytes.get(pos..pos + 4) == Some(&[0x50, 0x4b, 0x05, 0x06]) {
            eocd_pos = Some(pos);
            break;
        }
    }
    let eocd = eocd_pos.ok_or_else(|| anyhow!("ZIP End-of-Central-Directory not found"))?;
    let cd_entries = read_u16_le(zip_bytes, eocd + 10)
        .ok_or_else(|| anyhow!("corrupt ZIP EOCD entry count"))? as usize;
    let cd_offset = read_u32_le(zip_bytes, eocd + 16)
        .ok_or_else(|| anyhow!("corrupt ZIP EOCD central directory offset"))?
        as usize;

    struct ZipEntry {
        name: String,
        method: u16,
        comp_size: usize,
        uncomp_size: usize,
        local_offset: usize,
    }

    let mut entries = Vec::new();
    let mut cursor = cd_offset;
    for _ in 0..cd_entries {
        if zip_bytes.get(cursor..cursor + 4) != Some(&[0x50, 0x4b, 0x01, 0x02]) {
            break;
        }
        let method = read_u16_le(zip_bytes, cursor + 10)
            .ok_or_else(|| anyhow!("corrupt ZIP central header"))?;
        let comp_size = read_u32_le(zip_bytes, cursor + 20)
            .ok_or_else(|| anyhow!("corrupt ZIP comp_size"))? as usize;
        let uncomp_size = read_u32_le(zip_bytes, cursor + 24)
            .ok_or_else(|| anyhow!("corrupt ZIP uncomp_size"))? as usize;
        let name_len = read_u16_le(zip_bytes, cursor + 28)
            .ok_or_else(|| anyhow!("corrupt ZIP name_len"))? as usize;
        let extra_len = read_u16_le(zip_bytes, cursor + 30)
            .ok_or_else(|| anyhow!("corrupt ZIP extra_len"))? as usize;
        let comment_len = read_u16_le(zip_bytes, cursor + 32)
            .ok_or_else(|| anyhow!("corrupt ZIP comment_len"))? as usize;
        let local_offset = read_u32_le(zip_bytes, cursor + 42)
            .ok_or_else(|| anyhow!("corrupt ZIP local_offset"))? as usize;

        let name_bytes = zip_bytes
            .get(cursor + 46..cursor + 46 + name_len)
            .ok_or_else(|| anyhow!("corrupt ZIP filename slice"))?;
        let name = String::from_utf8_lossy(name_bytes).to_string();

        cursor += 46 + name_len + extra_len + comment_len;

        // Skip directories and common non-binary metadata files
        let lower = name.to_ascii_lowercase();
        if lower.ends_with('/')
            || lower.contains("__macosx/")
            || lower.ends_with(".txt")
            || lower.ends_with(".md")
            || lower.ends_with(".sha256")
            || lower.ends_with(".sig")
        {
            continue;
        }

        entries.push(ZipEntry {
            name,
            method,
            comp_size,
            uncomp_size,
            local_offset,
        });
    }

    if entries.is_empty() {
        return Err(anyhow!("ZIP archive contains no binary files"));
    }

    // Prefer an entry whose basename contains "parallax-agent"; otherwise pick the largest file.
    let chosen = entries
        .iter()
        .find(|e| {
            let base = e.name.rsplit('/').next().unwrap_or(&e.name).to_ascii_lowercase();
            base.contains("parallax-agent")
        })
        .or_else(|| entries.iter().max_by_key(|e| e.uncomp_size))
        .ok_or_else(|| anyhow!("no suitable binary found in ZIP archive"))?;

    let lh = chosen.local_offset;
    if zip_bytes.get(lh..lh + 4) != Some(&[0x50, 0x4b, 0x03, 0x04]) {
        return Err(anyhow!("corrupt ZIP local file header for {}", chosen.name));
    }
    let lh_name_len = read_u16_le(zip_bytes, lh + 26)
        .ok_or_else(|| anyhow!("corrupt ZIP local name_len"))? as usize;
    let lh_extra_len = read_u16_le(zip_bytes, lh + 28)
        .ok_or_else(|| anyhow!("corrupt ZIP local extra_len"))? as usize;
    let data_start = lh + 30 + lh_name_len + lh_extra_len;
    let data_end = data_start
        .checked_add(chosen.comp_size)
        .ok_or_else(|| anyhow!("ZIP data slice overflow"))?;
    let comp_data = zip_bytes
        .get(data_start..data_end)
        .ok_or_else(|| anyhow!("ZIP compressed data out of bounds"))?;

    match chosen.method {
        0 => Ok(comp_data.to_vec()),
        8 => {
            let mut decoder = DeflateDecoder::new(comp_data);
            let mut out = Vec::with_capacity(chosen.uncomp_size);
            decoder
                .read_to_end(&mut out)
                .with_context(|| format!("failed to inflate ZIP entry {}", chosen.name))?;
            Ok(out)
        }
        other => Err(anyhow!(
            "unsupported ZIP compression method {other} for {} (supported: store=0, deflate=8)",
            chosen.name
        )),
    }
}

/// Stores an uploaded agent binary (or `.zip` containing the binary) into `releases_dir` and updates `manifest.json`.
pub async fn store_artifact(
    releases_dir: &Path,
    os_raw: &str,
    arch_raw: &str,
    version: &str,
    raw_bytes: &[u8],
    source: &str,
) -> anyhow::Result<ReleaseArtifact> {
    let os = normalize_os(os_raw).ok_or_else(|| anyhow!("unsupported os: {os_raw}"))?;
    let arch = normalize_arch(arch_raw).ok_or_else(|| anyhow!("unsupported arch: {arch_raw}"))?;
    let ver = version.trim().trim_start_matches('v');
    if ver.is_empty() {
        return Err(anyhow!("version must not be empty"));
    }

    // Automatically extract the executable if a ZIP archive was provided.
    let extracted_owned;
    let bytes: &[u8] = if raw_bytes.starts_with(b"PK\x03\x04") {
        extracted_owned = extract_agent_from_zip(raw_bytes)?;
        &extracted_owned
    } else {
        raw_bytes
    };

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
        size_bytes: bytes.len() as u64,
        uploaded_at: now.clone(),
        source: source.to_string(),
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
        size = artifact.size_bytes,
        source,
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
    #[serde(default)]
    draft: bool,
    assets: Vec<GitHubAsset>,
}

#[derive(Deserialize)]
struct GitHubAsset {
    name: String,
    url: String,
    browser_download_url: String,
}

fn map_github_asset(name: &str) -> Option<(&'static str, &'static str)> {
    let lower = name.to_ascii_lowercase();
    if !lower.contains("parallax-agent") && !lower.contains("agent") {
        return None;
    }
    if lower.ends_with(".sha256") || lower.ends_with(".sig") || lower.ends_with(".txt") {
        return None;
    }
    if lower.contains("windows") || lower.contains("win64") || lower.ends_with(".exe") {
        let arch = if lower.contains("arm64") || lower.contains("aarch64") {
            "aarch64"
        } else {
            "x86_64"
        };
        Some(("windows", arch))
    } else if lower.contains("darwin") || lower.contains("macos") {
        let arch = if lower.contains("arm64") || lower.contains("aarch64") {
            "aarch64"
        } else {
            "x86_64"
        };
        Some(("macos", arch))
    } else if lower.contains("aarch64") || lower.contains("arm64") {
        Some(("linux", "aarch64"))
    } else if lower.contains("x86_64") || lower.contains("amd64") || lower.contains("linux") {
        Some(("linux", "x86_64"))
    } else {
        None
    }
}

async fn fetch_latest_github_release(
    client: &reqwest::Client,
    repo: &str,
    github_token: Option<&str>,
) -> anyhow::Result<GitHubRelease> {
    let tok = github_token.filter(|t| !t.trim().is_empty()).map(str::trim);

    // 1. Try /releases/latest first (stable releases)
    let latest_url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let mut req = client
        .get(&latest_url)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(t) = tok {
        req = req.bearer_auth(t);
    }
    let resp = req
        .send()
        .await
        .with_context(|| format!("failed to query GitHub releases at {latest_url}"))?;

    if resp.status().is_success() {
        return Ok(resp.json::<GitHubRelease>().await?);
    }

    let first_status = resp.status();

    // 2. If 404, fall back to /releases?per_page=10 (handles repos that only have pre-releases!)
    if first_status == reqwest::StatusCode::NOT_FOUND {
        let list_url = format!("https://api.github.com/repos/{repo}/releases?per_page=10");
        let mut lreq = client
            .get(&list_url)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
        if let Some(t) = tok {
            lreq = lreq.bearer_auth(t);
        }
        let lresp = lreq
            .send()
            .await
            .with_context(|| format!("failed to query GitHub releases list at {list_url}"))?;
        if lresp.status().is_success() {
            let releases: Vec<GitHubRelease> = lresp.json().await?;
            if let Some(rel) = releases.into_iter().find(|r| !r.draft) {
                return Ok(rel);
            }
            return Err(anyhow!(
                "No published releases found in {repo} (only drafts or empty releases)"
            ));
        }
        return Err(anyhow!(
            "GitHub API returned HTTP 404 for '{repo}' — either no release exists yet, or the repository is private (provide a GitHub Token)."
        ));
    }

    Err(anyhow!("GitHub API returned HTTP {first_status}"))
}

async fn download_github_asset(
    client: &reqwest::Client,
    asset: &GitHubAsset,
    github_token: Option<&str>,
) -> anyhow::Result<bytes::Bytes> {
    let tok = github_token.filter(|t| !t.trim().is_empty()).map(str::trim);
    let resp = if let Some(t) = tok {
        // Private repo assets must be downloaded via the API `url` with `Accept: application/octet-stream`.
        client
            .get(&asset.url)
            .header("Accept", "application/octet-stream")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .bearer_auth(t)
            .send()
            .await?
    } else {
        client.get(&asset.browser_download_url).send().await?
    };

    if !resp.status().is_success() {
        return Err(anyhow!(
            "failed to download asset {}: HTTP {}",
            asset.name,
            resp.status()
        ));
    }
    Ok(resp.bytes().await?)
}

/// Downloads the latest GitHub Release assets (raw binaries or `.zip` archives) + optional `SHA256SUMS.txt` into `releases_dir`.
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

    let release = fetch_latest_github_release(&client, repo, github_token).await?;
    let version = release.tag_name.trim_start_matches('v').to_string();

    // Load optional SHA256SUMS.txt to verify downloaded assets.
    let mut expected_sums: HashMap<String, String> = HashMap::new();
    if let Some(sums_asset) = release
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("SHA256SUMS.txt"))
    {
        if let Ok(raw) = download_github_asset(&client, sums_asset, github_token).await {
            let text = String::from_utf8_lossy(&raw);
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

    let mut synced = 0usize;
    for asset in &release.assets {
        let Some((os, arch)) = map_github_asset(&asset.name) else {
            continue;
        };
        let bytes = download_github_asset(&client, asset, github_token).await?;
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
        // `store_artifact` automatically extracts the binary if `bytes` is a ZIP archive.
        store_artifact(
            releases_dir,
            os,
            arch,
            &version,
            &bytes,
            &format!("github:{repo}"),
        )
        .await?;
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
