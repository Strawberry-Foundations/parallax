use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{Message as WsMessage, WebSocket};
use axum::extract::{ConnectInfo, Path, Query, State, WebSocketUpgrade};
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use futures_util::{AsyncReadExt, SinkExt, StreamExt};
use parallax_core::{
    read_control_message, read_desktop_frame, read_json_frame, read_pty_output_frame,
    write_control_message, write_json_frame, write_pty_frame, ControlMessage, DesktopInput,
    DesktopWireFrame, EnrollRequest, FileRequest, FileResponse, PtyFrame, PtyOutputFrame,
    PtyResize, ScriptRunRecord, StreamOpenAck, StreamOpenHeader, TunnelPreset, TunnelRequest,
    WsByteStream, YamuxSession, MAX_CONTROL_FRAME_BYTES, MAX_FILE_FRAME_BYTES,
};
use rust_embed::Embed;
use serde::Deserialize;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::time::timeout;
use tokio_util::compat::FuturesAsyncReadCompatExt;
use tracing::{debug, error, info, warn};
use uuid::Uuid;

use crate::alerts;
use crate::netdev::{self, NetworkDeviceWithStatus};
use crate::scheduler;

use crate::auth::{
    build_clear_session_cookie, build_session_cookie, extract_bearer, extract_cookie,
    generate_totp_setup, hash_password, resolve_auth_user, verify_password, verify_totp_code,
    AuthUser, Role, SESSION_COOKIE_NAME,
};
use crate::db::{self, EnrollError};
use crate::recorder::{read_decompressed_cast, AsciicastRecorder};
use crate::releases;
use crate::state::{
    ActionOutcome, ActiveTunnelEntry, ActiveTunnelInfo, AppState, ConnectedAgent,
    ContainersOutcome, ProcessesAndServicesOutcome, ScriptRunOutcome, SubnetScanOutcome,
};

#[derive(Embed)]
#[folder = "../../parallax-web/dist"]
struct WebAssets;

pub fn router(state: AppState) -> Router {
    Router::new()
        // Public health, enrollment, self-hosted agent downloads & agent WebSocket
        .route("/health", get(health))
        .route("/api/v1/enroll", post(enroll))
        .route("/ws/agent", get(ws_agent_handler))
        .route("/install.sh", get(install_script))
        .route("/install.ps1", get(install_ps1_script))
        .route("/downloads/agent/{os}/{arch}", get(download_agent_binary))
        // Auth & Profile endpoints
        .route("/api/v1/auth/status", get(auth_status))
        .route("/api/v1/auth/setup", post(auth_setup))
        .route("/api/v1/auth/login", post(auth_login))
        .route("/api/v1/auth/logout", post(auth_logout))
        .route("/api/v1/auth/me", get(auth_me))
        .route("/api/v1/auth/profile", patch(patch_own_profile))
        .route(
            "/api/v1/auth/sessions",
            get(get_own_sessions).delete(revoke_other_own_sessions),
        )
        .route(
            "/api/v1/auth/my-api-keys",
            get(get_own_api_keys).post(post_own_api_key),
        )
        .route(
            "/api/v1/auth/my-api-keys/{key_id}",
            delete(remove_own_api_key),
        )
        .route("/api/v1/auth/2fa/setup", post(totp_setup))
        .route("/api/v1/auth/2fa/verify", post(totp_verify))
        .route("/api/v1/auth/2fa/disable", post(totp_disable))
        // Self-hosted Agent Releases, Settings & Backup
        .route("/api/v1/releases", get(get_releases))
        .route(
            "/api/v1/releases/upload",
            post(upload_release_artifact)
                .layer(axum::extract::DefaultBodyLimit::max(128 * 1024 * 1024)),
        )
        .route("/api/v1/releases/sync-github", post(sync_github_releases))
        .route(
            "/api/v1/settings",
            get(get_server_settings).patch(patch_server_settings),
        )
        .route("/api/v1/backup/sqlite", get(download_sqlite_backup))
        // Protected admin/operator/viewer API
        .route("/api/v1/nodes", get(get_nodes))
        .route("/api/v1/nodes/history", get(get_all_nodes_history))
        .route(
            "/api/v1/nodes/{node_id}",
            patch(patch_node).delete(delete_node),
        )
        .route("/api/v1/nodes/{node_id}/revoke", post(revoke_node))
        .route("/api/v1/nodes/{node_id}/wol", post(wake_on_lan))
        .route("/api/v1/nodes/{node_id}/maintenance", post(set_maintenance))
        .route("/api/v1/nodes/{node_id}/logs", get(get_node_logs))
        .route("/api/v1/nodes/{node_id}/history", get(get_node_history))
        .route("/api/v1/nodes/{node_id}/processes", get(get_node_processes))
        .route(
            "/api/v1/nodes/{node_id}/processes/{pid}/kill",
            post(kill_node_process),
        )
        .route(
            "/api/v1/nodes/{node_id}/services/action",
            post(node_service_action),
        )
        .route("/api/v1/nodes/{node_id}/power", post(node_power_action))
        .route(
            "/api/v1/nodes/{node_id}/updates/check",
            post(check_node_updates),
        )
        .route(
            "/api/v1/nodes/{node_id}/updates/install",
            post(install_node_updates),
        )
        .route(
            "/api/v1/nodes/{node_id}/containers",
            get(get_node_containers),
        )
        .route(
            "/api/v1/nodes/{node_id}/containers/{container_id}/action",
            post(node_container_action),
        )
        .route(
            "/api/v1/nodes/{node_id}/containers/{container_id}/logs",
            get(get_node_container_logs),
        )
        .route(
            "/api/v1/nodes/{node_id}/scan-subnet",
            post(scan_node_subnet),
        )
        .route("/api/v1/jobs", get(get_scheduled_jobs).post(post_scheduled_job))
        .route(
            "/api/v1/jobs/{job_id}",
            patch(patch_scheduled_job).delete(remove_scheduled_job),
        )
        .route("/api/v1/jobs/{job_id}/run", post(run_scheduled_job_now))
        .route("/api/v1/sites", get(get_sites).post(post_site))
        .route(
            "/api/v1/sites/{site_id}",
            patch(patch_site).delete(remove_site),
        )
        .route("/api/v1/groups", get(get_sites).post(post_site))
        .route(
            "/api/v1/groups/{site_id}",
            patch(patch_site).delete(remove_site),
        )
        .route(
            "/api/v1/network-devices",
            get(get_network_devices).post(post_network_device),
        )
        .route(
            "/api/v1/network-devices/{device_id}",
            patch(patch_network_device).delete(remove_network_device),
        )
        .route(
            "/api/v1/network-devices/{device_id}/poll",
            post(poll_network_device_now),
        )
        .route(
            "/api/v1/network-devices/{device_id}/port/{port_num}",
            post(set_network_device_port),
        )
        .route(
            "/api/v1/network-devices/{device_id}/reboot",
            post(reboot_network_device),
        )
        .route("/api/v1/tunnels", get(get_active_tunnels))
        .route("/api/v1/tunnels/{tunnel_id}", delete(close_active_tunnel))
        .route("/api/v1/agent/update", post(trigger_agent_update))
        .route("/api/v1/alerts", get(get_alerts).post(post_alert))
        .route("/api/v1/alerts/firing", get(get_firing_alerts))
        .route("/api/v1/alerts/{rule_id}", delete(remove_alert))
        .route("/api/v1/alerts/{rule_id}/test", post(test_alert))
        .route("/api/v1/ssh-keys", get(get_ssh_keys).post(post_ssh_key))
        .route("/api/v1/ssh-keys/{key_id}", delete(remove_ssh_key))
        .route("/api/v1/ssh-keys/{key_id}/deploy", post(deploy_ssh_key))
        .route("/api/v1/recordings", get(get_recordings))
        .route(
            "/api/v1/recordings/{session_id}",
            delete(delete_recording),
        )
        .route(
            "/api/v1/recordings/{session_id}/pin",
            patch(pin_recording),
        )
        .route("/api/v1/recordings/{session_id}/cast", get(get_recording_cast))
        .route("/api/v1/scripts", get(get_scripts).post(post_script))
        .route(
            "/api/v1/scripts/{script_id}",
            patch(patch_script).delete(remove_script),
        )
        .route("/api/v1/scripts/runs", get(get_script_runs))
        .route("/api/v1/scripts/run", post(run_bulk_script))
        .route("/api/v1/queue", get(get_pending_queue))
        .route("/api/v1/queue/{task_id}", delete(remove_pending_task))
        .route("/api/v1/checks", get(get_checks).post(post_check))
        .route(
            "/api/v1/checks/{check_id}",
            patch(patch_check).delete(remove_check),
        )
        .route("/api/v1/checks/{check_id}/run", post(trigger_check_now))
        .route("/api/v1/nodes/uptime", get(get_nodes_uptime))
        .route("/api/v1/nodes/{node_id}/checks", get(get_node_checks))
        .route(
            "/api/v1/nodes/{node_id}/support-bundle",
            get(download_support_bundle),
        )
        .route("/api/v1/nodes/{node_id}/files", get(list_node_files))
        .route(
            "/api/v1/nodes/{node_id}/files/download",
            get(download_node_file),
        )
        .route(
            "/api/v1/nodes/{node_id}/files/tail",
            get(tail_node_file),
        )
        .route(
            "/api/v1/nodes/{node_id}/files/transfer",
            post(transfer_node_file),
        )
        .route(
            "/api/v1/nodes/{node_id}/files/upload",
            post(upload_node_file)
                .layer(axum::extract::DefaultBodyLimit::max(128 * 1024 * 1024)),
        )
        .route(
            "/api/v1/enrollment-tokens",
            get(get_enrollment_tokens).post(post_enrollment_token),
        )
        .route(
            "/api/v1/enrollment-tokens/{token}",
            delete(remove_enrollment_token),
        )
        .route("/api/v1/roles", get(get_roles))
        .route("/api/v1/users", get(get_users).post(post_user))
        .route(
            "/api/v1/users/{user_id}",
            patch(patch_user).delete(remove_user),
        )
        .route(
            "/api/v1/users/{user_id}/revoke-sessions",
            post(revoke_sessions),
        )
        .route("/api/v1/api-keys", get(get_api_keys).post(post_api_key))
        .route("/api/v1/api-keys/{key_id}", delete(remove_api_key))
        .route("/api/v1/audit", get(get_audit_logs))
        // Protected client WebSockets
        .route("/ws/client/terminal/{node_id}", get(ws_terminal_handler))
        .route("/ws/client/tunnel/{node_id}", get(ws_tunnel_handler))
        .route("/ws/client/vnc/{node_id}", get(ws_vnc_handler))
        .route("/ws/client/desktop/{node_id}", get(ws_desktop_handler))
        // Embedded React + Vite SPA
        .fallback(serve_spa)
        .with_state(state)
}

async fn serve_spa(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let requested = if path.is_empty() { "index.html" } else { path };

    if let Some(file) = WebAssets::get(requested) {
        let mime = mime_guess::from_path(requested).first_or_octet_stream();
        return (
            StatusCode::OK,
            [(header::CONTENT_TYPE, mime.as_ref().to_string())],
            file.data.into_owned(),
        )
            .into_response();
    }

    // SPA fallback for client-side routes (skip /api and /ws)
    if !requested.starts_with("api/") && !requested.starts_with("ws/") {
        if let Some(index) = WebAssets::get("index.html") {
            return (
                StatusCode::OK,
                [(header::CONTENT_TYPE, "text/html; charset=utf-8".to_string())],
                index.data.into_owned(),
            )
                .into_response();
        }
    }

    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

async fn health() -> impl IntoResponse {
    Json(serde_json::json!({
        "status": "ok",
        "service": "parallax-server",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

/// Extract the real client IP address, honoring standard reverse-proxy headers
/// (HAProxy, Caddy, Nginx, Cloudflare) before falling back to the TCP socket peer address.
fn extract_client_ip(headers: &HeaderMap, peer_addr: SocketAddr) -> String {
    if let Some(val) = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return val.to_string();
    }
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(first) = xff.split(',').next().map(str::trim).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    if let Some(val) = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return val.to_string();
    }
    peer_addr.ip().to_string()
}

fn is_loopback_ip(ip: &str) -> bool {
    ip == "127.0.0.1"
        || ip == "::1"
        || ip.starts_with("127.")
        || ip.eq_ignore_ascii_case("::ffff:127.0.0.1")
}

// ---------------------------------------------------------------------------
// Authentication & Session Endpoints
// ---------------------------------------------------------------------------

async fn auth_status(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let user_count = db::count_users(&state.db).await.unwrap_or(0);
    let user = resolve_auth_user(&state, &headers).await;
    Json(serde_json::json!({
        "initialized": user_count > 0,
        "authenticated": user.is_some(),
        "user": user,
        "public_url": state.public_url,
        "server_version": env!("CARGO_PKG_VERSION"),
    }))
    .into_response()
}

#[derive(Deserialize)]
struct AuthCredentials {
    username: String,
    password: String,
    totp_code: Option<String>,
}

async fn auth_setup(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<AuthCredentials>,
) -> Response {
    let count = match db::count_users(&state.db).await {
        Ok(c) => c,
        Err(err) => {
            error!("count_users failed: {err}");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };

    if count > 0 {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "server is already initialized" })),
        )
            .into_response();
    }

    let username = req.username.trim();
    if username.len() < 2 || req.password.len() < 8 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "username must be >= 2 chars and password >= 8 chars"
            })),
        )
            .into_response();
    }

    let password_hash = match hash_password(&req.password) {
        Ok(h) => h,
        Err(err) => {
            error!("argon2 hash failed: {err}");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };

    let user = match db::create_user(&state.db, username, "Administrator", &password_hash, Role::Admin, &[], None, &[]).await {
        Ok(u) => u,
        Err(err) => {
            error!("create_user failed: {err}");
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "failed to create admin user" })),
            )
                .into_response();
        }
    };

    let ip = peer_addr.ip().to_string();
    let Ok(session_token) = db::create_session(&state.db, user.id, Some(&ip), 7).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "auth.setup",
        "admin",
        Some(&ip),
        "initial admin account created",
    )
    .await;

    let cookie = build_session_cookie(&session_token, state.is_https(), 7 * 86400);
    (
        StatusCode::CREATED,
        [(header::SET_COOKIE, cookie)],
        Json(serde_json::json!({ "user": user })),
    )
        .into_response()
}

async fn check_rate_limit(
    state: &AppState,
    bucket: &'static str,
    peer_addr: SocketAddr,
    max_requests: usize,
) -> Result<(), Response> {
    match state
        .rate_limiter
        .check(bucket, peer_addr.ip(), max_requests, Duration::from_secs(60))
        .await
    {
        Ok(()) => Ok(()),
        Err(retry_after) => Err((
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, retry_after.to_string())],
            Json(serde_json::json!({
                "error": format!("rate limit exceeded; retry after {retry_after}s")
            })),
        )
            .into_response()),
    }
}

async fn auth_login(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<AuthCredentials>,
) -> Response {
    if let Err(resp) = check_rate_limit(&state, "login", peer_addr, 10).await {
        return resp;
    }
    let ip = peer_addr.ip().to_string();
    let login_user = match db::get_user_for_login(&state.db, req.username.trim()).await {
        Ok(Some(u)) => u,
        Ok(None) => {
            db::write_audit_log(
                &state.db,
                None,
                req.username.trim(),
                "auth.login_failed",
                "session",
                Some(&ip),
                "unknown username",
            )
            .await;
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "invalid username or password" })),
            )
                .into_response();
        }
        Err(err) => {
            error!("login query failed: {err}");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };

    if login_user.disabled {
        db::write_audit_log(
            &state.db,
            Some(login_user.id),
            &login_user.username,
            "auth.login_blocked",
            "session",
            Some(&ip),
            "account disabled",
        )
        .await;
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "account is disabled" })),
        )
            .into_response();
    }

    if !verify_password(&req.password, &login_user.password_hash) {
        db::write_audit_log(
            &state.db,
            Some(login_user.id),
            &login_user.username,
            "auth.login_failed",
            "session",
            Some(&ip),
            "invalid password",
        )
        .await;
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "invalid username or password" })),
        )
            .into_response();
    }

    if login_user.totp_enabled {
        let Some(code) = req.totp_code.as_deref().filter(|c| !c.trim().is_empty()) else {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({
                    "error": "2FA code required",
                    "totp_required": true
                })),
            )
                .into_response();
        };
        let valid = login_user
            .totp_secret
            .as_deref()
            .map(|sec| verify_totp_code(&login_user.username, sec, code))
            .unwrap_or(false);
        if !valid {
            db::write_audit_log(
                &state.db,
                Some(login_user.id),
                &login_user.username,
                "auth.login_2fa_failed",
                "session",
                Some(&ip),
                "invalid TOTP code",
            )
            .await;
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({
                    "error": "invalid 2FA code",
                    "totp_required": true
                })),
            )
                .into_response();
        }
    }

    let Ok(session_token) = db::create_session(&state.db, login_user.id, Some(&ip), 7).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let _ = db::touch_user_last_login(&state.db, login_user.id).await;

    db::write_audit_log(
        &state.db,
        Some(login_user.id),
        &login_user.username,
        "auth.login",
        "session",
        Some(&ip),
        "session login succeeded",
    )
    .await;

    let cookie = build_session_cookie(&session_token, state.is_https(), 7 * 86400);
    (
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(serde_json::json!({
            "user": {
                "id": login_user.id,
                "username": login_user.username,
                "display_name": login_user.display_name,
                "role": login_user.role,
                "allowed_tags": login_user.allowed_tags,
                "allowed_site_ids": login_user.allowed_site_ids,
                "extra_permissions": login_user.extra_permissions,
            }
        })),
    )
        .into_response()
}

