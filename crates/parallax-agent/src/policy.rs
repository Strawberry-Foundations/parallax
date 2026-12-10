//! Agent-local security policy loaded from `/etc/parallax/policy.toml` (Unix) or
//! `C:\ProgramData\Parallax\policy.toml` (Windows).
//!
//! The server and Web UI can NEVER modify this policy — they only receive a
//! read-only [`AgentPolicyReport`] in `AgentHello`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use parallax_core::{signing, AgentPolicyReport};
use serde::Deserialize;
use tracing::{error, info, warn};

#[allow(dead_code)]
pub const DEFAULT_POLICY_PATH_UNIX: &str = "/etc/parallax/policy.toml";
#[allow(dead_code)]
pub const DEFAULT_POLICY_PATH_WINDOWS: &str = r"C:\ProgramData\Parallax\policy.toml";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TerminalMode {
    /// Real OS login prompt (`/bin/login`).
    Login,
    /// Login shell as a fixed non-root user.
    User,
    /// Direct shell as the agent's own user (only safe if agent is unprivileged).
    Shell,
}

impl TerminalMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            TerminalMode::Login => "login",
            TerminalMode::User => "user",
            TerminalMode::Shell => "shell",
        }
    }

    fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "login" => Ok(TerminalMode::Login),
            "user" => Ok(TerminalMode::User),
            "shell" | "root" => Ok(TerminalMode::Shell),
            other => Err(format!(
                "invalid terminal.mode '{other}' (expected 'login', 'user', or 'shell')"
            )),
        }
    }
}

#[derive(Debug, Clone)]
pub struct TerminalPolicy {
    pub enabled: bool,
    pub mode: TerminalMode,
    pub user: Option<String>,
    pub shell: Option<String>,
    /// Seconds to keep a detached PTY alive for seamless reconnect/resume (`0` disables detach).
    pub detach_timeout_secs: u64,
}

#[derive(Debug, Clone)]
pub struct ScriptsPolicy {
    pub enabled: bool,
    pub allow_unsigned: bool,
    pub trusted_keys: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct FeaturesPolicy {
    pub file_manager: bool,
    pub tunnels: bool,
    pub remote_desktop: bool,
    pub processes_and_services: bool,
    pub containers: bool,
    pub power: bool,
    pub os_updates: bool,
    pub wol: bool,
    pub subnet_scan: bool,
    pub agent_logs: bool,
    pub agent_update: bool,
}

#[derive(Debug, Clone)]
pub struct AgentPolicy {
    pub source: String,
    pub error: Option<String>,
    pub terminal: TerminalPolicy,
    pub scripts: ScriptsPolicy,
    pub features: FeaturesPolicy,
}

impl AgentPolicy {
    /// Secure built-in defaults used when no policy file exists yet:
    /// - Terminal enabled in `login` mode (OS login prompt)
    /// - Scripts & self-healing disabled until explicitly enabled & keyed locally
    /// - Other management features enabled
    pub fn secure_defaults() -> Self {
        Self {
            source: "built-in defaults".to_string(),
            error: None,
            terminal: TerminalPolicy {
                enabled: true,
                mode: TerminalMode::Login,
                user: None,
                shell: None,
                detach_timeout_secs: 600,
            },
            scripts: ScriptsPolicy {
                enabled: false,
                allow_unsigned: false,
                trusted_keys: Vec::new(),
            },
            features: FeaturesPolicy {
                file_manager: true,
                tunnels: true,
                remote_desktop: true,
                processes_and_services: true,
                containers: true,
                power: true,
                os_updates: true,
                wol: true,
                subnet_scan: true,
                agent_logs: true,
                agent_update: true,
            },
        }
    }

