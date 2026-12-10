use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Identifies the purpose of a newly opened yamux stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[repr(u8)]
pub enum StreamKind {
    Control = 1,
    Pty = 2,
    Tunnel = 3,
    FileTransfer = 4,
    Desktop = 5,
}

/// First frame sent by the server on any server-initiated yamux stream so the
/// agent knows how to dispatch the stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StreamOpenHeader {
    Pty {
        cols: u16,
        rows: u16,
        /// Deprecated: ignored by agents >= 0.1.6. The shell is defined exclusively by
        /// the agent-local policy file (`/etc/parallax/policy.toml`).
        #[serde(default)]
        shell: Option<String>,
        /// Deprecated: ignored by agents >= 0.1.6 (terminal mode is agent-local policy).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mode: Option<String>,
        /// Deprecated: ignored by agents >= 0.1.6 (terminal user is agent-local policy).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        user: Option<String>,
        /// Optional stable session ID for PTY detach/resume across transient disconnects.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session_id: Option<Uuid>,
    },
    Tunnel(TunnelRequest),
    FileTransfer,
    /// Native MeshCentral-style remote desktop stream (JPEG frames + input events).
    Desktop {
        #[serde(default = "default_desktop_quality")]
        quality: u8,
        #[serde(default = "default_desktop_fps")]
        fps: u8,
    },
}

fn default_desktop_quality() -> u8 {
    65
}

fn default_desktop_fps() -> u8 {
    6
}

/// Handshake response sent by the agent after receiving `StreamOpenHeader`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum StreamOpenAck {
    Ok,
    Error { message: String },
}

/// Top-level control messages exchanged on the multiplexed Control Stream (Stream 1).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum ControlMessage {
    /// Initial handshake sent by the agent when the control stream opens.
    AgentHello {
        hostname: String,
        os_info: String,
        arch: String,
        agent_version: String,
        #[serde(default)]
        local_ip: Option<String>,
        /// Effective agent-local security policy (read-only for the server).
        /// `None` for agents older than 0.1.6.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        policy: Option<AgentPolicyReport>,
    },
    /// Server acknowledgement of `AgentHello`.
    ServerWelcome {
        node_id: Uuid,
        server_version: String,
    },
    /// Periodic keepalive ping.
    Heartbeat { timestamp: i64 },
    /// Keepalive response.
    HeartbeatAck { timestamp: i64 },
    /// Periodic host telemetry pushed by the agent.
    Telemetry(TelemetryPayload),
    /// Request to open an ephemeral TCP port tunnel.
    OpenTunnel(TunnelRequest),
    /// Request to spawn an interactive PTY session.
    OpenPty { cols: u16, rows: u16 },
    /// Out-of-band terminal resize notification.
    PtyResize(PtyResize),
    /// Request to execute a command/script on the agent.
    RunScript {
        run_id: Uuid,
        command: String,
        #[serde(default)]
        shell: Option<String>,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env_vars: Vec<ScriptEnvVar>,
        #[serde(default)]
        timeout_secs: Option<u64>,
        /// Base64 Ed25519 signature over [`script_signing_message`], created offline
        /// with `parallax-cli sign`. Agents only accept scripts whose signature
        /// matches one of their locally trusted public keys.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
    /// Run a typed, built-in monitoring probe (no arbitrary shell code). The agent
    /// answers with a `ScriptResult` carrying the same `run_id`.
    /// Only sent to agents that report a `policy` in `AgentHello` (>= 0.1.6).
    RunCheck {
        run_id: Uuid,
        check: BuiltinCheck,
    },
    /// Output/result of a script execution.
    ScriptResult {
        run_id: Uuid,
        stdout: String,
        stderr: String,
        exit_code: i32,
        #[serde(default)]
        duration_ms: Option<u64>,
    },
    /// Instruct an online agent to broadcast a Wake-on-LAN magic packet on its local subnet.
    WakeOnLan {
        mac_address: String,
        broadcast_addr: Option<String>,
    },
    /// Instruct an online agent to download, verify (SHA-256), and install a new binary.
    AgentUpdate {
        download_url: String,
        sha256: String,
        target_version: String,
    },
    /// Status report from an agent after attempting a self-update.
    AgentUpdateStatus {
        target_version: String,
        success: bool,
        message: String,
    },
    /// Request the last N in-memory log lines from the agent.
    FetchAgentLogs {
        request_id: Uuid,
        limit: Option<usize>,
    },
    /// Response containing the agent's recent in-memory log lines.
    AgentLogs {
        request_id: Uuid,
        lines: Vec<String>,
    },
    /// Request top processes and systemd services from the agent.
    FetchProcessesAndServices {
        request_id: Uuid,
        limit: Option<usize>,
    },
    /// Response with running processes and systemd units.
    ProcessesAndServices {
        request_id: Uuid,
        processes: Vec<ProcessInfo>,
        services: Vec<SystemdUnitInfo>,
        systemd_available: bool,
    },
    /// Terminate a process by PID.
    KillProcess {
        request_id: Uuid,
        pid: u32,
        force: bool,
    },
    /// Execute a systemd unit action (start, stop, restart, reload).
    ServiceAction {
        request_id: Uuid,
        unit: String,
        action: String,
    },
    /// Execute a host power action (reboot, shutdown).
    PowerAction {
        request_id: Uuid,
        action: String,
    },
    /// Generic action acknowledgement from the agent.
    ActionResult {
        request_id: Uuid,
        success: bool,
        message: String,
    },
    /// Rich hardware, OS, disk, network interface, and patch status report pushed by agent.
    HostDetailsUpdate(HostDetails),
    /// Trigger an immediate OS package update check.
    CheckOsUpdates {
        request_id: Uuid,
    },
    /// Trigger non-interactive OS package upgrade on the host.
    RunOsUpdates {
        request_id: Uuid,
    },
    /// Request running & stopped Docker/Podman containers.
    FetchContainers {
        request_id: Uuid,
    },
    /// Response listing Docker/Podman containers.
    ContainersList {
        request_id: Uuid,
        runtime: Option<String>,
        containers: Vec<ContainerInfo>,
    },
    /// Start, stop, or restart a container.
    ContainerAction {
        request_id: Uuid,
        container_id: String,
        action: String,
    },
    /// Fetch recent logs of a container.
    FetchContainerLogs {
        request_id: Uuid,
        container_id: String,
        tail: Option<usize>,
    },
    /// Trigger a LAN subnet discovery scan from this agent.
    ScanSubnet {
        request_id: Uuid,
        subnet_cidr: Option<String>,
    },
    /// Discovered LAN hosts from an agent subnet scan.
    SubnetScanResult {
        request_id: Uuid,
        subnet: String,
        hosts: Vec<DiscoveredHost>,
    },
    /// Collect a read-only diagnostic support bundle (`uname`, `df`, `ip`, `ss`, `journalctl`).
    /// Answered with `ControlMessage::ActionResult { request_id, success, message }`.
    CollectSupportBundle {
        request_id: Uuid,
    },
}