async fn auth_logout(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let ip = peer_addr.ip().to_string();
    if let Some(user) = resolve_auth_user(&state, &headers).await {
        db::write_audit_log(
            &state.db,
            Some(user.id),
            &user.username,
            "auth.logout",
            "session",
            Some(&ip),
            "user logged out",
        )
        .await;
    }
    if let Some(token) = extract_cookie(&headers, SESSION_COOKIE_NAME) {
        let _ = db::delete_session(&state.db, token).await;
    }
    let cookie = build_clear_session_cookie(state.is_https());
    (
        StatusCode::OK,
        [(header::SET_COOKIE, cookie)],
        Json(serde_json::json!({ "status": "logged_out" })),
    )
        .into_response()
}

async fn auth_me(user: AuthUser) -> impl IntoResponse {
    Json(user)
}

// ---------------------------------------------------------------------------
// Nodes, Telemetry History & Enrollment
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct SiteFilterQuery {
    site_id: Option<Uuid>,
    #[serde(default)]
    include_global: Option<bool>,
}

async fn get_nodes(
    user: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<SiteFilterQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_nodes(&state.db).await {
        Ok(nodes) => {
            let agents = state.agents.read().await;
            let manifest = releases::load_manifest(&state.releases_dir).await;
            let check_statuses = db::get_node_worst_check_statuses(&state.db)
                .await
                .unwrap_or_default();
            let visible: Vec<_> = nodes
                .into_iter()
                .filter(|n| user.can_access_node_full(&n.tags, n.site_id.or(n.group_id)))
                .filter(|n| query.site_id.is_none() || n.site_id == query.site_id)
                .map(|mut node| {
                    if let Some(connected) = agents.get(&node.id) {
                        node.status = "online".to_string();
                        node.telemetry = connected.latest_telemetry.clone();
                        if connected.host_details.is_some() {
                            node.host_details = connected.host_details.clone();
                        }
                        if connected.agent_policy.is_some() {
                            node.agent_policy = connected.agent_policy.clone();
                        }
                        if connected.agent_version.is_some() {
                            node.agent_version = connected.agent_version.clone();
                        }
                    } else {
                        node.status = "offline".to_string();
                        node.telemetry = None;
                    }
                    let os_key = releases::infer_os_from_os_info(&node.os_info);
                    if let Some(key) = releases::artifact_key(os_key, &node.arch) {
                        if let Some(art) = manifest.artifacts.get(&key) {
                            node.available_agent_version = Some(art.version.clone());
                        }
                    }
                    node.check_status = check_statuses.get(&node.id).cloned();
                    node
                })
                .collect();
            Json(visible).into_response()
        }
        Err(err) => {
            error!("failed to list nodes: {err}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "database error" })),
            )
                .into_response()
        }
    }
}

async fn get_node_history(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let agents = state.agents.read().await;
    let history: Vec<_> = agents
        .get(&node_id)
        .map(|a| a.telemetry_history.iter().cloned().collect())
        .unwrap_or_default();
    Json(history).into_response()
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
struct PatchNodeRequest {
    #[serde(default)]
    tags: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    group_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    site_id: Option<Option<Uuid>>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    tunnel_presets: Option<Vec<TunnelPreset>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    mac_address: Option<Option<String>>,
}

async fn patch_node(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Json(req): Json<PatchNodeRequest>,
) -> Response {
    let effective_site = req.site_id.or(req.group_id);
    // Tags and site assignment require Admin or `nodes.manage`;
    // notes, tunnel_presets, mac_address allow Operator.
    // Note: terminal security mode & client policy are strictly local on the agent
    // (`/etc/parallax/policy.toml`) and cannot be modified via the server API.
    let needs_manage = req.tags.is_some() || effective_site.is_some();
    if needs_manage {
        if let Err(resp) = user.require_permission("nodes.manage") {
            return resp;
        }
        if let Some(target_site) = effective_site {
            if user.role != Role::Admin && !user.can_access_site(target_site) {
                return (
                    StatusCode::FORBIDDEN,
                    Json(serde_json::json!({ "error": "access denied for target site" })),
                )
                    .into_response();
            }
        }
    } else if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }

    let mac_opt = req
        .mac_address
        .as_ref()
        .map(|inner| inner.as_deref().map(str::trim).filter(|s| !s.is_empty()));

    match db::update_node_fields(
        &state.db,
        node_id,
        req.tags.as_deref(),
        effective_site,
        req.notes.as_deref(),
        req.tunnel_presets.as_deref(),
        mac_opt,
    )
    .await
    {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "node.update",
                &node_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                "node metadata updated",
            )
            .await;
            Json(serde_json::json!({ "status": "updated" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(err) => {
            error!("update_node_fields failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn delete_node(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("nodes.manage") {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    match db::delete_node(&state.db, node_id).await {
        Ok(true) => {
            state.agents.write().await.remove(&node_id);
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "node.delete",
                &node_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                "node removed",
            )
            .await;
            Json(serde_json::json!({ "status": "deleted" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(err) => {
            error!("delete_node failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn enroll(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<EnrollRequest>,
) -> Response {
    if let Err(resp) = check_rate_limit(&state, "enroll", peer_addr, 15).await {
        return resp;
    }
    let ip = Some(extract_client_ip(&headers, peer_addr));
    match db::enroll_node(&state.db, &req, ip.clone()).await {
        Ok(resp) => {
            info!(
                node_id = %resp.node_id,
                hostname = %req.hostname,
                os = %req.os_info,
                arch = %req.arch,
                "enrolled new agent node"
            );
            db::write_audit_log(
                &state.db,
                None,
                "agent-enroll",
                "node.enrolled",
                &resp.node_id.to_string(),
                ip.as_deref(),
                &format!("hostname={} arch={}", req.hostname, req.arch),
            )
            .await;
            (StatusCode::CREATED, Json(resp)).into_response()
        }
        Err(EnrollError::InvalidToken) => (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "invalid enrollment token" })),
        )
            .into_response(),
        Err(EnrollError::TokenExpired) => (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "enrollment token expired" })),
        )
            .into_response(),
        Err(EnrollError::TokenExhausted) => (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "enrollment token max uses reached" })),
        )
            .into_response(),
        Err(EnrollError::Database(err)) => {
            error!("enrollment database error: {err}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "internal database error" })),
            )
                .into_response()
        }
    }
}

// ---------------------------------------------------------------------------
// Agent WebSocket + Yamux Control Stream
// ---------------------------------------------------------------------------

async fn ws_agent_handler(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let Some(token) = extract_bearer(&headers) else {
        warn!(peer = %peer_addr, "rejected agent WebSocket without Bearer token");
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "missing Authorization: Bearer <token>" })),
        )
            .into_response();
    };

    let node = match db::authenticate_node(&state.db, token).await {
        Ok(Some(node)) => node,
        Ok(None) => {
            warn!(peer = %peer_addr, "rejected agent WebSocket with invalid node token");
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "invalid node token" })),
            )
                .into_response();
        }
        Err(err) => {
            error!("failed to authenticate node: {err}");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "authentication error" })),
            )
                .into_response();
        }
    };

    let ip_str = extract_client_ip(&headers, peer_addr);
    info!(node_id = %node.id, hostname = %node.hostname, peer = %ip_str, "upgrading agent WebSocket");

    ws.on_upgrade(move |socket| {
        handle_agent_socket(state, socket, node.id, node.hostname, ip_str)
    })
}

async fn handle_agent_socket(
    state: AppState,
    socket: WebSocket,
    node_id: Uuid,
    initial_hostname: String,
    peer_ip: String,
) {
    if let Err(err) = db::set_node_status(&state.db, node_id, "online", Some(&peer_ip)).await {
        error!(node_id = %node_id, "failed to mark node online: {err}");
    }

    let ws_stream = WsByteStream::new(socket);
    let mut yamux_cfg = yamux::Config::default();
    yamux_cfg.set_max_num_streams(64);
    yamux_cfg.set_max_connection_receive_window(Some(64 * 256 * 1024));
    let mut session = YamuxSession::spawn(ws_stream, yamux_cfg, yamux::Mode::Server);
    let yamux_handle = session.handle();
    let (control_tx, mut control_rx) = mpsc::channel::<ControlMessage>(64);
    let control_tx_ref = control_tx.clone();
    let (disconnect_tx, mut disconnect_rx) = watch::channel(false);

    {
        let mut agents = state.agents.write().await;
        if let Some(prev) = agents.insert(
            node_id,
            ConnectedAgent {
                node_id,
                hostname: initial_hostname.clone(),
                agent_version: None,
                yamux: yamux_handle,
                control_tx,
                disconnect_tx,
                latest_telemetry: None,
                host_details: None,
                agent_policy: None,
                telemetry_history: VecDeque::new(),
            },
        ) {
            let _ = prev.disconnect_tx.send(true);
        }
    }

    info!(node_id = %node_id, hostname = %initial_hostname, "agent yamux session established");

    if let Some(control_stream) = session.next_inbound().await {
        info!(node_id = %node_id, "accepted agent control stream");
        let (mut ctrl_read, mut ctrl_write) = AsyncReadExt::split(control_stream);
        let mut hostname = initial_hostname.clone();

        loop {
            tokio::select! {
                _ = disconnect_rx.changed() => {
                    if *disconnect_rx.borrow() {
                        info!(node_id = %node_id, "force-disconnecting revoked agent");
                        break;
                    }
                }
                Some(outbound) = control_rx.recv() => {
                    if let Err(err) = write_control_message(&mut ctrl_write, &outbound).await {
                        warn!(node_id = %node_id, "failed to write outbound control message: {err}");
                        break;
                    }
                }
                incoming = read_control_message(&mut ctrl_read) => {
                    match incoming {
                        Ok(Some(msg)) => match msg {
                            ControlMessage::AgentHello {
                                hostname: h,
                                os_info,
                                arch,
                                agent_version,
                                local_ip,
                                policy,
                            } => {
                                hostname = h.clone();
                                info!(
                                    node_id = %node_id,
                                    hostname = %hostname,
                                    os = %os_info,
                                    arch = %arch,
                                    agent_version = %agent_version,
                                    local_ip = ?local_ip,
                                    "received AgentHello"
                                );
                                if let Err(err) = db::update_node_metadata(
                                    &state.db, node_id, &hostname, &os_info, &arch, &agent_version,
                                )
                                .await
                                {
                                    warn!(node_id = %node_id, "failed to update node metadata: {err}");
                                }
                                if let Some(ref pol) = policy {
                                    if let Err(err) = db::update_node_policy(&state.db, node_id, pol).await {
                                        warn!(node_id = %node_id, "failed to persist agent policy: {err}");
                                    }
                                }
                                if let Some(ref lan_ip) = local_ip {
                                    if !lan_ip.trim().is_empty() && is_loopback_ip(&peer_ip) {
                                        let _ = db::set_node_status(
                                            &state.db,
                                            node_id,
                                            "online",
                                            Some(lan_ip.trim()),
                                        )
                                        .await;
                                    }
                                }
                                if let Some(agent) = state.agents.write().await.get_mut(&node_id) {
                                    agent.hostname = hostname.clone();
                                    agent.agent_version = Some(agent_version.clone());
                                    agent.agent_policy = policy.clone();
                                }
                                let welcome = ControlMessage::ServerWelcome {
                                    node_id,
                                    server_version: env!("CARGO_PKG_VERSION").to_string(),
                                };
                                if let Err(err) =
                                    write_control_message(&mut ctrl_write, &welcome).await
                                {
                                    warn!(node_id = %node_id, "failed to send ServerWelcome: {err}");
                                    break;
                                }

                                // Drain any queued offline tasks ("Run when back online") for this node.
                                {
                                    let st_q = state.clone();
                                    tokio::spawn(async move {
                                        crate::scheduler::drain_pending_tasks_for_node(&st_q, node_id).await;
                                    });
                                }

                                // Auto-Update Policy: if enabled and this agent's version differs from
                                // the server's hosted release for its (os, arch), push an automatic update.
                                if db::get_bool_setting(&state.db, "auto_update_agents", false).await {
                                    let os_key = releases::infer_os_from_os_info(&os_info);
                                    if let Some(arch_key) = releases::normalize_arch(&arch) {
                                        if let Some((art, _)) = releases::resolve_artifact_file(
                                            &state.releases_dir,
                                            os_key,
                                            arch_key,
                                        )
                                        .await
                                        {
                                            if art.version != agent_version.trim_start_matches('v') {
                                                let dl_url = format!(
                                                    "{}/downloads/agent/{}/{}",
                                                    state.public_url.trim_end_matches('/'),
                                                    art.os,
                                                    art.arch
                                                );
                                                info!(
                                                    node_id = %node_id,
                                                    hostname = %hostname,
                                                    from = %agent_version,
                                                    to = %art.version,
                                                    "auto-update policy triggered for agent"
                                                );
                                                let upd = ControlMessage::AgentUpdate {
                                                    download_url: dl_url,
                                                    sha256: art.sha256.clone(),
                                                    target_version: art.version.clone(),
                                                };
                                                if let Err(err) = write_control_message(&mut ctrl_write, &upd).await {
                                                    warn!(node_id = %node_id, "failed to dispatch auto-update: {err}");
                                                } else {
                                                    db::write_audit_log(
                                                        &state.db,
                                                        None,
                                                        "auto-update",
                                                        "agent.auto_update_triggered",
                                                        &hostname,
                                                        None,
                                                        &format!("{} -> {}", agent_version, art.version),
                                                    )
                                                    .await;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            ControlMessage::Telemetry(t) => {
                                let mem_used_mb = t.memory_used_bytes as f64 / (1024.0 * 1024.0);
                                let mem_total_mb = t.memory_total_bytes as f64 / (1024.0 * 1024.0);
                                let disk_used_gb =
                                    t.disk_used_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
                                let disk_total_gb =
                                    t.disk_total_bytes as f64 / (1024.0 * 1024.0 * 1024.0);

                                debug!(
                                    node_id = %node_id,
                                    hostname = %hostname,
                                    cpu = format_args!("{:.1}%", t.cpu_usage_percent),
                                    ram = format_args!("{:.0}/{:.0} MiB", mem_used_mb, mem_total_mb),
                                    disk = format_args!("{:.1}/{:.1} GiB", disk_used_gb, disk_total_gb),
                                    "telemetry received"
                                );

                                if let Some(agent) = state.agents.write().await.get_mut(&node_id) {
                                    agent.push_telemetry(t);
                                }
                                let _ = db::touch_node_last_seen(&state.db, node_id).await;
                            }
                            ControlMessage::Heartbeat { timestamp } => {
                                let _ = db::touch_node_last_seen(&state.db, node_id).await;
                                let ack = ControlMessage::HeartbeatAck { timestamp };
                                if write_control_message(&mut ctrl_write, &ack).await.is_err() {
                                    break;
                                }
                            }
                            ControlMessage::ScriptResult {
                                run_id,
                                stdout,
                                stderr,
                                exit_code,
                                duration_ms,
                            } => {
                                info!(node_id = %node_id, run_id = %run_id, exit_code, "received ScriptResult");
                                if let Some(tx) = state.pending_scripts.write().await.remove(&run_id) {
                                    let _ = tx.send(ScriptRunOutcome {
                                        stdout,
                                        stderr,
                                        exit_code,
                                        duration_ms,
                                    });
                                } else {
                                    let _ = db::finish_script_run(
                                        &state.db,
                                        run_id,
                                        exit_code,
                                        &stdout,
                                        &stderr,
                                        duration_ms,
                                    )
                                    .await;
                                }
                            }
                            ControlMessage::AgentUpdateStatus {
                                target_version,
                                success,
                                message,
                            } => {
                                info!(
                                    node_id = %node_id,
                                    target_version = %target_version,
                                    success,
                                    message = %message,
                                    "received AgentUpdateStatus"
                                );
                                db::write_audit_log(
                                    &state.db,
                                    None,
                                    &hostname,
                                    if success { "agent.update_ok" } else { "agent.update_failed" },
                                    &node_id.to_string(),
                                    None,
                                    &format!("v{target_version}: {message}"),
                                )
                                .await;
                            }
                            ControlMessage::AgentLogs { request_id, lines } => {
                                if let Some(tx) = state.pending_logs.write().await.remove(&request_id) {
                                    let _ = tx.send(lines);
                                }
                            }
                            ControlMessage::ProcessesAndServices {
                                request_id,
                                processes,
                                services,
                                systemd_available,
                            } => {
                                if let Some(tx) =
                                    state.pending_sysinfo.write().await.remove(&request_id)
                                {
                                    let _ = tx.send(ProcessesAndServicesOutcome {
                                        processes,
                                        services,
                                        systemd_available,
                                    });
                                }
                            }
                            ControlMessage::ActionResult {
                                request_id,
                                success,
                                message,
                            } => {
                                if let Some(tx) =
                                    state.pending_actions.write().await.remove(&request_id)
                                {
                                    let _ = tx.send(ActionOutcome { success, message });
                                }
                            }
                            ControlMessage::HostDetailsUpdate(details) => {
                                if let Some(agent) = state.agents.write().await.get_mut(&node_id) {
                                    agent.host_details = Some(details.clone());
                                }
                                let _ = db::update_node_host_details(&state.db, node_id, &details).await;
                            }
                            ControlMessage::ContainersList {
                                request_id,
                                runtime,
                                containers,
                            } => {
                                if let Some(tx) =
                                    state.pending_containers.write().await.remove(&request_id)
                                {
                                    let _ = tx.send(ContainersOutcome {
                                        runtime,
                                        containers,
                                    });
                                }
                            }
                            ControlMessage::SubnetScanResult {
                                request_id,
                                subnet,
                                hosts,
                            } => {
                                if let Some(tx) =
                                    state.pending_scans.write().await.remove(&request_id)
                                {
                                    let _ = tx.send(SubnetScanOutcome { subnet, hosts });
                                }
                            }
                            other => {
                                debug!(node_id = %node_id, ?other, "received control message");
                            }
                        },
                        Ok(None) => {
                            info!(node_id = %node_id, hostname = %hostname, "agent control stream closed");
                            break;
                        }
                        Err(err) => {
                            warn!(node_id = %node_id, hostname = %hostname, "error reading control stream: {err}");
                            break;
                        }
                    }
                }
            }
        }
    }

    // Only remove from live map & mark offline if no newer session replaced this one.
    let should_mark_offline = {
        let mut agents = state.agents.write().await;
        if agents
            .get(&node_id)
            .map(|a| a.control_tx.same_channel(&control_tx_ref))
            .unwrap_or(false)
        {
            agents.remove(&node_id);
            true
        } else {
            false
        }
    };
    if should_mark_offline {
        let _ = db::set_node_status(&state.db, node_id, "offline", None).await;
        info!(node_id = %node_id, "agent disconnected and marked offline");
    }
}

// ---------------------------------------------------------------------------
// Phase 3: Live Web Terminal + Asciicast v2 Zstd Recording
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct TerminalQuery {
    cols: Option<u16>,
    rows: Option<u16>,
    shell: Option<String>,
    resume: Option<Uuid>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum BrowserTerminalControl {
    Resize { cols: u16, rows: u16 },
    Ping,
    Terminate,
    Broadcast { active: bool, targets: usize },
}

async fn ensure_node_access(
    state: &AppState,
    user: &AuthUser,
    node_id: Uuid,
) -> Result<(), Response> {
    if user.role == Role::Admin || (user.allowed_tags.is_empty() && user.allowed_site_ids.is_none()) {
        return Ok(());
    }
    let nodes = db::list_nodes(&state.db).await.unwrap_or_default();
    let Some(node) = nodes.into_iter().find(|n| n.id == node_id) else {
        return Err((
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node not found" })),
        )
            .into_response());
    };
    if user.can_access_node_full(&node.tags, node.site_id.or(node.group_id)) {
        Ok(())
    } else {
        Err((
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "error": "node is outside your allowed site or tag scope"
            })),
        )
            .into_response())
    }
}

async fn ws_terminal_handler(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }

    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline or unknown" })),
        )
            .into_response();
    };

    let cols = query.cols.unwrap_or(120);
    let rows = query.rows.unwrap_or(36);
    let shell = query.shell;
    let ip = peer_addr.ip().to_string();

    // Verify ownership if the client requests resuming a detached PTY session.
    let (pty_session_id, resumed) = if let Some(requested_id) = query.resume {
        let owns = state
            .terminal_session_owners
            .read()
            .await
            .get(&requested_id)
            .map(|&(owner_uid, target_nid)| owner_uid == user.id && target_nid == node_id)
            .unwrap_or(false);
        if owns {
            (requested_id, true)
        } else {
            let fresh = Uuid::new_v4();
            state
                .terminal_session_owners
                .write()
                .await
                .insert(fresh, (user.id, node_id));
            (fresh, false)
        }
    } else {
        let fresh = Uuid::new_v4();
        state
            .terminal_session_owners
            .write()
            .await
            .insert(fresh, (user.id, node_id));
        (fresh, false)
    };

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        if resumed { "terminal.resume" } else { "terminal.open" },
        &node_id.to_string(),
        Some(&ip),
        &format!("hostname={} {}x{} session={}", agent.hostname, cols, rows, pty_session_id),
    )
    .await;

    ws.on_upgrade(move |socket| {
        handle_terminal_ws(
            state,
            agent,
            socket,
            cols,
            rows,
            user.id,
            user.username,
            ip,
            shell,
            pty_session_id,
            resumed,
        )
    })
}