    /// Fail-closed lockdown policy used if a policy file exists but is unreadable,
    /// has invalid syntax, or has insecure permissions.
    pub fn lockdown(source: String, reason: String) -> Self {
        Self {
            source,
            error: Some(reason),
            terminal: TerminalPolicy {
                enabled: false,
                mode: TerminalMode::Login,
                user: None,
                shell: None,
                detach_timeout_secs: 0,
            },
            scripts: ScriptsPolicy {
                enabled: false,
                allow_unsigned: false,
                trusted_keys: Vec::new(),
            },
            features: FeaturesPolicy {
                file_manager: false,
                tunnels: false,
                remote_desktop: false,
                processes_and_services: false,
                containers: false,
                power: false,
                os_updates: false,
                wol: false,
                subnet_scan: false,
                agent_logs: true,
                agent_update: false,
            },
        }
    }

    pub fn to_report(&self) -> AgentPolicyReport {
        let mut features = BTreeMap::new();
        features.insert("file_manager".to_string(), self.features.file_manager);
        features.insert("tunnels".to_string(), self.features.tunnels);
        features.insert("remote_desktop".to_string(), self.features.remote_desktop);
        features.insert(
            "processes_and_services".to_string(),
            self.features.processes_and_services,
        );
        features.insert("containers".to_string(), self.features.containers);
        features.insert("power".to_string(), self.features.power);
        features.insert("os_updates".to_string(), self.features.os_updates);
        features.insert("wol".to_string(), self.features.wol);
        features.insert("subnet_scan".to_string(), self.features.subnet_scan);
        features.insert("agent_logs".to_string(), self.features.agent_logs);
        features.insert("agent_update".to_string(), self.features.agent_update);

        AgentPolicyReport {
            source: self.source.clone(),
            error: self.error.clone(),
            terminal_enabled: self.terminal.enabled,
            terminal_mode: self.terminal.mode.as_str().to_string(),
            terminal_user: self.terminal.user.clone(),
            scripts_enabled: self.scripts.enabled,
            scripts_allow_unsigned: self.scripts.allow_unsigned,
            trusted_keys: self.scripts.trusted_keys.clone(),
            features,
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawPolicyFile {
    #[serde(default)]
    terminal: RawTerminal,
    #[serde(default)]
    scripts: RawScripts,
    #[serde(default)]
    features: RawFeatures,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawTerminal {
    enabled: Option<bool>,
    mode: Option<String>,
    user: Option<String>,
    shell: Option<String>,
    detach_timeout_secs: Option<u64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawScripts {
    enabled: Option<bool>,
    allow_unsigned: Option<bool>,
    #[serde(default)]
    trusted_keys: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawFeatures {
    file_manager: Option<bool>,
    tunnels: Option<bool>,
    remote_desktop: Option<bool>,
    processes_and_services: Option<bool>,
    containers: Option<bool>,
    power: Option<bool>,
    os_updates: Option<bool>,
    wol: Option<bool>,
    subnet_scan: Option<bool>,
    agent_logs: Option<bool>,
    agent_update: Option<bool>,
}

pub fn resolve_policy_path(explicit: Option<&Path>) -> PathBuf {
    if let Some(p) = explicit {
        return p.to_path_buf();
    }
    #[cfg(windows)]
    {
        PathBuf::from(DEFAULT_POLICY_PATH_WINDOWS)
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(DEFAULT_POLICY_PATH_UNIX)
    }
}

#[cfg(unix)]
fn verify_file_permissions(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::MetadataExt;

    let is_root = unsafe { libc::geteuid() == 0 };
    if !is_root {
        return Ok(());
    }
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("failed to stat policy file '{}': {e}", path.display()))?;
    if meta.uid() != 0 {
        return Err(format!(
            "policy file '{}' must be owned by root (uid 0), found uid {}",
            path.display(),
            meta.uid()
        ));
    }
    let mode = meta.mode() & 0o777;
    if (mode & 0o022) != 0 {
        return Err(format!(
            "policy file '{}' is group- or world-writable (mode {:04o}); run `chmod 600 {}`",
            path.display(),
            mode,
            path.display()
        ));
    }
    Ok(())
}

#[cfg(not(unix))]
fn verify_file_permissions(_path: &Path) -> Result<(), String> {
    Ok(())
}

pub fn load_policy(path: &Path) -> AgentPolicy {
    if !path.exists() {
        info!(
            path = %path.display(),
            "no local policy file found; using secure built-in defaults (terminal=login, scripts=disabled)"
        );
        return AgentPolicy::secure_defaults();
    }

    let source = path.display().to_string();
    if let Err(reason) = verify_file_permissions(path) {
        error!(path = %source, "{reason} — entering fail-closed lockdown");
        return AgentPolicy::lockdown(source, reason);
    }

    let raw_text = match std::fs::read_to_string(path) {
        Ok(s) => s,
        Err(err) => {
            let reason = format!("failed to read policy file: {err}");
            error!(path = %source, "{reason} — entering fail-closed lockdown");
            return AgentPolicy::lockdown(source, reason);
        }
    };

    match parse_policy_str(&raw_text, source.clone()) {
        Ok(pol) => {
            info!(
                path = %source,
                terminal_enabled = pol.terminal.enabled,
                terminal_mode = %pol.terminal.mode.as_str(),
                scripts_enabled = pol.scripts.enabled,
                trusted_keys = pol.scripts.trusted_keys.len(),
                "loaded agent-local security policy"
            );
            pol
        }
        Err(reason) => {
            error!(path = %source, "{reason} — entering fail-closed lockdown");
            AgentPolicy::lockdown(source, reason)
        }
    }
}

pub fn parse_policy_str(raw_text: &str, source: String) -> Result<AgentPolicy, String> {
    let parsed: RawPolicyFile =
        toml::from_str(raw_text).map_err(|e| format!("invalid policy TOML: {e}"))?;

    let defaults = AgentPolicy::secure_defaults();
    let mode = match parsed.terminal.mode {
        Some(ref m) => TerminalMode::parse(m)?,
        None => defaults.terminal.mode,
    };

    let user = parsed
        .terminal
        .user
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty());
    if mode == TerminalMode::User && user.is_none() {
        return Err("terminal.mode = 'user' requires terminal.user to be set".to_string());
    }

    let shell = parsed
        .terminal
        .shell
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let mut trusted_keys = Vec::new();
    for key in parsed.scripts.trusted_keys {
        let trimmed = key.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        signing::decode_public_key(&trimmed)
            .map_err(|e| format!("invalid entry in scripts.trusted_keys: {e}"))?;
        trusted_keys.push(trimmed);
    }

    let scripts_enabled = parsed.scripts.enabled.unwrap_or(defaults.scripts.enabled);
    let allow_unsigned = parsed
        .scripts
        .allow_unsigned
        .unwrap_or(defaults.scripts.allow_unsigned);
    if scripts_enabled && !allow_unsigned && trusted_keys.is_empty() {
        warn!("scripts.enabled = true with allow_unsigned = false, but scripts.trusted_keys is empty; all scripts will be rejected until a public key is added");
    }

    Ok(AgentPolicy {
        source,
        error: None,
        terminal: TerminalPolicy {
            enabled: parsed.terminal.enabled.unwrap_or(defaults.terminal.enabled),
            mode,
            user,
            shell,
            detach_timeout_secs: parsed
                .terminal
                .detach_timeout_secs
                .unwrap_or(defaults.terminal.detach_timeout_secs)
                .min(86400),
        },
        scripts: ScriptsPolicy {
            enabled: scripts_enabled,
            allow_unsigned,
            trusted_keys,
        },
        features: FeaturesPolicy {
            file_manager: parsed
                .features
                .file_manager
                .unwrap_or(defaults.features.file_manager),
            tunnels: parsed.features.tunnels.unwrap_or(defaults.features.tunnels),
            remote_desktop: parsed
                .features
                .remote_desktop
                .unwrap_or(defaults.features.remote_desktop),
            processes_and_services: parsed
                .features
                .processes_and_services
                .unwrap_or(defaults.features.processes_and_services),
            containers: parsed
                .features
                .containers
                .unwrap_or(defaults.features.containers),
            power: parsed.features.power.unwrap_or(defaults.features.power),
            os_updates: parsed
                .features
                .os_updates
                .unwrap_or(defaults.features.os_updates),
            wol: parsed.features.wol.unwrap_or(defaults.features.wol),
            subnet_scan: parsed
                .features
                .subnet_scan
                .unwrap_or(defaults.features.subnet_scan),
            agent_logs: parsed
                .features
                .agent_logs
                .unwrap_or(defaults.features.agent_logs),
            agent_update: parsed
                .features
                .agent_update
                .unwrap_or(defaults.features.agent_update),
        },
    })
}

pub const DEFAULT_POLICY_TEMPLATE: &str = r#"# Parallax Agent Local Security Policy
# Only editable locally by root (chmod 600, owned by root).
# The Parallax server and Web UI can only view this policy (read-only).

[terminal]
enabled = true
# "login" = real OS login prompt (/bin/login) [recommended]
# "user"  = login shell as a specific local user (requires `user = "..."`)
# "shell" = direct shell as the agent process user (DANGEROUS if agent runs as root)
mode = "login"
# Keep detached PTY sessions alive for seamless reconnect (0 = terminate immediately on disconnect)
detach_timeout_secs = 600
# user = "ops"
# shell = "/bin/bash"

[scripts]
# Disabled by default. Enable and add at least one Ed25519 public key
# generated with `parallax-cli keygen` to allow signed scripts & self-healing.
enabled = false
# Only set to true in isolated lab environments (allows unsigned scripts from server).
allow_unsigned = false
# Base64-encoded Ed25519 public keys trusted to sign scripts.
trusted_keys = []

[features]
file_manager = true
tunnels = true
remote_desktop = true
processes_and_services = true
containers = true
power = true
os_updates = true
wol = true
subnet_scan = true
agent_logs = true
agent_update = true
"#;

pub fn write_default_policy_file(path: &Path) -> anyhow::Result<()> {
    if path.exists() {
        anyhow::bail!("policy file already exists at {}", path.display());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, DEFAULT_POLICY_TEMPLATE)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// Automatically creates `/etc/parallax/policy.toml` (mode `0600`) on startup if it
/// does not exist yet and the agent has permission (root on Unix).
pub fn ensure_default_policy_file(path: &Path) {
    if path.exists() {
        return;
    }
    #[cfg(unix)]
    {
        let is_root = unsafe { libc::geteuid() == 0 };
        if !is_root {
            return;
        }
    }
    match write_default_policy_file(path) {
        Ok(()) => info!(path = %path.display(), "created default local policy file"),
        Err(err) => warn!(path = %path.display(), "could not auto-create default policy file: {err:#}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_template_parses_cleanly() {
        let pol = parse_policy_str(DEFAULT_POLICY_TEMPLATE, "test".into()).unwrap();
        assert!(pol.terminal.enabled);
        assert_eq!(pol.terminal.mode, TerminalMode::Login);
        assert!(!pol.scripts.enabled);
        assert!(!pol.scripts.allow_unsigned);
        assert!(pol.features.file_manager);
        assert!(pol.features.tunnels);
    }

    #[test]
    fn rejects_unknown_keys_and_invalid_mode() {
        assert!(parse_policy_str("[terminal]\nmode = 'bogus'\n", "t".into()).is_err());
        assert!(parse_policy_str("[terminal]\nmode = 'user'\n", "t".into()).is_err());
        assert!(parse_policy_str("[terminal]\nunknown_key = true\n", "t".into()).is_err());
        assert!(parse_policy_str("[scripts]\ntrusted_keys = ['not-a-key']\n", "t".into()).is_err());
    }
}
