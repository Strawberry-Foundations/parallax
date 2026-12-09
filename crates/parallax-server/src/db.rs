use std::str::FromStr;

use anyhow::Context;
use chrono::{DateTime, Duration, Utc};
use parallax_core::{
    EnrollRequest, EnrollResponse, NodeGroup, NodeSummary, ScriptRecord, ScriptRunRecord,
    TerminalSessionSummary, TunnelPreset,
};
use rand::RngCore;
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
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SshKeyRecord {
    pub id: Uuid,
    pub name: String,
    pub public_key: String,
    pub fingerprint: String,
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

pub async fn create_user(
    pool: &SqlitePool,
    username: &str,
    display_name: &str,
    password_hash: &str,
    role: Role,
    allowed_tags: &[String],
) -> anyhow::Result<UserRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let display = if display_name.trim().is_empty() {
        username.to_string()
    } else {
        display_name.trim().to_string()
    };
    let tags_json = serde_json::to_string(allowed_tags)?;

    sqlx::query(
        r#"
        INSERT INTO users (id, username, display_name, password_hash, role, disabled, allowed_tags, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?7)
        "#,
    )
    .bind(id.to_string())
    .bind(username)
    .bind(&display)
    .bind(password_hash)
    .bind(role.as_str())
    .bind(tags_json)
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
}

pub async fn get_user_for_login(
    pool: &SqlitePool,
    username: &str,
) -> anyhow::Result<Option<LoginUser>> {
    let row = sqlx::query(
        "SELECT id, username, display_name, password_hash, role, disabled, totp_secret, totp_enabled, allowed_tags FROM users WHERE username = ?1",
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
            u.id, u.username, u.display_name, u.role, u.disabled, u.totp_enabled, u.allowed_tags, u.created_at, u.last_login_at,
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
            created_at: row.try_get("created_at")?,
            last_login_at: row.try_get("last_login_at")?,
            active_sessions: row.try_get("active_sessions")?,
        });
    }
    Ok(users)
}

pub async fn update_user(
    pool: &SqlitePool,
    user_id: Uuid,
    display_name: Option<&str>,
    role: Option<Role>,
    disabled: Option<bool>,
    allowed_tags: Option<&[String]>,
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
        SELECT s.expires_at, u.id, u.username, u.display_name, u.role, u.disabled, u.totp_enabled, u.allowed_tags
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
        SELECT k.id AS key_id, k.role AS key_role, u.id AS user_id, u.username, u.display_name, u.role AS user_role, u.disabled, u.totp_enabled, u.allowed_tags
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
) -> anyhow::Result<EnrollmentTokenRecord> {
    let token = generate_token("prx_enroll");
    let expires_at = (Utc::now() + Duration::hours(ttl_hours.clamp(1, 24 * 365))).to_rfc3339();
    let tags_json = serde_json::to_string(&default_tags)?;

    sqlx::query(
        r#"
        INSERT INTO enrollment_tokens (token, expires_at, max_uses, used_count, default_tags)
        VALUES (?1, ?2, ?3, 0, ?4)
        "#,
    )
    .bind(&token)
    .bind(&expires_at)
    .bind(max_uses.clamp(1, 10000))
    .bind(tags_json)
    .execute(pool)
    .await?;

    Ok(EnrollmentTokenRecord {
        token,
        expires_at,
        max_uses,
        used_count: 0,
        default_tags,
    })
}

