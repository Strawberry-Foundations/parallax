use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use rand::RngCore;
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use totp_rs::{Algorithm, Secret, TOTP};
use uuid::Uuid;

use crate::db;
use crate::state::AppState;

pub const SESSION_COOKIE_NAME: &str = "parallax_session";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Viewer = 1,
    Operator = 2,
    Admin = 3,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Viewer => "viewer",
            Role::Operator => "operator",
            Role::Admin => "admin",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.to_ascii_lowercase().as_str() {
            "admin" => Role::Admin,
            "operator" => Role::Operator,
            _ => Role::Viewer,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthUser {
    pub id: Uuid,
    pub username: String,
    pub display_name: String,
    pub role: Role,
    pub allowed_tags: Vec<String>,
    pub totp_enabled: bool,
    pub auth_method: &'static str,
}

impl AuthUser {
    pub fn require(&self, minimum: Role) -> Result<(), Response> {
        if self.role >= minimum {
            Ok(())
        } else {
            Err((
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({
                    "error": format!("insufficient role: requires '{}'", minimum.as_str())
                })),
            )
                .into_response())
        }
    }

    /// Checks whether this user is allowed to access a node with the given tags.
    /// Admins or users with empty `allowed_tags` have fleet-wide access.
    pub fn can_access_node(&self, node_tags: &[String]) -> bool {
        if self.role == Role::Admin || self.allowed_tags.is_empty() {
            return true;
        }
        node_tags.iter().any(|t| self.allowed_tags.contains(t))
    }
}

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    let mut salt_bytes = [0u8; 16];
    rand::rng().fill_bytes(&mut salt_bytes);
    let salt = SaltString::encode_b64(&salt_bytes)
        .map_err(|e| anyhow::anyhow!("salt encoding failed: {e}"))?;
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| anyhow::anyhow!("argon2 hashing failed: {e}"))?
        .to_string();
    Ok(hash)
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

pub fn build_totp(username: &str, secret_base32: &str) -> anyhow::Result<TOTP> {
    let secret = Secret::Encoded(secret_base32.to_string())
        .to_bytes()
        .map_err(|e| anyhow::anyhow!("invalid TOTP base32 secret: {e}"))?;
    let totp = TOTP::new(
        Algorithm::SHA1,
        6,
        1,
        30,
        secret,
        Some("Parallax".to_string()),
        username.to_string(),
    )
    .map_err(|e| anyhow::anyhow!("failed to construct TOTP: {e}"))?;
    Ok(totp)
}

pub fn generate_totp_setup(username: &str) -> anyhow::Result<(String, String, String)> {
    let secret = Secret::generate_secret();
    let secret_base32 = secret.to_encoded().to_string();
    let totp = build_totp(username, &secret_base32)?;
    let otpauth_url = totp.get_url();
    let qr_base64 = totp
        .get_qr_base64()
        .map_err(|e| anyhow::anyhow!("failed to generate TOTP QR code: {e}"))?;
    Ok((secret_base32, otpauth_url, qr_base64))
}

pub fn verify_totp_code(username: &str, secret_base32: &str, code: &str) -> bool {
    let cleaned: String = code.chars().filter(|c| c.is_ascii_digit()).collect();
    if cleaned.len() != 6 {
        return false;
    }
    let Ok(totp) = build_totp(username, secret_base32) else {
        return false;
    };
    totp.check_current(&cleaned).unwrap_or(false)
}

pub fn extract_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let cookie_header = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim() == name {
                return Some(v.trim());
            }
        }
    }
    None
}

pub fn extract_bearer(headers: &HeaderMap) -> Option<&str> {
    let val = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    val.strip_prefix("Bearer ")
        .or_else(|| val.strip_prefix("bearer "))
}

pub fn build_session_cookie(token: &str, secure: bool, max_age_secs: i64) -> String {
    let secure_attr = if secure { "; Secure" } else { "" };
    format!(
        "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age_secs}{secure_attr}"
    )
}

pub fn build_clear_session_cookie(secure: bool) -> String {
    build_session_cookie("", secure, 0)
}

pub async fn resolve_auth_user(state: &AppState, headers: &HeaderMap) -> Option<AuthUser> {
    // 1. Try API Key via Authorization: Bearer <key>
    if let Some(bearer) = extract_bearer(headers) {
        if let Ok(Some(user)) = db::authenticate_api_key(&state.db, bearer).await {
            return Some(user);
        }
    }

    // 2. Try Session Cookie
    if let Some(session_token) = extract_cookie(headers, SESSION_COOKIE_NAME) {
        if !session_token.is_empty() {
            if let Ok(Some(user)) = db::authenticate_session(&state.db, session_token).await {
                return Some(user);
            }
        }
    }

    None
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Some(user) = resolve_auth_user(state, &parts.headers).await {
            return Ok(user);
        }

        Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "authentication required" })),
        )
            .into_response())
    }
}