/// Typed monitoring probes executed natively by the agent.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BuiltinCheck {
    /// `systemctl is-active <unit>`; exit code 0 = active.
    ServiceActive { unit: String },
    /// TCP connect probe from the agent; exit code 0 = reachable.
    TcpConnect {
        host: String,
        port: u16,
        #[serde(default)]
        timeout_ms: Option<u64>,
    },
}

/// Effective security policy of an agent, loaded from a root-owned file on the
/// client itself. The server can only *display* it; it can never change it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AgentPolicyReport {
    /// Path of the loaded policy file, or `"built-in defaults"`.
    pub source: String,
    /// Set when the policy file was invalid / insecure and the agent fell back to lockdown.
    #[serde(default)]
    pub error: Option<String>,
    pub terminal_enabled: bool,
    /// `login`, `user`, or `shell`.
    pub terminal_mode: String,
    #[serde(default)]
    pub terminal_user: Option<String>,
    pub scripts_enabled: bool,
    pub scripts_allow_unsigned: bool,
    /// Locally trusted Ed25519 public keys (base64) used to verify script signatures.
    #[serde(default)]
    pub trusted_keys: Vec<String>,
    /// Feature switches, e.g. `file_manager`, `tunnels`, `power`, ...
    #[serde(default)]
    pub features: std::collections::BTreeMap<String, bool>,
}

impl AgentPolicyReport {
    pub fn feature(&self, name: &str) -> bool {
        self.features.get(name).copied().unwrap_or(false)
    }
}

/// Canonical script interpreter name used for signing and execution.
pub fn canonical_script_shell(shell: Option<&str>) -> &'static str {
    match shell.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("python") | Some("python3") | Some("py") => "python",
        Some("powershell") | Some("pwsh") => "powershell",
        Some("sh") => "sh",
        Some("bash") => "bash",
        _ => {
            if cfg!(windows) {
                "powershell"
            } else {
                "bash"
            }
        }
    }
}