pub async fn list_enrollment_tokens(
    pool: &SqlitePool,
) -> anyhow::Result<Vec<EnrollmentTokenRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT token, expires_at, max_uses, used_count, default_tags
        FROM enrollment_tokens
        ORDER BY expires_at DESC
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut tokens = Vec::with_capacity(rows.len());
    for row in rows {
        let tags_json: String = row.try_get("default_tags")?;
        tokens.push(EnrollmentTokenRecord {
            token: row.try_get("token")?,
            expires_at: row.try_get("expires_at")?,
            max_uses: row.try_get("max_uses")?,
            used_count: row.try_get("used_count")?,
            default_tags: serde_json::from_str(&tags_json).unwrap_or_default(),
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
        SELECT expires_at, max_uses, used_count, default_tags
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

    let node_id = Uuid::new_v4();
    let node_token = generate_token("prx_node");
    let token_hash = hash_token(&node_token);
    let now = Utc::now().to_rfc3339();

    sqlx::query(
        r#"
        INSERT INTO nodes (id, hostname, os_info, arch, ip_address, tags, status, last_seen, token_hash)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'offline', ?7, ?8)
        "#,
    )
    .bind(node_id.to_string())
    .bind(&req.hostname)
    .bind(&req.os_info)
    .bind(&req.arch)
    .bind(ip_address)
    .bind(default_tags)
    .bind(now)
    .bind(token_hash)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    Ok(EnrollResponse {
        node_id,
        node_token,
    })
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
    if let Some(ip) = ip_address {
        sqlx::query(
            "UPDATE nodes SET status = ?1, last_seen = ?2, ip_address = ?3 WHERE id = ?4",
        )
        .bind(status)
        .bind(now)
        .bind(ip)
        .bind(node_id.to_string())
        .execute(pool)
        .await?;
    } else {
        sqlx::query("UPDATE nodes SET status = ?1, last_seen = ?2 WHERE id = ?3")
            .bind(status)
            .bind(now)
            .bind(node_id.to_string())
            .execute(pool)
            .await?;
    }
    Ok(())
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
        sqlx::query("UPDATE nodes SET group_id = ?1 WHERE id = ?2")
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

pub async fn list_nodes(pool: &SqlitePool) -> anyhow::Result<Vec<NodeSummary>> {
    let rows = sqlx::query(
        r#"
        SELECT id, hostname, os_info, arch, ip_address, tags, status, last_seen, maintenance_until,
               agent_version, group_id, notes, tunnel_presets, mac_address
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
        let group_id = group_id_str.and_then(|s| Uuid::parse_str(&s).ok());
        let presets_json: String = row
            .try_get::<String, _>("tunnel_presets")
            .unwrap_or_else(|_| "[]".to_string());
        let tunnel_presets: Vec<TunnelPreset> =
            serde_json::from_str(&presets_json).unwrap_or_default();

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
            group_id,
            notes: row.try_get::<String, _>("notes").unwrap_or_default(),
            tunnel_presets,
            mac_address: row.try_get("mac_address").ok().flatten(),
            telemetry: None,
        });
    }

    Ok(nodes)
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
) -> anyhow::Result<Vec<TerminalSessionSummary>> {
    let rows = sqlx::query(
        r#"
        SELECT ts.id, ts.node_id, n.hostname, ts.user_id, ts.started_at, ts.ended_at, ts.recording_path, ts.pinned
        FROM terminal_sessions ts
        LEFT JOIN nodes n ON n.id = ts.node_id
        ORDER BY ts.pinned DESC, ts.started_at DESC
        LIMIT 200
        "#,
    )
    .fetch_all(pool)
    .await?;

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

pub async fn create_script(
    pool: &SqlitePool,
    name: &str,
    description: &str,
    content: &str,
) -> anyhow::Result<ScriptRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO scripts (id, name, description, content, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5)
        "#,
    )
    .bind(id.to_string())
    .bind(name)
    .bind(description)
    .bind(content)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(ScriptRecord {
        id,
        name: name.to_string(),
        description: description.to_string(),
        content: content.to_string(),
        created_at: now,
    })
}

pub async fn list_scripts(pool: &SqlitePool) -> anyhow::Result<Vec<ScriptRecord>> {
    let rows = sqlx::query(
        "SELECT id, name, description, content, created_at FROM scripts ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await?;

    let mut scripts = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        scripts.push(ScriptRecord {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            description: row.try_get("description")?,
            content: row.try_get("content")?,
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(scripts)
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
        INSERT INTO script_runs (id, script_id, node_id, command, started_at)
        VALUES (?1, ?2, ?3, ?4, ?5)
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
) -> anyhow::Result<String> {
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        UPDATE script_runs
        SET exit_code = ?1, stdout = ?2, stderr = ?3, ended_at = ?4
        WHERE id = ?5
        "#,
    )
    .bind(exit_code)
    .bind(stdout)
    .bind(stderr)
    .bind(&now)
    .bind(run_id.to_string())
    .execute(pool)
    .await?;
    Ok(now)
}

pub async fn list_script_runs(pool: &SqlitePool) -> anyhow::Result<Vec<ScriptRunRecord>> {
    let rows = sqlx::query(
        r#"
        SELECT id, script_id, node_id, command, exit_code, stdout, stderr, started_at, ended_at
        FROM script_runs
        ORDER BY started_at DESC
        LIMIT 100
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut runs = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let script_id_str: Option<String> = row.try_get("script_id")?;
        let node_id_str: String = row.try_get("node_id")?;
        runs.push(ScriptRunRecord {
            id: Uuid::parse_str(&id_str)?,
            script_id: script_id_str.and_then(|s| Uuid::parse_str(&s).ok()),
            node_id: Uuid::parse_str(&node_id_str)?,
            command: row.try_get("command")?,
            exit_code: row.try_get("exit_code")?,
            stdout: row.try_get("stdout")?,
            stderr: row.try_get("stderr")?,
            started_at: row.try_get("started_at")?,
            ended_at: row.try_get("ended_at")?,
        });
    }
    Ok(runs)
}

// ---------------------------------------------------------------------------
// Alert Rules & SSH Key Store
// ---------------------------------------------------------------------------

pub async fn create_alert_rule(
    pool: &SqlitePool,
    name: &str,
    metric: &str,
    threshold: f64,
    webhook_url: &str,
    webhook_type: &str,
) -> anyhow::Result<AlertRuleRecord> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    sqlx::query(
        r#"
        INSERT INTO alert_rules (id, name, metric, threshold, webhook_url, webhook_type, enabled, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)
        "#,
    )
    .bind(id.to_string())
    .bind(name)
    .bind(metric)
    .bind(threshold)
    .bind(webhook_url)
    .bind(webhook_type)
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
        created_at: now,
    })
}

