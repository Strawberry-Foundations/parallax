use anyhow::{anyhow, Context};
use clap::{Parser, Subcommand};
use parallax_core::{EnrollRequest, EnrollResponse, NodeSummary, WsByteStream};
use tokio::net::TcpListener;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_util::compat::FuturesAsyncReadCompatExt;
use uuid::Uuid;

#[derive(Debug, Parser)]
#[command(
    name = "parallax",
    version,
    about = "Parallax Admin CLI for Node Management & Ephemeral Port Tunnels"
)]
struct Cli {
    /// Base URL of the parallax-server.
    #[arg(long, env = "PARALLAX_SERVER", default_value = "http://127.0.0.1:8080")]
    server: String,

    /// Personal Access Token / API Key created in the Parallax Web-UI.
    #[arg(long, env = "PARALLAX_API_KEY")]
    api_key: Option<String>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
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
            "failed to query nodes (HTTP {}); pass --api-key <KEY>",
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

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();
    let base = cli.server.trim_end_matches('/');
    let api_key = cli.api_key.as_deref();
    let client = reqwest::Client::new();

    match cli.command {
        Commands::Nodes => {
            let url = format!("{base}/api/v1/nodes");
            let resp = apply_auth(client.get(&url), api_key)
                .send()
                .await
                .with_context(|| format!("failed to GET {url}"))?;
            if !resp.status().is_success() {
                return Err(anyhow!(
                    "server returned HTTP {} (set --api-key or PARALLAX_API_KEY)",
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
                let owned_key = cli.api_key.clone();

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
    }

    Ok(())
}
