use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Arc;

use parallax_core::{ControlMessage, TelemetryPayload, YamuxHandle};
use sqlx::SqlitePool;
use tokio::sync::{mpsc, oneshot, watch, RwLock};
use uuid::Uuid;

use crate::ratelimit::RateLimiter;

pub const MAX_TELEMETRY_HISTORY: usize = 60;

#[derive(Debug, Clone)]
pub struct ScriptRunOutcome {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

#[allow(dead_code)]
#[derive(Clone)]
pub struct ConnectedAgent {
    pub node_id: Uuid,
    pub hostname: String,
    pub yamux: YamuxHandle,
    pub control_tx: mpsc::Sender<ControlMessage>,
    pub disconnect_tx: watch::Sender<bool>,
    pub latest_telemetry: Option<TelemetryPayload>,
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
    pub require_tls: bool,
    pub rate_limiter: RateLimiter,
    pub agents: Arc<RwLock<HashMap<Uuid, ConnectedAgent>>>,
    pub pending_scripts: Arc<RwLock<HashMap<Uuid, oneshot::Sender<ScriptRunOutcome>>>>,
    pub pending_logs: Arc<RwLock<HashMap<Uuid, oneshot::Sender<Vec<String>>>>>,
}

impl AppState {
    pub fn new(
        db: SqlitePool,
        public_url: String,
        recordings_dir: PathBuf,
        require_tls: bool,
    ) -> Self {
        Self {
            db,
            public_url,
            recordings_dir,
            require_tls,
            rate_limiter: RateLimiter::new(),
            agents: Arc::new(RwLock::new(HashMap::new())),
            pending_scripts: Arc::new(RwLock::new(HashMap::new())),
            pending_logs: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn is_https(&self) -> bool {
        self.require_tls || self.public_url.starts_with("https://")
    }
}