#[allow(clippy::too_many_arguments)]
async fn handle_terminal_ws(
    state: AppState,
    agent: ConnectedAgent,
    mut ws: WebSocket,
    cols: u16,
    rows: u16,
    owner_user_id: Uuid,
    user_id: String,
    client_ip: String,
    shell: Option<String>,
    pty_session_id: Uuid,
    resumed: bool,
) {
    let mut pty_stream = match agent.yamux.open_stream().await {
        Ok(s) => s,
        Err(err) => {
            let _ = ws
                .send(WsMessage::Text(format!("Failed to open agent stream: {err}\r\n").into()))
                .await;
            return;
        }
    };

    // Terminal security mode, user, and shell are enforced strictly by the agent's
    // local policy file (`/etc/parallax/policy.toml`); the server does not override them.
    let _ = shell;
    let header = StreamOpenHeader::Pty {
        cols,
        rows,
        shell: None,
        mode: None,
        user: None,
        session_id: Some(pty_session_id),
    };
    if let Err(err) = write_json_frame(&mut pty_stream, &header, MAX_CONTROL_FRAME_BYTES).await {
        let _ = ws
            .send(WsMessage::Text(format!("Failed to send PTY header: {err}\r\n").into()))
            .await;
        return;
    }

    match timeout(
        Duration::from_secs(12),
        read_json_frame::<_, StreamOpenAck>(&mut pty_stream, MAX_CONTROL_FRAME_BYTES),
    )
    .await
    {
        Ok(Ok(Some(StreamOpenAck::Ok))) => {}
        Ok(Ok(Some(StreamOpenAck::Error { message }))) => {
            let _ = ws
                .send(WsMessage::Text(format!("\r\n[parallax] Agent PTY error: {message}\r\n").into()))
                .await;
            return;
        }
        Ok(other) => {
            warn!(node_id = %agent.node_id, ?other, "unexpected PTY handshake response");
            let _ = ws
                .send(WsMessage::Text(
                    "\r\n[parallax] PTY handshake failed (agent closed stream unexpectedly — please check agent logs or update the agent).\r\n"
                        .into(),
                ))
                .await;
            return;
        }
        Err(_) => {
            warn!(node_id = %agent.node_id, "PTY handshake timed out");
            let _ = ws
                .send(WsMessage::Text(
                    "\r\n[parallax] PTY handshake timed out waiting for agent response.\r\n".into(),
                ))
                .await;
            return;
        }
    }

    // Notify the browser of the stable PTY session ID so it can seamlessly resume after a drop.
    let session_ctrl = serde_json::json!({
        "type": "session",
        "session_id": pty_session_id,
        "resumed": resumed,
    });
    let _ = ws.send(WsMessage::Text(session_ctrl.to_string().into())).await;

    let session_id = Uuid::new_v4();
    let mut recorder = match AsciicastRecorder::create(&state.recordings_dir, session_id, cols, rows)
    {
        Ok(rec) => {
            let path_str = rec.path().to_string_lossy().into_owned();
            let _ = db::insert_terminal_session(
                &state.db,
                session_id,
                agent.node_id,
                &user_id,
                &path_str,
            )
            .await;
            Some(rec)
        }
        Err(err) => {
            warn!(session_id = %session_id, "failed to initialize asciicast recorder: {err}");
            None
        }
    };

    let (mut pty_read, mut pty_write) = AsyncReadExt::split(pty_stream);
    let (mut ws_tx, mut ws_rx) = ws.split();
    let mut recording_paused_echo = false;

    // Dedicated reader task so `read_pty_output_frame` is NEVER cancelled mid-frame by `tokio::select!`.
    let (pty_out_tx, mut pty_out_rx) = mpsc::channel::<PtyOutputFrame>(64);
    let pty_reader_task = tokio::spawn(async move {
        loop {
            match read_pty_output_frame(&mut pty_read).await {
                Ok(Some(frame)) => {
                    if pty_out_tx.send(frame).await.is_err() {
                        break;
                    }
                }
                Ok(None) => break,
                Err(err) => {
                    debug!("PTY output stream ended: {err}");
                    break;
                }
            }
        }
    });

    // Periodic WebSocket Ping keeps HAProxy / VPN / NAT tunnels alive during idle periods.
    let mut ping_interval = tokio::time::interval(Duration::from_secs(15));
    ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = ping_interval.tick() => {
                if ws_tx.send(WsMessage::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
            maybe_frame = pty_out_rx.recv() => {
                match maybe_frame {
                    Some(PtyOutputFrame::Output(chunk)) => {
                        if recording_paused_echo {
                            recording_paused_echo = false;
                            if let Some(rec) = recorder.as_mut() {
                                let _ = rec.record_output(b"\r\n[parallax: recording resumed]\r\n");
                            }
                        }
                        if let Some(rec) = recorder.as_mut() {
                            let _ = rec.record_output(&chunk);
                        }
                        if ws_tx.send(WsMessage::Binary(Bytes::from(chunk))).await.is_err() {
                            break;
                        }
                    }
                    Some(PtyOutputFrame::SensitiveOutput(chunk)) => {
                        // PTY echo is disabled (e.g. sudo/passwd/ssh prompt): forward live
                        // to browser, but pause Asciicast recording so secrets are never written.
                        if !recording_paused_echo {
                            recording_paused_echo = true;
                            if let Some(rec) = recorder.as_mut() {
                                let _ = rec.record_output(
                                    b"\r\n[parallax: recording paused while terminal echo is off]\r\n",
                                );
                            }
                        }
                        if ws_tx.send(WsMessage::Binary(Bytes::from(chunk))).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            ws_msg = ws_rx.next() => {
                match ws_msg {
                    Some(Ok(WsMessage::Binary(data))) => {
                        if write_pty_frame(&mut pty_write, &PtyFrame::Data(data.to_vec())).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(WsMessage::Text(text))) => {
                        match serde_json::from_str::<BrowserTerminalControl>(&text) {
                            Ok(BrowserTerminalControl::Resize { cols, rows }) => {
                                if write_pty_frame(&mut pty_write, &PtyFrame::Resize(PtyResize { cols, rows }))
                                    .await
                                    .is_err()
                                {
                                    break;
                                }
                            }
                            Ok(BrowserTerminalControl::Ping) => {
                                // Client-side keepalive; nothing to forward to PTY.
                            }
                            Ok(BrowserTerminalControl::Terminate) => {
                                let _ = write_pty_frame(&mut pty_write, &PtyFrame::Terminate).await;
                                state
                                    .terminal_session_owners
                                    .write()
                                    .await
                                    .remove(&pty_session_id);
                                break;
                            }
                            Ok(BrowserTerminalControl::Broadcast { active, targets }) => {
                                db::write_audit_log(
                                    &state.db,
                                    Some(owner_user_id),
                                    &user_id,
                                    if active {
                                        "terminal.broadcast_start"
                                    } else {
                                        "terminal.broadcast_stop"
                                    },
                                    &agent.node_id.to_string(),
                                    Some(&client_ip),
                                    &format!("hostname={} targets={}", agent.hostname, targets),
                                )
                                .await;
                            }
                            Err(_) => {
                                if write_pty_frame(&mut pty_write, &PtyFrame::Data(text.as_bytes().to_vec()))
                                    .await
                                    .is_err()
                                {
                                    break;
                                }
                            }
                        }
                    }
                    Some(Ok(WsMessage::Ping(payload))) => {
                        let _ = ws_tx.send(WsMessage::Pong(payload)).await;
                    }
                    Some(Ok(WsMessage::Pong(_))) => {}
                    Some(Ok(WsMessage::Close(_))) | None => break,
                    Some(Err(_)) => break,
                }
            }
        }
    }

    pty_reader_task.abort();

    if let Some(rec) = recorder {
        let _ = rec.finish();
    }
    let _ = db::finish_terminal_session(&state.db, session_id).await;
}

async fn get_recordings(
    user: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<SiteFilterQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_terminal_sessions(&state.db, query.site_id).await {
        Ok(sessions) => {
            if user.role == Role::Admin
                || (user.allowed_tags.is_empty() && user.allowed_site_ids.is_none())
            {
                return Json(sessions).into_response();
            }
            let allowed_node_ids: std::collections::HashSet<Uuid> = db::list_nodes(&state.db)
                .await
                .unwrap_or_default()
                .into_iter()
                .filter(|n| user.can_access_node_full(&n.tags, n.site_id.or(n.group_id)))
                .map(|n| n.id)
                .collect();
            let filtered: Vec<_> = sessions
                .into_iter()
                .filter(|s| allowed_node_ids.contains(&s.node_id))
                .collect();
            Json(filtered).into_response()
        }
        Err(err) => {
            error!("failed to list recordings: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn get_recording_cast(
    user: AuthUser,
    State(state): State<AppState>,
    Path(session_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let path_str = match db::get_terminal_session_path(&state.db, session_id).await {
        Ok(Some(p)) => p,
        Ok(None) => return StatusCode::NOT_FOUND.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };

    let path = PathBuf::from(path_str);
    match tokio::task::spawn_blocking(move || read_decompressed_cast(&path)).await {
        Ok(Ok(bytes)) => (
            StatusCode::OK,
            [(
                header::CONTENT_TYPE,
                "application/x-asciicast; charset=utf-8",
            )],
            bytes,
        )
            .into_response(),
        Ok(Err(err)) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("recording unavailable: {err}") })),
        )
            .into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

// ---------------------------------------------------------------------------
// Phase 4: Ephemeral TCP Port Tunnels
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct TunnelQuery {
    host: Option<String>,
    port: u16,
}

async fn ws_tunnel_handler(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<TunnelQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }

    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline or unknown" })),
        )
            .into_response();
    };

    let target_host = query.host.unwrap_or_else(|| "127.0.0.1".to_string());
    let target_port = query.port;

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "tunnel.open",
        &node_id.to_string(),
        Some(&peer_addr.ip().to_string()),
        &format!("target={target_host}:{target_port}"),
    )
    .await;

    let username = user.username.clone();
    let client_ip = peer_addr.ip().to_string();

    ws.on_upgrade(move |socket| {
        handle_tunnel_ws(
            state,
            agent,
            socket,
            target_host,
            target_port,
            username,
            client_ip,
        )
    })
}

async fn handle_tunnel_ws(
    state: AppState,
    agent: ConnectedAgent,
    mut socket: WebSocket,
    target_host: String,
    target_port: u16,
    username: String,
    client_ip: String,
) {
    let mut agent_stream = match agent.yamux.open_stream().await {
        Ok(s) => s,
        Err(_) => {
            let _ = socket.close().await;
            return;
        }
    };

    let header = StreamOpenHeader::Tunnel(TunnelRequest {
        target_host: target_host.clone(),
        target_port,
    });
    if write_json_frame(&mut agent_stream, &header, MAX_CONTROL_FRAME_BYTES)
        .await
        .is_err()
    {
        let _ = socket.close().await;
        return;
    }

    match read_json_frame::<_, StreamOpenAck>(&mut agent_stream, MAX_CONTROL_FRAME_BYTES).await {
        Ok(Some(StreamOpenAck::Ok)) => {}
        _ => {
            let _ = socket.close().await;
            return;
        }
    }

    let tunnel_id = Uuid::new_v4();
    let (close_tx, mut close_rx) = watch::channel(false);
    state.active_tunnels.write().await.insert(
        tunnel_id,
        ActiveTunnelEntry {
            info: ActiveTunnelInfo {
                id: tunnel_id,
                node_id: agent.node_id,
                hostname: agent.hostname.clone(),
                target_host,
                target_port,
                username,
                started_at: Utc::now().to_rfc3339(),
                client_ip,
            },
            close_tx,
        },
    );

    let mut client_compat = WsByteStream::new(socket).compat();
    let mut agent_compat = agent_stream.compat();
    tokio::select! {
        _ = tokio::io::copy_bidirectional(&mut client_compat, &mut agent_compat) => {}
        _ = close_rx.changed() => {
            info!(tunnel_id = %tunnel_id, "active tunnel closed by operator");
        }
    }

    state.active_tunnels.write().await.remove(&tunnel_id);
}

// ---------------------------------------------------------------------------
// Phase 5A: Bulk Script Execution
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct CreateScriptRequest {
    name: String,
    #[serde(default)]
    description: String,
    content: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    shell: String,
    #[serde(default)]
    default_args: Vec<String>,
    #[serde(default)]
    env_vars: Vec<parallax_core::ScriptEnvVar>,
    #[serde(default)]
    timeout_secs: Option<u64>,
    #[serde(default)]
    signature: Option<String>,
}

async fn get_scripts(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_scripts(&state.db).await {
        Ok(scripts) => Json(scripts).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn post_script(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateScriptRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("scripts.manage") {
        return resp;
    }
    match db::create_script(
        &state.db,
        &req.name,
        &req.description,
        &req.content,
        &req.category,
        &req.shell,
        &req.default_args,
        &req.env_vars,
        req.timeout_secs.unwrap_or(60),
        false,
        req.signature.as_deref(),
    )
    .await
    {
        Ok(record) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "script.create",
                &record.id.to_string(),
                Some(&peer_addr.ip().to_string()),
                &record.name,
            )
            .await;
            (StatusCode::CREATED, Json(record)).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn patch_script(
    user: AuthUser,
    State(state): State<AppState>,
    Path(script_id): Path<Uuid>,
    Json(req): Json<CreateScriptRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("scripts.manage") {
        return resp;
    }
    match db::update_script(
        &state.db,
        script_id,
        &req.name,
        &req.description,
        &req.content,
        if req.category.trim().is_empty() { "general" } else { req.category.trim() },
        if req.shell.trim().is_empty() { "bash" } else { req.shell.trim() },
        &req.default_args,
        &req.env_vars,
        req.timeout_secs.unwrap_or(60),
        req.signature.as_deref(),
    )
    .await
    {
        Ok(true) => Json(serde_json::json!({ "status": "updated" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_script(
    user: AuthUser,
    State(state): State<AppState>,
    Path(script_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("scripts.manage") {
        return resp;
    }
    match db::delete_script(&state.db, script_id).await {
        Ok(true) => Json(serde_json::json!({ "status": "deleted" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn get_script_runs(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_script_runs(&state.db).await {
        Ok(runs) => Json(runs).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct BulkScriptRunRequest {
    node_ids: Vec<Uuid>,
    command: String,
    script_id: Option<Uuid>,
    timeout_secs: Option<u64>,
    #[serde(default)]
    shell: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env_vars: Vec<parallax_core::ScriptEnvVar>,
    #[serde(default)]
    queue_offline: bool,
    #[serde(default)]
    signature: Option<String>,
}

async fn run_bulk_script(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<BulkScriptRunRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "script.run",
        &format!("{} nodes", req.node_ids.len()),
        Some(&peer_addr.ip().to_string()),
        &req.command,
    )
    .await;

    let linked_script = if let Some(sid) = req.script_id {
        db::get_script(&state.db, sid).await.ok().flatten()
    } else {
        None
    };

    let effective_shell = req
        .shell
        .clone()
        .or_else(|| linked_script.as_ref().map(|s| s.shell.clone()))
        .unwrap_or_else(|| "bash".to_string());
    let effective_args = if !req.args.is_empty() {
        req.args.clone()
    } else {
        linked_script
            .as_ref()
            .map(|s| s.default_args.clone())
            .unwrap_or_default()
    };
    let effective_env = if !req.env_vars.is_empty() {
        req.env_vars.clone()
    } else {
        linked_script
            .as_ref()
            .map(|s| s.env_vars.clone())
            .unwrap_or_default()
    };
    let timeout_secs = req
        .timeout_secs
        .or_else(|| linked_script.as_ref().map(|s| s.timeout_secs))
        .unwrap_or(60)
        .clamp(5, 3600);
    let timeout_duration = Duration::from_secs(timeout_secs);
    let queue_offline = req.queue_offline;
    let effective_signature = req
        .signature
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            linked_script.as_ref().and_then(|s| {
                if s.content == req.command {
                    s.signature.clone()
                } else {
                    None
                }
            })
        });

    for node_id in &req.node_ids {
        if let Err(resp) = ensure_node_access(&state, &user, *node_id).await {
            return resp;
        }
    }

    let mut handles = Vec::new();

    for node_id in req.node_ids {
        let state = state.clone();
        let command = req.command.clone();
        let script_id = req.script_id;
        let shell = effective_shell.clone();
        let args = effective_args.clone();
        let env_vars = effective_env.clone();
        let signature = effective_signature.clone();

        handles.push(tokio::spawn(async move {
            let run_id = Uuid::new_v4();
            let agent = state.agents.read().await.get(&node_id).cloned();
            let Some(agent) = agent else {
                if queue_offline {
                    let _ = db::enqueue_pending_task(
                        &state.db,
                        node_id,
                        script_id,
                        None,
                        "Manual Bulk Run",
                        &command,
                        &shell,
                        &args,
                        &env_vars,
                        timeout_secs,
                    )
                    .await;
                    let now = chrono::Utc::now().to_rfc3339();
                    return ScriptRunRecord {
                        id: run_id,
                        script_id,
                        node_id,
                        command,
                        exit_code: None,
                        stdout: "Queued for execution when node reconnects.".to_string(),
                        stderr: String::new(),
                        started_at: now,
                        ended_at: None,
                        duration_ms: None,
                        status: "queued".to_string(),
                    };
                }
                let started_at =
                    db::insert_script_run(&state.db, run_id, script_id, node_id, &command)
                        .await
                        .unwrap_or_default();
                let stderr = "node is offline".to_string();
                let ended_at =
                    db::finish_script_run(&state.db, run_id, -1, "", &stderr, None)
                        .await
                        .ok();
                return ScriptRunRecord {
                    id: run_id,
                    script_id,
                    node_id,
                    command,
                    exit_code: Some(-1),
                    stdout: String::new(),
                    stderr,
                    started_at,
                    ended_at,
                    duration_ms: None,
                    status: "failed".to_string(),
                };
            };

            let started_at =
                db::insert_script_run(&state.db, run_id, script_id, node_id, &command)
                    .await
                    .unwrap_or_default();

            let (tx, rx) = oneshot::channel();
            state.pending_scripts.write().await.insert(run_id, tx);

            if agent
                .control_tx
                .send(ControlMessage::RunScript {
                    run_id,
                    command: command.clone(),
                    shell: Some(shell),
                    args,
                    env_vars,
                    timeout_secs: Some(timeout_secs),
                    signature,
                })
                .await
                .is_err()
            {
                state.pending_scripts.write().await.remove(&run_id);
                let stderr = "failed to send command to agent".to_string();
                let ended_at =
                    db::finish_script_run(&state.db, run_id, -1, "", &stderr, None)
                        .await
                        .ok();
                return ScriptRunRecord {
                    id: run_id,
                    script_id,
                    node_id,
                    command,
                    exit_code: Some(-1),
                    stdout: String::new(),
                    stderr,
                    started_at,
                    ended_at,
                    duration_ms: None,
                    status: "failed".to_string(),
                };
            }

            let outcome = match timeout(timeout_duration + Duration::from_secs(5), rx).await {
                Ok(Ok(outcome)) => outcome,
                Ok(Err(_)) => ScriptRunOutcome {
                    stdout: String::new(),
                    stderr: "agent disconnected during script execution".to_string(),
                    exit_code: -1,
                    duration_ms: None,
                },
                Err(_) => {
                    state.pending_scripts.write().await.remove(&run_id);
                    ScriptRunOutcome {
                        stdout: String::new(),
                        stderr: format!("script execution timed out after {timeout_secs}s"),
                        exit_code: 124,
                        duration_ms: Some(timeout_secs * 1000),
                    }
                }
            };

            let ended_at = db::finish_script_run(
                &state.db,
                run_id,
                outcome.exit_code,
                &outcome.stdout,
                &outcome.stderr,
                outcome.duration_ms,
            )
            .await
            .ok();

            let status = if outcome.exit_code == 0 {
                "completed"
            } else if outcome.exit_code == 124 {
                "timeout"
            } else {
                "failed"
            }
            .to_string();

            ScriptRunRecord {
                id: run_id,
                script_id,
                node_id,
                command,
                exit_code: Some(outcome.exit_code),
                stdout: outcome.stdout,
                stderr: outcome.stderr,
                started_at,
                ended_at,
                duration_ms: outcome.duration_ms.map(|d| d as i64),
                status,
            }
        }));
    }

    let mut results = Vec::with_capacity(handles.len());
    for handle in handles {
        if let Ok(record) = handle.await {
            results.push(record);
        }
    }

    Json(results).into_response()
}

// ---------------------------------------------------------------------------
// Phase 5B: File Manager
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct FilePathQuery {
    path: Option<String>,
    #[serde(default)]
    backup: Option<bool>,
    #[serde(default)]
    offset: Option<u64>,
}

#[derive(Deserialize)]
struct RemoteTransferRequest {
    source_path: String,
    target_node_id: Uuid,
    target_path: String,
    #[serde(default)]
    backup: bool,
}

async fn send_file_request(
    state: &AppState,
    node_id: Uuid,
    req: FileRequest,
) -> Result<FileResponse, (StatusCode, String)> {
    let agent = state
        .agents
        .read()
        .await
        .get(&node_id)
        .cloned()
        .ok_or_else(|| (StatusCode::NOT_FOUND, "node is offline or unknown".to_string()))?;

    let mut stream = agent
        .yamux
        .open_stream()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("open stream failed: {e}")))?;

    write_json_frame(
        &mut stream,
        &StreamOpenHeader::FileTransfer,
        MAX_CONTROL_FRAME_BYTES,
    )
    .await
    .map_err(|e| (StatusCode::BAD_GATEWAY, format!("header write failed: {e}")))?;

    match read_json_frame::<_, StreamOpenAck>(&mut stream, MAX_CONTROL_FRAME_BYTES).await {
        Ok(Some(StreamOpenAck::Ok)) => {}
        Ok(Some(StreamOpenAck::Error { message })) => return Err((StatusCode::BAD_GATEWAY, message)),
        _ => {
            return Err((
                StatusCode::BAD_GATEWAY,
                "invalid file stream handshake".to_string(),
            ));
        }
    }

    write_json_frame(&mut stream, &req, MAX_FILE_FRAME_BYTES)
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, format!("request write failed: {e}")))?;

    match read_json_frame::<_, FileResponse>(&mut stream, MAX_FILE_FRAME_BYTES).await {
        Ok(Some(resp)) => Ok(resp),
        Ok(None) => Err((
            StatusCode::BAD_GATEWAY,
            "agent closed file stream unexpectedly".to_string(),
        )),
        Err(err) => Err((
            StatusCode::BAD_GATEWAY,
            format!("failed to read file response: {err}"),
        )),
    }
}

async fn list_node_files(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<FilePathQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    let path = query.path.unwrap_or_else(|| ".".to_string());
    match send_file_request(&state, node_id, FileRequest::List { path }).await {
        Ok(FileResponse::Entries { path, entries }) => {
            Json(serde_json::json!({ "path": path, "entries": entries })).into_response()
        }
        Ok(FileResponse::Error { message }) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": message })),
        )
            .into_response(),
        Ok(_) => StatusCode::BAD_GATEWAY.into_response(),
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

async fn download_node_file(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<FilePathQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    let Some(path) = query.path.filter(|p| !p.trim().is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "missing ?path=..." })),
        )
            .into_response();
    };

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "file.download",
        &node_id.to_string(),
        Some(&peer_addr.ip().to_string()),
        &path,
    )
    .await;

    match send_file_request(&state, node_id, FileRequest::Download { path }).await {
        Ok(FileResponse::FileData { name, data }) => {
            let safe_name = name.replace('"', "_");
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "application/octet-stream".to_string()),
                    (
                        header::CONTENT_DISPOSITION,
                        format!("attachment; filename=\"{safe_name}\""),
                    ),
                ],
                data,
            )
                .into_response()
        }
        Ok(FileResponse::Error { message }) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": message })),
        )
            .into_response(),
        Ok(_) => StatusCode::BAD_GATEWAY.into_response(),
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

async fn upload_node_file(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<FilePathQuery>,
    body: Bytes,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(path) = query.path.filter(|p| !p.trim().is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "missing ?path=..." })),
        )
            .into_response();
    };
    let backup = query.backup.unwrap_or(false);

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "file.upload",
        &node_id.to_string(),
        Some(&peer_addr.ip().to_string()),
        &format!("{path} ({} bytes{})", body.len(), if backup { ", .bak" } else { "" }),
    )
    .await;

    match send_file_request(
        &state,
        node_id,
        FileRequest::Upload {
            path,
            data: body.to_vec(),
            backup,
        },
    )
    .await
    {
        Ok(FileResponse::Uploaded { path, bytes }) => {
            Json(serde_json::json!({ "status": "uploaded", "path": path, "bytes": bytes }))
                .into_response()
        }
        Ok(FileResponse::Error { message }) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": message })),
        )
            .into_response(),
        Ok(_) => StatusCode::BAD_GATEWAY.into_response(),
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