/// Exact byte message covered by a script signature:
/// `"parallax-script-v1\0" || canonical_shell || "\0" || command`.
pub fn script_signing_message(shell: Option<&str>, command: &str) -> Vec<u8> {
    let shell = canonical_script_shell(shell);
    let mut msg = Vec::with_capacity(command.len() + 32);
    msg.extend_from_slice(b"parallax-script-v1\0");
    msg.extend_from_slice(shell.as_bytes());
    msg.push(0);
    msg.extend_from_slice(command.as_bytes());
    msg
}

/// Partition / filesystem usage breakdown.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskPartitionInfo {
    pub name: String,
    pub mount_point: String,
    pub fs_type: String,
    pub used_bytes: u64,
    pub total_bytes: u64,
}

/// Network interface detail reported by the agent.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetInterfaceInfo {
    pub name: String,
    pub mac: String,
    pub ips: Vec<String>,
}

/// Detailed hardware, OS, storage, network, and OS update metadata.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostDetails {
    pub cpu_brand: String,
    pub cpu_cores: usize,
    pub cpu_threads: usize,
    pub cpu_freq_mhz: u64,
    pub kernel_version: String,
    pub os_pretty: String,
    pub total_memory_bytes: u64,
    pub total_swap_bytes: u64,
    pub boot_time: u64,
    #[serde(default)]
    pub disks: Vec<DiskPartitionInfo>,
    #[serde(default)]
    pub net_interfaces: Vec<NetInterfaceInfo>,
    #[serde(default)]
    pub package_manager: Option<String>,
    #[serde(default)]
    pub pending_updates_count: Option<u32>,
    #[serde(default)]
    pub pending_updates_sample: Vec<String>,
}

/// Docker / Podman container summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContainerInfo {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub ports: String,
    #[serde(default)]
    pub cpu_percent: String,
    #[serde(default)]
    pub mem_usage: String,
    pub runtime: String,
}

/// Host discovered on the local LAN by an agent subnet scan.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredHost {
    pub ip: String,
    pub mac: Option<String>,
    pub vendor: Option<String>,
    pub hostname: Option<String>,
    pub latency_ms: Option<u32>,
    pub open_ports: Vec<u16>,
}

/// Snapshot of a single OS process.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProcessInfo {
    pub pid: u32,
    pub name: String,
    pub cpu_percent: f32,
    pub memory_bytes: u64,
    pub status: String,
    pub cmd: String,
}

/// Snapshot of a systemd service unit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemdUnitInfo {
    pub name: String,
    pub load_state: String,
    pub active_state: String,
    pub sub_state: String,
    pub description: String,
}

/// Saved port-forwarding favorite attached to a node.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TunnelPreset {
    pub id: String,
    pub name: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SiteSummary {
    pub id: Uuid,
    pub name: String,
    pub slug: String,
    pub icon: String,
    pub client_info: String,
    pub subnet_cidr: String,
    pub notes: String,
    pub gateway_node_id: Option<Uuid>,
    pub created_at: String,
    #[serde(default)]
    pub total_nodes: usize,
    #[serde(default)]
    pub online_nodes: usize,
    #[serde(default)]
    pub avg_cpu: f32,
    #[serde(default)]
    pub firing_alerts: usize,
    #[serde(default)]
    pub total_network_devices: usize,
    #[serde(default)]
    pub online_network_devices: usize,
    #[serde(default)]
    pub health_score: u8,
}

/// System metrics collected periodically by `parallax-agent`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelemetryPayload {
    pub timestamp: i64,
    pub cpu_usage_percent: f32,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    pub disk_used_bytes: u64,
    pub disk_total_bytes: u64,
    pub load_avg_1m: f64,
    pub load_avg_5m: f64,
    pub load_avg_15m: f64,
    pub uptime_secs: u64,
    #[serde(default)]
    pub net_rx_bytes_per_sec: u64,
    #[serde(default)]
    pub net_tx_bytes_per_sec: u64,
}

/// Parameters for opening a TCP port-forwarding stream on an agent.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TunnelRequest {
    pub target_host: String,
    pub target_port: u16,
}

/// Terminal dimensions for PTY resize events.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct PtyResize {
    pub cols: u16,
    pub rows: u16,
}

/// Input/control events sent from browser -> server -> agent on a `StreamOpenHeader::Desktop` stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DesktopInput {
    MouseMove { x: f32, y: f32 },
    MouseButton { button: u8, down: bool, x: f32, y: f32 },
    MouseWheel { dx: i16, dy: i16 },
    Key { key: String, code: String, down: bool },
    Settings { quality: u8, fps: u8 },
}

