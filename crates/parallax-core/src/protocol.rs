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
}

/// First frame sent by the server on any server-initiated yamux stream so the
/// agent knows how to dispatch the stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StreamOpenHeader {
    Pty {
        cols: u16,
        rows: u16,
        shell: Option<String>,
    },
    Tunnel(TunnelRequest),
    FileTransfer,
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
    RunScript { run_id: Uuid, command: String },
    /// Output/result of a script execution.
    ScriptResult {
        run_id: Uuid,
        stdout: String,
        stderr: String,
        exit_code: i32,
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

/// Logical Site / Group for organizing nodes (e.g. "Serverschrank", "Mobile Geräte").
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeGroup {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub icon: String,
    pub color: String,
    pub created_at: String,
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

/// File manager request sent over a `StreamOpenHeader::FileTransfer` yamux stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FileRequest {
    List { path: String },
    Download { path: String },
    Upload { path: String, data: Vec<u8> },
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
    pub group_id: Option<Uuid>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub tunnel_presets: Vec<TunnelPreset>,
    #[serde(default)]
    pub mac_address: Option<String>,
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

/// Stored script snippet.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScriptRecord {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub content: String,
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
}