async fn tail_node_file(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<FilePathQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(path) = query.path.filter(|p| !p.trim().is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "missing ?path=..." })),
        )
            .into_response();
    };

    match send_file_request(
        &state,
        node_id,
        FileRequest::Tail {
            path,
            offset: query.offset,
            max_bytes: Some(65_536),
        },
    )
    .await
    {
        Ok(FileResponse::TailData {
            content,
            next_offset,
            file_size,
        }) => Json(serde_json::json!({
            "content": content,
            "next_offset": next_offset,
            "file_size": file_size,
        }))
        .into_response(),
        Ok(FileResponse::Error { message }) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": message })),
        )
            .into_response(),
        Ok(_) => StatusCode::BAD_GATEWAY.into_response(),
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

async fn transfer_node_file(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(source_node_id): Path<Uuid>,
    Json(req): Json<RemoteTransferRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, source_node_id).await {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, req.target_node_id).await {
        return resp;
    }

    let data = match send_file_request(
        &state,
        source_node_id,
        FileRequest::Download {
            path: req.source_path.clone(),
        },
    )
    .await
    {
        Ok(FileResponse::FileData { data, .. }) => data,
        Ok(FileResponse::Error { message }) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": message })),
            )
                .into_response();
        }
        Ok(_) => return StatusCode::BAD_GATEWAY.into_response(),
        Err((status, msg)) => {
            return (status, Json(serde_json::json!({ "error": msg }))).into_response();
        }
    };

    let size = data.len();
    match send_file_request(
        &state,
        req.target_node_id,
        FileRequest::Upload {
            path: req.target_path.clone(),
            data,
            backup: req.backup,
        },
    )
    .await
    {
        Ok(FileResponse::Uploaded { path, bytes }) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "file.transfer",
                &req.target_node_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                &format!("{} -> {} ({size} bytes)", req.source_path, path),
            )
            .await;
            Json(serde_json::json!({ "status": "transferred", "path": path, "bytes": bytes }))
                .into_response()
        }
        Ok(FileResponse::Error { message }) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": message })),
        )
            .into_response(),
        Ok(_) => StatusCode::BAD_GATEWAY.into_response(),
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

async fn download_support_bundle(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(agent) = state.agents.read().await.get(&node_id).cloned() else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };
    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_actions.write().await.insert(request_id, tx);
    if agent
        .control_tx
        .send(ControlMessage::CollectSupportBundle { request_id })
        .await
        .is_err()
    {
        state.pending_actions.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }

    match timeout(Duration::from_secs(20), rx).await {
        Ok(Ok(outcome)) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "node.support_bundle",
                &node_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                &format!("hostname={}", agent.hostname),
            )
            .await;
            let safe_host: String = agent
                .hostname
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
                .collect();
            let disp = format!("attachment; filename=\"{safe_host}-support-bundle.txt\"");
            (
                [
                    (header::CONTENT_TYPE, "text/plain; charset=utf-8".to_string()),
                    (header::CONTENT_DISPOSITION, disp),
                ],
                outcome.message,
            )
                .into_response()
        }
        _ => {
            state.pending_actions.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out collecting support bundle" })),
            )
                .into_response()
        }
    }
}

async fn get_nodes_uptime(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::get_nodes_uptime_24h(&state.db).await {
        Ok(map) => Json(map).into_response(),
        Err(err) => {
            warn!("get_nodes_uptime_24h failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

// ---------------------------------------------------------------------------
// Admin: Enrollment Tokens, Users, API Keys & Audit Logs
// ---------------------------------------------------------------------------

async fn get_enrollment_tokens(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require_permission("enrollment.manage") {
        return resp;
    }
    match db::list_enrollment_tokens(&state.db).await {
        Ok(tokens) => {
            let visible: Vec<_> = tokens
                .into_iter()
                .filter(|tk| user.role == Role::Admin || user.can_access_site(tk.site_id))
                .collect();
            Json(visible).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct CreateEnrollmentTokenRequest {
    max_uses: Option<i64>,
    ttl_hours: Option<i64>,
    #[serde(default)]
    default_tags: Vec<String>,
    #[serde(default)]
    site_id: Option<Uuid>,
}

async fn post_enrollment_token(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateEnrollmentTokenRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("enrollment.manage") {
        return resp;
    }
    if user.role != Role::Admin && !user.can_access_site(req.site_id) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "error": "enrollment token site is outside your allowed site scope"
            })),
        )
            .into_response();
    }
    match db::create_enrollment_token(
        &state.db,
        req.max_uses.unwrap_or(10),
        req.ttl_hours.unwrap_or(24 * 7),
        req.default_tags,
        req.site_id,
    )
    .await
    {
        Ok(record) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "enrollment_token.create",
                &record.token[..record.token.len().min(16)],
                Some(&peer_addr.ip().to_string()),
                &format!("max_uses={}", record.max_uses),
            )
            .await;
            (StatusCode::CREATED, Json(record)).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_enrollment_token(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
) -> Response {
    if let Err(resp) = user.require_permission("enrollment.manage") {
        return resp;
    }
    if user.role != Role::Admin {
        let Ok(tokens) = db::list_enrollment_tokens(&state.db).await else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        let Some(found) = tokens.into_iter().find(|t| t.token == token) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if !user.can_access_site(found.site_id) {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": "access denied for this site's enrollment token" })),
            )
                .into_response();
        }
    }
    match db::delete_enrollment_token(&state.db, &token).await {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "enrollment_token.delete",
                &token[..token.len().min(16)],
                Some(&peer_addr.ip().to_string()),
                "token revoked",
            )
            .await;
            Json(serde_json::json!({ "status": "deleted" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn get_roles(user: AuthUser) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    Json(serde_json::json!([
        {
            "role": "admin",
            "title": "Administrator",
            "description": "Full control over fleet, security policies, users, API keys, and file uploads.",
            "permissions": [
                "Manage users, roles & tag scopes",
                "Create & revoke enrollment tokens and CLI API keys",
                "Upload files, edit node tags & remove nodes",
                "Open live terminals, port tunnels & run bulk scripts",
                "View telemetry, session replays & audit logs"
            ]
        },
        {
            "role": "operator",
            "title": "Operator",
            "description": "Day-to-day operations on permitted nodes without modifying IAM or fleet membership.",
            "permissions": [
                "Open live interactive PTY terminals (recorded)",
                "Open ephemeral TCP port tunnels via CLI",
                "Execute bulk scripts on permitted nodes",
                "Browse & download remote files",
                "View telemetry, session replays & audit logs"
            ]
        },
        {
            "role": "viewer",
            "title": "Viewer / Auditor",
            "description": "Read-only observability for monitoring dashboards, replays, and compliance review.",
            "permissions": [
                "View live fleet status & telemetry charts",
                "Watch historical Asciicast session replays",
                "Inspect script execution history",
                "Read security audit logs"
            ]
        }
    ]))
    .into_response()
}

async fn get_users(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    match db::list_users(&state.db).await {
        Ok(users) => Json(users).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct CreateUserRequest {
    username: String,
    #[serde(default)]
    display_name: String,
    password: String,
    role: Role,
    #[serde(default)]
    allowed_tags: Vec<String>,
    /// `None` = unrestricted (all sites). `Some([])` = no sites allowed. `Some([id, ...])` = only those sites.
    #[serde(default)]
    allowed_site_ids: Option<Vec<Uuid>>,
    /// Fine-grained delegated permissions (e.g. `enrollment.manage`, `checks.manage`, `scripts.manage`).
    #[serde(default)]
    extra_permissions: Vec<String>,
}

async fn post_user(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateUserRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    let uname = req.username.trim();
    if uname.len() < 2 || req.password.len() < 8 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "username >= 2 chars, password >= 8 chars" })),
        )
            .into_response();
    }
    let Ok(pw_hash) = hash_password(&req.password) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let effective_sites = if req.role == Role::Admin {
        None
    } else {
        req.allowed_site_ids.as_deref()
    };
    let effective_perms: &[String] = if req.role == Role::Admin {
        &[]
    } else {
        &req.extra_permissions
    };
    match db::create_user(
        &state.db,
        uname,
        &req.display_name,
        &pw_hash,
        req.role,
        &req.allowed_tags,
        effective_sites,
        effective_perms,
    )
    .await
    {
        Ok(created) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "user.create",
                &created.username,
                Some(&peer_addr.ip().to_string()),
                &format!(
                    "role={} tags={:?} sites={:?} perms={:?}",
                    created.role.as_str(),
                    created.allowed_tags,
                    created.allowed_site_ids,
                    created.extra_permissions
                ),
            )
            .await;
            (StatusCode::CREATED, Json(created)).into_response()
        }
        Err(_) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "username already exists" })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct PatchUserRequest {
    display_name: Option<String>,
    role: Option<Role>,
    disabled: Option<bool>,
    allowed_tags: Option<Vec<String>>,
    #[serde(default)]
    allowed_site_ids: Option<Vec<Uuid>>,
    #[serde(default)]
    unrestricted_sites: Option<bool>,
    #[serde(default)]
    extra_permissions: Option<Vec<String>>,
    password: Option<String>,
}

