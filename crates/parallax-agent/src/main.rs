mod containers;
mod desktop;
mod discovery;
mod files;
mod log_buffer;
mod policy;
mod pty;
mod scripts;
mod system;
mod telemetry;
mod tunnel;
mod updater;
mod wol;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Context};
use clap::Parser;
use futures_util::AsyncReadExt;
use parallax_core::{
    read_control_message, read_json_frame, write_control_message, write_json_frame, ControlMessage,
    EnrollRequest, EnrollResponse, StreamOpenAck, StreamOpenHeader, WsByteStream, YamuxSession,
    MAX_CONTROL_FRAME_BYTES,
};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;
use tokio::time::{interval, sleep, MissedTickBehavior};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::Error as WsError;
use tracing::{debug, error, info, warn};
use tracing_subscriber::EnvFilter;

use crate::log_buffer::LogRingBuffer;
use crate::telemetry::{detect_local_ip, host_metadata, TelemetryCollector};

#[derive(Debug, Default, Serialize, Deserialize)]
struct AgentState {
    server: String,
    node_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    node_id: Option<String>,
}

fn resolve_state_file(explicit: Option<&Path>) -> PathBuf {
    if let Some(p) = explicit {
        return p.to_path_buf();
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join("parallax").join("agent.json");
        }
        return PathBuf::from("C:\\ProgramData\\Parallax\\agent.json");
    }
    #[cfg(not(windows))]
    {
        if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
            if !xdg.trim().is_empty() {
                return PathBuf::from(xdg).join("parallax").join("agent.json");
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                return PathBuf::from(home)
                    .join(".config")
                    .join("parallax")
                    .join("agent.json");
            }
        }
        PathBuf::from("/var/lib/parallax/agent.json")
    }
}

fn load_agent_state(path: &Path) -> Option<AgentState> {
    let raw = std::fs::read_to_string(path).ok()?;
    let state: AgentState = serde_json::from_str(&raw).ok()?;
    if state.node_token.trim().is_empty() {
        return None;
    }
    Some(state)
}

