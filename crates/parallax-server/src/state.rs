use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;

use parallax_core::{
    AgentPolicyReport, ContainerInfo, ControlMessage, DiscoveredHost, HostDetails, ProcessInfo,
    SystemdUnitInfo, TelemetryPayload, YamuxHandle,
};
use serde::Serialize;
use sqlx::SqlitePool;
use tokio::sync::{mpsc, oneshot, watch, RwLock};
use uuid::Uuid;

use crate::netdev::NetworkDeviceRuntime;
use crate::ratelimit::RateLimiter;

pub const MAX_TELEMETRY_HISTORY: usize = 60;

#[derive(Debug, Clone)]
pub struct ScriptRunOutcome {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProcessesAndServicesOutcome {
    pub processes: Vec<ProcessInfo>,
    pub services: Vec<SystemdUnitInfo>,
    pub systemd_available: bool,
}

#[derive(Debug, Clone)]
pub struct ActionOutcome {
    pub success: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ContainersOutcome {
    pub runtime: Option<String>,
    pub containers: Vec<ContainerInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubnetScanOutcome {
    pub subnet: String,
    pub hosts: Vec<DiscoveredHost>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActiveTunnelInfo {
    pub id: Uuid,
    pub node_id: Uuid,
    pub hostname: String,
    pub target_host: String,
    pub target_port: u16,
    pub username: String,
    pub started_at: String,
    pub client_ip: String,
}

#[derive(Clone)]
pub struct ActiveTunnelEntry {
    pub info: ActiveTunnelInfo,
    pub close_tx: watch::Sender<bool>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FiringAlert {
    pub rule_id: Uuid,
    pub rule_name: String,
    pub metric: String,
    pub threshold: f64,
    pub node_id: Uuid,
    pub hostname: String,
    pub message: String,
    pub fired_at: String,
}

#[allow(dead_code)]
#[derive(Clone)]
pub struct ConnectedAgent {
    pub node_id: Uuid,
    pub hostname: String,
    pub agent_version: Option<String>,
    pub yamux: YamuxHandle,
    pub control_tx: mpsc::Sender<ControlMessage>,
    pub disconnect_tx: watch::Sender<bool>,
    pub latest_telemetry: Option<TelemetryPayload>,
    pub host_details: Option<HostDetails>,
    pub agent_policy: Option<AgentPolicyReport>,
    pub telemetry_history: VecDeque<TelemetryPayload>,
}

impl ConnectedAgent {
    pub fn push_telemetry(&mut self, payload: TelemetryPayload) {
        self.latest_telemetry = Some(payload.clone());
        if self.telemetry_history.len() >= MAX_TELEMETRY_HISTORY {
            self.telemetry_history.pop_front();
        }
        self.telemetry_history.push_back(payload);
    }
}

#[derive(Clone)]
pub struct AppState {
    pub db: SqlitePool,
    pub public_url: String,
    pub recordings_dir: PathBuf,
    pub releases_dir: PathBuf,
    pub deploy_token: Option<String>,
    pub retention_days_default: i64,
    pub require_tls: bool,
    pub rate_limiter: RateLimiter,
    pub agents: Arc<RwLock<HashMap<Uuid, ConnectedAgent>>>,
    pub netdev_states: Arc<RwLock<HashMap<Uuid, NetworkDeviceRuntime>>>,
    pub active_tunnels: Arc<RwLock<HashMap<Uuid, ActiveTunnelEntry>>>,
    pub firing_alerts: Arc<RwLock<Vec<FiringAlert>>>,
    pub pending_scripts: Arc<RwLock<HashMap<Uuid, oneshot::Sender<ScriptRunOutcome>>>>,
    pub pending_logs: Arc<RwLock<HashMap<Uuid, oneshot::Sender<Vec<String>>>>>,
    pub pending_sysinfo:
        Arc<RwLock<HashMap<Uuid, oneshot::Sender<ProcessesAndServicesOutcome>>>>,
    pub pending_actions: Arc<RwLock<HashMap<Uuid, oneshot::Sender<ActionOutcome>>>>,
    pub pending_containers: Arc<RwLock<HashMap<Uuid, oneshot::Sender<ContainersOutcome>>>>,
    pub pending_scans: Arc<RwLock<HashMap<Uuid, oneshot::Sender<SubnetScanOutcome>>>>,
    /// Maps PTY session_id -> (owner_user_id, node_id) so only the owning operator
    /// can re-attach to a detached PTY session on the same node.
    pub terminal_session_owners: Arc<RwLock<HashMap<Uuid, (Uuid, Uuid)>>>,
}

impl AppState {
    pub fn new(
        db: SqlitePool,
        public_url: String,
        recordings_dir: PathBuf,
        releases_dir: PathBuf,
        deploy_token: Option<String>,
        retention_days_default: i64,
        require_tls: bool,
    ) -> Self {
        Self {
            db,
            public_url,
            recordings_dir,
            releases_dir,
            deploy_token,
            retention_days_default,
            require_tls,
            rate_limiter: RateLimiter::new(),
            agents: Arc::new(RwLock::new(HashMap::new())),
            netdev_states: Arc::new(RwLock::new(HashMap::new())),
            active_tunnels: Arc::new(RwLock::new(HashMap::new())),
            firing_alerts: Arc::new(RwLock::new(Vec::new())),
            pending_scripts: Arc::new(RwLock::new(HashMap::new())),
            pending_logs: Arc::new(RwLock::new(HashMap::new())),
            pending_sysinfo: Arc::new(RwLock::new(HashMap::new())),
            pending_actions: Arc::new(RwLock::new(HashMap::new())),
            pending_containers: Arc::new(RwLock::new(HashMap::new())),
            pending_scans: Arc::new(RwLock::new(HashMap::new())),
            terminal_session_owners: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn is_https(&self) -> bool {
        self.require_tls || self.public_url.starts_with("https://")
    }
}