async fn patch_user(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(target_user_id): Path<Uuid>,
    Json(req): Json<PatchUserRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }

    if user.id == target_user_id {
        if req.disabled == Some(true) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "cannot disable your own active account" })),
            )
                .into_response();
        }
        if let Some(new_role) = req.role {
            if new_role != Role::Admin {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "cannot demote your own admin role" })),
                )
                    .into_response();
            }
        }
    }

    let new_pw_hash = if let Some(pw) = req.password.as_deref().filter(|p| !p.is_empty()) {
        if pw.len() < 8 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "password must be at least 8 characters" })),
            )
                .into_response();
        }
        match hash_password(pw) {
            Ok(h) => Some(h),
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    } else {
        None
    };

    let site_scope_patch: Option<Option<&[Uuid]>> = if req.unrestricted_sites == Some(true) {
        Some(None)
    } else if let Some(ref ids) = req.allowed_site_ids {
        Some(Some(ids.as_slice()))
    } else {
        None
    };

    match db::update_user(
        &state.db,
        target_user_id,
        req.display_name.as_deref(),
        req.role,
        req.disabled,
        req.allowed_tags.as_deref(),
        site_scope_patch,
        req.extra_permissions.as_deref(),
        new_pw_hash.as_deref(),
    )
    .await
    {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "user.update",
                &target_user_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                &format!(
                    "role={:?} disabled={:?} pw_reset={}",
                    req.role,
                    req.disabled,
                    new_pw_hash.is_some()
                ),
            )
            .await;
            Json(serde_json::json!({ "status": "updated" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(err) => {
            error!("update_user failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn revoke_sessions(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(target_user_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    match db::revoke_user_sessions(&state.db, target_user_id).await {
        Ok(revoked) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "user.revoke_sessions",
                &target_user_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                &format!("revoked={revoked}"),
            )
            .await;
            Json(serde_json::json!({ "status": "revoked", "count": revoked })).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_user(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(target_user_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    if user.id == target_user_id {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "cannot delete your own active account" })),
        )
            .into_response();
    }
    match db::delete_user(&state.db, target_user_id).await {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "user.delete",
                &target_user_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                "user deleted",
            )
            .await;
            Json(serde_json::json!({ "status": "deleted" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn get_api_keys(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    match db::list_api_keys(&state.db).await {
        Ok(keys) => Json(keys).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct CreateApiKeyRequest {
    name: String,
    role: Option<Role>,
}

async fn post_api_key(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateApiKeyRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    let role = req.role.unwrap_or(Role::Operator);
    match db::create_api_key(&state.db, user.id, req.name.trim(), role).await {
        Ok((record, raw_key)) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "api_key.create",
                &record.name,
                Some(&peer_addr.ip().to_string()),
                &format!("role={} prefix={}", record.role.as_str(), record.key_prefix),
            )
            .await;
            (
                StatusCode::CREATED,
                Json(serde_json::json!({ "key": record, "token": raw_key })),
            )
                .into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_api_key(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(key_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    match db::delete_api_key(&state.db, key_id).await {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "api_key.delete",
                &key_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                "api key revoked",
            )
            .await;
            Json(serde_json::json!({ "status": "deleted" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn get_audit_logs(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_audit_logs(&state.db).await {
        Ok(logs) => Json(logs).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

// ---------------------------------------------------------------------------
// High-Value & Hardening Endpoints: Revoke, WoL, Self-Update, Alerts, SSH Keys, VNC
// ---------------------------------------------------------------------------

async fn revoke_node(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("nodes.manage") {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    match db::revoke_node_token(&state.db, node_id).await {
        Ok(true) => {
            if let Some(agent) = state.agents.write().await.remove(&node_id) {
                let _ = agent.disconnect_tx.send(true);
            }
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "node.revoke_token",
                &node_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                "node token revoked and active session terminated",
            )
            .await;
            Json(serde_json::json!({ "status": "revoked" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct WolRequest {
    mac_address: String,
    broadcast_addr: Option<String>,
}

async fn wake_on_lan(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(relay_node_id): Path<Uuid>,
    Json(req): Json<WolRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, relay_node_id).await {
        return resp;
    }
    let agent = state.agents.read().await.get(&relay_node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "relay node is offline" })),
        )
            .into_response();
    };

    if agent
        .control_tx
        .send(ControlMessage::WakeOnLan {
            mac_address: req.mac_address.clone(),
            broadcast_addr: req.broadcast_addr.clone(),
        })
        .await
        .is_err()
    {
        return StatusCode::BAD_GATEWAY.into_response();
    }

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "node.wol",
        &relay_node_id.to_string(),
        Some(&peer_addr.ip().to_string()),
        &format!("mac={}", req.mac_address),
    )
    .await;

    Json(serde_json::json!({
        "status": "sent",
        "relay_node": agent.hostname,
        "mac_address": req.mac_address,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct AgentUpdateRequest {
    node_ids: Vec<Uuid>,
    #[serde(default)]
    download_url: Option<String>,
    #[serde(default)]
    sha256: Option<String>,
    #[serde(default)]
    target_version: Option<String>,
}

async fn trigger_agent_update(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<AgentUpdateRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("updates.manage") {
        return resp;
    }
    let manual_url = req
        .download_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let manual_sha = req
        .sha256
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let manual_ver = req
        .target_version
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let is_manual = manual_url.is_some() && manual_sha.is_some();

    let agents = state.agents.read().await.clone();
    let all_nodes = db::list_nodes(&state.db).await.unwrap_or_default();
    let mut dispatched = Vec::new();
    let mut skipped = Vec::new();
    let mut missing_binary = Vec::new();
    let mut last_version = manual_ver.unwrap_or("").to_string();

    for node_id in req.node_ids {
        if ensure_node_access(&state, &user, node_id).await.is_err() {
            skipped.push(node_id);
            continue;
        }
        let Some(agent) = agents.get(&node_id) else {
            skipped.push(node_id);
            continue;
        };

        let (dl_url, sha256, target_ver) = if is_manual {
            (
                manual_url.unwrap().to_string(),
                manual_sha.unwrap().to_string(),
                manual_ver.unwrap_or("custom").to_string(),
            )
        } else {
            let Some(node_meta) = all_nodes.iter().find(|n| n.id == node_id) else {
                skipped.push(node_id);
                continue;
            };
            let os_key = releases::infer_os_from_os_info(&node_meta.os_info);
            let Some(arch_key) = releases::normalize_arch(&node_meta.arch) else {
                missing_binary.push(format!("{} ({}/{})", agent.hostname, os_key, node_meta.arch));
                skipped.push(node_id);
                continue;
            };
            let Some((art, _)) =
                releases::resolve_artifact_file(&state.releases_dir, os_key, arch_key).await
            else {
                missing_binary.push(format!("{} ({}/{})", agent.hostname, os_key, arch_key));
                skipped.push(node_id);
                continue;
            };
            let url = format!(
                "{}/downloads/agent/{}/{}",
                state.public_url.trim_end_matches('/'),
                art.os,
                art.arch
            );
            (url, art.sha256, art.version)
        };

        last_version = target_ver.clone();
        if agent
            .control_tx
            .send(ControlMessage::AgentUpdate {
                download_url: dl_url,
                sha256,
                target_version: target_ver,
            })
            .await
            .is_ok()
        {
            dispatched.push(node_id);
        } else {
            skipped.push(node_id);
        }
    }

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "agent.update_dispatch",
        &format!("{} nodes", dispatched.len()),
        Some(&peer_addr.ip().to_string()),
        &format!(
            "v{} mode={}",
            if last_version.is_empty() { "hosted" } else { &last_version },
            if is_manual { "manual" } else { "release-store" }
        ),
    )
    .await;

    Json(serde_json::json!({
        "dispatched": dispatched,
        "skipped": skipped,
        "missing_binary": missing_binary,
        "target_version": if last_version.is_empty() { None } else { Some(last_version) },
    }))
    .into_response()
}

#[derive(Deserialize)]
struct CreateAlertRequest {
    name: String,
    metric: String,
    threshold: f64,
    #[serde(default)]
    webhook_url: String,
    #[serde(default = "default_webhook_type")]
    webhook_type: String,
    #[serde(default)]
    site_id: Option<Uuid>,
    #[serde(default)]
    remediation_script_id: Option<Uuid>,
    #[serde(default)]
    remediation_command: Option<String>,
}

fn default_webhook_type() -> String {
    "generic".to_string()
}

async fn get_alerts(
    user: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<SiteFilterQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let include_global = query.include_global.unwrap_or(true);
    match db::list_alert_rules(&state.db).await {
        Ok(rules) => {
            let filtered: Vec<_> = match query.site_id {
                Some(sid) => rules
                    .into_iter()
                    .filter(|r| r.site_id == Some(sid) || (include_global && r.site_id.is_none()))
                    .collect(),
                None => rules,
            };
            Json(filtered).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn post_alert(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateAlertRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("alerts.manage") {
        return resp;
    }
    match db::create_alert_rule(
        &state.db,
        req.name.trim(),
        req.metric.trim(),
        req.threshold,
        req.webhook_url.trim(),
        req.webhook_type.trim(),
        req.site_id,
        req.remediation_script_id,
        req.remediation_command.as_deref(),
    )
    .await
    {
        Ok(rule) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "alert.create",
                &rule.name,
                Some(&peer_addr.ip().to_string()),
                &format!("{} >= {}", rule.metric, rule.threshold),
            )
            .await;
            (StatusCode::CREATED, Json(rule)).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_alert(
    user: AuthUser,
    State(state): State<AppState>,
    Path(rule_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("alerts.manage") {
        return resp;
    }
    match db::delete_alert_rule(&state.db, rule_id).await {
        Ok(true) => Json(serde_json::json!({ "status": "deleted" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn test_alert(
    user: AuthUser,
    State(state): State<AppState>,
    Path(rule_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("alerts.manage") {
        return resp;
    }
    let Ok(Some(rule)) = db::get_alert_rule(&state.db, rule_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let client = reqwest::Client::new();
    match alerts::send_webhook(
        &client,
        &rule,
        &format!("Parallax Test Alert: {}", rule.name),
        "This is a test notification from your Parallax Control Plane.",
    )
    .await
    {
        Ok(()) => Json(serde_json::json!({ "status": "sent" })).into_response(),
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "error": format!("{err:#}") })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct CreateSshKeyRequest {
    name: String,
    public_key: String,
}

async fn get_ssh_keys(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_ssh_keys(&state.db).await {
        Ok(keys) => Json(keys).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn post_ssh_key(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateSshKeyRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    let key = req.public_key.trim();
    if !(key.starts_with("ssh-") || key.starts_with("ecdsa-") || key.starts_with("sk-"))
        || key.contains('\n')
        || key.contains('\r')
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "invalid single-line SSH public key" })),
        )
            .into_response();
    }
    match db::create_ssh_key(&state.db, &req.name, key).await {
        Ok(record) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "ssh_key.create",
                &record.name,
                Some(&peer_addr.ip().to_string()),
                &record.fingerprint,
            )
            .await;
            (StatusCode::CREATED, Json(record)).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_ssh_key(
    user: AuthUser,
    State(state): State<AppState>,
    Path(key_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    match db::delete_ssh_key(&state.db, key_id).await {
        Ok(true) => Json(serde_json::json!({ "status": "deleted" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct DeploySshKeyRequest {
    node_ids: Vec<Uuid>,
    action: String, // "add" | "remove"
}

async fn deploy_ssh_key(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(key_id): Path<Uuid>,
    Json(req): Json<DeploySshKeyRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    let Ok(Some(key)) = db::get_ssh_key(&state.db, key_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // Escape single quotes safely for POSIX sh.
    let escaped_key = key.public_key.replace('\'', "'\\''");
    let command = match req.action.as_str() {
        "remove" => format!(
            "mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && grep -v -F -- '{escaped_key}' ~/.ssh/authorized_keys > ~/.ssh/authorized_keys.tmp || true && mv ~/.ssh/authorized_keys.tmp ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && echo 'Key removed'"
        ),
        _ => format!(
            "mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && (grep -q -F -- '{escaped_key}' ~/.ssh/authorized_keys || printf '%s\\n' '{escaped_key}' >> ~/.ssh/authorized_keys) && echo 'Key deployed'"
        ),
    };

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "ssh_key.deploy",
        &key.name,
        Some(&peer_addr.ip().to_string()),
        &format!("action={} nodes={}", req.action, req.node_ids.len()),
    )
    .await;

    run_bulk_script(
        user,
        State(state),
        ConnectInfo(peer_addr),
        Json(BulkScriptRunRequest {
            node_ids: req.node_ids,
            command,
            script_id: None,
            timeout_secs: Some(15),
            shell: Some("bash".to_string()),
            args: Vec::new(),
            env_vars: Vec::new(),
            queue_offline: false,
            signature: None,
        }),
    )
    .await
}

#[derive(Deserialize)]
struct VncQuery {
    host: Option<String>,
    port: Option<u16>,
}

async fn ws_vnc_handler(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<VncQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline or unknown" })),
        )
            .into_response();
    };
    let target_host = query.host.unwrap_or_else(|| "127.0.0.1".to_string());
    let target_port = query.port.unwrap_or(5900);

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "vnc.open",
        &node_id.to_string(),
        Some(&peer_addr.ip().to_string()),
        &format!("target={target_host}:{target_port}"),
    )
    .await;

    let username = user.username.clone();
    let client_ip = peer_addr.ip().to_string();
    ws.protocols(["binary"]).on_upgrade(move |socket| {
        handle_tunnel_ws(
            state,
            agent,
            socket,
            target_host,
            target_port,
            username,
            client_ip,
        )
    })
}

#[derive(Deserialize)]
struct DesktopQuery {
    quality: Option<u8>,
    fps: Option<u8>,
}

async fn ws_desktop_handler(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<DesktopQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline or unknown" })),
        )
            .into_response();
    };
    let quality = query.quality.unwrap_or(65).clamp(25, 95);
    let fps = query.fps.unwrap_or(6).clamp(1, 20);
    let ip = peer_addr.ip().to_string();

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "desktop.open",
        &node_id.to_string(),
        Some(&ip),
        &format!("hostname={} quality={} fps={}", agent.hostname, quality, fps),
    )
    .await;

    ws.on_upgrade(move |socket| handle_desktop_ws(agent, socket, quality, fps))
}

async fn handle_desktop_ws(agent: ConnectedAgent, mut ws: WebSocket, quality: u8, fps: u8) {
    let mut stream = match agent.yamux.open_stream().await {
        Ok(s) => s,
        Err(err) => {
            let _ = ws
                .send(WsMessage::Text(
                    serde_json::json!({ "type": "error", "message": format!("Failed to open agent stream: {err}") })
                        .to_string()
                        .into(),
                ))
                .await;
            return;
        }
    };

    let header = StreamOpenHeader::Desktop { quality, fps };
    if let Err(err) = write_json_frame(&mut stream, &header, MAX_CONTROL_FRAME_BYTES).await {
        let _ = ws
            .send(WsMessage::Text(
                serde_json::json!({ "type": "error", "message": format!("Failed to send desktop header: {err}") })
                    .to_string()
                    .into(),
            ))
            .await;
        return;
    }

    match timeout(
        Duration::from_secs(12),
        read_json_frame::<_, StreamOpenAck>(&mut stream, MAX_CONTROL_FRAME_BYTES),
    )
    .await
    {
        Ok(Ok(Some(StreamOpenAck::Ok))) => {}
        Ok(Ok(Some(StreamOpenAck::Error { message }))) => {
            let _ = ws
                .send(WsMessage::Text(
                    serde_json::json!({ "type": "error", "message": message })
                        .to_string()
                        .into(),
                ))
                .await;
            return;
        }
        _ => {
            let _ = ws
                .send(WsMessage::Text(
                    serde_json::json!({ "type": "error", "message": "Desktop handshake failed or timed out (update agent to >= 0.1.6)." })
                        .to_string()
                        .into(),
                ))
                .await;
            return;
        }
    }

    let (mut desk_read, mut desk_write) = AsyncReadExt::split(stream);
    let (mut ws_tx, mut ws_rx) = ws.split();

    let (frame_tx, mut frame_rx) = mpsc::channel::<DesktopWireFrame>(16);
    let reader_task = tokio::spawn(async move {
        loop {
            match read_desktop_frame(&mut desk_read).await {
                Ok(Some(frame)) => {
                    if frame_tx.send(frame).await.is_err() {
                        break;
                    }
                }
                Ok(None) | Err(_) => break,
            }
        }
    });

    let mut ping_interval = tokio::time::interval(Duration::from_secs(15));
    ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = ping_interval.tick() => {
                if ws_tx.send(WsMessage::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
            maybe_frame = frame_rx.recv() => {
                match maybe_frame {
                    Some(DesktopWireFrame::Jpeg(bytes)) => {
                        if ws_tx.send(WsMessage::Binary(Bytes::from(bytes))).await.is_err() {
                            break;
                        }
                    }
                    Some(DesktopWireFrame::Event(json)) => {
                        if ws_tx.send(WsMessage::Text(json.into())).await.is_err() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            ws_msg = ws_rx.next() => {
                match ws_msg {
                    Some(Ok(WsMessage::Text(text))) => {
                        if let Ok(ev) = serde_json::from_str::<DesktopInput>(&text) {
                            if write_json_frame(&mut desk_write, &ev, MAX_CONTROL_FRAME_BYTES)
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                    }
                    Some(Ok(WsMessage::Ping(p))) => {
                        let _ = ws_tx.send(WsMessage::Pong(p)).await;
                    }
                    Some(Ok(WsMessage::Pong(_))) => {}
                    Some(Ok(WsMessage::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }

    reader_task.abort();
}

// ---------------------------------------------------------------------------
// 2FA (TOTP), Recording Pin/Delete, Maintenance Mode & Agent Logs
// ---------------------------------------------------------------------------

async fn totp_setup(user: AuthUser, State(state): State<AppState>) -> Response {
    match generate_totp_setup(&user.username) {
        Ok((secret, otpauth_url, qr_base64)) => {
            if db::set_user_totp_secret(&state.db, user.id, &secret)
                .await
                .is_err()
            {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
            Json(serde_json::json!({
                "secret": secret,
                "otpauth_url": otpauth_url,
                "qr_base64": qr_base64,
            }))
            .into_response()
        }
        Err(err) => {
            error!("TOTP setup failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

#[derive(Deserialize)]
struct TotpCodeRequest {
    code: String,
}

async fn totp_verify(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<TotpCodeRequest>,
) -> Response {
    let Ok(Some(secret)) = db::get_user_totp_secret(&state.db, user.id).await else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "run /api/v1/auth/2fa/setup first" })),
        )
            .into_response();
    };
    if !verify_totp_code(&user.username, &secret, &req.code) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "invalid 6-digit TOTP code" })),
        )
            .into_response();
    }
    if db::enable_user_totp(&state.db, user.id).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "auth.2fa_enabled",
        &user.username,
        Some(&peer_addr.ip().to_string()),
        "TOTP 2FA enabled",
    )
    .await;
    Json(serde_json::json!({ "status": "enabled" })).into_response()
}

async fn totp_disable(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<TotpCodeRequest>,
) -> Response {
    let Ok(Some(secret)) = db::get_user_totp_secret(&state.db, user.id).await else {
        return Json(serde_json::json!({ "status": "disabled" })).into_response();
    };
    if !verify_totp_code(&user.username, &secret, &req.code) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "invalid 6-digit TOTP code" })),
        )
            .into_response();
    }
    let _ = db::disable_user_totp(&state.db, user.id).await;
    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "auth.2fa_disabled",
        &user.username,
        Some(&peer_addr.ip().to_string()),
        "TOTP 2FA disabled",
    )
    .await;
    Json(serde_json::json!({ "status": "disabled" })).into_response()
}

#[derive(Deserialize)]
struct PinRecordingRequest {
    pinned: bool,
}

async fn pin_recording(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(session_id): Path<Uuid>,
    Json(req): Json<PinRecordingRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    match db::set_recording_pinned(&state.db, session_id, req.pinned).await {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                if req.pinned { "recording.pin" } else { "recording.unpin" },
                &session_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                "",
            )
            .await;
            Json(serde_json::json!({ "status": "updated", "pinned": req.pinned })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn delete_recording(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(session_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    match db::delete_terminal_session(&state.db, session_id).await {
        Ok(Some(path)) => {
            let _ = tokio::fs::remove_file(&path).await;
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "recording.delete",
                &session_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                &path,
            )
            .await;
            Json(serde_json::json!({ "status": "deleted" })).into_response()
        }
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct MaintenanceRequest {
    /// Minutes to silence alerts for this node (0 or null clears maintenance mode).
    duration_minutes: Option<i64>,
}

async fn set_maintenance(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Json(req): Json<MaintenanceRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let until = req
        .duration_minutes
        .filter(|&m| m > 0)
        .map(|m| (chrono::Utc::now() + chrono::Duration::minutes(m.clamp(1, 60 * 24 * 14))).to_rfc3339());

    match db::set_node_maintenance(&state.db, node_id, until.as_deref()).await {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "node.maintenance",
                &node_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                until.as_deref().unwrap_or("cleared"),
            )
            .await;
            Json(serde_json::json!({
                "status": "updated",
                "maintenance_until": until,
            }))
            .into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct NodeLogsQuery {
    limit: Option<usize>,
}

async fn get_node_logs(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<NodeLogsQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };

    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_logs.write().await.insert(request_id, tx);

    if agent
        .control_tx
        .send(ControlMessage::FetchAgentLogs {
            request_id,
            limit: Some(query.limit.unwrap_or(200).clamp(1, 200)),
        })
        .await
        .is_err()
    {
        state.pending_logs.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }

    match timeout(Duration::from_secs(10), rx).await {
        Ok(Ok(lines)) => Json(serde_json::json!({ "lines": lines })).into_response(),
        _ => {
            state.pending_logs.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out waiting for agent logs" })),
            )
                .into_response()
        }
    }
}

// ---------------------------------------------------------------------------
// One-Liner Bash Installer
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct InstallQuery {
    token: String,
}

async fn install_script(
    State(state): State<AppState>,
    Query(query): Query<InstallQuery>,
) -> Response {
    if query.token.is_empty()
        || !query
            .token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return (
            StatusCode::BAD_REQUEST,
            "Invalid enrollment token format\n",
        )
            .into_response();
    }

    let server_url = state.public_url.trim_end_matches('/');
    let token = &query.token;

    let script = format!(
        r#"#!/usr/bin/env bash
set -euo pipefail

SERVER_URL="{server_url}"
ENROLL_TOKEN="{token}"
INSTALL_BIN="/usr/local/bin/parallax-agent"
CONFIG_DIR="/etc/parallax"
ENV_FILE="${{CONFIG_DIR}}/agent.env"
SERVICE_FILE="/etc/systemd/system/parallax-agent.service"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Please run this installer as root (e.g. via sudo)." >&2
  exit 1
fi

OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  x86_64|amd64) ARCH="x86_64" ;;
  aarch64|arm64) ARCH="aarch64" ;;
  *)
    echo "Unsupported architecture: $RAW_ARCH" >&2
    exit 1
    ;;
esac

if [[ "$OS" != "linux" ]]; then
  echo "Unsupported OS for systemd installer: $OS" >&2
  exit 1
fi

echo "==> Installing parallax-agent (${{OS}}/${{ARCH}}) from ${{SERVER_URL}}"
DOWNLOAD_URL="${{SERVER_URL}}/downloads/agent/${{OS}}/${{ARCH}}"
TMP_BIN="${{INSTALL_BIN}}.tmp"
HDR_FILE="$(mktemp)"
curl -fsSL -D "$HDR_FILE" "$DOWNLOAD_URL" -o "$TMP_BIN"

EXPECTED_SHA="$(awk -F': ' 'tolower($1)=="x-parallax-sha256" {{gsub("\r",""); print tolower($2)}}' "$HDR_FILE")"
rm -f "$HDR_FILE"
if [[ -n "$EXPECTED_SHA" ]] && command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA="$(sha256sum "$TMP_BIN" | awk '{{print tolower($1)}}')"
  if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
    echo "SHA-256 checksum mismatch! expected=$EXPECTED_SHA actual=$ACTUAL_SHA" >&2
    rm -f "$TMP_BIN"
    exit 1
  fi
  echo "==> Verified SHA-256: ${{ACTUAL_SHA}}"
fi

chmod 0755 "$TMP_BIN"
mv -f "$TMP_BIN" "$INSTALL_BIN"

mkdir -p "$CONFIG_DIR"
chmod 0700 "$CONFIG_DIR"

HOSTNAME_VAL="$(hostname)"
OS_INFO="$(grep -m1 '^PRETTY_NAME=' /etc/os-release 2>/dev/null | cut -d= -f2- | tr -d '"' || uname -sr)"

echo "==> Enrolling node '${{HOSTNAME_VAL}}'..."
ENROLL_RESP="$(curl -fsSL -X POST "${{SERVER_URL}}/api/v1/enroll" \
  -H "Content-Type: application/json" \
  -d "{{\"enrollment_token\":\"${{ENROLL_TOKEN}}\",\"hostname\":\"${{HOSTNAME_VAL}}\",\"os_info\":\"${{OS_INFO}}\",\"arch\":\"${{ARCH}}\"}}")"

NODE_TOKEN="$(printf '%s' "$ENROLL_RESP" | sed -n 's/.*"node_token"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
if [[ -z "$NODE_TOKEN" ]]; then
  echo "Failed to parse node_token from enrollment response: $ENROLL_RESP" >&2
  exit 1
fi

cat > "$ENV_FILE" <<EOF
PARALLAX_SERVER=${{SERVER_URL}}
PARALLAX_TOKEN=${{NODE_TOKEN}}
EOF
chmod 0600 "$ENV_FILE"

cat > "$SERVICE_FILE" <<'EOF'
[Unit]
Description=Parallax Node Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/parallax/agent.env
ExecStart=/usr/local/bin/parallax-agent
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now parallax-agent.service
echo "==> parallax-agent installed and running!"
"#
    );

    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/x-shellscript; charset=utf-8")],
        script,
    )
        .into_response()
}

async fn install_ps1_script(
    State(state): State<AppState>,
    Query(query): Query<InstallQuery>,
) -> Response {
    if query.token.is_empty()
        || !query
            .token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return (
            StatusCode::BAD_REQUEST,
            "Invalid enrollment token format\n",
        )
            .into_response();
    }

    let server_url = state.public_url.trim_end_matches('/');
    let token = &query.token;

    let script = format!(
        r#"$ErrorActionPreference = "Stop"
$ServerUrl = "{server_url}"
$EnrollToken = "{token}"
$InstallDir = "$env:ProgramFiles\Parallax"
$InstallBin = Join-Path $InstallDir "parallax-agent.exe"
$TmpBin = "$InstallBin.tmp"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$DownloadUrl = "$ServerUrl/downloads/agent/windows/x86_64"
Write-Host "==> Downloading parallax-agent from $DownloadUrl"
$Resp = Invoke-WebRequest -Uri $DownloadUrl -OutFile $TmpBin -PassThru -UseBasicParsing
$ExpectedSha = $Resp.Headers["X-Parallax-Sha256"]
if ($ExpectedSha) {{
  $ActualSha = (Get-FileHash -Path $TmpBin -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($ActualSha -ne $ExpectedSha.ToLowerInvariant()) {{
    Remove-Item -Force $TmpBin
    throw "SHA-256 mismatch! expected=$ExpectedSha actual=$ActualSha"
  }}
  Write-Host "==> Verified SHA-256: $ActualSha"
}}
Move-Item -Force $TmpBin $InstallBin

$Hostname = $env:COMPUTERNAME
$OsInfo = (Get-CimInstance Win32_OperatingSystem).Caption
$Body = @{{
  enrollment_token = $EnrollToken
  hostname = $Hostname
  os_info = $OsInfo
  arch = "x86_64"
}} | ConvertTo-Json

Write-Host "==> Enrolling node '$Hostname'..."
$EnrollResp = Invoke-RestMethod -Method Post -Uri "$ServerUrl/api/v1/enroll" -ContentType "application/json" -Body $Body
$NodeToken = $EnrollResp.node_token

$Action = New-ScheduledTaskAction -Execute $InstallBin -Argument "--server $ServerUrl --token $NodeToken"
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 0)
Register-ScheduledTask -TaskName "ParallaxAgent" -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
Start-ScheduledTask -TaskName "ParallaxAgent"
Write-Host "==> parallax-agent installed and started!"
"#
    );

    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        script,
    )
        .into_response()
}

// ---------------------------------------------------------------------------
// Self-Hosted Releases, Server Settings, Backup & User Profile Endpoints
// ---------------------------------------------------------------------------

async fn download_agent_binary(
    State(state): State<AppState>,
    Path((os, arch)): Path<(String, String)>,
) -> Response {
    let Some((art, path)) = releases::resolve_artifact_file(&state.releases_dir, &os, &arch).await
    else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({
                "error": format!("no agent binary hosted for {os}/{arch}; upload or sync from GitHub in Settings -> Agent Releases")
            })),
        )
            .into_response();
    };

    match tokio::fs::read(&path).await {
        Ok(bytes) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/octet-stream".to_string()),
                (
                    header::CONTENT_DISPOSITION,
                    format!("attachment; filename=\"{}\"", art.filename),
                ),
                (
                    header::HeaderName::from_static("x-parallax-version"),
                    art.version,
                ),
                (
                    header::HeaderName::from_static("x-parallax-sha256"),
                    art.sha256,
                ),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn get_releases(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let manifest = releases::load_manifest(&state.releases_dir).await;
    let auto_update = db::get_bool_setting(&state.db, "auto_update_agents", false).await;
    let github_repo = db::get_setting(&state.db, "github_repo").await.unwrap_or_default();
    Json(serde_json::json!({
        "manifest": manifest,
        "auto_update_agents": auto_update,
        "github_repo": github_repo,
        "deploy_token_configured": state.deploy_token.is_some(),
    }))
    .into_response()
}

#[derive(Deserialize)]
struct UploadReleaseQuery {
    os: String,
    arch: String,
    version: String,
}

async fn upload_release_artifact(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<UploadReleaseQuery>,
    body: Bytes,
) -> Response {
    let actor_name;
    let mut actor_id = None;

    // 1. Check optional CI Deploy Token (for GitHub Actions)
    let deploy_ok = state
        .deploy_token
        .as_deref()
        .zip(extract_bearer(&headers))
        .map(|(expected, provided)| !expected.is_empty() && expected == provided)
        .unwrap_or(false);

    if deploy_ok {
        actor_name = "ci-deploy".to_string();
    } else if let Some(user) = resolve_auth_user(&state, &headers).await {
        if let Err(resp) = user.require_permission("updates.manage") {
            return resp;
        }
        actor_name = user.username;
        actor_id = Some(user.id);
    } else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "admin session or valid deploy token required" })),
        )
            .into_response();
    }

    if body.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "empty binary upload" })),
        )
            .into_response();
    }

    match releases::store_artifact(
        &state.releases_dir,
        &query.os,
        &query.arch,
        &query.version,
        &body,
        if deploy_ok { "ci-upload" } else { "manual-upload" },
    )
    .await
    {
        Ok(art) => {
            db::write_audit_log(
                &state.db,
                actor_id,
                &actor_name,
                "release.upload",
                &format!("{}/{}", art.os, art.arch),
                Some(&peer_addr.ip().to_string()),
                &format!("v{} sha256={}", art.version, &art.sha256[..16]),
            )
            .await;
            let manifest = releases::load_manifest(&state.releases_dir).await;
            (
                StatusCode::CREATED,
                Json(serde_json::json!({
                    "status": "ok",
                    "artifact": art,
                    "manifest": manifest,
                })),
            )
                .into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}


#[derive(Deserialize)]
struct SyncGitHubRequest {
    repo: Option<String>,
    token: Option<String>,
}

async fn sync_github_releases(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<SyncGitHubRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("updates.manage") {
        return resp;
    }

    let repo = match req.repo.filter(|r| !r.trim().is_empty()) {
        Some(r) => {
            let _ = db::set_setting(&state.db, "github_repo", r.trim()).await;
            r
        }
        None => match db::get_setting(&state.db, "github_repo").await {
            Some(r) if !r.trim().is_empty() => r,
            _ => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "configure a GitHub repository (owner/repo) first" })),
                )
                    .into_response();
            }
        },
    };

    let effective_token = match req.token.filter(|t| !t.trim().is_empty()) {
        Some(t) => {
            let _ = db::set_setting(&state.db, "github_token", t.trim()).await;
            Some(t)
        }
        None => match db::get_setting(&state.db, "github_token").await {
            Some(t) if !t.trim().is_empty() => Some(t),
            _ => std::env::var("GITHUB_TOKEN").ok().filter(|t| !t.trim().is_empty()),
        },
    };

    match releases::sync_from_github(&state.releases_dir, &repo, effective_token.as_deref()).await {
        Ok(manifest) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "release.sync_github",
                &repo,
                Some(&peer_addr.ip().to_string()),
                &format!(
                    "version={:?} artifacts={}",
                    manifest.latest_version,
                    manifest.artifacts.len()
                ),
            )
            .await;
            Json(serde_json::json!({
                "status": "ok",
                "repo": repo,
                "manifest": manifest,
            }))
            .into_response()
        }
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "error": format!("{err:#}") })),
        )
            .into_response(),
    }
}

async fn get_server_settings(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    let auto_update_agents = db::get_bool_setting(&state.db, "auto_update_agents", false).await;
    let github_repo = db::get_setting(&state.db, "github_repo")
        .await
        .unwrap_or_default();
    let retention_days =
        db::get_i64_setting(&state.db, "retention_days", state.retention_days_default).await;
    let recordings_count = db::list_terminal_sessions(&state.db, None)
        .await
        .map(|v| v.len())
        .unwrap_or(0);
    let nodes_count = db::list_nodes(&state.db)
        .await
        .map(|v| v.len())
        .unwrap_or(0);

    Json(serde_json::json!({
        "auto_update_agents": auto_update_agents,
        "github_repo": github_repo,
        "retention_days": retention_days,
        "server_version": env!("CARGO_PKG_VERSION"),
        "public_url": state.public_url,
        "require_tls": state.require_tls,
        "recordings_count": recordings_count,
        "nodes_count": nodes_count,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct PatchServerSettingsRequest {
    auto_update_agents: Option<bool>,
    github_repo: Option<String>,
    retention_days: Option<i64>,
}

async fn patch_server_settings(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<PatchServerSettingsRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    if let Some(v) = req.auto_update_agents {
        let _ = db::set_setting(&state.db, "auto_update_agents", if v { "true" } else { "false" }).await;
    }
    if let Some(ref repo) = req.github_repo {
        let _ = db::set_setting(&state.db, "github_repo", repo.trim()).await;
    }
    if let Some(days) = req.retention_days {
        let clamped = days.clamp(0, 3650);
        let _ = db::set_setting(&state.db, "retention_days", &clamped.to_string()).await;
    }

    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "settings.update",
        "server",
        Some(&peer_addr.ip().to_string()),
        &format!(
            "auto_update={:?} retention={:?}",
            req.auto_update_agents, req.retention_days
        ),
    )
    .await;

    get_server_settings(user, State(state)).await
}

async fn download_sqlite_backup(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    let tmp_path = std::env::temp_dir().join(format!("parallax-backup-{}.db", Uuid::new_v4()));
    if let Err(err) = db::vacuum_backup_to(&state.db, &tmp_path).await {
        error!("SQLite VACUUM INTO backup failed: {err}");
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("backup failed: {err}") })),
        )
            .into_response();
    }

    let bytes = tokio::fs::read(&tmp_path).await;
    let _ = tokio::fs::remove_file(&tmp_path).await;

    match bytes {
        Ok(data) => {
            let filename = format!(
                "parallax-backup-{}.db",
                chrono::Utc::now().format("%Y%m%d-%H%M%S")
            );
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "system.backup_download",
                &filename,
                Some(&peer_addr.ip().to_string()),
                &format!("{} bytes", data.len()),
            )
            .await;
            (
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, "application/x-sqlite3".to_string()),
                    (
                        header::CONTENT_DISPOSITION,
                        format!("attachment; filename=\"{filename}\""),
                    ),
                ],
                data,
            )
                .into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct PatchProfileRequest {
    display_name: Option<String>,
    current_password: Option<String>,
    new_password: Option<String>,
}

async fn patch_own_profile(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<PatchProfileRequest>,
) -> Response {
    let mut new_pw_hash = None;
    if let Some(new_pw) = req.new_password.as_deref().filter(|p| !p.is_empty()) {
        if new_pw.len() < 8 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "new password must be at least 8 characters" })),
            )
                .into_response();
        }
        let Some(cur_pw) = req.current_password.as_deref() else {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "current_password is required to change password" })),
            )
                .into_response();
        };
        let Ok(Some(login_user)) = db::get_user_for_login(&state.db, &user.username).await else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        if !verify_password(cur_pw, &login_user.password_hash) {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "current password is incorrect" })),
            )
                .into_response();
        }
        match hash_password(new_pw) {
            Ok(h) => new_pw_hash = Some(h),
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }

    match db::update_user(
        &state.db,
        user.id,
        req.display_name.as_deref(),
        None,
        None,
        None,
        None,
        None,
        new_pw_hash.as_deref(),
    )
    .await
    {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "profile.update",
                &user.username,
                Some(&peer_addr.ip().to_string()),
                &format!("pw_changed={}", new_pw_hash.is_some()),
            )
            .await;
            Json(serde_json::json!({ "status": "updated" })).into_response()
        }
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn get_own_sessions(
    user: AuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let cur_hash = extract_cookie(&headers, SESSION_COOKIE_NAME).map(db::hash_token);
    match db::list_user_sessions(&state.db, user.id, cur_hash.as_deref()).await {
        Ok(list) => Json(list).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn revoke_other_own_sessions(
    user: AuthUser,
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Response {
    let cur_hash = extract_cookie(&headers, SESSION_COOKIE_NAME).map(db::hash_token);
    match db::revoke_other_user_sessions(&state.db, user.id, cur_hash.as_deref()).await {
        Ok(count) => Json(serde_json::json!({ "status": "revoked", "count": count })).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn get_own_api_keys(user: AuthUser, State(state): State<AppState>) -> Response {
    match db::list_user_api_keys(&state.db, user.id).await {
        Ok(keys) => Json(keys).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn post_own_api_key(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateApiKeyRequest>,
) -> Response {
    let requested = req.role.unwrap_or(user.role);
    let effective = requested.min(user.role);
    match db::create_api_key(&state.db, user.id, req.name.trim(), effective).await {
        Ok((record, raw_key)) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "api_key.create_own",
                &record.name,
                Some(&peer_addr.ip().to_string()),
                &format!("role={}", record.role.as_str()),
            )
            .await;
            (
                StatusCode::CREATED,
                Json(serde_json::json!({ "key": record, "token": raw_key })),
            )
                .into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_own_api_key(
    user: AuthUser,
    State(state): State<AppState>,
    Path(key_id): Path<Uuid>,
) -> Response {
    match db::delete_user_api_key(&state.db, user.id, key_id).await {
        Ok(true) => Json(serde_json::json!({ "status": "deleted" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

// ---------------------------------------------------------------------------
// RMM Extensions: Sparkline Batch History, Groups/Sites, Active Tunnels,
// Firing Alerts, Processes & Services, Power Actions
// ---------------------------------------------------------------------------

#[derive(serde::Serialize)]
struct NodeSparklineSeries {
    cpu: Vec<f32>,
    ram: Vec<f32>,
    net_rx: Vec<u64>,
    net_tx: Vec<u64>,
}

async fn get_all_nodes_history(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let nodes = match db::list_nodes(&state.db).await {
        Ok(n) => n,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let agents = state.agents.read().await;
    let mut map: HashMap<String, NodeSparklineSeries> = HashMap::new();

    for node in nodes.into_iter().filter(|n| user.can_access_node(&n.tags)) {
        if let Some(agent) = agents.get(&node.id) {
            let cpu = agent
                .telemetry_history
                .iter()
                .map(|t| t.cpu_usage_percent)
                .collect();
            let ram = agent
                .telemetry_history
                .iter()
                .map(|t| {
                    if t.memory_total_bytes > 0 {
                        ((t.memory_used_bytes as f64 / t.memory_total_bytes as f64) * 100.0) as f32
                    } else {
                        0.0
                    }
                })
                .collect();
            let net_rx = agent
                .telemetry_history
                .iter()
                .map(|t| t.net_rx_bytes_per_sec)
                .collect();
            let net_tx = agent
                .telemetry_history
                .iter()
                .map(|t| t.net_tx_bytes_per_sec)
                .collect();
            map.insert(
                node.id.to_string(),
                NodeSparklineSeries {
                    cpu,
                    ram,
                    net_rx,
                    net_tx,
                },
            );
        }
    }

    Json(map).into_response()
}

async fn get_sites(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let mut sites: Vec<_> = match db::list_sites(&state.db).await {
        Ok(s) => s
            .into_iter()
            .filter(|site| user.can_access_site(Some(site.id)))
            .collect(),
        Err(err) => {
            error!("list_sites failed: {err}");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let nodes = db::list_nodes(&state.db).await.unwrap_or_default();
    let netdevs = db::list_network_devices(&state.db).await.unwrap_or_default();
    let agents = state.agents.read().await;
    let nd_states = state.netdev_states.read().await;
    let firing = state.firing_alerts.read().await;

    for site in &mut sites {
        let s_nodes: Vec<_> = nodes
            .iter()
            .filter(|n| {
                n.site_id == Some(site.id)
                    && user.can_access_node_full(&n.tags, n.site_id.or(n.group_id))
            })
            .collect();
        site.total_nodes = s_nodes.len();
        let mut cpu_sum = 0.0f32;
        let mut cpu_cnt = 0usize;
        for n in &s_nodes {
            if let Some(a) = agents.get(&n.id) {
                site.online_nodes += 1;
                if let Some(ref t) = a.latest_telemetry {
                    cpu_sum += t.cpu_usage_percent;
                    cpu_cnt += 1;
                }
            }
        }
        site.avg_cpu = if cpu_cnt > 0 { cpu_sum / cpu_cnt as f32 } else { 0.0 };

        let s_node_ids: Vec<Uuid> = s_nodes.iter().map(|n| n.id).collect();
        site.firing_alerts = firing
            .iter()
            .filter(|f| s_node_ids.contains(&f.node_id))
            .count();

        let s_nd: Vec<_> = netdevs.iter().filter(|d| d.site_id == Some(site.id)).collect();
        site.total_network_devices = s_nd.len();
        site.online_network_devices = s_nd
            .iter()
            .filter(|d| nd_states.get(&d.id).map(|r| r.snapshot.online).unwrap_or(false))
            .count();

        // Compute 0..100 health score
        let total_assets = site.total_nodes + site.total_network_devices;
        let online_assets = site.online_nodes + site.online_network_devices;
        let base_score = if total_assets == 0 {
            100.0
        } else {
            (online_assets as f32 / total_assets as f32) * 100.0
        };
        let penalty = (site.firing_alerts as f32) * 15.0;
        site.health_score = (base_score - penalty).clamp(0.0, 100.0) as u8;
    }

    Json(sites).into_response()
}

#[derive(Deserialize)]
struct CreateSiteRequest {
    name: String,
    #[serde(default)]
    slug: Option<String>,
    #[serde(default)]
    icon: String,
    #[serde(default)]
    client_info: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    subnet_cidr: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    gateway_node_id: Option<Uuid>,
}

async fn post_site(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateSiteRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("sites.manage") {
        return resp;
    }
    if req.name.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "site name cannot be empty" })),
        )
            .into_response();
    }
    let info_str = if !req.client_info.trim().is_empty() {
        req.client_info.as_str()
    } else {
        req.description.as_str()
    };
    match db::create_site(
        &state.db,
        &req.name,
        req.slug.as_deref(),
        &req.icon,
        info_str,
        &req.subnet_cidr,
        &req.notes,
        req.gateway_node_id,
    )
    .await
    {
        Ok(site) => {
            // If a non-admin with `sites.manage` creates a site, automatically grant
            // them access to that site without exposing any other sites.
            if user.role != Role::Admin {
                let _ = db::grant_site_access_to_user(&state.db, user.id, site.id).await;
            }
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "site.create",
                &site.name,
                Some(&peer_addr.ip().to_string()),
                &format!("slug={}", site.slug),
            )
            .await;
            (StatusCode::CREATED, Json(site)).into_response()
        }
        Err(err) => {
            error!("create_site failed: {err}");
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "site name or slug already exists" })),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
struct PatchSiteRequest {
    name: Option<String>,
    slug: Option<String>,
    icon: Option<String>,
    client_info: Option<String>,
    subnet_cidr: Option<String>,
    notes: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    gateway_node_id: Option<Option<Uuid>>,
}

async fn patch_site(
    user: AuthUser,
    State(state): State<AppState>,
    Path(site_id): Path<Uuid>,
    Json(req): Json<PatchSiteRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("sites.manage") {
        return resp;
    }
    if user.role != Role::Admin && !user.can_access_site(Some(site_id)) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "access denied for this site" })),
        )
            .into_response();
    }
    match db::update_site(
        &state.db,
        site_id,
        req.name.as_deref(),
        req.slug.as_deref(),
        req.icon.as_deref(),
        req.client_info.as_deref(),
        req.subnet_cidr.as_deref(),
        req.notes.as_deref(),
        req.gateway_node_id,
    )
    .await
    {
        Ok(true) => Json(serde_json::json!({ "status": "updated" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(err) => {
            error!("update_site failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn remove_site(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(site_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("sites.manage") {
        return resp;
    }
    if user.role != Role::Admin && !user.can_access_site(Some(site_id)) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "access denied for this site" })),
        )
            .into_response();
    }
    match db::delete_site(&state.db, site_id).await {
        Ok(true) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "site.delete",
                &site_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                "site deleted",
            )
            .await;
            Json(serde_json::json!({ "status": "deleted" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(err) => {
            error!("delete_site failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn get_active_tunnels(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let tunnels: Vec<ActiveTunnelInfo> = state
        .active_tunnels
        .read()
        .await
        .values()
        .map(|entry| entry.info.clone())
        .collect();
    Json(tunnels).into_response()
}

async fn close_active_tunnel(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(tunnel_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    let entry = state.active_tunnels.write().await.remove(&tunnel_id);
    let Some(entry) = entry else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let _ = entry.close_tx.send(true);
    db::write_audit_log(
        &state.db,
        Some(user.id),
        &user.username,
        "tunnel.close",
        &entry.info.hostname,
        Some(&peer_addr.ip().to_string()),
        &format!(
            "tunnel_id={} target={}:{}",
            tunnel_id, entry.info.target_host, entry.info.target_port
        ),
    )
    .await;
    Json(serde_json::json!({ "status": "closed" })).into_response()
}

async fn get_firing_alerts(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let firing = state.firing_alerts.read().await.clone();
    Json(firing).into_response()
}

#[derive(Deserialize)]
struct ProcessesQuery {
    limit: Option<usize>,
}

async fn get_node_processes(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
    Query(query): Query<ProcessesQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };

    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_sysinfo.write().await.insert(request_id, tx);

    if agent
        .control_tx
        .send(ControlMessage::FetchProcessesAndServices {
            request_id,
            limit: Some(query.limit.unwrap_or(80).clamp(10, 200)),
        })
        .await
        .is_err()
    {
        state.pending_sysinfo.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }

    match timeout(Duration::from_secs(10), rx).await {
        Ok(Ok(data)) => Json(data).into_response(),
        _ => {
            state.pending_sysinfo.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out waiting for process list" })),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
struct KillProcessRequest {
    #[serde(default)]
    force: bool,
}

async fn kill_node_process(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path((node_id, pid)): Path<(Uuid, u32)>,
    Json(req): Json<KillProcessRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };

    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_actions.write().await.insert(request_id, tx);

    if agent
        .control_tx
        .send(ControlMessage::KillProcess {
            request_id,
            pid,
            force: req.force,
        })
        .await
        .is_err()
    {
        state.pending_actions.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }

    match timeout(Duration::from_secs(10), rx).await {
        Ok(Ok(outcome)) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "process.kill",
                &agent.hostname,
                Some(&peer_addr.ip().to_string()),
                &format!("pid={pid} force={} ok={}", req.force, outcome.success),
            )
            .await;
            let status = if outcome.success {
                StatusCode::OK
            } else {
                StatusCode::BAD_REQUEST
            };
            (
                status,
                Json(serde_json::json!({
                    "success": outcome.success,
                    "message": outcome.message,
                })),
            )
                .into_response()
        }
        _ => {
            state.pending_actions.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out waiting for kill result" })),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
struct ServiceActionRequest {
    unit: String,
    action: String,
}

async fn node_service_action(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Json(req): Json<ServiceActionRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };

    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_actions.write().await.insert(request_id, tx);

    if agent
        .control_tx
        .send(ControlMessage::ServiceAction {
            request_id,
            unit: req.unit.clone(),
            action: req.action.clone(),
        })
        .await
        .is_err()
    {
        state.pending_actions.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }

    match timeout(Duration::from_secs(15), rx).await {
        Ok(Ok(outcome)) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "service.action",
                &agent.hostname,
                Some(&peer_addr.ip().to_string()),
                &format!("unit={} action={} ok={}", req.unit, req.action, outcome.success),
            )
            .await;
            let status = if outcome.success {
                StatusCode::OK
            } else {
                StatusCode::BAD_REQUEST
            };
            (
                status,
                Json(serde_json::json!({
                    "success": outcome.success,
                    "message": outcome.message,
                })),
            )
                .into_response()
        }
        _ => {
            state.pending_actions.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out waiting for service action" })),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
struct PowerActionRequest {
    action: String,
}

async fn node_power_action(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
    Json(req): Json<PowerActionRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("nodes.manage") {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let agent = state.agents.read().await.get(&node_id).cloned();
    let Some(agent) = agent else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };

    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_actions.write().await.insert(request_id, tx);

    if agent
        .control_tx
        .send(ControlMessage::PowerAction {
            request_id,
            action: req.action.clone(),
        })
        .await
        .is_err()
    {
        state.pending_actions.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }

    match timeout(Duration::from_secs(10), rx).await {
        Ok(Ok(outcome)) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "node.power",
                &agent.hostname,
                Some(&peer_addr.ip().to_string()),
                &format!("action={} ok={}", req.action, outcome.success),
            )
            .await;
            let status = if outcome.success {
                StatusCode::OK
            } else {
                StatusCode::BAD_REQUEST
            };
            (
                status,
                Json(serde_json::json!({
                    "success": outcome.success,
                    "message": outcome.message,
                })),
            )
                .into_response()
        }
        _ => {
            state.pending_actions.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out waiting for power action" })),
            )
                .into_response()
        }
    }
}

// ---------------------------------------------------------------------------
// Agentless Network Devices (SNMPv2c / TP-Link TL-SG108E)
// ---------------------------------------------------------------------------

async fn get_network_devices(
    user: AuthUser,
    State(state): State<AppState>,
    Query(query): Query<SiteFilterQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    let devices = match db::list_network_devices(&state.db).await {
        Ok(d) => d,
        Err(err) => {
            error!("list_network_devices failed: {err}");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let runtime = state.netdev_states.read().await;
    let out: Vec<NetworkDeviceWithStatus> = devices
        .into_iter()
        .filter(|d| user.can_access_site(d.site_id.or(d.group_id)))
        .filter(|d| query.site_id.is_none() || d.site_id == query.site_id)
        .map(|device| {
            let rt = runtime.get(&device.id);
            NetworkDeviceWithStatus {
                snapshot: rt.map(|r| r.snapshot.clone()),
                history_rx_bps: rt
                    .map(|r| r.history.iter().map(|h| h.rx_bps).collect())
                    .unwrap_or_default(),
                history_tx_bps: rt
                    .map(|r| r.history.iter().map(|h| h.tx_bps).collect())
                    .unwrap_or_default(),
                device,
            }
        })
        .collect();
    Json(out).into_response()
}

#[derive(Deserialize)]
struct CreateNetworkDeviceRequest {
    name: String,
    #[serde(default = "default_netdev_type")]
    device_type: String,
    host: String,
    port: Option<u16>,
    group_id: Option<Uuid>,
    site_id: Option<Uuid>,
    #[serde(default)]
    snmp_community: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    notes: String,
}

fn default_netdev_type() -> String {
    "snmp".to_string()
}

async fn post_network_device(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateNetworkDeviceRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("netdev.manage") {
        return resp;
    }
    if req.name.trim().is_empty() || req.host.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "name and host are required" })),
        )
            .into_response();
    }
    let default_port = if req.device_type == "tplink_sg108e" {
        80
    } else {
        161
    };
    let port = req.port.unwrap_or(default_port);

    match db::create_network_device(
        &state.db,
        &req.name,
        &req.device_type,
        &req.host,
        port,
        req.site_id.or(req.group_id),
        &req.snmp_community,
        &req.username,
        &req.password,
        &req.notes,
    )
    .await
    {
        Ok(dev) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "netdev.create",
                &dev.name,
                Some(&peer_addr.ip().to_string()),
                &format!("type={} host={}:{}", dev.device_type, dev.host, dev.port),
            )
            .await;
            // Trigger immediate first poll in background
            let st = state.clone();
            let dev_clone = dev.clone();
            tokio::spawn(async move {
                netdev::poll_and_store_device(&st, &dev_clone).await;
            });
            (StatusCode::CREATED, Json(dev)).into_response()
        }
        Err(err) => {
            error!("create_network_device failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

#[derive(Deserialize)]
struct PatchNetworkDeviceRequest {
    name: Option<String>,
    host: Option<String>,
    port: Option<u16>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    group_id: Option<Option<Uuid>>,
    snmp_community: Option<String>,
    username: Option<String>,
    password: Option<String>,
    notes: Option<String>,
}

async fn patch_network_device(
    user: AuthUser,
    State(state): State<AppState>,
    Path(device_id): Path<Uuid>,
    Json(req): Json<PatchNetworkDeviceRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("netdev.manage") {
        return resp;
    }
    match db::update_network_device(
        &state.db,
        device_id,
        req.name.as_deref(),
        req.host.as_deref(),
        req.port,
        req.group_id,
        req.snmp_community.as_deref(),
        req.username.as_deref(),
        req.password.as_deref(),
        req.notes.as_deref(),
    )
    .await
    {
        Ok(true) => Json(serde_json::json!({ "status": "updated" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(err) => {
            error!("update_network_device failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn remove_network_device(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(device_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("netdev.manage") {
        return resp;
    }
    match db::delete_network_device(&state.db, device_id).await {
        Ok(true) => {
            state.netdev_states.write().await.remove(&device_id);
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "netdev.delete",
                &device_id.to_string(),
                Some(&peer_addr.ip().to_string()),
                "network device deleted",
            )
            .await;
            Json(serde_json::json!({ "status": "deleted" })).into_response()
        }
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(err) => {
            error!("delete_network_device failed: {err}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn poll_network_device_now(
    user: AuthUser,
    State(state): State<AppState>,
    Path(device_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    let Ok(Some(dev)) = db::get_network_device(&state.db, device_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let snap = netdev::poll_and_store_device(&state, &dev).await;
    Json(snap).into_response()
}

#[derive(Deserialize)]
struct SetPortRequest {
    enabled: bool,
}

async fn set_network_device_port(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path((device_id, port_num)): Path<(Uuid, u32)>,
    Json(req): Json<SetPortRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Admin) {
        return resp;
    }
    let Ok(Some(dev)) = db::get_network_device(&state.db, device_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match netdev::tplink_set_port_state(&dev, port_num, req.enabled).await {
        Ok(msg) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "netdev.port",
                &dev.name,
                Some(&peer_addr.ip().to_string()),
                &format!("port={port_num} enabled={}", req.enabled),
            )
            .await;
            let st = state.clone();
            let dev_clone = dev.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(500)).await;
                netdev::poll_and_store_device(&st, &dev_clone).await;
            });
            Json(serde_json::json!({ "success": true, "message": msg })).into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}


// ---------------------------------------------------------------------------
// OS Patch Management, Docker/Podman Containers, Subnet Discovery & Cron Jobs
// ---------------------------------------------------------------------------

async fn check_node_updates(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(agent) = state.agents.read().await.get(&node_id).cloned() else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };
    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_actions.write().await.insert(request_id, tx);
    if agent
        .control_tx
        .send(ControlMessage::CheckOsUpdates { request_id })
        .await
        .is_err()
    {
        state.pending_actions.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }
    match timeout(Duration::from_secs(30), rx).await {
        Ok(Ok(outcome)) => Json(serde_json::json!({
            "success": outcome.success,
            "message": outcome.message,
        }))
        .into_response(),
        _ => {
            state.pending_actions.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out checking updates" })),
            )
                .into_response()
        }
    }
}

async fn install_node_updates(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(node_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("updates.manage") {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(agent) = state.agents.read().await.get(&node_id).cloned() else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };
    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_actions.write().await.insert(request_id, tx);
    if agent
        .control_tx
        .send(ControlMessage::RunOsUpdates { request_id })
        .await
        .is_err()
    {
        state.pending_actions.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }
    match timeout(Duration::from_secs(180), rx).await {
        Ok(Ok(outcome)) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "node.os_update",
                &agent.hostname,
                Some(&peer_addr.ip().to_string()),
                &outcome.message,
            )
            .await;
            let status = if outcome.success {
                StatusCode::OK
            } else {
                StatusCode::BAD_REQUEST
            };
            (
                status,
                Json(serde_json::json!({
                    "success": outcome.success,
                    "message": outcome.message,
                })),
            )
                .into_response()
        }
        _ => {
            state.pending_actions.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "OS update still running or timed out" })),
            )
                .into_response()
        }
    }
}

async fn get_node_containers(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(agent) = state.agents.read().await.get(&node_id).cloned() else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };
    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_containers.write().await.insert(request_id, tx);
    if agent
        .control_tx
        .send(ControlMessage::FetchContainers { request_id })
        .await
        .is_err()
    {
        state.pending_containers.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }
    match timeout(Duration::from_secs(15), rx).await {
        Ok(Ok(data)) => Json(data).into_response(),
        _ => {
            state.pending_containers.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out fetching containers" })),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
struct ContainerActionRequest {
    action: String,
}

async fn node_container_action(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path((node_id, container_id)): Path<(Uuid, String)>,
    Json(req): Json<ContainerActionRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(agent) = state.agents.read().await.get(&node_id).cloned() else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };
    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_actions.write().await.insert(request_id, tx);
    if agent
        .control_tx
        .send(ControlMessage::ContainerAction {
            request_id,
            container_id: container_id.clone(),
            action: req.action.clone(),
        })
        .await
        .is_err()
    {
        state.pending_actions.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }
    match timeout(Duration::from_secs(20), rx).await {
        Ok(Ok(outcome)) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "container.action",
                &agent.hostname,
                Some(&peer_addr.ip().to_string()),
                &format!("container={} action={} ok={}", container_id, req.action, outcome.success),
            )
            .await;
            let status = if outcome.success {
                StatusCode::OK
            } else {
                StatusCode::BAD_REQUEST
            };
            (
                status,
                Json(serde_json::json!({
                    "success": outcome.success,
                    "message": outcome.message,
                })),
            )
                .into_response()
        }
        _ => {
            state.pending_actions.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out waiting for container action" })),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
struct ContainerLogsQuery {
    tail: Option<usize>,
}

async fn get_node_container_logs(
    user: AuthUser,
    State(state): State<AppState>,
    Path((node_id, container_id)): Path<(Uuid, String)>,
    Query(query): Query<ContainerLogsQuery>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(agent) = state.agents.read().await.get(&node_id).cloned() else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "node is offline" })),
        )
            .into_response();
    };
    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_logs.write().await.insert(request_id, tx);
    if agent
        .control_tx
        .send(ControlMessage::FetchContainerLogs {
            request_id,
            container_id,
            tail: Some(query.tail.unwrap_or(150).clamp(10, 500)),
        })
        .await
        .is_err()
    {
        state.pending_logs.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }
    match timeout(Duration::from_secs(15), rx).await {
        Ok(Ok(lines)) => Json(serde_json::json!({ "lines": lines })).into_response(),
        _ => {
            state.pending_logs.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "timed out fetching container logs" })),
            )
                .into_response()
        }
    }
}

#[derive(Deserialize)]
struct ScanSubnetRequest {
    subnet_cidr: Option<String>,
}

async fn scan_node_subnet(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
    Json(req): Json<ScanSubnetRequest>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Some(agent) = state.agents.read().await.get(&node_id).cloned() else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "scanner node is offline" })),
        )
            .into_response();
    };
    let request_id = Uuid::new_v4();
    let (tx, rx) = oneshot::channel();
    state.pending_scans.write().await.insert(request_id, tx);
    if agent
        .control_tx
        .send(ControlMessage::ScanSubnet {
            request_id,
            subnet_cidr: req.subnet_cidr,
        })
        .await
        .is_err()
    {
        state.pending_scans.write().await.remove(&request_id);
        return StatusCode::BAD_GATEWAY.into_response();
    }
    match timeout(Duration::from_secs(30), rx).await {
        Ok(Ok(result)) => Json(result).into_response(),
        _ => {
            state.pending_scans.write().await.remove(&request_id);
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({ "error": "subnet scan timed out" })),
            )
                .into_response()
        }
    }
}