fn save_agent_state(path: &Path, state: &AgentState) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("failed to create state directory {}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(state)?;
    std::fs::write(path, json)
        .with_context(|| format!("failed to write agent state to {}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[derive(Debug, Parser)]
#[command(name = "parallax-agent", version, about = "Parallax Lightweight Node Daemon")]
struct Args {
    /// Parallax server base URL (falls back to saved state, then http://127.0.0.1:8080).
    #[arg(long, env = "PARALLAX_SERVER")]
    server: Option<String>,

    /// Permanent node authentication token issued by /api/v1/enroll (saved locally automatically).
    #[arg(long, env = "PARALLAX_TOKEN")]
    token: Option<String>,

    /// One-time or multi-use enrollment token to exchange for a node token if --token is not set
    /// or when the current node token is revoked (HTTP 401).
    #[arg(long, env = "PARALLAX_ENROLL_TOKEN")]
    enroll_token: Option<String>,

    /// Path to local state file storing the server URL and permanent node token.
    #[arg(long, env = "PARALLAX_STATE_FILE")]
    state_file: Option<PathBuf>,

    /// Interval in seconds between telemetry pushes.
    #[arg(long, env = "PARALLAX_TELEMETRY_INTERVAL", default_value_t = 2)]
    telemetry_interval: u64,

    /// Path to local root-owned security policy TOML file
    /// (defaults to /etc/parallax/policy.toml on Unix or C:\ProgramData\Parallax\policy.toml on Windows).
    #[arg(long, env = "PARALLAX_POLICY_FILE")]
    policy_file: Option<PathBuf>,

    /// Write a documented default policy.toml at --policy-file (if it does not exist yet) and exit.
    #[arg(long, default_value_t = false)]
    init_policy: bool,
}

enum SessionExit {
    Clean,
    Unauthorized,
    Error(anyhow::Error),
}

fn to_ws_agent_url(server: &str) -> anyhow::Result<String> {
    let trimmed = server.trim_end_matches('/');
    let ws_base = if let Some(rest) = trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        trimmed.to_string()
    } else {
        return Err(anyhow!(
            "unsupported server URL scheme (expected http://, https://, ws://, or wss://): {server}"
        ));
    };

    if ws_base.ends_with("/ws/agent") {
        Ok(ws_base)
    } else {
        Ok(format!("{ws_base}/ws/agent"))
    }
}

fn to_http_enroll_url(server: &str) -> anyhow::Result<String> {
    let trimmed = server.trim_end_matches('/');
    let http_base = if let Some(rest) = trimmed.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("ws://") {
        format!("http://{rest}")
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        return Err(anyhow!(
            "unsupported server URL scheme for enrollment: {server}"
        ));
    };
    let http_base = http_base.trim_end_matches("/ws/agent");
    Ok(format!("{http_base}/api/v1/enroll"))
}

async fn enroll_with_server(server: &str, enroll_token: &str) -> anyhow::Result<EnrollResponse> {
    let url = to_http_enroll_url(server)?;
    let (hostname, os_info, arch) = host_metadata();
    let req = EnrollRequest {
        enrollment_token: enroll_token.to_string(),
        hostname,
        os_info,
        arch,
    };

    let client = reqwest::Client::new();
    let resp = client
        .post(&url)
        .json(&req)
        .send()
        .await
        .with_context(|| format!("failed to POST enrollment request to {url}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(anyhow!("enrollment failed with HTTP {status}: {body}"));
    }

    let enrolled: EnrollResponse = resp
        .json()
        .await
        .context("failed to parse enrollment response JSON")?;
    Ok(enrolled)
}

async fn dispatch_inbound_stream(
    mut stream: yamux::Stream,
    policy_path: PathBuf,
    pty_registry: Arc<pty::PtySessionRegistry>,
) {
    let header: StreamOpenHeader = match read_json_frame(&mut stream, MAX_CONTROL_FRAME_BYTES).await
    {
        Ok(Some(h)) => h,
        Ok(None) => return,
        Err(err) => {
            warn!("failed to read StreamOpenHeader on inbound yamux stream: {err}");
            return;
        }
    };

    let pol = policy::load_policy(&policy_path);

    match header {
        StreamOpenHeader::Pty {
            cols,
            rows,
            session_id,
            ..
        } => {
            // Ignore any server-supplied `shell`, `mode`, or `user`: terminal policy is
            // strictly controlled by the local root-owned policy file on this client.
            pty::handle_pty_stream(stream, cols, rows, session_id, &pol.terminal, pty_registry)
                .await;
        }
        StreamOpenHeader::Tunnel(req) => {
            if !pol.features.tunnels {
                warn!("rejected TCP tunnel: disabled by local agent policy");
                let _ = write_json_frame(
                    &mut stream,
                    &StreamOpenAck::Error {
                        message: "TCP tunnels are disabled by this client's local policy."
                            .to_string(),
                    },
                    MAX_CONTROL_FRAME_BYTES,
                )
                .await;
                return;
            }
            tunnel::handle_tunnel_stream(stream, req).await;
        }
        StreamOpenHeader::FileTransfer => {
            if !pol.features.file_manager {
                warn!("rejected file transfer: disabled by local agent policy");
                let _ = write_json_frame(
                    &mut stream,
                    &StreamOpenAck::Error {
                        message: "File manager is disabled by this client's local policy."
                            .to_string(),
                    },
                    MAX_CONTROL_FRAME_BYTES,
                )
                .await;
                return;
            }
            files::handle_file_stream(stream).await;
        }
        StreamOpenHeader::Desktop { quality, fps } => {
            desktop::handle_desktop_stream(stream, quality, fps, pol.features.remote_desktop).await;
        }
    }
}

fn build_yamux_config() -> yamux::Config {
    let mut cfg = yamux::Config::default();
    // Cap concurrent streams and connection receive window (must be >= 256 KiB * max_num_streams).
    cfg.set_max_num_streams(64);
    cfg.set_max_connection_receive_window(Some(64 * 256 * 1024));
    cfg
}

async fn run_session(
    ws_url: &str,
    node_token: &str,
    telemetry_interval_secs: u64,
    policy_path: &Path,
    pty_registry: &Arc<pty::PtySessionRegistry>,
    collector: &mut TelemetryCollector,
    log_buffer: &LogRingBuffer,
    handshake_ok: &Arc<AtomicBool>,
) -> SessionExit {
    let mut request = match ws_url.into_client_request() {
        Ok(r) => r,
        Err(e) => return SessionExit::Error(anyhow!("invalid WebSocket URL: {e}")),
    };
    let auth_header = match HeaderValue::from_str(&format!("Bearer {node_token}")) {
        Ok(h) => h,
        Err(e) => return SessionExit::Error(anyhow!("invalid characters in node token: {e}")),
    };
    request.headers_mut().insert(AUTHORIZATION, auth_header);

    info!(url = %ws_url, "connecting to parallax-server");
    let (ws_stream, _response) = match connect_async(request).await {
        Ok(pair) => pair,
        Err(WsError::Http(resp))
            if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 =>
        {
            return SessionExit::Unauthorized;
        }
        Err(err) => {
            return SessionExit::Error(anyhow!("WebSocket connection failed to {ws_url}: {err}"));
        }
    };

    info!("WebSocket connected; starting yamux session");
    let byte_stream = WsByteStream::new(ws_stream);
    let mut session = YamuxSession::spawn(byte_stream, build_yamux_config(), yamux::Mode::Client);
    let yamux_handle = session.handle();

    let control_stream = match yamux_handle.open_stream().await {
        Ok(s) => s,
        Err(e) => return SessionExit::Error(anyhow!("failed to open yamux control stream: {e}")),
    };
    let (mut ctrl_read, mut ctrl_write) = control_stream.split();

    let (hostname, os_info, arch) = host_metadata();
    let initial_policy = policy::load_policy(policy_path);
    let hello = ControlMessage::AgentHello {
        hostname,
        os_info,
        arch,
        agent_version: env!("CARGO_PKG_VERSION").to_string(),
        local_ip: detect_local_ip(),
        policy: Some(initial_policy.to_report()),
    };
    if let Err(e) = write_control_message(&mut ctrl_write, &hello).await {
        return SessionExit::Error(anyhow!("failed to send AgentHello: {e}"));
    }

    match read_control_message(&mut ctrl_read).await {
        Ok(Some(ControlMessage::ServerWelcome {
            node_id,
            server_version,
        })) => {
            handshake_ok.store(true, Ordering::SeqCst);
            updater::confirm_update_healthy();
            info!(
                node_id = %node_id,
                server_version = %server_version,
                "authenticated with parallax-server"
            );
        }
        Ok(other) => {
            warn!(?other, "expected ServerWelcome after AgentHello");
        }
        Err(e) => return SessionExit::Error(anyhow!("handshake read error: {e}")),
    }

    let (ctrl_tx, mut ctrl_rx) = mpsc::channel::<ControlMessage>(64);

    // Push initial rich hardware + OS patch details shortly after connecting
    {
        let tx = ctrl_tx.clone();
        tokio::spawn(async move {
            let details = system::collect_host_details().await;
            let _ = tx.send(ControlMessage::HostDetailsUpdate(details)).await;
        });
    }

    let mut ticker = interval(Duration::from_secs(telemetry_interval_secs.max(1)));
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut details_ticker = interval(Duration::from_secs(900));
    details_ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);
    details_ticker.tick().await; // consume immediate tick

    loop {
        tokio::select! {
            _ = details_ticker.tick() => {
                let tx = ctrl_tx.clone();
                tokio::spawn(async move {
                    let details = system::collect_host_details().await;
                    let _ = tx.send(ControlMessage::HostDetailsUpdate(details)).await;
                });
            }
            _ = ticker.tick() => {
                let payload = collector.collect();
                debug!(
                    cpu = payload.cpu_usage_percent,
                    mem_used = payload.memory_used_bytes,
                    "sending telemetry frame"
                );
                if let Err(e) = write_control_message(&mut ctrl_write, &ControlMessage::Telemetry(payload)).await {
                    return SessionExit::Error(anyhow!("failed to send telemetry message: {e}"));
                }
            }
            Some(outbound_msg) = ctrl_rx.recv() => {
                if let Err(e) = write_control_message(&mut ctrl_write, &outbound_msg).await {
                    return SessionExit::Error(anyhow!("failed to send outbound control message: {e}"));
                }
            }
            incoming = read_control_message(&mut ctrl_read) => {
                match incoming {
                    Ok(Some(ControlMessage::Heartbeat { timestamp })) => {
                        if let Err(e) = write_control_message(&mut ctrl_write, &ControlMessage::HeartbeatAck { timestamp }).await {
                            return SessionExit::Error(anyhow!("failed to send HeartbeatAck: {e}"));
                        }
                    }
                    Ok(Some(ControlMessage::HeartbeatAck { timestamp })) => {
                        debug!(timestamp, "received HeartbeatAck");
                    }
                    Ok(Some(ControlMessage::RunScript {
                        run_id,
                        command,
                        shell,
                        args,
                        env_vars,
                        timeout_secs,
                        signature,
                    })) => {
                        let tx = ctrl_tx.clone();
                        let pol = policy::load_policy(policy_path);
                        tokio::spawn(async move {
                            let result_msg = scripts::execute_script(
                                run_id,
                                command,
                                shell,
                                args,
                                env_vars,
                                timeout_secs,
                                signature,
                                &pol.scripts,
                            )
                            .await;
                            let _ = tx.send(result_msg).await;
                        });
                    }
                    Ok(Some(ControlMessage::RunCheck { run_id, check })) => {
                        let tx = ctrl_tx.clone();
                        tokio::spawn(async move {
                            let result_msg = scripts::execute_builtin_check(run_id, check).await;
                            let _ = tx.send(result_msg).await;
                        });
                    }
                    Ok(Some(ControlMessage::WakeOnLan { mac_address, broadcast_addr })) => {
                        let pol = policy::load_policy(policy_path);
                        if !pol.features.wol {
                            warn!("rejected Wake-on-LAN: disabled by local agent policy");
                            continue;
                        }
                        tokio::spawn(async move {
                            if let Err(err) = wol::send_magic_packet(&mac_address, broadcast_addr.as_deref()).await {
                                warn!(mac = %mac_address, "Wake-on-LAN failed: {err:#}");
                            }
                        });
                    }
                    Ok(Some(ControlMessage::AgentUpdate { download_url, sha256, target_version })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.agent_update {
                            warn!("rejected agent self-update: disabled by local agent policy");
                            let _ = tx
                                .send(ControlMessage::AgentUpdateStatus {
                                    target_version,
                                    success: false,
                                    message: "Agent self-update is disabled by this client's local policy."
                                        .to_string(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let status = updater::perform_self_update(download_url, sha256, target_version).await;
                            let _ = tx.send(status).await;
                        });
                    }
                    Ok(Some(ControlMessage::FetchAgentLogs { request_id, limit })) => {
                        let pol = policy::load_policy(policy_path);
                        let lines = if pol.features.agent_logs {
                            log_buffer.snapshot(limit.unwrap_or(200))
                        } else {
                            vec!["[parallax] Agent logs are disabled by this client's local policy.".to_string()]
                        };
                        let _ = ctrl_tx.send(ControlMessage::AgentLogs { request_id, lines }).await;
                    }
                    Ok(Some(ControlMessage::FetchProcessesAndServices { request_id, limit })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.processes_and_services {
                            let _ = tx
                                .send(ControlMessage::ProcessesAndServices {
                                    request_id,
                                    processes: Vec::new(),
                                    services: Vec::new(),
                                    systemd_available: false,
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = system::fetch_processes_and_services(
                                request_id,
                                limit.unwrap_or(80),
                            )
                            .await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(ControlMessage::KillProcess { request_id, pid, force })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.processes_and_services {
                            let _ = tx
                                .send(ControlMessage::ActionResult {
                                    request_id,
                                    success: false,
                                    message: "Process management is disabled by this client's local policy."
                                        .to_string(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = system::kill_process(request_id, pid, force).await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(ControlMessage::ServiceAction { request_id, unit, action })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.processes_and_services {
                            let _ = tx
                                .send(ControlMessage::ActionResult {
                                    request_id,
                                    success: false,
                                    message: "Service management is disabled by this client's local policy."
                                        .to_string(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = system::handle_service_action(request_id, unit, action).await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(ControlMessage::PowerAction { request_id, action })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.power {
                            let _ = tx
                                .send(ControlMessage::ActionResult {
                                    request_id,
                                    success: false,
                                    message: "Power actions (reboot/shutdown) are disabled by this client's local policy."
                                        .to_string(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = system::handle_power_action(request_id, action).await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(ControlMessage::CheckOsUpdates { request_id })) => {
                        let tx = ctrl_tx.clone();
                        tokio::spawn(async move {
                            let details = system::collect_host_details().await;
                            let count = details.pending_updates_count.unwrap_or(0);
                            let _ = tx.send(ControlMessage::HostDetailsUpdate(details)).await;
                            let _ = tx
                                .send(ControlMessage::ActionResult {
                                    request_id,
                                    success: true,
                                    message: format!("{count} ausstehende Updates gefunden"),
                                })
                                .await;
                        });
                    }
                    Ok(Some(ControlMessage::RunOsUpdates { request_id })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.os_updates {
                            let _ = tx
                                .send(ControlMessage::ActionResult {
                                    request_id,
                                    success: false,
                                    message: "OS package updates are disabled by this client's local policy."
                                        .to_string(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = system::run_os_updates(request_id).await;
                            let _ = tx.send(resp).await;
                            let details = system::collect_host_details().await;
                            let _ = tx.send(ControlMessage::HostDetailsUpdate(details)).await;
                        });
                    }
                    Ok(Some(ControlMessage::FetchContainers { request_id })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.containers {
                            let _ = tx
                                .send(ControlMessage::ContainersList {
                                    request_id,
                                    runtime: None,
                                    containers: Vec::new(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = containers::fetch_containers(request_id).await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(ControlMessage::ContainerAction {
                        request_id,
                        container_id,
                        action,
                    })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.containers {
                            let _ = tx
                                .send(ControlMessage::ActionResult {
                                    request_id,
                                    success: false,
                                    message: "Container actions are disabled by this client's local policy."
                                        .to_string(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = containers::handle_container_action(
                                request_id,
                                container_id,
                                action,
                            )
                            .await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(ControlMessage::FetchContainerLogs {
                        request_id,
                        container_id,
                        tail,
                    })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.containers {
                            let _ = tx
                                .send(ControlMessage::ActionResult {
                                    request_id,
                                    success: false,
                                    message: "Container logs are disabled by this client's local policy."
                                        .to_string(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = containers::fetch_container_logs(
                                request_id,
                                container_id,
                                tail.unwrap_or(150),
                            )
                            .await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(ControlMessage::ScanSubnet {
                        request_id,
                        subnet_cidr,
                    })) => {
                        let pol = policy::load_policy(policy_path);
                        let tx = ctrl_tx.clone();
                        if !pol.features.subnet_scan {
                            let _ = tx
                                .send(ControlMessage::SubnetScanResult {
                                    request_id,
                                    subnet: subnet_cidr.unwrap_or_default(),
                                    hosts: Vec::new(),
                                })
                                .await;
                            continue;
                        }
                        tokio::spawn(async move {
                            let resp = discovery::scan_subnet(request_id, subnet_cidr).await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(ControlMessage::CollectSupportBundle { request_id })) => {
                        let tx = ctrl_tx.clone();
                        tokio::spawn(async move {
                            let resp = system::collect_support_bundle(request_id).await;
                            let _ = tx.send(resp).await;
                        });
                    }
                    Ok(Some(other)) => {
                        debug!(?other, "received control message from server");
                    }
                    Ok(None) => {
                        return SessionExit::Clean;
                    }
                    Err(e) => {
                        return SessionExit::Error(anyhow!("control stream error: {e}"));
                    }
                }
            }
            inbound_stream = session.next_inbound() => {
                match inbound_stream {
                    Some(stream) => {
                        let pol_path = policy_path.to_path_buf();
                        let reg = pty_registry.clone();
                        tokio::spawn(dispatch_inbound_stream(stream, pol_path, reg));
                    }
                    None => {
                        return SessionExit::Error(anyhow!("yamux session terminated"));
                    }
                }
            }
        }
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let log_buffer = LogRingBuffer::new(200);
    tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer(log_buffer.clone())
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("parallax_agent=info,parallax_core=info,info")),
        )
        .init();

    let handshake_ok = Arc::new(AtomicBool::new(false));
    updater::spawn_rollback_watchdog(handshake_ok.clone());

    let args = Args::parse();
    let policy_path = policy::resolve_policy_path(args.policy_file.as_deref());
    if args.init_policy {
        policy::write_default_policy_file(&policy_path)?;
        println!("Wrote default policy file to {}", policy_path.display());
        return Ok(());
    }
    policy::ensure_default_policy_file(&policy_path);
    let state_path = resolve_state_file(args.state_file.as_deref());
    let saved_state = load_agent_state(&state_path);

    let server_url = args
        .server
        .clone()
        .or_else(|| saved_state.as_ref().map(|s| s.server.clone()))
        .unwrap_or_else(|| "http://127.0.0.1:8080".to_string());
    let ws_url = to_ws_agent_url(&server_url)?;

    let mut node_token = match (
        args.token.clone(),
        saved_state.as_ref(),
        args.enroll_token.as_deref(),
    ) {
        (Some(token), _, _) => {
            let st = AgentState {
                server: server_url.clone(),
                node_token: token.clone(),
                node_id: saved_state.and_then(|s| s.node_id),
            };
            if let Err(err) = save_agent_state(&state_path, &st) {
                warn!(path = %state_path.display(), "could not persist agent state: {err:#}");
            } else {
                info!(path = %state_path.display(), "saved agent credentials locally");
            }
            token
        }
        (None, Some(saved), _) => {
            info!(
                path = %state_path.display(),
                server = %server_url,
                "loaded saved node credentials"
            );
            saved.node_token.clone()
        }
        (None, None, Some(enroll_token)) => {
            info!(server = %server_url, "enrolling agent using enrollment token");
            let enrolled = enroll_with_server(&server_url, enroll_token).await?;
            info!(node_id = %enrolled.node_id, "enrollment succeeded");
            let st = AgentState {
                server: server_url.clone(),
                node_token: enrolled.node_token.clone(),
                node_id: Some(enrolled.node_id.to_string()),
            };
            if let Err(err) = save_agent_state(&state_path, &st) {
                warn!(path = %state_path.display(), "could not persist enrolled credentials: {err:#}");
            } else {
                info!(path = %state_path.display(), "saved enrolled credentials locally");
            }
            enrolled.node_token
        }
        (None, None, None) => {
            return Err(anyhow!(
                "missing authentication: pass --token <NODE_TOKEN> or --enroll-token <ENROLL_TOKEN> (no saved credentials found at {})",
                state_path.display()
            ));
        }
    };

    let mut collector = TelemetryCollector::new();
    let pty_registry = Arc::new(pty::PtySessionRegistry::new());
    let mut backoff = Duration::from_secs(1);
    let max_backoff = Duration::from_secs(30);

    loop {
        let started_at = tokio::time::Instant::now();
        match run_session(
            &ws_url,
            &node_token,
            args.telemetry_interval,
            &policy_path,
            &pty_registry,
            &mut collector,
            &log_buffer,
            &handshake_ok,
        )
        .await
        {
            SessionExit::Clean => {
                info!("session closed cleanly; reconnecting");
                backoff = Duration::from_secs(1);
                sleep(backoff).await;
            }
            SessionExit::Unauthorized => {
                warn!("server rejected node token with HTTP 401/403 (token revoked or invalid)");
                if state_path.exists() {
                    let _ = std::fs::remove_file(&state_path);
                }
                if let Some(ref enroll_tok) = args.enroll_token {
                    info!("attempting clean re-enrollment using configured enrollment token");
                    match enroll_with_server(&server_url, enroll_tok).await {
                        Ok(enrolled) => {
                            info!(node_id = %enrolled.node_id, "re-enrollment succeeded");
                            node_token = enrolled.node_token;
                            let st = AgentState {
                                server: server_url.clone(),
                                node_token: node_token.clone(),
                                node_id: Some(enrolled.node_id.to_string()),
                            };
                            let _ = save_agent_state(&state_path, &st);
                            backoff = Duration::from_secs(1);
                            continue;
                        }
                        Err(err) => {
                            error!("re-enrollment failed: {err:#}");
                        }
                    }
                }
                // Do not flood the server when revoked; pause cleanly for 5 minutes.
                warn!("entering revoked standby mode (sleeping 300s before retrying)");
                sleep(Duration::from_secs(300)).await;
            }
            SessionExit::Error(err) => {
                if started_at.elapsed() >= Duration::from_secs(10) {
                    backoff = Duration::from_secs(1);
                }
                error!("agent session error: {err:#}");
                warn!(
                    retry_in_secs = backoff.as_secs(),
                    "reconnecting with exponential backoff"
                );
                sleep(backoff).await;
                backoff = (backoff * 2).min(max_backoff);
            }
        }
    }
}
