use std::path::PathBuf;

use anyhow::{anyhow, Context};
use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use clap::{Parser, Subcommand};
use parallax_core::{
    canonical_script_shell, script_signing_message, signing, EnrollRequest, EnrollResponse,
    NodeSummary, WsByteStream,
};
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_util::compat::FuturesAsyncReadCompatExt;
use uuid::Uuid;

#[derive(Debug, Default, Serialize, Deserialize)]
struct CliConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    server: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    api_key: Option<String>,
}

fn config_path() -> anyhow::Result<PathBuf> {
    if let Ok(explicit) = std::env::var("PARALLAX_CLI_CONFIG") {
        if !explicit.trim().is_empty() {
            return Ok(PathBuf::from(explicit));
        }
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return Ok(PathBuf::from(appdata).join("parallax").join("cli.json"));
        }
    }
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        if !xdg.trim().is_empty() {
            return Ok(PathBuf::from(xdg).join("parallax").join("cli.json"));
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        return Ok(PathBuf::from(home)
            .join(".config")
            .join("parallax")
            .join("cli.json"));
    }
    Ok(PathBuf::from(".parallax-cli.json"))
}

fn load_config() -> CliConfig {
    let Ok(path) = config_path() else {
        return CliConfig::default();
    };
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return CliConfig::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_config(cfg: &CliConfig) -> anyhow::Result<PathBuf> {
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("failed to create config directory {}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(cfg)?;
    std::fs::write(&path, json)
        .with_context(|| format!("failed to write config file {}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(path)
}

fn delete_config() -> anyhow::Result<Option<PathBuf>> {
    let path = config_path()?;
    if path.exists() {
        std::fs::remove_file(&path)
            .with_context(|| format!("failed to remove {}", path.display()))?;
        Ok(Some(path))
    } else {
        Ok(None)
    }
}

#[derive(Debug, Parser)]
#[command(
    name = "parallax",
    version,
    about = "Parallax Admin CLI for Node Management & Ephemeral Port Tunnels"
)]
struct Cli {
    /// Base URL of the parallax-server (falls back to saved config, then http://127.0.0.1:8080).
    #[arg(long, env = "PARALLAX_SERVER", global = true)]
    server: Option<String>,

    /// Personal Access Token / API Key created in the Parallax Web-UI (falls back to saved config).
    #[arg(long, alias = "token", env = "PARALLAX_API_KEY", global = true)]
    api_key: Option<String>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Save server URL and personal API key locally so future commands don't need --api-key.
    Login {
        /// Skip verifying the API key against /api/v1/auth/status before saving.
        #[arg(long)]
        no_verify: bool,
    },

    /// Remove locally stored CLI credentials.
    Logout,

    /// Show currently active CLI configuration and authentication status.
    Status,

    /// List registered nodes and their online status.
    Nodes,

    /// Exchange an enrollment token for a permanent node token.
    Enroll {
        #[arg(long)]
        token: String,
        #[arg(long)]
        hostname: Option<String>,
    },

    /// Open an ephemeral local TCP port tunnel to a remote node.
    /// Spec formats: <local_port>:<remote_port> or <local_port>:<remote_host>:<remote_port>
    Tunnel {
        /// Target node UUID or hostname.
        node: String,
        /// Port forward specification, e.g. 5432:localhost:5432 or 8081:80.
        spec: String,
    },

    /// Generate an offline Ed25519 keypair for signing Parallax scripts.
    /// Put the printed public key into `/etc/parallax/policy.toml` on your clients;
    /// keep the private key offline on your admin workstation.
    Keygen {
        /// Path where the private key (PKCS#8 base64, mode 0600) will be saved.
        #[arg(long, default_value = "parallax-signing.key")]
        out: PathBuf,
    },

    /// Sign a script offline with an Ed25519 private key generated by `parallax-cli keygen`.
    Sign {
        /// Path to the Ed25519 private key file.
        #[arg(long)]
        key: PathBuf,
        /// Script interpreter (`bash`, `sh`, `python`, `powershell`).
        #[arg(long, default_value = "bash")]
        shell: String,
        /// Inline script content to sign (mutually exclusive with --file).
        #[arg(long, conflicts_with = "file")]
        command: Option<String>,
        /// Read script content from a file instead of --command.
        #[arg(long, conflicts_with = "command")]
        file: Option<PathBuf>,
    },

    /// Verify a script signature against a base64 Ed25519 public key.
    Verify {
        /// Base64-encoded Ed25519 public key (from `/etc/parallax/policy.toml`).
        #[arg(long)]
        pub_key: String,
        /// Script interpreter (`bash`, `sh`, `python`, `powershell`).
        #[arg(long, default_value = "bash")]
        shell: String,
        /// Inline script content (mutually exclusive with --file).
        #[arg(long, conflicts_with = "file")]
        command: Option<String>,
        /// Read script content from a file instead of --command.
        #[arg(long, conflicts_with = "command")]
        file: Option<PathBuf>,
        /// Base64-encoded Ed25519 signature to verify.
        #[arg(long)]
        signature: String,
    },
}

fn parse_tunnel_spec(spec: &str) -> anyhow::Result<(u16, String, u16)> {
    let parts: Vec<&str> = spec.split(':').collect();
    match parts.as_slice() {
        [local_p, remote_p] => {
            let local_port: u16 = local_p
                .parse()
                .with_context(|| format!("invalid local port '{local_p}'"))?;
            let remote_port: u16 = remote_p
                .parse()
                .with_context(|| format!("invalid remote port '{remote_p}'"))?;
            Ok((local_port, "127.0.0.1".to_string(), remote_port))
        }
        [local_p, remote_h, remote_p] => {
            let local_port: u16 = local_p
                .parse()
                .with_context(|| format!("invalid local port '{local_p}'"))?;
            let remote_port: u16 = remote_p
                .parse()
                .with_context(|| format!("invalid remote port '{remote_p}'"))?;
            Ok((local_port, (*remote_h).to_string(), remote_port))
        }
        _ => Err(anyhow!(
            "invalid tunnel spec '{spec}'; expected <local_port>:<remote_port> or <local_port>:<remote_host>:<remote_port>"
        )),
    }
}

fn to_ws_base(http_base: &str) -> anyhow::Result<String> {
    let trimmed = http_base.trim_end_matches('/');
    if let Some(rest) = trimmed.strip_prefix("https://") {
        Ok(format!("wss://{rest}"))
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        Ok(format!("ws://{rest}"))
    } else if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        Ok(trimmed.to_string())
    } else {
        Err(anyhow!("unsupported server URL scheme: {http_base}"))
    }
}

fn apply_auth(req: reqwest::RequestBuilder, api_key: Option<&str>) -> reqwest::RequestBuilder {
    if let Some(key) = api_key {
        req.bearer_auth(key)
    } else {
        req
    }
}

async fn resolve_node_id(
    client: &reqwest::Client,
    base: &str,
    api_key: Option<&str>,
    node_query: &str,
) -> anyhow::Result<Uuid> {
    if let Ok(id) = Uuid::parse_str(node_query) {
        return Ok(id);
    }

    let url = format!("{base}/api/v1/nodes");
    let resp = apply_auth(client.get(&url), api_key)
        .send()
        .await
        .with_context(|| format!("failed to GET {url}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!(
            "failed to query nodes (HTTP {}); run `parallax login --server <URL> --api-key <KEY>`",
            resp.status()
        ));
    }
    let nodes: Vec<NodeSummary> = resp.json().await?;

    nodes
        .into_iter()
        .find(|n| n.hostname == node_query && n.status == "online")
        .map(|n| n.id)
        .ok_or_else(|| anyhow!("no online node found with hostname '{node_query}'"))
}