async fn get_scheduled_jobs(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_scheduled_jobs(&state.db).await {
        Ok(jobs) => Json(jobs).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
struct CreateScheduledJobRequest {
    name: String,
    cron_expr: String,
    command: String,
    #[serde(default)]
    script_id: Option<Uuid>,
    #[serde(default)]
    target_tags: Vec<String>,
    #[serde(default)]
    target_node_ids: Vec<String>,
    #[serde(default)]
    site_id: Option<Uuid>,
    #[serde(default = "default_true")]
    run_if_offline: bool,
    #[serde(default)]
    schedule_kind: String,
    #[serde(default)]
    shell: String,
    #[serde(default)]
    timeout_secs: Option<u64>,
    #[serde(default)]
    signature: Option<String>,
}

async fn post_scheduled_job(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateScheduledJobRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("scripts.manage") {
        return resp;
    }
    if req.name.trim().is_empty() || req.command.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "name and command are required" })),
        )
            .into_response();
    }
    if req.cron_expr.split_whitespace().count() != 5 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "cron_expr must have 5 fields (min hour dom month dow)" })),
        )
            .into_response();
    }
    match db::create_scheduled_job(
        &state.db,
        &req.name,
        &req.cron_expr,
        &req.command,
        req.script_id,
        &req.target_tags,
        &req.target_node_ids,
        req.site_id,
        req.run_if_offline,
        &req.schedule_kind,
        &req.shell,
        req.timeout_secs.unwrap_or(120),
    )
    .await
    {
        Ok(job) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "cron.create",
                &job.name,
                Some(&peer_addr.ip().to_string()),
                &format!("cron='{}'", job.cron_expr),
            )
            .await;
            (StatusCode::CREATED, Json(job)).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct PatchScheduledJobRequest {
    enabled: bool,
}