pub async fn list_alert_rules(pool: &SqlitePool) -> anyhow::Result<Vec<AlertRuleRecord>> {
    let rows = sqlx::query(
        "SELECT id, name, metric, threshold, webhook_url, webhook_type, enabled, created_at FROM alert_rules ORDER BY created_at DESC",
    )
    .fetch_all(pool)
    .await?;

    let mut rules = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        let enabled_int: i64 = row.try_get("enabled")?;
        rules.push(AlertRuleRecord {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            metric: row.try_get("metric")?,
            threshold: row.try_get("threshold")?,
            webhook_url: row.try_get("webhook_url")?,
            webhook_type: row.try_get("webhook_type")?,
            enabled: enabled_int != 0,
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
// Node Groups / Sites
// ---------------------------------------------------------------------------

pub async fn list_groups(pool: &SqlitePool) -> anyhow::Result<Vec<NodeGroup>> {
    let rows = sqlx::query(
        "SELECT id, name, description, icon, color, created_at FROM node_groups ORDER BY name ASC",
    )
    .fetch_all(pool)
    .await?;

    let mut groups = Vec::with_capacity(rows.len());
    for row in rows {
        let id_str: String = row.try_get("id")?;
        groups.push(NodeGroup {
            id: Uuid::parse_str(&id_str)?,
            name: row.try_get("name")?,
            description: row.try_get("description")?,
            icon: row.try_get("icon")?,
            color: row.try_get("color")?,
            created_at: row.try_get("created_at")?,
        });
    }
    Ok(groups)
}

pub async fn create_group(
    pool: &SqlitePool,
    name: &str,
    description: &str,
    icon: &str,
    color: &str,
) -> anyhow::Result<NodeGroup> {
    let id = Uuid::new_v4();
    let now = Utc::now().to_rfc3339();
    let clean_name = name.trim();
    let clean_desc = description.trim();
    let clean_icon = if icon.trim().is_empty() { "server" } else { icon.trim() };
    let clean_color = if color.trim().is_empty() { "primary" } else { color.trim() };

    sqlx::query(
        r#"
        INSERT INTO node_groups (id, name, description, icon, color, created_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        "#,
    )
    .bind(id.to_string())
    .bind(clean_name)
    .bind(clean_desc)
    .bind(clean_icon)
    .bind(clean_color)
    .bind(&now)
    .execute(pool)
    .await?;

    Ok(NodeGroup {
        id,
        name: clean_name.to_string(),
        description: clean_desc.to_string(),
        icon: clean_icon.to_string(),
        color: clean_color.to_string(),
        created_at: now,
    })
}

pub async fn update_group(
    pool: &SqlitePool,
    group_id: Uuid,
    name: Option<&str>,
    description: Option<&str>,
    icon: Option<&str>,
    color: Option<&str>,
) -> anyhow::Result<bool> {
    let exists: Option<String> = sqlx::query_scalar("SELECT id FROM node_groups WHERE id = ?1")
        .bind(group_id.to_string())
        .fetch_optional(pool)
        .await?;
    if exists.is_none() {
        return Ok(false);
    }

    if let Some(n) = name {
        sqlx::query("UPDATE node_groups SET name = ?1 WHERE id = ?2")
            .bind(n.trim())
            .bind(group_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(d) = description {
        sqlx::query("UPDATE node_groups SET description = ?1 WHERE id = ?2")
            .bind(d.trim())
            .bind(group_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(i) = icon {
        sqlx::query("UPDATE node_groups SET icon = ?1 WHERE id = ?2")
            .bind(i.trim())
            .bind(group_id.to_string())
            .execute(pool)
            .await?;
    }
    if let Some(c) = color {
        sqlx::query("UPDATE node_groups SET color = ?1 WHERE id = ?2")
            .bind(c.trim())
            .bind(group_id.to_string())
            .execute(pool)
            .await?;
    }

    Ok(true)
}

pub async fn delete_group(pool: &SqlitePool, group_id: Uuid) -> anyhow::Result<bool> {
    let _ = sqlx::query("UPDATE nodes SET group_id = NULL WHERE group_id = ?1")
        .bind(group_id.to_string())
        .execute(pool)
        .await;
    let res = sqlx::query("DELETE FROM node_groups WHERE id = ?1")
        .bind(group_id.to_string())
        .execute(pool)
        .await?;
    Ok(res.rows_affected() > 0)
}