/// Metadata sent by the agent on a `StreamOpenHeader::Desktop` stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DesktopServerEvent {
    Info {
        backend: String,
        input_backend: String,
    },
    Error {
        message: String,
    },
}

/// File manager request sent over a `StreamOpenHeader::FileTransfer` yamux stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FileRequest {
    List { path: String },
    Download { path: String },
    Upload {
        path: String,
        data: Vec<u8>,
        /// When true and `path` already exists, copy it to `<path>.bak` before overwriting.
        #[serde(default)]
        backup: bool,
    },
    /// Read incremental bytes from a file for live log tailing.
    Tail {
        path: String,
        #[serde(default)]
        offset: Option<u64>,
        #[serde(default)]
        max_bytes: Option<usize>,
    },
}

/// Metadata for a single directory entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: Option<i64>,
}

/// File manager response sent by the agent.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum FileResponse {
    Entries { path: String, entries: Vec<FileEntry> },
    FileData { name: String, data: Vec<u8> },
    Uploaded { path: String, bytes: usize },
    TailData {
        content: String,
        next_offset: u64,
        file_size: u64,
    },
    Error { message: String },
}

/// Request body for `POST /api/v1/enroll`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnrollRequest {
    pub enrollment_token: String,
    pub hostname: String,
    pub os_info: String,
    pub arch: String,
}

/// Response body for `POST /api/v1/enroll`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnrollResponse {
    pub node_id: Uuid,
    pub node_token: String,
}

/// Public summary of a registered node returned by `GET /api/v1/nodes`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeSummary {
    pub id: Uuid,
    pub hostname: String,
    pub os_info: String,
    pub arch: String,
    pub ip_address: Option<String>,
    pub tags: Vec<String>,
    pub status: String,
    pub last_seen: Option<String>,
    pub maintenance_until: Option<String>,
    #[serde(default)]
    pub agent_version: Option<String>,
    #[serde(default)]
    pub available_agent_version: Option<String>,
    #[serde(default)]
    pub group_id: Option<Uuid>,
    #[serde(default)]
    pub site_id: Option<Uuid>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub tunnel_presets: Vec<TunnelPreset>,
    #[serde(default)]
    pub mac_address: Option<String>,
    #[serde(default)]
    pub host_details: Option<HostDetails>,
    /// Effective agent-local security policy as last reported by the agent (read-only).
    #[serde(default)]
    pub agent_policy: Option<AgentPolicyReport>,
    /// Aggregated worst status of enabled monitoring checks (`"pass"`, `"warn"`, `"fail"`).
    #[serde(default)]
    pub check_status: Option<String>,
    pub telemetry: Option<TelemetryPayload>,
}

/// Summary of a recorded terminal session returned by `GET /api/v1/recordings`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TerminalSessionSummary {
    pub id: Uuid,
    pub node_id: Uuid,
    pub hostname: Option<String>,
    pub user_id: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub recording_path: String,
    pub pinned: bool,
}

/// Environment variable (optionally secret/masked) attached to a script or run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptEnvVar {
    pub key: String,
    pub value: String,
    #[serde(default)]
    pub is_secret: bool,
}

fn default_script_category() -> String {
    "general".to_string()
}

fn default_script_shell() -> String {
    "bash".to_string()
}

fn default_script_timeout() -> u64 {
    60
}

fn default_run_status() -> String {
    "completed".to_string()
}

/// Stored script snippet in the Script Library.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptRecord {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub content: String,
    #[serde(default = "default_script_category")]
    pub category: String,
    #[serde(default = "default_script_shell")]
    pub shell: String,
    #[serde(default)]
    pub default_args: Vec<String>,
    #[serde(default)]
    pub env_vars: Vec<ScriptEnvVar>,
    #[serde(default = "default_script_timeout")]
    pub timeout_secs: u64,
    #[serde(default)]
    pub is_builtin: bool,
    /// Offline Ed25519 signature (base64) of `content` + `shell`, see `parallax-cli sign`.
    #[serde(default)]
    pub signature: Option<String>,
    pub created_at: String,
}

/// Execution result of a script on a single node.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptRunRecord {
    pub id: Uuid,
    pub script_id: Option<Uuid>,
    pub node_id: Uuid,
    pub command: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default = "default_run_status")]
    pub status: String,
}