async fn patch_scheduled_job(
    user: AuthUser,
    State(state): State<AppState>,
    Path(job_id): Path<Uuid>,
    Json(req): Json<PatchScheduledJobRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("scripts.manage") {
        return resp;
    }
    match db::set_scheduled_job_enabled(&state.db, job_id, req.enabled).await {
        Ok(true) => Json(serde_json::json!({ "status": "updated", "enabled": req.enabled })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_scheduled_job(
    user: AuthUser,
    State(state): State<AppState>,
    Path(job_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("scripts.manage") {
        return resp;
    }
    match db::delete_scheduled_job(&state.db, job_id).await {
        Ok(true) => Json(serde_json::json!({ "status": "deleted" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn run_scheduled_job_now(
    user: AuthUser,
    State(state): State<AppState>,
    Path(job_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    let Ok(jobs) = db::list_scheduled_jobs(&state.db).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let Some(job) = jobs.into_iter().find(|j| j.id == job_id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let count = scheduler::execute_scheduled_job(&state, &job).await;
    Json(serde_json::json!({ "status": "dispatched", "nodes": count })).into_response()
}

async fn reboot_network_device(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Path(device_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("netdev.manage") {
        return resp;
    }
    let Ok(Some(dev)) = db::get_network_device(&state.db, device_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match netdev::tplink_reboot(&dev).await {
        Ok(msg) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "netdev.reboot",
                &dev.name,
                Some(&peer_addr.ip().to_string()),
                "switch reboot requested",
            )
            .await;
            Json(serde_json::json!({ "success": true, "message": msg })).into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err.to_string() })),
        )
            .into_response(),
    }
}

// ---------------------------------------------------------------------------
// Pending Offline Queue ("Run when back online")
// ---------------------------------------------------------------------------

async fn get_pending_queue(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_pending_tasks(&state.db).await {
        Ok(tasks) => Json(tasks).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_pending_task(
    user: AuthUser,
    State(state): State<AppState>,
    Path(task_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    match db::cancel_pending_task(&state.db, task_id).await {
        Ok(true) => Json(serde_json::json!({ "status": "cancelled" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

// ---------------------------------------------------------------------------
// Tactical RMM Discrete Monitoring Checks (Service / Disk / Port / Script)
// ---------------------------------------------------------------------------

async fn get_checks(user: AuthUser, State(state): State<AppState>) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    match db::list_checks(&state.db).await {
        Ok(checks) => Json(checks).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct CreateCheckRequest {
    name: String,
    check_type: String,
    #[serde(default)]
    node_id: Option<Uuid>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    site_id: Option<Uuid>,
    target: String,
    #[serde(default)]
    script_id: Option<Uuid>,
    #[serde(default)]
    warn_threshold: Option<f64>,
    #[serde(default)]
    crit_threshold: Option<f64>,
    #[serde(default)]
    interval_secs: Option<i64>,
    #[serde(default)]
    auto_restart: bool,
}

async fn post_check(
    user: AuthUser,
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    Json(req): Json<CreateCheckRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("checks.manage") {
        return resp;
    }
    if let Some(nid) = req.node_id {
        if let Err(resp) = ensure_node_access(&state, &user, nid).await {
            return resp;
        }
    } else if user.role != Role::Admin && !user.can_access_site(req.site_id) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "access denied for target site" })),
        )
            .into_response();
    }
    if req.name.trim().is_empty() || (req.target.trim().is_empty() && req.script_id.is_none()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "name and target (or script_id) are required" })),
        )
            .into_response();
    }
    match db::create_check(
        &state.db,
        &req.name,
        &req.check_type,
        req.node_id,
        req.tag.as_deref(),
        req.site_id,
        &req.target,
        req.script_id,
        req.warn_threshold.unwrap_or(80.0),
        req.crit_threshold.unwrap_or(90.0),
        req.interval_secs.unwrap_or(300),
        req.auto_restart,
    )
    .await
    {
        Ok(chk) => {
            db::write_audit_log(
                &state.db,
                Some(user.id),
                &user.username,
                "check.create",
                &chk.name,
                Some(&peer_addr.ip().to_string()),
                &format!("type={} target={}", chk.check_type, chk.target),
            )
            .await;
            // Immediately evaluate check in background so UI sees fresh status quickly
            let st = state.clone();
            let cid = chk.id;
            tokio::spawn(async move {
                crate::checks::run_check_now(&st, cid).await;
            });
            (StatusCode::CREATED, Json(chk)).into_response()
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct PatchCheckRequest {
    enabled: bool,
}

async fn patch_check(
    user: AuthUser,
    State(state): State<AppState>,
    Path(check_id): Path<Uuid>,
    Json(req): Json<PatchCheckRequest>,
) -> Response {
    if let Err(resp) = user.require_permission("checks.manage") {
        return resp;
    }
    match db::set_check_enabled(&state.db, check_id, req.enabled).await {
        Ok(true) => Json(serde_json::json!({ "status": "updated", "enabled": req.enabled })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn remove_check(
    user: AuthUser,
    State(state): State<AppState>,
    Path(check_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require_permission("checks.manage") {
        return resp;
    }
    match db::delete_check(&state.db, check_id).await {
        Ok(true) => Json(serde_json::json!({ "status": "deleted" })).into_response(),
        Ok(false) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn trigger_check_now(
    user: AuthUser,
    State(state): State<AppState>,
    Path(check_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Operator) {
        return resp;
    }
    let evaluated = crate::checks::run_check_now(&state, check_id).await;
    Json(serde_json::json!({ "status": "ok", "evaluated": evaluated })).into_response()
}

async fn get_node_checks(
    user: AuthUser,
    State(state): State<AppState>,
    Path(node_id): Path<Uuid>,
) -> Response {
    if let Err(resp) = user.require(Role::Viewer) {
        return resp;
    }
    if let Err(resp) = ensure_node_access(&state, &user, node_id).await {
        return resp;
    }
    let Ok(nodes) = db::list_nodes(&state.db).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let Some(node) = nodes.into_iter().find(|n| n.id == node_id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match db::list_node_checks_with_status(&state.db, &node).await {
        Ok(list) => Json(list).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