fn mask_key(key: &str) -> String {
    if key.len() <= 12 {
        "***".to_string()
    } else {
        format!("{}…{}", &key[..10], &key[key.len() - 4..])
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    let saved = load_config();
    let resolved_server = cli
        .server
        .clone()
        .or(saved.server.clone())
        .unwrap_or_else(|| "http://127.0.0.1:8080".to_string());
    let base = resolved_server.trim_end_matches('/');
    let resolved_api_key = cli.api_key.clone().or(saved.api_key.clone());
    let api_key = resolved_api_key.as_deref();
    let client = reqwest::Client::new();

    match cli.command {
        Commands::Login { no_verify } => {
            let key = resolved_api_key.clone().ok_or_else(|| {
                anyhow!(
                    "missing --api-key <KEY> (or PARALLAX_API_KEY). Example:\n  parallax login --server https://parallax.example.com --api-key prx_pat_..."
                )
            })?;

            if !no_verify {
                let status_url = format!("{base}/api/v1/auth/status");
                let resp = apply_auth(client.get(&status_url), Some(&key))
                    .send()
                    .await
                    .with_context(|| format!("failed to reach {status_url}"))?;
                if !resp.status().is_success() {
                    return Err(anyhow!(
                        "server returned HTTP {} while verifying API key",
                        resp.status()
                    ));
                }
                let val: serde_json::Value = resp.json().await?;
                if !val
                    .get("authenticated")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                {
                    return Err(anyhow!(
                        "API key was rejected by {base} (authenticated=false)"
                    ));
                }
                if let Some(username) = val
                    .get("user")
                    .and_then(|u| u.get("username"))
                    .and_then(|u| u.as_str())
                {
                    let role = val
                        .get("user")
                        .and_then(|u| u.get("role"))
                        .and_then(|r| r.as_str())
                        .unwrap_or("unknown");
                    println!("Authenticated as '{username}' (role: {role}) on {base}");
                }
            }

            let path = save_config(&CliConfig {
                server: Some(base.to_string()),
                api_key: Some(key),
            })?;
            println!("Saved credentials to {}", path.display());
        }
        Commands::Logout => {
            if let Some(path) = delete_config()? {
                println!("Removed saved credentials at {}", path.display());
            } else {
                println!("No saved CLI credentials found.");
            }
        }
        Commands::Status => {
            let path = config_path()?;
            println!("Config file: {}", path.display());
            println!("Server:      {base}");
            println!(
                "API Key:     {}",
                api_key.map(mask_key).unwrap_or_else(|| "(not set)".to_string())
            );
            let status_url = format!("{base}/api/v1/auth/status");
            match apply_auth(client.get(&status_url), api_key).send().await {
                Ok(resp) if resp.status().is_success() => {
                    if let Ok(val) = resp.json::<serde_json::Value>().await {
                        let authed = val
                            .get("authenticated")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        if authed {
                            let username = val
                                .get("user")
                                .and_then(|u| u.get("username"))
                                .and_then(|u| u.as_str())
                                .unwrap_or("unknown");
                            let role = val
                                .get("user")
                                .and_then(|u| u.get("role"))
                                .and_then(|r| r.as_str())
                                .unwrap_or("unknown");
                            println!("Auth Status: authenticated as {username} ({role})");
                        } else {
                            println!("Auth Status: unauthenticated (run `parallax login`)");
                        }
                    }
                }
                Ok(resp) => println!("Auth Status: server returned HTTP {}", resp.status()),
                Err(err) => println!("Auth Status: unreachable ({err})"),
            }
        }
        Commands::Nodes => {
            let url = format!("{base}/api/v1/nodes");
            let resp = apply_auth(client.get(&url), api_key)
                .send()
                .await
                .with_context(|| format!("failed to GET {url}"))?;
            if !resp.status().is_success() {
                return Err(anyhow!(
                    "server returned HTTP {} (run `parallax login --server <URL> --api-key <KEY>`)",
                    resp.status()
                ));
            }
            let nodes: Vec<NodeSummary> = resp.json().await?;
            if nodes.is_empty() {
                println!("No nodes registered.");
                return Ok(());
            }
            println!(
                "{:<38} {:<18} {:<8} {:<8} {:<15} {:<8} LAST SEEN",
                "NODE ID", "HOSTNAME", "STATUS", "ARCH", "IP", "CPU"
            );
            for node in nodes {
                let cpu = node
                    .telemetry
                    .as_ref()
                    .map(|t| format!("{:.1}%", t.cpu_usage_percent))
                    .unwrap_or_else(|| "-".to_string());
                println!(
                    "{:<38} {:<18} {:<8} {:<8} {:<15} {:<8} {}",
                    node.id,
                    node.hostname,
                    node.status,
                    node.arch,
                    node.ip_address.as_deref().unwrap_or("-"),
                    cpu,
                    node.last_seen.as_deref().unwrap_or("-"),
                );
            }
        }
        Commands::Enroll { token, hostname } => {
            let url = format!("{base}/api/v1/enroll");
            let req = EnrollRequest {
                enrollment_token: token,
                hostname: hostname.unwrap_or_else(|| "cli-enrolled-node".to_string()),
                os_info: std::env::consts::OS.to_string(),
                arch: std::env::consts::ARCH.to_string(),
            };
            let resp = client
                .post(&url)
                .json(&req)
                .send()
                .await
                .with_context(|| format!("failed to POST {url}"))?;
            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                return Err(anyhow!("enrollment failed (HTTP {status}): {body}"));
            }
            let enrolled: EnrollResponse = resp.json().await?;
            println!("node_id:    {}", enrolled.node_id);
            println!("node_token: {}", enrolled.node_token);
        }
        Commands::Tunnel { node, spec } => {
            let (local_port, remote_host, remote_port) = parse_tunnel_spec(&spec)?;
            let node_id = resolve_node_id(&client, base, api_key, &node).await?;
            let ws_base = to_ws_base(base)?;
            let ws_url = format!(
                "{ws_base}/ws/client/tunnel/{node_id}?host={remote_host}&port={remote_port}"
            );

            let bind_addr = format!("127.0.0.1:{local_port}");
            let listener = TcpListener::bind(&bind_addr)
                .await
                .with_context(|| format!("failed to bind local port {bind_addr}"))?;

            println!(
                "Parallax tunnel active: 127.0.0.1:{local_port} -> {node} ({node_id}) -> {remote_host}:{remote_port}"
            );
            println!("Press Ctrl+C to close the tunnel.");

            loop {
                let (mut local_tcp, peer) = listener.accept().await?;
                let target_ws_url = ws_url.clone();
                let owned_key = resolved_api_key.clone();

                tokio::spawn(async move {
                    let mut req = match target_ws_url.into_client_request() {
                        Ok(r) => r,
                        Err(err) => {
                            eprintln!("[tunnel {peer}] invalid ws url: {err}");
                            return;
                        }
                    };
                    if let Some(key) = owned_key {
                        if let Ok(val) = HeaderValue::from_str(&format!("Bearer {key}")) {
                            req.headers_mut().insert(AUTHORIZATION, val);
                        }
                    }

                    match connect_async(req).await {
                        Ok((ws_stream, _)) => {
                            let mut ws_compat = WsByteStream::new(ws_stream).compat();
                            if let Err(err) =
                                tokio::io::copy_bidirectional(&mut local_tcp, &mut ws_compat).await
                            {
                                eprintln!("[tunnel {peer}] closed with error: {err}");
                            }
                        }
                        Err(err) => {
                            eprintln!("[tunnel {peer}] failed to connect to server tunnel: {err}");
                        }
                    }
                });
            }
        }
        Commands::Keygen { out } => {
            if out.exists() {
                return Err(anyhow!(
                    "refusing to overwrite existing key file {}",
                    out.display()
                ));
            }
            let rng = SystemRandom::new();
            let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng)
                .map_err(|_| anyhow!("failed to generate Ed25519 keypair"))?;
            let kp = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref())
                .map_err(|_| anyhow!("failed to parse generated Ed25519 keypair"))?;
            let pub_b64 = B64.encode(kp.public_key().as_ref());
            let priv_b64 = B64.encode(pkcs8.as_ref());

            if let Some(parent) = out.parent() {
                if !parent.as_os_str().is_empty() {
                    std::fs::create_dir_all(parent)?;
                }
            }
            std::fs::write(&out, format!("{priv_b64}\n"))
                .with_context(|| format!("failed to write private key to {}", out.display()))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&out, std::fs::Permissions::from_mode(0o600));
            }

            println!("Private key saved to: {}", out.display());
            println!("Key ID:               {}", signing::key_id(&pub_b64));
            println!("Public key (base64):  {pub_b64}");
            println!();
            println!("Add this to /etc/parallax/policy.toml on each client:");
            println!("[scripts]");
            println!("enabled = true");
            println!("trusted_keys = [\"{pub_b64}\"]");
        }
        Commands::Sign {
            key,
            shell,
            command,
            file,
        } => {
            let content = match (command, file) {
                (Some(cmd), None) => cmd,
                (None, Some(path)) => std::fs::read_to_string(&path)
                    .with_context(|| format!("failed to read script file {}", path.display()))?,
                _ => {
                    return Err(anyhow!(
                        "provide either --command <SCRIPT> or --file <PATH>"
                    ));
                }
            };
            let raw_key = std::fs::read_to_string(&key)
                .with_context(|| format!("failed to read private key {}", key.display()))?;
            let pkcs8 = B64
                .decode(raw_key.trim())
                .context("private key file is not valid base64")?;
            let kp = Ed25519KeyPair::from_pkcs8(&pkcs8)
                .map_err(|_| anyhow!("private key file is not a valid Ed25519 PKCS#8 key"))?;
            let canonical = canonical_script_shell(Some(&shell));
            let msg = script_signing_message(Some(canonical), &content);
            let sig = B64.encode(kp.sign(&msg).as_ref());
            println!("{sig}");
        }
        Commands::Verify {
            pub_key,
            shell,
            command,
            file,
            signature,
        } => {
            let content = match (command, file) {
                (Some(cmd), None) => cmd,
                (None, Some(path)) => std::fs::read_to_string(&path)
                    .with_context(|| format!("failed to read script file {}", path.display()))?,
                _ => {
                    return Err(anyhow!(
                        "provide either --command <SCRIPT> or --file <PATH>"
                    ));
                }
            };
            match signing::verify_script_signature(
                &[pub_key.clone()],
                Some(&shell),
                &content,
                &signature,
            ) {
                Ok(_) => {
                    println!(
                        "OK: valid Ed25519 signature (key {}, shell {})",
                        signing::key_id(&pub_key),
                        canonical_script_shell(Some(&shell))
                    );
                }
                Err(reason) => {
                    return Err(anyhow!("INVALID signature: {reason}"));
                }
            }
        }
    }

    Ok(())
}
