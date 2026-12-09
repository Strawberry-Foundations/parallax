use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::Argon2;
use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use totp_rs::{Algorithm, Builder, Secret, Totp};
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
    /// `None` = unrestricted (all sites). `Some(ids)` = restricted to ONLY those site IDs (`Some([])` = no sites).
    pub allowed_site_ids: Option<Vec<Uuid>>,
    /// Fine-grained delegated permissions granted to non-admins (e.g. `enrollment.manage`, `checks.manage`).
    pub extra_permissions: Vec<String>,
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

    /// Returns `true` for admins or when the user has been explicitly granted `perm`.
    pub fn has_permission(&self, perm: &str) -> bool {
        self.role == Role::Admin || self.extra_permissions.iter().any(|p| p == perm)
    }

    /// Requires either `Role::Admin` or the specific delegated permission scope `perm`.
    pub fn require_permission(&self, perm: &str) -> Result<(), Response> {
        if self.has_permission(perm) {
            Ok(())
        } else {
            Err((
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({
                    "error": format!("insufficient permission: requires admin or '{perm}'")
                })),
            )
                .into_response())
        }
    }

    /// Checks whether this user is allowed to access a given site (or unassigned node when `site_id` is `None`).
    /// Admins or users with `allowed_site_ids == None` have unrestricted site access.
    pub fn can_access_site(&self, site_id: Option<Uuid>) -> bool {
        if self.role == Role::Admin {
            return true;
        }
        match &self.allowed_site_ids {
            None => true,
            Some(allowed) => match site_id {
                Some(sid) => allowed.contains(&sid),
                None => false,
            },
        }
    }

    /// Checks whether this user is allowed to access a node with the given tags.
    /// Admins or users with empty `allowed_tags` have fleet-wide tag access.
    pub fn can_access_node(&self, node_tags: &[String]) -> bool {
        if self.role == Role::Admin || self.allowed_tags.is_empty() {
            return true;
        }
        node_tags.iter().any(|t| self.allowed_tags.contains(t))
    }

    /// Combined site-scope AND tag-scope access check for a node.
    pub fn can_access_node_full(&self, node_tags: &[String], node_site_id: Option<Uuid>) -> bool {
        self.can_access_site(node_site_id) && self.can_access_node(node_tags)
    }
}

pub fn hash_password(password: &str) -> anyhow::Result<String> {
    let hash = Argon2::default()
        .hash_password(password.as_bytes())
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

pub fn build_totp(username: &str, secret_base32: &str) -> anyhow::Result<Totp> {
    let secret = Secret::try_from_base32(secret_base32)
        .map_err(|e| anyhow::anyhow!("invalid TOTP base32 secret: {e}"))?;
    let totp = Builder::new()
        .with_algorithm(Algorithm::SHA1)
        .with_digits(6)
        .with_skew(1)
        .with_step_duration(30)
        .with_secret(secret)
        .with_issuer(Some("Parallax"))
        .with_account_name(username)
        .build()
        .map_err(|e| anyhow::anyhow!("failed to construct TOTP: {e}"))?;
    Ok(totp)
}

pub fn generate_totp_setup(username: &str) -> anyhow::Result<(String, String, String)> {
    let secret = Secret::generate();
    let secret_base32 = secret.to_base32();
    let totp = build_totp(username, &secret_base32)?;
    let otpauth_url = totp
        .to_url()
        .map_err(|e| anyhow::anyhow!("failed to generate TOTP URL: {e}"))?;
    let qr_base64 = totp
        .to_qr_base64()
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
    totp.check_current(&cleaned).is_some()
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
