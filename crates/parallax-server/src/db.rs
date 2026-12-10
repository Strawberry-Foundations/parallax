use std::str::FromStr;

use anyhow::Context;
use chrono::{DateTime, Duration, Utc};
use parallax_core::{
    AgentPolicyReport, EnrollRequest, EnrollResponse, HostDetails, NodeSummary, ScriptEnvVar,
    ScriptRecord, ScriptRunRecord, SiteSummary, TerminalSessionSummary, TunnelPreset,
};
use rand::Rng;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::sqlite::{
    SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous,
};
use sqlx::{Row, SqlitePool};
use uuid::Uuid;

use crate::auth::{AuthUser, Role};

#[derive(Debug, Clone, Serialize)]
pub struct UserRecord {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub role: Role,
    pub disabled: bool,
    pub totp_enabled: bool,
    pub allowed_tags: Vec<String>,
    pub allowed_site_ids: Option<Vec<Uuid>>,
    pub extra_permissions: Vec<String>,
    pub created_at: String,
    pub last_login_at: Option<String>,
    pub active_sessions: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ApiKeyRecord {
    pub id: Uuid,
    pub user_id: Uuid,
    pub username: String,
    pub name: String,
    pub key_prefix: String,
    pub role: Role,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EnrollmentTokenRecord {
    pub token: String,
    pub expires_at: String,
    pub max_uses: i64,
    pub used_count: i64,
    pub default_tags: Vec<String>,
    pub site_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AuditLogRecord {
    pub id: i64,
    pub timestamp: String,
    pub actor_user_id: Option<String>,
    pub actor_username: String,
    pub action: String,
    pub target: String,
    pub ip_address: Option<String>,
    pub details: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AlertRuleRecord {
    pub id: Uuid,
    pub name: String,
    pub metric: String,
    pub threshold: f64,
    pub webhook_url: String,
    pub webhook_type: String,
    pub enabled: bool,
    pub site_id: Option<Uuid>,
    pub remediation_script_id: Option<Uuid>,
    pub remediation_command: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScheduledJobRecord {
    pub id: Uuid,
    pub name: String,
    pub cron_expr: String,
    pub command: String,
    pub script_id: Option<Uuid>,
    pub target_tags: Vec<String>,
    pub target_node_ids: Vec<String>,
    pub site_id: Option<Uuid>,
    pub run_if_offline: bool,
    pub schedule_kind: String,
    pub shell: String,
    pub timeout_secs: u64,
    pub enabled: bool,
    pub last_run_at: Option<String>,
    pub last_status: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PendingTaskRecord {
    pub id: Uuid,
    pub node_id: Uuid,
    pub hostname: Option<String>,
    pub script_id: Option<Uuid>,
    pub job_id: Option<Uuid>,
    pub label: String,
    pub command: String,
    pub shell: String,
    pub args: Vec<String>,
    pub env_vars: Vec<ScriptEnvVar>,
    pub timeout_secs: u64,
    pub status: String,
    pub created_at: String,
    pub dispatched_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeCheckRecord {
    pub id: Uuid,
    pub name: String,
    /// `"service"`, `"disk"`, `"port"`, `"script"`
    pub check_type: String,
    pub node_id: Option<Uuid>,
    pub tag: Option<String>,
    pub site_id: Option<Uuid>,
    /// Service name (e.g. `docker`), mountpoint (e.g. `/`), `host:port`, or shell command.
    pub target: String,
    pub script_id: Option<Uuid>,
    pub warn_threshold: f64,
    pub crit_threshold: f64,
    pub interval_secs: i64,
    pub auto_restart: bool,
    pub enabled: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeCheckWithStatus {
    #[serde(flatten)]
    pub check: NodeCheckRecord,
    /// `"direct"`, `"tag"`, `"site"`, or `"global"`
    pub inherited_from: String,
    /// `"pass"`, `"warn"`, `"fail"`, `"unknown"`
    pub status: String,
    pub message: String,
    pub output: String,
    pub checked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SshKeyRecord {
    pub id: Uuid,
    pub name: String,
    pub public_key: String,
    pub fingerprint: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkDeviceRecord {
    pub id: Uuid,
    pub name: String,
    pub device_type: String, // "snmp" | "tplink_sg108e"
    pub host: String,
    pub port: u16,
    pub group_id: Option<Uuid>,
    pub site_id: Option<Uuid>,
    pub snmp_community: String,
    pub username: String,
    #[serde(skip_serializing)]
    pub password: String,
    pub has_password: bool,
    pub notes: String,
    pub created_at: String,
}

pub async fn init_pool(database_url: &str) -> anyhow::Result<SqlitePool> {
    let options = SqliteConnectOptions::from_str(database_url)
        .with_context(|| format!("invalid SQLite database URL: {database_url}"))?
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .busy_timeout(std::time::Duration::from_secs(5))
        .foreign_keys(true);

    let pool = SqlitePoolOptions::new()
        .max_connections(10)
        .connect_with(options)
        .await
        .context("failed to connect to SQLite database")?;

    run_migrations(&pool).await?;
    Ok(pool)
}

async fn run_migrations(pool: &SqlitePool) -> anyhow::Result<()> {
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS nodes (
            id TEXT PRIMARY KEY NOT NULL,
            hostname TEXT NOT NULL,
            os_info TEXT NOT NULL,
            arch TEXT NOT NULL,
            ip_address TEXT,
            tags TEXT NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'offline',
            last_seen TEXT,
            token_hash TEXT NOT NULL UNIQUE
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS enrollment_tokens (
            token TEXT PRIMARY KEY NOT NULL,
            expires_at TEXT NOT NULL,
            max_uses INTEGER NOT NULL,
            used_count INTEGER NOT NULL DEFAULT 0,
            default_tags TEXT NOT NULL DEFAULT '[]'
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS terminal_sessions (
            id TEXT PRIMARY KEY NOT NULL,
            node_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT,
            recording_path TEXT NOT NULL,
            FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS scripts (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS script_runs (
            id TEXT PRIMARY KEY NOT NULL,
            script_id TEXT,
            node_id TEXT NOT NULL,
            command TEXT NOT NULL,
            exit_code INTEGER,
            stdout TEXT NOT NULL DEFAULT '',
            stderr TEXT NOT NULL DEFAULT '',
            started_at TEXT NOT NULL,
            ended_at TEXT,
            FOREIGN KEY (script_id) REFERENCES scripts(id) ON DELETE SET NULL,
            FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY NOT NULL,
            username TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL DEFAULT '',
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'viewer',
            disabled INTEGER NOT NULL DEFAULT 0,
            allowed_tags TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            last_login_at TEXT
        );
        "#,
    )
    .execute(pool)
    .await?;

    // Backwards-compatible column migrations for existing SQLite databases.
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT ''")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN allowed_tags TEXT NOT NULL DEFAULT '[]'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN allowed_site_ids TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN extra_permissions TEXT NOT NULL DEFAULT '[]'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN last_login_at TEXT")
        .execute(pool)
        .await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            ip_address TEXT,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS api_keys (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            key_prefix TEXT NOT NULL,
            key_hash TEXT NOT NULL UNIQUE,
            role TEXT NOT NULL DEFAULT 'operator',
            created_at TEXT NOT NULL,
            last_used_at TEXT,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            actor_user_id TEXT,
            actor_username TEXT NOT NULL,
            action TEXT NOT NULL,
            target TEXT NOT NULL DEFAULT '',
            ip_address TEXT,
            details TEXT NOT NULL DEFAULT ''
        );
        "#,
    )
    .execute(pool)
    .await?;

    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN maintenance_until TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE terminal_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN totp_secret TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0")
        .execute(pool)
        .await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS alert_rules (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            metric TEXT NOT NULL,
            threshold REAL NOT NULL,
            webhook_url TEXT NOT NULL,
            webhook_type TEXT NOT NULL DEFAULT 'generic',
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS ssh_keys (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            public_key TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS server_settings (
            key TEXT PRIMARY KEY NOT NULL,
            value TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS node_groups (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL UNIQUE,
            description TEXT NOT NULL DEFAULT '',
            icon TEXT NOT NULL DEFAULT 'server',
            color TEXT NOT NULL DEFAULT 'primary',
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS network_devices (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            device_type TEXT NOT NULL DEFAULT 'snmp',
            host TEXT NOT NULL,
            port INTEGER NOT NULL DEFAULT 161,
            group_id TEXT,
            snmp_community TEXT NOT NULL DEFAULT 'public',
            username TEXT NOT NULL DEFAULT 'admin',
            password TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN agent_version TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN group_id TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN notes TEXT NOT NULL DEFAULT ''")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN tunnel_presets TEXT NOT NULL DEFAULT '[]'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN mac_address TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN terminal_mode TEXT NOT NULL DEFAULT 'login'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN terminal_user TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN host_details TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN agent_policy_json TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE alert_rules ADD COLUMN remediation_script_id TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE alert_rules ADD COLUMN remediation_command TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE alert_rules ADD COLUMN site_id TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE nodes ADD COLUMN site_id TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE enrollment_tokens ADD COLUMN site_id TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE network_devices ADD COLUMN site_id TEXT")
        .execute(pool)
        .await;

    // Tactical RMM Script Library, Scheduled Tasks, Offline Queue & Checks migrations
    let _ = sqlx::query("ALTER TABLE scripts ADD COLUMN category TEXT NOT NULL DEFAULT 'general'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scripts ADD COLUMN shell TEXT NOT NULL DEFAULT 'bash'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scripts ADD COLUMN default_args TEXT NOT NULL DEFAULT '[]'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scripts ADD COLUMN env_vars TEXT NOT NULL DEFAULT '[]'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scripts ADD COLUMN timeout_secs INTEGER NOT NULL DEFAULT 60")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scripts ADD COLUMN is_builtin INTEGER NOT NULL DEFAULT 0")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scripts ADD COLUMN signature TEXT")
        .execute(pool)
        .await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS node_status_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            node_id TEXT NOT NULL,
            status TEXT NOT NULL,
            timestamp TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_node_status_events_node_ts
            ON node_status_events(node_id, timestamp);
        "#,
    )
    .execute(pool)
    .await?;
    let _ = sqlx::query("ALTER TABLE script_runs ADD COLUMN duration_ms INTEGER")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE script_runs ADD COLUMN status TEXT NOT NULL DEFAULT 'completed'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN site_id TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN run_if_offline INTEGER NOT NULL DEFAULT 1")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN schedule_kind TEXT NOT NULL DEFAULT 'cron'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN shell TEXT NOT NULL DEFAULT 'bash'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN timeout_secs INTEGER NOT NULL DEFAULT 120")
        .execute(pool)
        .await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS pending_tasks (
            id TEXT PRIMARY KEY NOT NULL,
            node_id TEXT NOT NULL,
            script_id TEXT,
            job_id TEXT,
            label TEXT NOT NULL DEFAULT '',
            command TEXT NOT NULL,
            shell TEXT NOT NULL DEFAULT 'bash',
            args_json TEXT NOT NULL DEFAULT '[]',
            env_json TEXT NOT NULL DEFAULT '[]',
            timeout_secs INTEGER NOT NULL DEFAULT 60,
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            dispatched_at TEXT
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS node_checks (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            check_type TEXT NOT NULL,
            node_id TEXT,
            tag TEXT,
            site_id TEXT,
            target TEXT NOT NULL,
            script_id TEXT,
            warn_threshold REAL NOT NULL DEFAULT 80.0,
            crit_threshold REAL NOT NULL DEFAULT 90.0,
            interval_secs INTEGER NOT NULL DEFAULT 300,
            auto_restart INTEGER NOT NULL DEFAULT 0,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS check_results (
            check_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'unknown',
            message TEXT NOT NULL DEFAULT '',
            output TEXT NOT NULL DEFAULT '',
            checked_at TEXT NOT NULL,
            PRIMARY KEY (check_id, node_id)
        );
        "#,
    )
    .execute(pool)
    .await?;

    seed_builtin_scripts(pool).await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS sites (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL UNIQUE,
            slug TEXT NOT NULL UNIQUE,
            icon TEXT NOT NULL DEFAULT 'building',
            client_info TEXT NOT NULL DEFAULT '',
            subnet_cidr TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            gateway_node_id TEXT,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    // Migrate legacy node_groups into sites seamlessly (idempotent)
    let _ = sqlx::query(
        r#"
        INSERT OR IGNORE INTO sites (id, name, slug, icon, client_info, subnet_cidr, notes, created_at)
        SELECT id, name, LOWER(REPLACE(TRIM(name), ' ', '-')), icon, description, '', '', created_at
        FROM node_groups
        "#,
    )
    .execute(pool)
    .await;
    let _ = sqlx::query("UPDATE nodes SET site_id = group_id WHERE site_id IS NULL AND group_id IS NOT NULL")
        .execute(pool)
        .await;
    let _ = sqlx::query("UPDATE network_devices SET site_id = group_id WHERE site_id IS NULL AND group_id IS NOT NULL")
        .execute(pool)
        .await;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS scheduled_jobs (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            cron_expr TEXT NOT NULL,
            command TEXT NOT NULL,
            script_id TEXT,
            target_tags TEXT NOT NULL DEFAULT '[]',
            target_node_ids TEXT NOT NULL DEFAULT '[]',
            site_id TEXT,
            run_if_offline INTEGER NOT NULL DEFAULT 1,
            schedule_kind TEXT NOT NULL DEFAULT 'cron',
            shell TEXT NOT NULL DEFAULT 'bash',
            timeout_secs INTEGER NOT NULL DEFAULT 120,
            enabled INTEGER NOT NULL DEFAULT 1,
            last_run_at TEXT,
            last_status TEXT,
            created_at TEXT NOT NULL
        );
        "#,
    )
    .execute(pool)
    .await?;

    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN site_id TEXT")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN run_if_offline INTEGER NOT NULL DEFAULT 1")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN schedule_kind TEXT NOT NULL DEFAULT 'cron'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN shell TEXT NOT NULL DEFAULT 'bash'")
        .execute(pool)
        .await;
    let _ = sqlx::query("ALTER TABLE scheduled_jobs ADD COLUMN timeout_secs INTEGER NOT NULL DEFAULT 120")
        .execute(pool)
        .await;

    Ok(())
}

pub fn hash_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn generate_token(prefix: &str) -> String {
    let mut bytes = [0u8; 24];
    rand::rng().fill_bytes(&mut bytes);
    format!("{prefix}_{}", hex::encode(bytes))
}

// ---------------------------------------------------------------------------
// Users, Sessions, API Keys & Audit Logs
// ---------------------------------------------------------------------------

pub async fn count_users(pool: &SqlitePool) -> anyhow::Result<i64> {
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(pool)
        .await?;
    Ok(count)
}

fn parse_allowed_site_ids(raw: Option<String>) -> Option<Vec<Uuid>> {
    raw.map(|s| {
        serde_json::from_str::<Vec<String>>(&s)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|id| Uuid::parse_str(&id).ok())
            .collect()
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn create_user(
    pool: &SqlitePool,
    username: &str,
    display_name: &str,
    password_hash: &str,
    role: Role,
    allowed_tags: &[String],
    allowed_site_ids: Option<&[Uuid]>,
    extra_permissions: &[String],
) -> anyhow::Result<UserRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let display = if display_name.trim().is_empty() {
        username.to_string()
    } else {
        display_name.trim().to_string()
    };
    let tags_json = serde_json::to_string(allowed_tags)?;
    let sites_json: Option<String> = allowed_site_ids.map(|ids| {
        let strs: Vec<String> = ids.iter().map(|u| u.to_string()).collect();
        serde_json::to_string(&strs).unwrap_or_else(|_| "[]".to_string())
    });
    let perms_json = serde_json::to_string(extra_permissions)?;

    sqlx::query(
        r#"
        INSERT INTO users (id, username, display_name, password_hash, role, disabled, allowed_tags, allowed_site_ids, extra_permissions, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7, ?8, ?9)
        "#,
    )
    .bind(id.to_string())
    .bind(username)
    .bind(&display)
    .bind(password_hash)
    .bind(role.as_str())
    .bind(tags_json)
    .bind(&sites_json)
    .bind(perms_json)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(UserRecord {
        id,
        username: username.to_string(),
        display_name: display,
        role,
        disabled: false,
        totp_enabled: false,
        allowed_tags: allowed_tags.to_vec(),
        allowed_site_ids: allowed_site_ids.map(|s| s.to_vec()),
        extra_permissions: extra_permissions.to_vec(),
        created_at: now,
        last_login_at: None,
        active_sessions: 0,
    })
}

pub struct LoginUser {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub password_hash: String,
    pub role: Role,
    pub disabled: bool,
    pub totp_secret: Option<String>,
    pub totp_enabled: bool,
    pub allowed_tags: Vec<String>,
    pub allowed_site_ids: Option<Vec<Uuid>>,
    pub extra_permissions: Vec<String>,
}

pub async fn get_user_for_login(
    pool: &SqlitePool,
    username: &str,
) -> anyhow::Result<Option<LoginUser>> {
    let row = sqlx::query(
        "SELECT id, username, display_name, password_hash, role, disabled, totp_secret, totp_enabled, allowed_tags, allowed_site_ids, extra_permissions FROM users WHERE username = ?1",
    )
    .bind(username)
    .fetch_optional(pool)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };

    let id_str: String = row.try_get("id")?;
    let uname: String = row.try_get("username")?;
    let display_name: String = row.try_get("display_name")?;
    let pw_hash: String = row.try_get("password_hash")?;
    let role_str: String = row.try_get("role")?;
    let disabled_int: i64 = row.try_get("disabled")?;
    let totp_secret: Option<String> = row.try_get("totp_secret")?;
    let totp_enabled_int: i64 = row.try_get("totp_enabled")?;
    let tags_json: String = row.try_get("allowed_tags")?;
    let sites_json: Option<String> = row.try_get("allowed_site_ids").ok().flatten();
    let perms_json: String = row
        .try_get("extra_permissions")
        .unwrap_or_else(|_| "[]".to_string());

    Ok(Some(LoginUser {
        id: Uuid::parse_str(&id_str)?,
        display_name: if display_name.is_empty() {
            uname.clone()
        } else {
            display_name
        },
        username: uname,
        password_hash: pw_hash,
        role: Role::from_str_lossy(&role_str),
        disabled: disabled_int != 0,
        totp_secret,
        totp_enabled: totp_enabled_int != 0,
        allowed_tags: serde_json::from_str(&tags_json).unwrap_or_default(),
        allowed_site_ids: parse_allowed_site_ids(sites_json),
        extra_permissions: serde_json::from_str(&perms_json).unwrap_or_default(),
    }))
}

pub async fn set_user_totp_secret(
    pool: &SqlitePool,
    user_id: Uuid,
    secret_base32: &str,
) -> anyhow::Result<()> {
    sqlx::query("UPDATE users SET totp_secret = ?1, totp_enabled = 0 WHERE id = ?2")
        .bind(secret_base32)
        .bind(user_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn enable_user_totp(pool: &SqlitePool, user_id: Uuid) -> anyhow::Result<()> {
    sqlx::query("UPDATE users SET totp_enabled = 1 WHERE id = ?1")
        .bind(user_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn disable_user_totp(pool: &SqlitePool, user_id: Uuid) -> anyhow::Result<()> {
    sqlx::query("UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?1")
        .bind(user_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn get_user_totp_secret(
    pool: &SqlitePool,
    user_id: Uuid,
) -> anyhow::Result<Option<String>> {
    let secret: Option<Option<String>> =
        sqlx::query_scalar("SELECT totp_secret FROM users WHERE id = ?1")
            .bind(user_id.to_string())
            .fetch_optional(pool)
            .await?;
    Ok(secret.flatten())
}

pub async fn touch_user_last_login(pool: &SqlitePool, user_id: Uuid) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE users SET last_login_at = ?1 WHERE id = ?2")
        .bind(now)
        .bind(user_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn list_users(pool: &SqlitePool) -> anyhow::Result<Vec<UserRecord>> {
    let now = Utc::now().to_rfc3339();
    let rows = sqlx::query(
        r#"
        SELECT
            u.id, u.username, u.display_name, u.role, u.disabled, u.totp_enabled, u.allowed_tags, u.allowed_site_ids, u.extra_permissions, u.created_at, u.last_login_at,
            (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?1) AS active_sessions
        FROM users u
        ORDER BY u.created_at ASC
        "#,
    )
    .bind(now)
    .fetch_all(pool)
    .await?;

    let mut users = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let username: String = row.try_get("username")?;
        let display_name: String = row.try_get("display_name")?;
        let role_str: String = row.try_get("role")?;
        let disabled_int: i64 = row.try_get("disabled")?;
        let totp_int: i64 = row.try_get("totp_enabled")?;
        let tags_json: String = row.try_get("allowed_tags")?;
        let sites_json: Option<String> = row.try_get("allowed_site_ids").ok().flatten();
        let perms_json: String = row
            .try_get("extra_permissions")
            .unwrap_or_else(|_| "[]".to_string());
        users.push(UserRecord {
            id: Uuid::parse_str(&id_str)?,
            display_name: if display_name.is_empty() {
                username.clone()
            } else {
                display_name
            },
            username,
            role: Role::from_str_lossy(&role_str),
            disabled: disabled_int != 0,
            totp_enabled: totp_int != 0,
            allowed_tags: serde_json::from_str(&tags_json).unwrap_or_default(),
            allowed_site_ids: parse_allowed_site_ids(sites_json),
            extra_permissions: serde_json::from_str(&perms_json).unwrap_or_default(),
            created_at: row.try_get("created_at")?,
            last_login_at: row.try_get("last_login_at")?,
            active_sessions: row.try_get("active_sessions")?,
        });
    }
    Ok(users)
}

#[allow(clippy::too_many_arguments)]
pub async fn update_user(
    pool: &SqlitePool,
    user_id: Uuid,
    display_name: Option<&str>,
    role: Option<Role>,
    disabled: Option<bool>,
    allowed_tags: Option<&[String]>,
    allowed_site_ids: Option<Option<&[Uuid]>>,
    extra_permissions: Option<&[String]>,
    new_password_hash: Option<&str>,
) -> anyhow::Result<bool> {
    let mut tx = pool.begin().await?;

    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE id = ?1")
        .bind(user_id.to_string())
        .fetch_optional(&mut *tx)
        .await?;
    if exists.is_none() {
        return Ok(false);
    }

    if let Some(dn) = display_name {
        sqlx::query("UPDATE users SET display_name = ?1 WHERE id = ?2")
            .bind(dn.trim())
            .bind(user_id.to_string())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(r) = role {
        sqlx::query("UPDATE users SET role = ?1 WHERE id = ?2")
            .bind(r.as_str())
            .bind(user_id.to_string())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(dis) = disabled {
        sqlx::query("UPDATE users SET disabled = ?1 WHERE id = ?2")
            .bind(if dis { 1i64 } else { 0i64 })
            .bind(user_id.to_string())
            .execute(&mut *tx)
            .await?;
        if dis {
            sqlx::query("DELETE FROM sessions WHERE user_id = ?1")
                .bind(user_id.to_string())
                .execute(&mut *tx)
                .await?;
        }
    }
    if let Some(tags) = allowed_tags {
        let tags_json = serde_json::to_string(tags)?;
        sqlx::query("UPDATE users SET allowed_tags = ?1 WHERE id = ?2")
            .bind(tags_json)
            .bind(user_id.to_string())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(sites_opt) = allowed_site_ids {
        let sites_json: Option<String> = sites_opt.map(|ids| {
            let strs: Vec<String> = ids.iter().map(|u| u.to_string()).collect();
            serde_json::to_string(&strs).unwrap_or_else(|_| "[]".to_string())
        });
        sqlx::query("UPDATE users SET allowed_site_ids = ?1 WHERE id = ?2")
            .bind(sites_json)
            .bind(user_id.to_string())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(perms) = extra_permissions {
        let perms_json = serde_json::to_string(perms)?;
        sqlx::query("UPDATE users SET extra_permissions = ?1 WHERE id = ?2")
            .bind(perms_json)
            .bind(user_id.to_string())
            .execute(&mut *tx)
            .await?;
    }
    if let Some(pw_hash) = new_password_hash {
        sqlx::query("UPDATE users SET password_hash = ?1 WHERE id = ?2")
            .bind(pw_hash)
            .bind(user_id.to_string())
            .execute(&mut *tx)
            .await?;
    }

    tx.commit().await?;
    Ok(true)
}

/// If a user has a restricted `allowed_site_ids` list (i.e. non-NULL), append `site_id`
/// so they immediately gain access to a site they just created themselves.
pub async fn grant_site_access_to_user(
    pool: &SqlitePool,
    user_id: Uuid,
    site_id: Uuid,
) -> anyhow::Result<()> {
    let row: Option<(Option<String>,)> =
        sqlx::query_as("SELECT allowed_site_ids FROM users WHERE id = ?1")
            .bind(user_id.to_string())
            .fetch_optional(pool)
            .await?;
    let Some((Some(raw_json),)) = row else {
        return Ok(());
    };
    let mut ids: Vec<String> = serde_json::from_str(&raw_json).unwrap_or_default();
    let sid_str = site_id.to_string();
    if !ids.contains(&sid_str) {
        ids.push(sid_str);
        let updated = serde_json::to_string(&ids)?;
        sqlx::query("UPDATE users SET allowed_site_ids = ?1 WHERE id = ?2")
            .bind(updated)
            .bind(user_id.to_string())
            .execute(pool)
            .await?;
    }
    Ok(())
}

pub async fn revoke_user_sessions(pool: &SqlitePool, user_id: Uuid) -> anyhow::Result<u64> {
    let res = sqlx::query("DELETE FROM sessions WHERE user_id = ?1")
        .bind(user_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected())
}

pub async fn get_node_tags(pool: &SqlitePool, node_id: Uuid) -> anyhow::Result<Option<Vec<String>>> {
    let tags_json: Option<String> = sqlx::query_scalar("SELECT tags FROM nodes WHERE id = ?1")
        .bind(node_id.to_string())
        .fetch_optional(pool)
        .await?;
    Ok(tags_json.map(|j| serde_json::from_str(&j).unwrap_or_default()))
}

pub async fn delete_user(pool: &SqlitePool, user_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM users WHERE id = ?1")
        .bind(user_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn create_session(
    pool: &SqlitePool,
    user_id: Uuid,
    ip_address: Option<&str>,
    ttl_days: i64,
) -> anyhow::Result<String> {
    let raw_token = generate_token("prx_sess");
    let token_hash = hash_token(&raw_token);
    let now = Utc::now();
    let expires_at = (now + Duration::days(ttl_days)).to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO sessions (token_hash, user_id, expires_at, created_at, ip_address)
        VALUES (?1, ?2, ?3, ?4, ?5)
        "#,
    )
    .bind(token_hash)
    .bind(user_id.to_string())
    .bind(expires_at)
    .bind(now.to_rfc3339())
    .bind(ip_address)
    .execute(pool)
    .await?;

    Ok(raw_token)
}

pub async fn delete_session(pool: &SqlitePool, raw_token: &str) -> anyhow::Result<()> {
    let token_hash = hash_token(raw_token);
    sqlx::query("DELETE FROM sessions WHERE token_hash = ?1")
        .bind(token_hash)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn authenticate_session(
    pool: &SqlitePool,
    raw_token: &str,
) -> anyhow::Result<Option<AuthUser>> {
    let token_hash = hash_token(raw_token);
    let row = sqlx::query(
        r#"
        SELECT s.expires_at, u.id, u.username, u.display_name, u.role, u.disabled, u.totp_enabled, u.allowed_tags, u.allowed_site_ids, u.extra_permissions
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?1
        "#,
    )
    .bind(&token_hash)
    .fetch_optional(pool)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };

    let disabled_int: i64 = row.try_get("disabled")?;
    if disabled_int != 0 {
        return Ok(None);
    }

    let expires_at_str: String = row.try_get("expires_at")?;
    if let Ok(exp) = DateTime::parse_from_rfc3339(&expires_at_str) {
        if exp.with_timezone(&Utc) <= Utc::now() {
            let _ = sqlx::query("DELETE FROM sessions WHERE token_hash = ?1")
                .bind(&token_hash)
                .execute(pool)
                .await;
            return Ok(None);
        }
    }

    let id_str: String = row.try_get("id")?;
    let username: String = row.try_get("username")?;
    let display_name: String = row.try_get("display_name")?;
    let role_str: String = row.try_get("role")?;
    let totp_int: i64 = row.try_get("totp_enabled")?;
    let tags_json: String = row.try_get("allowed_tags")?;
    let sites_json: Option<String> = row.try_get("allowed_site_ids").ok().flatten();
    let perms_json: String = row
        .try_get("extra_permissions")
        .unwrap_or_else(|_| "[]".to_string());

    Ok(Some(AuthUser {
        id: Uuid::parse_str(&id_str)?,
        display_name: if display_name.is_empty() {
            username.clone()
        } else {
            display_name
        },
        username,
        role: Role::from_str_lossy(&role_str),
        allowed_tags: serde_json::from_str(&tags_json).unwrap_or_default(),
        allowed_site_ids: parse_allowed_site_ids(sites_json),
        extra_permissions: serde_json::from_str(&perms_json).unwrap_or_default(),
        totp_enabled: totp_int != 0,
        auth_method: "session",
    }))
}

pub async fn create_api_key(
    pool: &SqlitePool,
    user_id: Uuid,
    name: &str,
    role: Role,
) -> anyhow::Result<(ApiKeyRecord, String)> {
    let id = Uuid::new_v4();
    let raw_key = generate_token("prx_pat");
    let key_prefix = raw_key.chars().take(16).collect::<String>();
    let key_hash = hash_token(&raw_key);
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, role, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        "#,
    )
    .bind(id.to_string())
    .bind(user_id.to_string())
    .bind(name)
    .bind(&key_prefix)
    .bind(key_hash)
    .bind(role.as_str())
    .bind(&now)
    .execute(pool)
    .await?;

    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = ?1")
        .bind(user_id.to_string())
        .fetch_one(pool)
        .await?;

    Ok((
        ApiKeyRecord {
            id,
            user_id,
            username,
            name: name.to_string(),
            key_prefix,
            role,
            created_at: now,
            last_used_at: None,
        },
        raw_key,
    ))
}

pub async fn list_api_keys(pool: &SqlitePool) -> anyhow::Result<Vec<ApiKeyRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT k.id, k.user_id, u.username, k.name, k.key_prefix, k.role, k.created_at, k.last_used_at
        FROM api_keys k
        JOIN users u ON u.id = k.user_id
        ORDER BY k.created_at DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut keys = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let user_id_str: String = row.try_get("user_id")?;
        let role_str: String = row.try_get("role")?;
        keys.push(ApiKeyRecord {
            id: Uuid::parse_str(&id_str)?,
            user_id: Uuid::parse_str(&user_id_str)?,
            username: row.try_get("username")?,
            name: row.try_get("name")?,
            key_prefix: row.try_get("key_prefix")?,
            role: Role::from_str_lossy(&role_str),
            created_at: row.try_get("created_at")?,
            last_used_at: row.try_get("last_used_at")?,
        });
    }
    Ok(keys)
}

pub async fn delete_api_key(pool: &SqlitePool, key_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM api_keys WHERE id = ?1")
        .bind(key_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn authenticate_api_key(
    pool: &SqlitePool,
    raw_key: &str,
) -> anyhow::Result<Option<AuthUser>> {
    let key_hash = hash_token(raw_key);
    let row = sqlx::query(
        r#"
        SELECT k.id AS key_id, k.role AS key_role, u.id AS user_id, u.username, u.display_name, u.role AS user_role, u.disabled, u.totp_enabled, u.allowed_tags, u.allowed_site_ids, u.extra_permissions
        FROM api_keys k
        JOIN users u ON u.id = k.user_id
        WHERE k.key_hash = ?1
        "#,
    )
    .bind(&key_hash)
    .fetch_optional(pool)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };

    let disabled_int: i64 = row.try_get("disabled")?;
    if disabled_int != 0 {
        return Ok(None);
    }

    let key_id: String = row.try_get("key_id")?;
    let user_id_str: String = row.try_get("user_id")?;
    let username: String = row.try_get("username")?;
    let display_name: String = row.try_get("display_name")?;
    let key_role = Role::from_str_lossy(&row.try_get::<String, _>("key_role")?);
    let user_role = Role::from_str_lossy(&row.try_get::<String, _>("user_role")?);
    let effective_role = key_role.min(user_role);
    let totp_int: i64 = row.try_get("totp_enabled")?;
    let tags_json: String = row.try_get("allowed_tags")?;
    let sites_json: Option<String> = row.try_get("allowed_site_ids").ok().flatten();
    let perms_json: String = row
        .try_get("extra_permissions")
        .unwrap_or_else(|_| "[]".to_string());

    let now = Utc::now().to_rfc3339();
    let _ = sqlx::query("UPDATE api_keys SET last_used_at = ?1 WHERE id = ?2")
        .bind(now)
        .bind(key_id)
        .execute(pool)
        .await;

    Ok(Some(AuthUser {
        id: Uuid::parse_str(&user_id_str)?,
        display_name: if display_name.is_empty() {
            username.clone()
        } else {
            display_name
        },
        username,
        role: effective_role,
        allowed_tags: serde_json::from_str(&tags_json).unwrap_or_default(),
        allowed_site_ids: parse_allowed_site_ids(sites_json),
        extra_permissions: serde_json::from_str(&perms_json).unwrap_or_default(),
        totp_enabled: totp_int != 0,
        auth_method: "api_key",
    }))
}

pub async fn write_audit_log(
    pool: &SqlitePool,
    actor_user_id: Option<Uuid>,
    actor_username: &str,
    action: &str,
    target: &str,
    ip_address: Option<&str>,
    details: &str,
) {
    let now = Utc::now().to_rfc3339();
    let _ = sqlx::query(
        r#"
        INSERT INTO audit_logs (timestamp, actor_user_id, actor_username, action, target, ip_address, details)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        "#,
    )
    .bind(now)
    .bind(actor_user_id.map(|id| id.to_string()))
    .bind(actor_username)
    .bind(action)
    .bind(target)
    .bind(ip_address)
    .bind(details)
    .execute(pool)
    .await;
}

pub async fn list_audit_logs(pool: &SqlitePool) -> anyhow::Result<Vec<AuditLogRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT id, timestamp, actor_user_id, actor_username, action, target, ip_address, details
        FROM audit_logs
        ORDER BY id DESC
        LIMIT 200
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut logs = Vec::with_capacity(rows.len());
    for row in rows {
        logs.push(AuditLogRecord {
            id: row.try_get("id")?,
            timestamp: row.try_get("timestamp")?,
            actor_user_id: row.try_get("actor_user_id")?,
            actor_username: row.try_get("actor_username")?,
            action: row.try_get("action")?,
            target: row.try_get("target")?,
            ip_address: row.try_get("ip_address")?,
            details: row.try_get("details")?,
        });
    }
    Ok(logs)
}

// ---------------------------------------------------------------------------
// Enrollment Tokens & Nodes
// ---------------------------------------------------------------------------

pub async fn ensure_enrollment_token(
    pool: &SqlitePool,
    explicit_token: Option<String>,
) -> anyhow::Result<Option<String>> {
    let expires_at = (Utc::now() + Duration::days(30)).to_rfc3339();

    if let Some(token) = explicit_token {
        sqlx::query(
            r#"
            INSERT INTO enrollment_tokens (token, expires_at, max_uses, used_count, default_tags)
            VALUES (?1, ?2, 100, 0, '["bootstrap"]')
            ON CONFLICT(token) DO UPDATE SET expires_at = excluded.expires_at
            "#,
        )
        .bind(&token)
        .bind(&expires_at)
        .execute(pool)
        .await?;
        return Ok(Some(token));
    }

    let now = Utc::now().to_rfc3339();
    let existing: Option<String> = sqlx::query_scalar(
        r#"
        SELECT token FROM enrollment_tokens
        WHERE expires_at > ?1 AND used_count < max_uses
        LIMIT 1
        "#,
    )
    .bind(&now)
    .fetch_optional(pool)
    .await?;

    if existing.is_some() {
        return Ok(existing);
    }

    let generated = generate_token("prx_enroll");
    sqlx::query(
        r#"
        INSERT INTO enrollment_tokens (token, expires_at, max_uses, used_count, default_tags)
        VALUES (?1, ?2, 100, 0, '["default"]')
        "#,
    )
    .bind(&generated)
    .bind(&expires_at)
    .execute(pool)
    .await?;

    Ok(Some(generated))
}

pub async fn create_enrollment_token(
    pool: &SqlitePool,
    max_uses: i64,
    ttl_hours: i64,
    default_tags: Vec<String>,
    site_id: Option<Uuid>,
) -> anyhow::Result<EnrollmentTokenRecord> {
    let token = generate_token("prx_enroll");
    let expires_at = (Utc::now() + Duration::hours(ttl_hours.clamp(1, 24 * 365))).to_rfc3339();
    let tags_json = serde_json::to_string(&default_tags)?;

    sqlx::query(
        r#"
        INSERT INTO enrollment_tokens (token, expires_at, max_uses, used_count, default_tags, site_id)
        VALUES (?1, ?2, ?3, 0, ?4, ?5)
        "#,
    )
    .bind(&token)
    .bind(&expires_at)
    .bind(max_uses.clamp(1, 10000))
    .bind(tags_json)
    .bind(site_id.map(|s| s.to_string()))
    .execute(pool)
    .await?;

    Ok(EnrollmentTokenRecord {
        token,
        expires_at,
        max_uses,
        used_count: 0,
        default_tags,
        site_id,
    })
}

pub async fn list_enrollment_tokens(
    pool: &SqlitePool,
) -> anyhow::Result<Vec<EnrollmentTokenRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT token, expires_at, max_uses, used_count, default_tags, site_id
        FROM enrollment_tokens
        ORDER BY expires_at DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut tokens = Vec::with_capacity(rows.len());
    for row in rows {
        let tags_json: String = row.try_get("default_tags")?;
        let site_id_str: Option<String> = row.try_get("site_id").ok().flatten();
        tokens.push(EnrollmentTokenRecord {
            token: row.try_get("token")?,
            expires_at: row.try_get("expires_at")?,
            max_uses: row.try_get("max_uses")?,
            used_count: row.try_get("used_count")?,
            default_tags: serde_json::from_str(&tags_json).unwrap_or_default(),
            site_id: site_id_str.and_then(|s| Uuid::parse_str(&s).ok()),
        });
    }
    Ok(tokens)
}

pub async fn delete_enrollment_token(pool: &SqlitePool, token: &str) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM enrollment_tokens WHERE token = ?1")
        .bind(token)
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

#[derive(Debug)]
pub enum EnrollError {
    InvalidToken,
    TokenExpired,
    TokenExhausted,
    Database(sqlx::Error),
}

impl From<sqlx::Error> for EnrollError {
    fn from(err: sqlx::Error) -> Self {
        Self::Database(err)
    }
}

pub async fn enroll_node(
    pool: &SqlitePool,
    req: &EnrollRequest,
    ip_address: Option<String>,
) -> Result<EnrollResponse, EnrollError> {
    let mut tx = pool.begin().await?;

    let row = sqlx::query(
        r#"
        SELECT expires_at, max_uses, used_count, default_tags, site_id
        FROM enrollment_tokens
        WHERE token = ?1
        "#,
    )
    .bind(&req.enrollment_token)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(row) = row else {
        return Err(EnrollError::InvalidToken);
    };

    let expires_at_str: String = row.try_get("expires_at")?;
    let max_uses: i64 = row.try_get("max_uses")?;
    let used_count: i64 = row.try_get("used_count")?;
    let default_tags: String = row.try_get("default_tags")?;
    let token_site_id: Option<String> = row.try_get("site_id").ok().flatten();

    if let Ok(expires_at) = DateTime::parse_from_rfc3339(&expires_at_str) {
        if expires_at.with_timezone(&Utc) <= Utc::now() {
            return Err(EnrollError::TokenExpired);
        }
    }

    if used_count >= max_uses {
        return Err(EnrollError::TokenExhausted);
    }

    sqlx::query("UPDATE enrollment_tokens SET used_count = used_count + 1 WHERE token = ?1")
        .bind(&req.enrollment_token)
        .execute(&mut *tx)
        .await?;

    let node_token = generate_token("prx_node");
    let token_hash = hash_token(&node_token);
    let now = Utc::now().to_rfc3339();

    // Reuse existing node with the same hostname so manual re-enrollment never creates duplicates
    // and preserves groups, tags, notes, and tunnel presets.
    let existing_id: Option<String> = sqlx::query_scalar(
        "SELECT id FROM nodes WHERE LOWER(hostname) = LOWER(?1) ORDER BY last_seen DESC LIMIT 1",
    )
    .bind(&req.hostname)
    .fetch_optional(&mut *tx)
    .await?;

    let node_id = if let Some(id_str) = existing_id {
        let parsed = Uuid::parse_str(&id_str).unwrap_or_else(|_| Uuid::new_v4());
        sqlx::query(
            r#"
            UPDATE nodes
            SET hostname = ?1, os_info = ?2, arch = ?3, ip_address = ?4,
                status = 'offline', last_seen = ?5, token_hash = ?6, revoked = 0,
                site_id = COALESCE(?7, site_id), group_id = COALESCE(?7, group_id)
            WHERE id = ?8
            "#,
        )
        .bind(&req.hostname)
        .bind(&req.os_info)
        .bind(&req.arch)
        .bind(ip_address)
        .bind(now)
        .bind(token_hash)
        .bind(token_site_id.as_deref())
        .bind(parsed.to_string())
        .execute(&mut *tx)
        .await?;
        parsed
    } else {
        let new_id = Uuid::new_v4();
        sqlx::query(
            r#"
            INSERT INTO nodes (id, hostname, os_info, arch, ip_address, tags, status, last_seen, token_hash, site_id, group_id)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'offline', ?7, ?8, ?9, ?9)
            "#,
        )
        .bind(new_id.to_string())
        .bind(&req.hostname)
        .bind(&req.os_info)
        .bind(&req.arch)
        .bind(ip_address)
        .bind(default_tags)
        .bind(now)
        .bind(token_hash)
        .bind(token_site_id.as_deref())
        .execute(&mut *tx)
        .await?;
        new_id
    };

    tx.commit().await?;

    Ok(EnrollResponse {
        node_id,
        node_token,
    })
}

pub async fn mark_all_nodes_offline(pool: &SqlitePool) -> anyhow::Result<()> {
    sqlx::query("UPDATE nodes SET status = 'offline' WHERE status != 'offline'")
        .execute(pool)
        .await?;
    Ok(())
}

pub struct AuthenticatedNode {
    pub id: Uuid,
    pub hostname: String,
}

pub async fn authenticate_node(
    pool: &SqlitePool,
    raw_token: &str,
) -> anyhow::Result<Option<AuthenticatedNode>> {
    let token_hash = hash_token(raw_token);
    let row = sqlx::query("SELECT id, hostname FROM nodes WHERE token_hash = ?1 AND revoked = 0")
        .bind(token_hash)
        .fetch_optional(pool)
        .await?;

    let Some(row) = row else {
        return Ok(None);
    };

    let id_str: String = row.try_get("id")?;
    let hostname: String = row.try_get("hostname")?;
    let id = Uuid::parse_str(&id_str)?;

    Ok(Some(AuthenticatedNode { id, hostname }))
}

pub async fn revoke_node_token(pool: &SqlitePool, node_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("UPDATE nodes SET revoked = 1, status = 'offline' WHERE id = ?1")
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn set_node_status(
    pool: &SqlitePool,
    node_id: Uuid,
    status: &str,
    ip_address: Option<&str>,
) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    let prev_status: Option<String> =
        sqlx::query_scalar("SELECT status FROM nodes WHERE id = ?1")
            .bind(node_id.to_string())
            .fetch_optional(pool)
            .await
            .ok()
            .flatten();

    if let Some(ip) = ip_address {
        sqlx::query(
            "UPDATE nodes SET status = ?1, last_seen = ?2, ip_address = ?3 WHERE id = ?4",
        )
        .bind(status)
        .bind(&now)
        .bind(ip)
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    } else {
        sqlx::query("UPDATE nodes SET status = ?1, last_seen = ?2 WHERE id = ?3")
            .bind(status)
            .bind(&now)
            .bind(node_id.to_string())
            .execute(pool)
            .await?;
    }

    if prev_status.as_deref() != Some(status) {
        let _ = sqlx::query(
            "INSERT INTO node_status_events (node_id, status, timestamp) VALUES (?1, ?2, ?3)",
        )
        .bind(node_id.to_string())
        .bind(status)
        .bind(&now)
        .execute(pool)
        .await;
    }

    Ok(())
}

/// Computes 24 hourly uptime buckets (`"up" | "down" | "partial" | "unknown"`) for every
/// node over the last 24 hours from `node_status_events` + current `nodes.status`.
pub async fn get_nodes_uptime_24h(
    pool: &SqlitePool,
) -> anyhow::Result<std::collections::HashMap<Uuid, Vec<String>>> {
    let now = Utc::now();
    let window_start = now - Duration::hours(24);
    let cutoff = window_start.to_rfc3339();

    let node_rows = sqlx::query("SELECT id, status, last_seen FROM nodes")
        .fetch_all(pool)
        .await?;

    let event_rows = sqlx::query(
        "SELECT node_id, status, timestamp FROM node_status_events WHERE timestamp >= ?1 ORDER BY timestamp ASC",
    )
    .bind(&cutoff)
    .fetch_all(pool)
    .await?;

    let mut events_by_node: std::collections::HashMap<String, Vec<(DateTime<Utc>, String)>> =
        std::collections::HashMap::new();
    for row in event_rows {
        let nid: String = row.try_get("node_id")?;
        let st: String = row.try_get("status")?;
        let ts_str: String = row.try_get("timestamp")?;
        if let Ok(dt) = DateTime::parse_from_rfc3339(&ts_str) {
            events_by_node
                .entry(nid)
                .or_default()
                .push((dt.with_timezone(&Utc), st));
        }
    }

    let mut result = std::collections::HashMap::new();
    for row in node_rows {
        let nid_str: String = row.try_get("id")?;
        let Ok(nid) = Uuid::parse_str(&nid_str) else {
            continue;
        };
        let cur_status: String = row.try_get("status")?;
        let evs = events_by_node.get(&nid_str);

        // Determine state just before window_start
        let prior: Option<String> = sqlx::query_scalar(
            "SELECT status FROM node_status_events WHERE node_id = ?1 AND timestamp < ?2 ORDER BY timestamp DESC LIMIT 1",
        )
        .bind(&nid_str)
        .bind(&cutoff)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten();

        let mut buckets = Vec::with_capacity(24);
        let mut running_state = prior.or_else(|| {
            if evs.map(|v| v.is_empty()).unwrap_or(true) {
                Some(cur_status.clone())
            } else {
                None
            }
        });

        for h in 0..24 {
            let b_start = window_start + Duration::hours(h);
            let b_end = b_start + Duration::hours(1);
            let mut saw_up = false;
            let mut saw_down = false;

            if let Some(ref st) = running_state {
                if st == "online" {
                    saw_up = true;
                } else {
                    saw_down = true;
                }
            }

            if let Some(list) = evs {
                for (ts, st) in list {
                    if *ts >= b_start && *ts < b_end {
                        if st == "online" {
                            saw_up = true;
                        } else {
                            saw_down = true;
                        }
                        running_state = Some(st.clone());
                    }
                }
            }

            let label = match (saw_up, saw_down) {
                (true, false) => "up",
                (false, true) => "down",
                (true, true) => "partial",
                (false, false) => "unknown",
            };
            buckets.push(label.to_string());
        }

        // Always reflect live status in the current (last) bucket
        if let Some(last) = buckets.last_mut() {
            if cur_status == "online" && *last == "down" {
                *last = "partial".to_string();
            } else if cur_status == "online" && *last == "unknown" {
                *last = "up".to_string();
            } else if cur_status != "online" && *last == "up" {
                *last = "partial".to_string();
            }
        }

        result.insert(nid, buckets);
    }

    Ok(result)
}

pub async fn update_node_metadata(
    pool: &SqlitePool,
    node_id: Uuid,
    hostname: &str,
    os_info: &str,
    arch: &str,
    agent_version: &str,
) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE nodes SET hostname = ?1, os_info = ?2, arch = ?3, agent_version = ?4, last_seen = ?5 WHERE id = ?6",
    )
    .bind(hostname)
    .bind(os_info)
    .bind(arch)
    .bind(agent_version)
    .bind(now)
    .bind(node_id.to_string())
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn update_node_fields(
    pool: &SqlitePool,
    node_id: Uuid,
    tags: Option<&[String]>,
    group_id: Option<Option<Uuid>>,
    notes: Option<&str>,
    tunnel_presets: Option<&[TunnelPreset]>,
    mac_address: Option<Option<&str>>,
) -> anyhow::Result<bool> {
    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM nodes WHERE id = ?1")
        .bind(node_id.to_string())
        .fetch_optional(pool)
        .await?;
    if exists.is_none() {
        return Ok(false);
    }

    if let Some(t) = tags {
        let tags_json = serde_json::to_string(t)?;
        sqlx::query("UPDATE nodes SET tags = ?1 WHERE id = ?2")
            .bind(tags_json)
            .bind(node_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(gid) = group_id {
        sqlx::query("UPDATE nodes SET group_id = ?1, site_id = ?1 WHERE id = ?2")
            .bind(gid.map(|u| u.to_string()))
            .bind(node_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(n) = notes {
        sqlx::query("UPDATE nodes SET notes = ?1 WHERE id = ?2")
            .bind(n)
            .bind(node_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(presets) = tunnel_presets {
        let presets_json = serde_json::to_string(presets)?;
        sqlx::query("UPDATE nodes SET tunnel_presets = ?1 WHERE id = ?2")
            .bind(presets_json)
            .bind(node_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(mac) = mac_address {
        sqlx::query("UPDATE nodes SET mac_address = ?1 WHERE id = ?2")
            .bind(mac)
            .bind(node_id.to_string())
            .execute(pool)
            .await?;
    }

    Ok(true)
}

pub async fn update_node_policy(
    pool: &SqlitePool,
    node_id: Uuid,
    policy: &AgentPolicyReport,
) -> anyhow::Result<()> {
    let json = serde_json::to_string(policy)?;
    sqlx::query("UPDATE nodes SET agent_policy_json = ?1 WHERE id = ?2")
        .bind(json)
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn delete_node(pool: &SqlitePool, node_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM nodes WHERE id = ?1")
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn touch_node_last_seen(pool: &SqlitePool, node_id: Uuid) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE nodes SET last_seen = ?1 WHERE id = ?2")
        .bind(now)
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn set_node_maintenance(
    pool: &SqlitePool,
    node_id: Uuid,
    maintenance_until: Option<&str>,
) -> anyhow::Result<bool> {
    let res = sqlx::query("UPDATE nodes SET maintenance_until = ?1 WHERE id = ?2")
        .bind(maintenance_until)
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn update_node_host_details(
    pool: &SqlitePool,
    node_id: Uuid,
    details: &HostDetails,
) -> anyhow::Result<()> {
    let json = serde_json::to_string(details)?;
    sqlx::query("UPDATE nodes SET host_details = ?1 WHERE id = ?2")
        .bind(json)
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn list_nodes(pool: &SqlitePool) -> anyhow::Result<Vec<NodeSummary>> {
    let rows = sqlx::query(
        r#"
        SELECT id, hostname, os_info, arch, ip_address, tags, status, last_seen, maintenance_until,
               agent_version, group_id, site_id, notes, tunnel_presets, mac_address, host_details,
               agent_policy_json
        FROM nodes
        ORDER BY hostname ASC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut nodes = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let tags_json: String = row.try_get("tags")?;
        let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
        let group_id_str: Option<String> = row.try_get("group_id").ok().flatten();
        let site_id_str: Option<String> = row.try_get("site_id").ok().flatten();
        let site_id = site_id_str
            .or_else(|| group_id_str.clone())
            .and_then(|s| Uuid::parse_str(&s).ok());
        let group_id = site_id;
        let presets_json: String = row
            .try_get::<String, _>("tunnel_presets")
            .unwrap_or_else(|_| "[]".to_string());
        let tunnel_presets: Vec<TunnelPreset> =
            serde_json::from_str(&presets_json).unwrap_or_default();
        let details_json: Option<String> = row.try_get("host_details").ok().flatten();
        let host_details: Option<HostDetails> = details_json
            .as_deref()
            .and_then(|j| serde_json::from_str(j).ok());
        let policy_json: Option<String> = row.try_get("agent_policy_json").ok().flatten();
        let agent_policy: Option<AgentPolicyReport> = policy_json
            .as_deref()
            .and_then(|j| serde_json::from_str(j).ok());

        nodes.push(NodeSummary {
            id: Uuid::parse_str(&id_str)?,
            hostname: row.try_get("hostname")?,
            os_info: row.try_get("os_info")?,
            arch: row.try_get("arch")?,
            ip_address: row.try_get("ip_address")?,
            tags,
            status: row.try_get("status")?,
            last_seen: row.try_get("last_seen")?,
            maintenance_until: row.try_get("maintenance_until")?,
            agent_version: row.try_get("agent_version").ok().flatten(),
            available_agent_version: None,
            group_id,
            site_id,
            notes: row.try_get::<String, _>("notes").unwrap_or_default(),
            tunnel_presets,
            mac_address: row.try_get("mac_address").ok().flatten(),
            host_details,
            agent_policy,
            check_status: None,
            telemetry: None,
        });
    }

    Ok(nodes)
}

/// Returns per-node worst check status (`"fail"` > `"warn"` > `"pass"`) across all enabled checks.
pub async fn get_node_worst_check_statuses(
    pool: &SqlitePool,
) -> anyhow::Result<std::collections::HashMap<Uuid, String>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        r#"
        SELECT r.node_id, r.status
        FROM check_results r
        INNER JOIN node_checks c ON c.id = r.check_id
        WHERE c.enabled = 1
        "#,
    )
    .fetch_all(pool)
    .await?;

    let rank = |s: &str| match s {
        "fail" => 3,
        "warn" => 2,
        "pass" => 1,
        _ => 0,
    };

    let mut map: std::collections::HashMap<Uuid, String> = std::collections::HashMap::new();
    for (nid_str, status) in rows {
        if let Ok(nid) = Uuid::parse_str(&nid_str) {
            let st_lower = status.to_ascii_lowercase();
            let new_r = rank(&st_lower);
            if new_r == 0 {
                continue;
            }
            let replace = map
                .get(&nid)
                .map(|cur| new_r > rank(cur))
                .unwrap_or(true);
            if replace {
                map.insert(nid, st_lower);
            }
        }
    }
    Ok(map)
}

// ---------------------------------------------------------------------------
// Terminal Sessions & Scripts
// ---------------------------------------------------------------------------

pub async fn insert_terminal_session(
    pool: &SqlitePool,
    session_id: Uuid,
    node_id: Uuid,
    user_id: &str,
    recording_path: &str,
) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO terminal_sessions (id, node_id, user_id, started_at, recording_path)
        VALUES (?1, ?2, ?3, ?4, ?5)
        "#,
    )
    .bind(session_id.to_string())
    .bind(node_id.to_string())
    .bind(user_id)
    .bind(now)
    .bind(recording_path)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn finish_terminal_session(pool: &SqlitePool, session_id: Uuid) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE terminal_sessions SET ended_at = ?1 WHERE id = ?2")
        .bind(now)
        .bind(session_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn list_terminal_sessions(
    pool: &SqlitePool,
    site_id: Option<Uuid>,
) -> anyhow::Result<Vec<TerminalSessionSummary>> {
    let rows = if let Some(sid) = site_id {
        sqlx::query(
            r#"
            SELECT ts.id, ts.node_id, n.hostname, ts.user_id, ts.started_at, ts.ended_at, ts.recording_path, ts.pinned
            FROM terminal_sessions ts
            JOIN nodes n ON n.id = ts.node_id
            WHERE COALESCE(n.site_id, n.group_id) = ?1
            ORDER BY ts.pinned DESC, ts.started_at DESC
            LIMIT 200
            "#,
        )
        .bind(sid.to_string())
        .fetch_all(pool)
        .await?
    } else {
        sqlx::query(
            r#"
            SELECT ts.id, ts.node_id, n.hostname, ts.user_id, ts.started_at, ts.ended_at, ts.recording_path, ts.pinned
            FROM terminal_sessions ts
            LEFT JOIN nodes n ON n.id = ts.node_id
            ORDER BY ts.pinned DESC, ts.started_at DESC
            LIMIT 200
            "#,
        )
        .fetch_all(pool)
        .await?
    };

    let mut sessions = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let node_id_str: String = row.try_get("node_id")?;
        let pinned_int: i64 = row.try_get("pinned")?;
        sessions.push(TerminalSessionSummary {
            id: Uuid::parse_str(&id_str)?,
            node_id: Uuid::parse_str(&node_id_str)?,
            hostname: row.try_get("hostname")?,
            user_id: row.try_get("user_id")?,
            started_at: row.try_get("started_at")?,
            ended_at: row.try_get("ended_at")?,
            recording_path: row.try_get("recording_path")?,
            pinned: pinned_int != 0,
        });
    }
    Ok(sessions)
}

pub async fn set_recording_pinned(
    pool: &SqlitePool,
    session_id: Uuid,
    pinned: bool,
) -> anyhow::Result<bool> {
    let res = sqlx::query("UPDATE terminal_sessions SET pinned = ?1 WHERE id = ?2")
        .bind(if pinned { 1i64 } else { 0i64 })
        .bind(session_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn delete_terminal_session(
    pool: &SqlitePool,
    session_id: Uuid,
) -> anyhow::Result<Option<String>> {
    let path = get_terminal_session_path(pool, session_id).await?;
    if path.is_none() {
        return Ok(None);
    }
    sqlx::query("DELETE FROM terminal_sessions WHERE id = ?1")
        .bind(session_id.to_string())
        .execute(pool)
        .await?;
    Ok(path)
}

/// Deletes expired unpinned terminal recordings (files on disk + DB rows) and
/// old script_runs older than `retention_days`. Returns `(deleted_recordings, deleted_runs)`.
pub async fn purge_expired_data(
    pool: &SqlitePool,
    retention_days: i64,
) -> anyhow::Result<(u64, u64)> {
    let cutoff = (Utc::now() - Duration::days(retention_days)).to_rfc3339();

    let rows = sqlx::query(
        r#"
        SELECT id, recording_path
        FROM terminal_sessions
        WHERE pinned = 0 AND ended_at IS NOT NULL AND started_at < ?1
        "#,
    )
    .bind(&cutoff)
    .fetch_all(pool)
    .await?;

    let mut deleted_recordings = 0u64;
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let path: String = row.try_get("recording_path")?;
        let _ = tokio::fs::remove_file(&path).await;
        sqlx::query("DELETE FROM terminal_sessions WHERE id = ?1")
            .bind(id_str)
            .execute(pool)
            .await?;
        deleted_recordings += 1;
    }

    let runs_res = sqlx::query("DELETE FROM script_runs WHERE started_at < ?1")
        .bind(&cutoff)
        .execute(pool)
        .await?;

    Ok((deleted_recordings, runs_res.rows_affected()))
}

pub async fn get_terminal_session_path(
    pool: &SqlitePool,
    session_id: Uuid,
) -> anyhow::Result<Option<String>> {
    let path: Option<String> =
        sqlx::query_scalar("SELECT recording_path FROM terminal_sessions WHERE id = ?1")
            .bind(session_id.to_string())
            .fetch_optional(pool)
            .await?;
    Ok(path)
}

#[allow(clippy::too_many_arguments)]
pub async fn create_script(
    pool: &SqlitePool,
    name: &str,
    description: &str,
    content: &str,
    category: &str,
    shell: &str,
    default_args: &[String],
    env_vars: &[ScriptEnvVar],
    timeout_secs: u64,
    is_builtin: bool,
    signature: Option<&str>,
) -> anyhow::Result<ScriptRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let cat = if category.trim().is_empty() {
        "general"
    } else {
        category.trim()
    };
    let sh = if shell.trim().is_empty() {
        "bash"
    } else {
        shell.trim()
    };
    let args_json = serde_json::to_string(default_args)?;
    let env_json = serde_json::to_string(env_vars)?;
    let timeout = timeout_secs.clamp(5, 3600);
    let sig_clean = signature
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    sqlx::query(
        r#"
        INSERT INTO scripts (id, name, description, content, category, shell, default_args, env_vars, timeout_secs, is_builtin, signature, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
        "#,
    )
    .bind(id.to_string())
    .bind(name)
    .bind(description)
    .bind(content)
    .bind(cat)
    .bind(sh)
    .bind(args_json)
    .bind(env_json)
    .bind(timeout as i64)
    .bind(if is_builtin { 1i64 } else { 0i64 })
    .bind(&sig_clean)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(ScriptRecord {
        id,
        name: name.to_string(),
        description: description.to_string(),
        content: content.to_string(),
        category: cat.to_string(),
        shell: sh.to_string(),
        default_args: default_args.to_vec(),
        env_vars: env_vars.to_vec(),
        timeout_secs: timeout,
        is_builtin,
        signature: sig_clean,
        created_at: now,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn update_script(
    pool: &SqlitePool,
    script_id: Uuid,
    name: &str,
    description: &str,
    content: &str,
    category: &str,
    shell: &str,
    default_args: &[String],
    env_vars: &[ScriptEnvVar],
    timeout_secs: u64,
    signature: Option<&str>,
) -> anyhow::Result<bool> {
    let args_json = serde_json::to_string(default_args)?;
    let env_json = serde_json::to_string(env_vars)?;
    let timeout = timeout_secs.clamp(5, 3600);
    let sig_clean = signature
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let res = sqlx::query(
        r#"
        UPDATE scripts
        SET name = ?1, description = ?2, content = ?3, category = ?4, shell = ?5,
            default_args = ?6, env_vars = ?7, timeout_secs = ?8, signature = ?9
        WHERE id = ?10
        "#,
    )
    .bind(name)
    .bind(description)
    .bind(content)
    .bind(category)
    .bind(shell)
    .bind(args_json)
    .bind(env_json)
    .bind(timeout as i64)
    .bind(&sig_clean)
    .bind(script_id.to_string())
    .execute(pool)
    .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn delete_script(pool: &SqlitePool, script_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM scripts WHERE id = ?1")
        .bind(script_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn list_scripts(pool: &SqlitePool) -> anyhow::Result<Vec<ScriptRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT id, name, description, content, category, shell, default_args, env_vars, timeout_secs, is_builtin, signature, created_at
        FROM scripts
        ORDER BY is_builtin ASC, category ASC, created_at DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut scripts = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let args_json: String = row.try_get("default_args").unwrap_or_else(|_| "[]".to_string());
        let env_json: String = row.try_get("env_vars").unwrap_or_else(|_| "[]".to_string());
        let timeout: i64 = row.try_get("timeout_secs").unwrap_or(60);
        let builtin: i64 = row.try_get("is_builtin").unwrap_or(0);
        scripts.push(ScriptRecord {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            description: row.try_get("description")?,
            content: row.try_get("content")?,
            category: row.try_get("category").unwrap_or_else(|_| "general".to_string()),
            shell: row.try_get("shell").unwrap_or_else(|_| "bash".to_string()),
            default_args: serde_json::from_str(&args_json).unwrap_or_default(),
            env_vars: serde_json::from_str(&env_json).unwrap_or_default(),
            timeout_secs: timeout.max(5) as u64,
            is_builtin: builtin != 0,
            signature: row.try_get("signature").ok().flatten(),
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(scripts)
}

pub async fn get_script(pool: &SqlitePool, script_id: Uuid) -> anyhow::Result<Option<ScriptRecord>> {
    let all = list_scripts(pool).await?;
    Ok(all.into_iter().find(|s| s.id == script_id))
}

pub async fn insert_script_run(
    pool: &SqlitePool,
    run_id: Uuid,
    script_id: Option<Uuid>,
    node_id: Uuid,
    command: &str,
) -> anyhow::Result<String> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO script_runs (id, script_id, node_id, command, started_at, status)
        VALUES (?1, ?2, ?3, ?4, ?5, 'running')
        "#,
    )
    .bind(run_id.to_string())
    .bind(script_id.map(|id| id.to_string()))
    .bind(node_id.to_string())
    .bind(command)
    .bind(&now)
    .execute(pool)
    .await?;
    Ok(now)
}

pub async fn finish_script_run(
    pool: &SqlitePool,
    run_id: Uuid,
    exit_code: i32,
    stdout: &str,
    stderr: &str,
    duration_ms: Option<u64>,
) -> anyhow::Result<String> {
    let now = Utc::now().to_rfc3339();
    let status = if exit_code == 0 {
        "completed"
    } else if exit_code == 124 {
        "timeout"
    } else {
        "failed"
    };
    sqlx::query(
        r#"
        UPDATE script_runs
        SET exit_code = ?1, stdout = ?2, stderr = ?3, ended_at = ?4, duration_ms = ?5, status = ?6
        WHERE id = ?7
        "#,
    )
    .bind(exit_code)
    .bind(stdout)
    .bind(stderr)
    .bind(&now)
    .bind(duration_ms.map(|d| d as i64))
    .bind(status)
    .bind(run_id.to_string())
    .execute(pool)
    .await?;
    Ok(now)
}

pub async fn list_script_runs(pool: &SqlitePool) -> anyhow::Result<Vec<ScriptRunRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT id, script_id, node_id, command, exit_code, stdout, stderr, started_at, ended_at, duration_ms, status
        FROM script_runs
        ORDER BY started_at DESC
        LIMIT 250
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut runs = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let script_id_str: Option<String> = row.try_get("script_id")?;
        let node_id_str: String = row.try_get("node_id")?;
        let exit_code: Option<i32> = row.try_get("exit_code")?;
        let status: String = row.try_get("status").unwrap_or_else(|_| {
            match exit_code {
                Some(0) => "completed".to_string(),
                Some(124) => "timeout".to_string(),
                Some(_) => "failed".to_string(),
                None => "running".to_string(),
            }
        });
        runs.push(ScriptRunRecord {
            id: Uuid::parse_str(&id_str)?,
            script_id: script_id_str.and_then(|s| Uuid::parse_str(&s).ok()),
            node_id: Uuid::parse_str(&node_id_str)?,
            command: row.try_get("command")?,
            exit_code,
            stdout: row.try_get("stdout")?,
            stderr: row.try_get("stderr")?,
            started_at: row.try_get("started_at")?,
            ended_at: row.try_get("ended_at")?,
            duration_ms: row.try_get("duration_ms").ok().flatten(),
            status,
        });
    }
    Ok(runs)
}

// ---------------------------------------------------------------------------
// Alert Rules & SSH Key Store
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub async fn create_alert_rule(
    pool: &SqlitePool,
    name: &str,
    metric: &str,
    threshold: f64,
    webhook_url: &str,
    webhook_type: &str,
    site_id: Option<Uuid>,
    remediation_script_id: Option<Uuid>,
    remediation_command: Option<&str>,
) -> anyhow::Result<AlertRuleRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let rem_cmd = remediation_command
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    sqlx::query(
        r#"
        INSERT INTO alert_rules (id, name, metric, threshold, webhook_url, webhook_type, enabled, site_id, remediation_script_id, remediation_command, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, ?10)
        "#,
    )
    .bind(id.to_string())
    .bind(name)
    .bind(metric)
    .bind(threshold)
    .bind(webhook_url)
    .bind(webhook_type)
    .bind(site_id.map(|u| u.to_string()))
    .bind(remediation_script_id.map(|u| u.to_string()))
    .bind(rem_cmd.as_deref())
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(AlertRuleRecord {
        id,
        name: name.to_string(),
        metric: metric.to_string(),
        threshold,
        webhook_url: webhook_url.to_string(),
        webhook_type: webhook_type.to_string(),
        enabled: true,
        site_id,
        remediation_script_id,
        remediation_command: rem_cmd,
        created_at: now,
    })
}

pub async fn list_alert_rules(pool: &SqlitePool) -> anyhow::Result<Vec<AlertRuleRecord>> {
    let rows = sqlx::query(
        "SELECT id, name, metric, threshold, webhook_url, webhook_type, enabled, site_id, remediation_script_id, remediation_command, created_at FROM alert_rules ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await?;

    let mut rules = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let enabled_int: i64 = row.try_get("enabled")?;
        let site_id_str: Option<String> = row.try_get("site_id").ok().flatten();
        let rem_sid: Option<String> = row.try_get("remediation_script_id").ok().flatten();
        rules.push(AlertRuleRecord {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            metric: row.try_get("metric")?,
            threshold: row.try_get("threshold")?,
            webhook_url: row.try_get("webhook_url")?,
            webhook_type: row.try_get("webhook_type")?,
            enabled: enabled_int != 0,
            site_id: site_id_str.and_then(|s| Uuid::parse_str(&s).ok()),
            remediation_script_id: rem_sid.and_then(|s| Uuid::parse_str(&s).ok()),
            remediation_command: row.try_get("remediation_command").ok().flatten(),
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(rules)
}

pub async fn get_alert_rule(
    pool: &SqlitePool,
    rule_id: Uuid,
) -> anyhow::Result<Option<AlertRuleRecord>> {
    let rules = list_alert_rules(pool).await?;
    Ok(rules.into_iter().find(|r| r.id == rule_id))
}

pub async fn delete_alert_rule(pool: &SqlitePool, rule_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM alert_rules WHERE id = ?1")
        .bind(rule_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn create_ssh_key(
    pool: &SqlitePool,
    name: &str,
    public_key: &str,
) -> anyhow::Result<SshKeyRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let cleaned = public_key.trim();
    let fingerprint = format!("SHA256:{}", &hash_token(cleaned)[..24]);

    sqlx::query(
        r#"
        INSERT INTO ssh_keys (id, name, public_key, fingerprint, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5)
        "#,
    )
    .bind(id.to_string())
    .bind(name.trim())
    .bind(cleaned)
    .bind(&fingerprint)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(SshKeyRecord {
        id,
        name: name.trim().to_string(),
        public_key: cleaned.to_string(),
        fingerprint,
        created_at: now,
    })
}

pub async fn list_ssh_keys(pool: &SqlitePool) -> anyhow::Result<Vec<SshKeyRecord>> {
    let rows = sqlx::query(
        "SELECT id, name, public_key, fingerprint, created_at FROM ssh_keys ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await?;

    let mut keys = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        keys.push(SshKeyRecord {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            public_key: row.try_get("public_key")?,
            fingerprint: row.try_get("fingerprint")?,
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(keys)
}

pub async fn get_ssh_key(pool: &SqlitePool, key_id: Uuid) -> anyhow::Result<Option<SshKeyRecord>> {
    let keys = list_ssh_keys(pool).await?;
    Ok(keys.into_iter().find(|k| k.id == key_id))
}

pub async fn delete_ssh_key(pool: &SqlitePool, key_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM ssh_keys WHERE id = ?1")
        .bind(key_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

// ---------------------------------------------------------------------------
// Server Settings, User Profile Sessions/Keys & Online SQLite Backup
// ---------------------------------------------------------------------------

pub async fn get_setting(pool: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_scalar("SELECT value FROM server_settings WHERE key = ?1")
        .bind(key)
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
}

pub async fn set_setting(pool: &SqlitePool, key: &str, value: &str) -> anyhow::Result<()> {
    sqlx::query(
        r#"
        INSERT INTO server_settings (key, value) VALUES (?1, ?2)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        "#,
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn get_bool_setting(pool: &SqlitePool, key: &str, default: bool) -> bool {
    match get_setting(pool, key).await.as_deref() {
        Some("true") | Some("1") => true,
        Some("false") | Some("0") => false,
        _ => default,
    }
}

pub async fn get_i64_setting(pool: &SqlitePool, key: &str, default: i64) -> i64 {
    get_setting(pool, key)
        .await
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(default)
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionInfo {
    pub token_prefix: String,
    pub created_at: String,
    pub expires_at: String,
    pub ip_address: Option<String>,
    pub current: bool,
}

pub async fn list_user_sessions(
    pool: &SqlitePool,
    user_id: Uuid,
    current_token_hash: Option<&str>,
) -> anyhow::Result<Vec<SessionInfo>> {
    let now = Utc::now().to_rfc3339();
    let rows = sqlx::query(
        r#"
        SELECT token_hash, created_at, expires_at, ip_address
        FROM sessions
        WHERE user_id = ?1 AND expires_at > ?2
        ORDER BY created_at DESC
        "#,
    )
    .bind(user_id.to_string())
    .bind(now)
    .fetch_all(pool)
    .await?;

    let mut list = Vec::with_capacity(rows.len());
    for row in rows {
        let th: String = row.try_get("token_hash")?;
        let current = current_token_hash.map(|c| c == th).unwrap_or(false);
        list.push(SessionInfo {
            token_prefix: th.chars().take(12).collect(),
            created_at: row.try_get("created_at")?,
            expires_at: row.try_get("expires_at")?,
            ip_address: row.try_get("ip_address")?,
            current,
        });
    }
    Ok(list)
}

pub async fn revoke_other_user_sessions(
    pool: &SqlitePool,
    user_id: Uuid,
    keep_token_hash: Option<&str>,
) -> anyhow::Result<u64> {
    let res = if let Some(keep) = keep_token_hash {
        sqlx::query("DELETE FROM sessions WHERE user_id = ?1 AND token_hash != ?2")
            .bind(user_id.to_string())
            .bind(keep)
            .execute(pool)
            .await?
    } else {
        sqlx::query("DELETE FROM sessions WHERE user_id = ?1")
            .bind(user_id.to_string())
            .execute(pool)
            .await?
    };
    Ok(res.rows_affected())
}

pub async fn list_user_api_keys(
    pool: &SqlitePool,
    user_id: Uuid,
) -> anyhow::Result<Vec<ApiKeyRecord>> {
    let all = list_api_keys(pool).await?;
    Ok(all.into_iter().filter(|k| k.user_id == user_id).collect())
}

pub async fn delete_user_api_key(
    pool: &SqlitePool,
    user_id: Uuid,
    key_id: Uuid,
) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM api_keys WHERE id = ?1 AND user_id = ?2")
        .bind(key_id.to_string())
        .bind(user_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn vacuum_backup_to(pool: &SqlitePool, dest_path: &std::path::Path) -> anyhow::Result<()> {
    let escaped = dest_path.to_string_lossy().replace('\'', "''");
    let query = format!("VACUUM INTO '{escaped}'");
    sqlx::query(sqlx::AssertSqlSafe(query)).execute(pool).await?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Multi-Tenant Sites / Workspaces
// ---------------------------------------------------------------------------

pub fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.trim().to_lowercase().chars() {
        let mapped = match ch {
            'ä' => "ae",
            'ö' => "oe",
            'ü' => "ue",
            'ß' => "ss",
            _ => "",
        };
        if !mapped.is_empty() {
            out.push_str(mapped);
            prev_dash = false;
        } else if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        format!("site-{}", &Uuid::new_v4().to_string()[..6])
    } else {
        trimmed
    }
}

pub async fn list_sites(pool: &SqlitePool) -> anyhow::Result<Vec<SiteSummary>> {
    let rows = sqlx::query(
        r#"
        SELECT id, name, slug, icon, client_info, subnet_cidr, notes, gateway_node_id, created_at
        FROM sites
        ORDER BY name ASC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut sites = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let gw_str: Option<String> = row.try_get("gateway_node_id").ok().flatten();
        sites.push(SiteSummary {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            slug: row.try_get("slug")?,
            icon: row.try_get("icon")?,
            client_info: row.try_get("client_info")?,
            subnet_cidr: row.try_get("subnet_cidr")?,
            notes: row.try_get("notes")?,
            gateway_node_id: gw_str.and_then(|s| Uuid::parse_str(&s).ok()),
            created_at: row.try_get("created_at")?,
            total_nodes: 0,
            online_nodes: 0,
            avg_cpu: 0.0,
            firing_alerts: 0,
            total_network_devices: 0,
            online_network_devices: 0,
            health_score: 100,
        });
    }
    Ok(sites)
}

#[allow(clippy::too_many_arguments)]
pub async fn create_site(
    pool: &SqlitePool,
    name: &str,
    slug: Option<&str>,
    icon: &str,
    client_info: &str,
    subnet_cidr: &str,
    notes: &str,
    gateway_node_id: Option<Uuid>,
) -> anyhow::Result<SiteSummary> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let clean_name = name.trim();
    let clean_slug = slug
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(slugify)
        .unwrap_or_else(|| slugify(clean_name));
    let clean_icon = if icon.trim().is_empty() { "building" } else { icon.trim() };

    sqlx::query(
        r#"
        INSERT INTO sites (id, name, slug, icon, client_info, subnet_cidr, notes, gateway_node_id, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
        "#,
    )
    .bind(id.to_string())
    .bind(clean_name)
    .bind(&clean_slug)
    .bind(clean_icon)
    .bind(client_info.trim())
    .bind(subnet_cidr.trim())
    .bind(notes)
    .bind(gateway_node_id.map(|g| g.to_string()))
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(SiteSummary {
        id,
        name: clean_name.to_string(),
        slug: clean_slug,
        icon: clean_icon.to_string(),
        client_info: client_info.trim().to_string(),
        subnet_cidr: subnet_cidr.trim().to_string(),
        notes: notes.to_string(),
        gateway_node_id,
        created_at: now,
        total_nodes: 0,
        online_nodes: 0,
        avg_cpu: 0.0,
        firing_alerts: 0,
        total_network_devices: 0,
        online_network_devices: 0,
        health_score: 100,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn update_site(
    pool: &SqlitePool,
    site_id: Uuid,
    name: Option<&str>,
    slug: Option<&str>,
    icon: Option<&str>,
    client_info: Option<&str>,
    subnet_cidr: Option<&str>,
    notes: Option<&str>,
    gateway_node_id: Option<Option<Uuid>>,
) -> anyhow::Result<bool> {
    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM sites WHERE id = ?1")
        .bind(site_id.to_string())
        .fetch_optional(pool)
        .await?;
    if exists.is_none() {
        return Ok(false);
    }

    if let Some(v) = name {
        sqlx::query("UPDATE sites SET name = ?1 WHERE id = ?2")
            .bind(v.trim())
            .bind(site_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = slug {
        sqlx::query("UPDATE sites SET slug = ?1 WHERE id = ?2")
            .bind(slugify(v))
            .bind(site_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = icon {
        sqlx::query("UPDATE sites SET icon = ?1 WHERE id = ?2")
            .bind(v.trim())
            .bind(site_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = client_info {
        sqlx::query("UPDATE sites SET client_info = ?1 WHERE id = ?2")
            .bind(v.trim())
            .bind(site_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = subnet_cidr {
        sqlx::query("UPDATE sites SET subnet_cidr = ?1 WHERE id = ?2")
            .bind(v.trim())
            .bind(site_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = notes {
        sqlx::query("UPDATE sites SET notes = ?1 WHERE id = ?2")
            .bind(v)
            .bind(site_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(gw) = gateway_node_id {
        sqlx::query("UPDATE sites SET gateway_node_id = ?1 WHERE id = ?2")
            .bind(gw.map(|g| g.to_string()))
            .bind(site_id.to_string())
            .execute(pool)
            .await?;
    }

    Ok(true)
}

pub async fn delete_site(pool: &SqlitePool, site_id: Uuid) -> anyhow::Result<bool> {
    let sid = site_id.to_string();
    let _ = sqlx::query("UPDATE nodes SET site_id = NULL, group_id = NULL WHERE site_id = ?1 OR group_id = ?1")
        .bind(&sid)
        .execute(pool)
        .await;
    let _ = sqlx::query("UPDATE network_devices SET site_id = NULL, group_id = NULL WHERE site_id = ?1 OR group_id = ?1")
        .bind(&sid)
        .execute(pool)
        .await;
    let _ = sqlx::query("UPDATE alert_rules SET site_id = NULL WHERE site_id = ?1")
        .bind(&sid)
        .execute(pool)
        .await;
    let _ = sqlx::query("UPDATE enrollment_tokens SET site_id = NULL WHERE site_id = ?1")
        .bind(&sid)
        .execute(pool)
        .await;
    let _ = sqlx::query("DELETE FROM node_groups WHERE id = ?1")
        .bind(&sid)
        .execute(pool)
        .await;
    let res = sqlx::query("DELETE FROM sites WHERE id = ?1")
        .bind(&sid)
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

// ---------------------------------------------------------------------------
// Agentless Network Devices (SNMP / TP-Link Easy Smart)
// ---------------------------------------------------------------------------

pub async fn list_network_devices(pool: &SqlitePool) -> anyhow::Result<Vec<NetworkDeviceRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT id, name, device_type, host, port, group_id, site_id, snmp_community, username, password, notes, created_at
        FROM network_devices
        ORDER BY name ASC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut list = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let gid_str: Option<String> = row.try_get("group_id").ok().flatten();
        let sid_str: Option<String> = row.try_get("site_id").ok().flatten();
        let site_id = sid_str
            .or_else(|| gid_str.clone())
            .and_then(|s| Uuid::parse_str(&s).ok());
        let port_i64: i64 = row.try_get("port")?;
        let password: String = row.try_get("password")?;
        let has_password = !password.is_empty();
        list.push(NetworkDeviceRecord {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            device_type: row.try_get("device_type")?,
            host: row.try_get("host")?,
            port: port_i64.clamp(1, 65535) as u16,
            group_id: site_id,
            site_id,
            snmp_community: row.try_get("snmp_community")?,
            username: row.try_get("username")?,
            password,
            has_password,
            notes: row.try_get("notes")?,
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(list)
}

pub async fn get_network_device(
    pool: &SqlitePool,
    device_id: Uuid,
) -> anyhow::Result<Option<NetworkDeviceRecord>> {
    let all = list_network_devices(pool).await?;
    Ok(all.into_iter().find(|d| d.id == device_id))
}

#[allow(clippy::too_many_arguments)]
pub async fn create_network_device(
    pool: &SqlitePool,
    name: &str,
    device_type: &str,
    host: &str,
    port: u16,
    group_id: Option<Uuid>,
    snmp_community: &str,
    username: &str,
    password: &str,
    notes: &str,
) -> anyhow::Result<NetworkDeviceRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let dtype = if device_type == "tplink_sg108e" {
        "tplink_sg108e"
    } else {
        "snmp"
    };
    let comm = if snmp_community.trim().is_empty() {
        "public"
    } else {
        snmp_community.trim()
    };
    let uname = if username.trim().is_empty() {
        "admin"
    } else {
        username.trim()
    };

    sqlx::query(
        r#"
        INSERT INTO network_devices
            (id, name, device_type, host, port, group_id, site_id, snmp_community, username, password, notes, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7, ?8, ?9, ?10, ?11)
        "#,
    )
    .bind(id.to_string())
    .bind(name.trim())
    .bind(dtype)
    .bind(host.trim())
    .bind(port as i64)
    .bind(group_id.map(|g| g.to_string()))
    .bind(comm)
    .bind(uname)
    .bind(password)
    .bind(notes)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(NetworkDeviceRecord {
        id,
        name: name.trim().to_string(),
        device_type: dtype.to_string(),
        host: host.trim().to_string(),
        port,
        group_id,
        site_id: group_id,
        snmp_community: comm.to_string(),
        username: uname.to_string(),
        password: password.to_string(),
        has_password: !password.is_empty(),
        notes: notes.to_string(),
        created_at: now,
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn update_network_device(
    pool: &SqlitePool,
    device_id: Uuid,
    name: Option<&str>,
    host: Option<&str>,
    port: Option<u16>,
    group_id: Option<Option<Uuid>>,
    snmp_community: Option<&str>,
    username: Option<&str>,
    password: Option<&str>,
    notes: Option<&str>,
) -> anyhow::Result<bool> {
    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM network_devices WHERE id = ?1")
        .bind(device_id.to_string())
        .fetch_optional(pool)
        .await?;
    if exists.is_none() {
        return Ok(false);
    }

    if let Some(v) = name {
        sqlx::query("UPDATE network_devices SET name = ?1 WHERE id = ?2")
            .bind(v.trim())
            .bind(device_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = host {
        sqlx::query("UPDATE network_devices SET host = ?1 WHERE id = ?2")
            .bind(v.trim())
            .bind(device_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = port {
        sqlx::query("UPDATE network_devices SET port = ?1 WHERE id = ?2")
            .bind(v as i64)
            .bind(device_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(gid) = group_id {
        sqlx::query("UPDATE network_devices SET group_id = ?1, site_id = ?1 WHERE id = ?2")
            .bind(gid.map(|g| g.to_string()))
            .bind(device_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = snmp_community {
        sqlx::query("UPDATE network_devices SET snmp_community = ?1 WHERE id = ?2")
            .bind(v.trim())
            .bind(device_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = username {
        sqlx::query("UPDATE network_devices SET username = ?1 WHERE id = ?2")
            .bind(v.trim())
            .bind(device_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = password {
        sqlx::query("UPDATE network_devices SET password = ?1 WHERE id = ?2")
            .bind(v)
            .bind(device_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(v) = notes {
        sqlx::query("UPDATE network_devices SET notes = ?1 WHERE id = ?2")
            .bind(v)
            .bind(device_id.to_string())
            .execute(pool)
            .await?;
    }

    Ok(true)
}

pub async fn delete_network_device(pool: &SqlitePool, device_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM network_devices WHERE id = ?1")
        .bind(device_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

// ---------------------------------------------------------------------------
// Scheduled Cron Jobs
// ---------------------------------------------------------------------------

pub async fn list_scheduled_jobs(pool: &SqlitePool) -> anyhow::Result<Vec<ScheduledJobRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT id, name, cron_expr, command, script_id, target_tags, target_node_ids,
               site_id, run_if_offline, schedule_kind, shell, timeout_secs,
               enabled, last_run_at, last_status, created_at
        FROM scheduled_jobs
        ORDER BY created_at DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut jobs = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let sid_str: Option<String> = row.try_get("script_id").ok().flatten();
        let site_str: Option<String> = row.try_get("site_id").ok().flatten();
        let tags_json: String = row.try_get("target_tags")?;
        let nids_json: String = row.try_get("target_node_ids")?;
        let enabled_int: i64 = row.try_get("enabled")?;
        let offline_int: i64 = row.try_get("run_if_offline").unwrap_or(1);
        let timeout: i64 = row.try_get("timeout_secs").unwrap_or(120);
        jobs.push(ScheduledJobRecord {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            cron_expr: row.try_get("cron_expr")?,
            command: row.try_get("command")?,
            script_id: sid_str.and_then(|s| Uuid::parse_str(&s).ok()),
            target_tags: serde_json::from_str(&tags_json).unwrap_or_default(),
            target_node_ids: serde_json::from_str(&nids_json).unwrap_or_default(),
            site_id: site_str.and_then(|s| Uuid::parse_str(&s).ok()),
            run_if_offline: offline_int != 0,
            schedule_kind: row
                .try_get("schedule_kind")
                .unwrap_or_else(|_| "cron".to_string()),
            shell: row.try_get("shell").unwrap_or_else(|_| "bash".to_string()),
            timeout_secs: timeout.max(5) as u64,
            enabled: enabled_int != 0,
            last_run_at: row.try_get("last_run_at")?,
            last_status: row.try_get("last_status")?,
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(jobs)
}

#[allow(clippy::too_many_arguments)]
pub async fn create_scheduled_job(
    pool: &SqlitePool,
    name: &str,
    cron_expr: &str,
    command: &str,
    script_id: Option<Uuid>,
    target_tags: &[String],
    target_node_ids: &[String],
    site_id: Option<Uuid>,
    run_if_offline: bool,
    schedule_kind: &str,
    shell: &str,
    timeout_secs: u64,
) -> anyhow::Result<ScheduledJobRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let tags_json = serde_json::to_string(target_tags)?;
    let nids_json = serde_json::to_string(target_node_ids)?;
    let kind = if schedule_kind.trim().is_empty() {
        "cron"
    } else {
        schedule_kind.trim()
    };
    let sh = if shell.trim().is_empty() {
        "bash"
    } else {
        shell.trim()
    };
    let timeout = timeout_secs.clamp(5, 3600);

    sqlx::query(
        r#"
        INSERT INTO scheduled_jobs
            (id, name, cron_expr, command, script_id, target_tags, target_node_ids, site_id, run_if_offline, schedule_kind, shell, timeout_secs, enabled, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13)
        "#,
    )
    .bind(id.to_string())
    .bind(name.trim())
    .bind(cron_expr.trim())
    .bind(command)
    .bind(script_id.map(|u| u.to_string()))
    .bind(tags_json)
    .bind(nids_json)
    .bind(site_id.map(|u| u.to_string()))
    .bind(if run_if_offline { 1i64 } else { 0i64 })
    .bind(kind)
    .bind(sh)
    .bind(timeout as i64)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(ScheduledJobRecord {
        id,
        name: name.trim().to_string(),
        cron_expr: cron_expr.trim().to_string(),
        command: command.to_string(),
        script_id,
        target_tags: target_tags.to_vec(),
        target_node_ids: target_node_ids.to_vec(),
        site_id,
        run_if_offline,
        schedule_kind: kind.to_string(),
        shell: sh.to_string(),
        timeout_secs: timeout,
        enabled: true,
        last_run_at: None,
        last_status: None,
        created_at: now,
    })
}

pub async fn set_scheduled_job_enabled(
    pool: &SqlitePool,
    job_id: Uuid,
    enabled: bool,
) -> anyhow::Result<bool> {
    let res = sqlx::query("UPDATE scheduled_jobs SET enabled = ?1 WHERE id = ?2")
        .bind(if enabled { 1i64 } else { 0i64 })
        .bind(job_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn record_scheduled_job_run(
    pool: &SqlitePool,
    job_id: Uuid,
    status: &str,
) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query("UPDATE scheduled_jobs SET last_run_at = ?1, last_status = ?2 WHERE id = ?3")
        .bind(now)
        .bind(status)
        .bind(job_id.to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn delete_scheduled_job(pool: &SqlitePool, job_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM scheduled_jobs WHERE id = ?1")
        .bind(job_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

// ---------------------------------------------------------------------------
// Built-in Tactical RMM Script Presets (seeded idempotently on DB init)
// ---------------------------------------------------------------------------

async fn seed_builtin_scripts(pool: &SqlitePool) -> anyhow::Result<()> {
    let already: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM scripts WHERE is_builtin = 1")
        .fetch_one(pool)
        .await
        .unwrap_or(0);
    if already > 0 {
        return Ok(());
    }

    let builtins: &[(&str, &str, &str, &str, u64, &str)] = &[
        (
            "System-Diagnose (Full Dump)",
            "Zeigt Kernel, Uptime, CPU/RAM-Auslastung, Mountpoints und letzte Kernel-Fehler.",
            "diagnostics",
            "bash",
            30,
            "echo '=== HOST & KERNEL ==='\nuname -a\nuptime\necho '\n=== MEMORY ==='\nfree -h\necho '\n=== DISK ==='\ndf -hT -x tmpfs -x devtmpfs\necho '\n=== TOP 8 CPU ==='\nps -eo pid,ppid,cmd,%mem,%cpu --sort=-%cpu | head -n 9",
        ),
        (
            "Disk-Space Top 15",
            "Findet die größten Verzeichnisse unter /var und /home.",
            "diagnostics",
            "bash",
            60,
            "du -xh --max-depth=2 /var /home 2>/dev/null | sort -rh | head -n 15",
        ),
        (
            "Failed Systemd Services",
            "Listet fehlgeschlagene systemd-Units inkl. Exit-Status auf (Exit 1 wenn Fehler vorhanden).",
            "diagnostics",
            "bash",
            30,
            "FAILED=$(systemctl --failed --no-legend --no-pager 2>/dev/null || true)\nif [ -z \"$FAILED\" ]; then\n  echo 'OK: No failed systemd units.'\n  exit 0\nelse\n  echo \"$FAILED\"\n  exit 1\nfi",
        ),
        (
            "Docker Cleanup (Prune)",
            "Entfernt gestoppte Container, ungenutzte Images, Netzwerke und Build-Cache.",
            "maintenance",
            "bash",
            300,
            "if ! command -v docker >/dev/null 2>&1; then\n  echo 'Docker not installed.'\n  exit 0\nfi\ndocker system prune -af --volumes\ndocker system df",
        ),
        (
            "DNS-Cache flushen",
            "Leert den lokalen systemd-resolved / nscd DNS-Cache und zeigt DNS-Statistiken.",
            "maintenance",
            "bash",
            30,
            "if command -v resolvectl >/dev/null 2>&1; then\n  resolvectl flush-caches && resolvectl statistics\nelif command -v systemd-resolve >/dev/null 2>&1; then\n  systemd-resolve --flush-caches\nelse\n  echo 'No systemd-resolved detected.'\nfi",
        ),
        (
            "Security: Offene Ports & SSH-Logins",
            "Zeigt lauschende TCP/UDP-Sockets sowie die letzten 10 angemeldeten SSH-Sitzungen.",
            "security",
            "bash",
            30,
            "echo '=== LISTENING SOCKETS ==='\nss -tulpen 2>/dev/null || netstat -tulpen\necho '\n=== RECENT LOGINS ==='\nlast -n 10",
        ),
        (
            "Pending Reboot Check",
            "Prüft unter Debian/Ubuntu/RHEL, ob ein Neustart nach Kernel-/Lib-Updates aussteht (Exit 1 = Reboot nötig).",
            "maintenance",
            "bash",
            30,
            "if [ -f /var/run/reboot-required ]; then\n  echo 'REBOOT REQUIRED:'\n  cat /var/run/reboot-required.pkgs 2>/dev/null || true\n  exit 1\nelif command -v needs-restarting >/dev/null 2>&1 && ! needs-restarting -r >/dev/null 2>&1; then\n  echo 'REBOOT REQUIRED (needs-restarting)'\n  exit 1\nelse\n  echo 'OK: No reboot required.'\n  exit 0\nfi",
        ),
        (
            "HTTP Endpoint Health Check (Python)",
            "Prüft eine URL (Standard: http://127.0.0.1:80 oder $CHECK_URL) und liefert Exit 0/2.",
            "diagnostics",
            "python3",
            30,
            "import os, sys, urllib.request\nurl = os.environ.get('CHECK_URL') or (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:80')\ntry:\n    with urllib.request.urlopen(url, timeout=5) as r:\n        print(f'OK {r.status} {url}')\n        sys.exit(0 if 200 <= r.status < 400 else 2)\nexcept Exception as e:\n    print(f'FAIL {url}: {e}', file=sys.stderr)\n    sys.exit(2)",
        ),
    ];

    for (name, desc, cat, shell, timeout, content) in builtins {
        let _ = create_script(pool, name, desc, content, cat, shell, &[], &[], *timeout, true, None).await;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Pending Tasks / Offline Queue ("Run when back online")
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub async fn enqueue_pending_task(
    pool: &SqlitePool,
    node_id: Uuid,
    script_id: Option<Uuid>,
    job_id: Option<Uuid>,
    label: &str,
    command: &str,
    shell: &str,
    args: &[String],
    env_vars: &[ScriptEnvVar],
    timeout_secs: u64,
) -> anyhow::Result<PendingTaskRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let args_json = serde_json::to_string(args)?;
    let env_json = serde_json::to_string(env_vars)?;
    let sh = if shell.trim().is_empty() { "bash" } else { shell.trim() };
    let timeout = timeout_secs.clamp(5, 3600);

    sqlx::query(
        r#"
        INSERT INTO pending_tasks
            (id, node_id, script_id, job_id, label, command, shell, args_json, env_json, timeout_secs, status, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'pending', ?11)
        "#,
    )
    .bind(id.to_string())
    .bind(node_id.to_string())
    .bind(script_id.map(|u| u.to_string()))
    .bind(job_id.map(|u| u.to_string()))
    .bind(label)
    .bind(command)
    .bind(sh)
    .bind(args_json)
    .bind(env_json)
    .bind(timeout as i64)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(PendingTaskRecord {
        id,
        node_id,
        hostname: None,
        script_id,
        job_id,
        label: label.to_string(),
        command: command.to_string(),
        shell: sh.to_string(),
        args: args.to_vec(),
        env_vars: env_vars.to_vec(),
        timeout_secs: timeout,
        status: "pending".to_string(),
        created_at: now,
        dispatched_at: None,
    })
}

pub async fn list_pending_tasks(pool: &SqlitePool) -> anyhow::Result<Vec<PendingTaskRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT p.id, p.node_id, n.hostname, p.script_id, p.job_id, p.label, p.command,
               p.shell, p.args_json, p.env_json, p.timeout_secs, p.status, p.created_at, p.dispatched_at
        FROM pending_tasks p
        LEFT JOIN nodes n ON n.id = p.node_id
        WHERE p.status = 'pending'
        ORDER BY p.created_at ASC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let nid_str: String = row.try_get("node_id")?;
        let sid_str: Option<String> = row.try_get("script_id").ok().flatten();
        let jid_str: Option<String> = row.try_get("job_id").ok().flatten();
        let args_json: String = row.try_get("args_json").unwrap_or_else(|_| "[]".to_string());
        let env_json: String = row.try_get("env_json").unwrap_or_else(|_| "[]".to_string());
        let timeout: i64 = row.try_get("timeout_secs").unwrap_or(60);
        out.push(PendingTaskRecord {
            id: Uuid::parse_str(&id_str)?,
            node_id: Uuid::parse_str(&nid_str)?,
            hostname: row.try_get("hostname").ok().flatten(),
            script_id: sid_str.and_then(|s| Uuid::parse_str(&s).ok()),
            job_id: jid_str.and_then(|s| Uuid::parse_str(&s).ok()),
            label: row.try_get("label").unwrap_or_default(),
            command: row.try_get("command")?,
            shell: row.try_get("shell").unwrap_or_else(|_| "bash".to_string()),
            args: serde_json::from_str(&args_json).unwrap_or_default(),
            env_vars: serde_json::from_str(&env_json).unwrap_or_default(),
            timeout_secs: timeout.max(5) as u64,
            status: row.try_get("status")?,
            created_at: row.try_get("created_at")?,
            dispatched_at: row.try_get("dispatched_at").ok().flatten(),
        });
    }
    Ok(out)
}

pub async fn take_pending_tasks_for_node(
    pool: &SqlitePool,
    node_id: Uuid,
) -> anyhow::Result<Vec<PendingTaskRecord>> {
    let all = list_pending_tasks(pool).await?;
    let matching: Vec<PendingTaskRecord> =
        all.into_iter().filter(|t| t.node_id == node_id).collect();
    if !matching.is_empty() {
        let now = Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE pending_tasks SET status = 'dispatched', dispatched_at = ?1 WHERE node_id = ?2 AND status = 'pending'",
        )
        .bind(now)
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    }
    Ok(matching)
}

pub async fn cancel_pending_task(pool: &SqlitePool, task_id: Uuid) -> anyhow::Result<bool> {
    let res = sqlx::query("DELETE FROM pending_tasks WHERE id = ?1")
        .bind(task_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

// ---------------------------------------------------------------------------
// Tactical RMM Discrete Monitoring Checks (Service / Disk / Port / Script)
// ---------------------------------------------------------------------------

pub async fn list_checks(pool: &SqlitePool) -> anyhow::Result<Vec<NodeCheckRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT id, name, check_type, node_id, tag, site_id, target, script_id,
               warn_threshold, crit_threshold, interval_secs, auto_restart, enabled, created_at
        FROM node_checks
        ORDER BY created_at DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut checks = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let node_str: Option<String> = row.try_get("node_id").ok().flatten();
        let site_str: Option<String> = row.try_get("site_id").ok().flatten();
        let script_str: Option<String> = row.try_get("script_id").ok().flatten();
        let auto_r: i64 = row.try_get("auto_restart").unwrap_or(0);
        let en: i64 = row.try_get("enabled").unwrap_or(1);
        checks.push(NodeCheckRecord {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            check_type: row.try_get("check_type")?,
            node_id: node_str.and_then(|s| Uuid::parse_str(&s).ok()),
            tag: row.try_get("tag").ok().flatten(),
            site_id: site_str.and_then(|s| Uuid::parse_str(&s).ok()),
            target: row.try_get("target")?,
            script_id: script_str.and_then(|s| Uuid::parse_str(&s).ok()),
            warn_threshold: row.try_get("warn_threshold").unwrap_or(80.0),
            crit_threshold: row.try_get("crit_threshold").unwrap_or(90.0),
            interval_secs: row.try_get("interval_secs").unwrap_or(300),
            auto_restart: auto_r != 0,
            enabled: en != 0,
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(checks)
}

#[allow(clippy::too_many_arguments)]
pub async fn create_check(
    pool: &SqlitePool,
    name: &str,
    check_type: &str,
    node_id: Option<Uuid>,
    tag: Option<&str>,
    site_id: Option<Uuid>,
    target: &str,
    script_id: Option<Uuid>,
    warn_threshold: f64,
    crit_threshold: f64,
    interval_secs: i64,
    auto_restart: bool,
) -> anyhow::Result<NodeCheckRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let interval = interval_secs.clamp(30, 86400);
    let clean_tag = tag.map(str::trim).filter(|t| !t.is_empty()).map(str::to_string);

    sqlx::query(
        r#"
        INSERT INTO node_checks
            (id, name, check_type, node_id, tag, site_id, target, script_id, warn_threshold, crit_threshold, interval_secs, auto_restart, enabled, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13)
        "#,
    )
    .bind(id.to_string())
    .bind(name.trim())
    .bind(check_type.trim())
    .bind(node_id.map(|u| u.to_string()))
    .bind(&clean_tag)
    .bind(site_id.map(|u| u.to_string()))
    .bind(target.trim())
    .bind(script_id.map(|u| u.to_string()))
    .bind(warn_threshold)
    .bind(crit_threshold)
    .bind(interval)
    .bind(if auto_restart { 1i64 } else { 0i64 })
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(NodeCheckRecord {
        id,
        name: name.trim().to_string(),
        check_type: check_type.trim().to_string(),
        node_id,
        tag: clean_tag,
        site_id,
        target: target.trim().to_string(),
        script_id,
        warn_threshold,
        crit_threshold,
        interval_secs: interval,
        auto_restart,
        enabled: true,
        created_at: now,
    })
}

pub async fn delete_check(pool: &SqlitePool, check_id: Uuid) -> anyhow::Result<bool> {
    let _ = sqlx::query("DELETE FROM check_results WHERE check_id = ?1")
        .bind(check_id.to_string())
        .execute(pool)
        .await;
    let res = sqlx::query("DELETE FROM node_checks WHERE id = ?1")
        .bind(check_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn set_check_enabled(
    pool: &SqlitePool,
    check_id: Uuid,
    enabled: bool,
) -> anyhow::Result<bool> {
    let res = sqlx::query("UPDATE node_checks SET enabled = ?1 WHERE id = ?2")
        .bind(if enabled { 1i64 } else { 0i64 })
        .bind(check_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}

pub async fn upsert_check_result(
    pool: &SqlitePool,
    check_id: Uuid,
    node_id: Uuid,
    status: &str,
    message: &str,
    output: &str,
) -> anyhow::Result<()> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO check_results (check_id, node_id, status, message, output, checked_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT(check_id, node_id) DO UPDATE SET
            status = excluded.status,
            message = excluded.message,
            output = excluded.output,
            checked_at = excluded.checked_at
        "#,
    )
    .bind(check_id.to_string())
    .bind(node_id.to_string())
    .bind(status)
    .bind(message)
    .bind(output)
    .bind(now)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn list_node_checks_with_status(
    pool: &SqlitePool,
    node: &NodeSummary,
) -> anyhow::Result<Vec<NodeCheckWithStatus>> {
    let all_checks = list_checks(pool).await?;
    let rows = sqlx::query(
        "SELECT check_id, status, message, output, checked_at FROM check_results WHERE node_id = ?1",
    )
    .bind(node.id.to_string())
    .fetch_all(pool)
    .await?;

    let mut results_map = std::collections::HashMap::new();
    for row in rows {
        let cid: String = row.try_get("check_id")?;
        let status: String = row.try_get("status")?;
        let message: String = row.try_get("message")?;
        let output: String = row.try_get("output")?;
        let checked_at: String = row.try_get("checked_at")?;
        results_map.insert(cid, (status, message, output, checked_at));
    }

    let mut out = Vec::new();
    for chk in all_checks {
        let inherited_from = if chk.node_id == Some(node.id) {
            "direct"
        } else if chk.node_id.is_none()
            && chk
                .tag
                .as_ref()
                .map(|t| node.tags.iter().any(|nt| nt.eq_ignore_ascii_case(t)))
                .unwrap_or(false)
        {
            "tag"
        } else if chk.node_id.is_none()
            && chk.tag.is_none()
            && chk.site_id.is_some()
            && chk.site_id == node.site_id.or(node.group_id)
        {
            "site"
        } else if chk.node_id.is_none() && chk.tag.is_none() && chk.site_id.is_none() {
            "global"
        } else {
            continue;
        };

        let (status, message, output, checked_at) = results_map
            .get(&chk.id.to_string())
            .map(|(s, m, o, c)| (s.clone(), m.clone(), o.clone(), Some(c.clone())))
            .unwrap_or_else(|| ("unknown".to_string(), "Not evaluated yet".to_string(), String::new(), None));

        out.push(NodeCheckWithStatus {
            check: chk,
            inherited_from: inherited_from.to_string(),
            status,
            message,
            output,
            checked_at,
        });
    }
    Ok(out)
}
