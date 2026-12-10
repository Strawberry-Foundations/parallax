//! Offline Ed25519 signatures for scripts.
//!
//! Threat model: a compromised server / Web UI must not be able to make an agent
//! execute *new* code. Scripts are therefore signed offline by an administrator
//! (`parallax-cli sign`) with a private key that never touches the server. Agents
//! only know the matching public key(s) from their local, root-owned policy file.

use aws_lc_rs::signature::{UnparsedPublicKey, ED25519};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;

use crate::protocol::script_signing_message;

/// Ed25519 public keys are exactly 32 bytes.
pub const ED25519_PUBLIC_KEY_LEN: usize = 32;
/// Ed25519 signatures are exactly 64 bytes.
pub const ED25519_SIGNATURE_LEN: usize = 64;

/// Decodes a base64 public key and checks its length.
pub fn decode_public_key(b64: &str) -> Result<Vec<u8>, String> {
    let raw = B64
        .decode(b64.trim())
        .map_err(|e| format!("invalid base64 public key: {e}"))?;
    if raw.len() != ED25519_PUBLIC_KEY_LEN {
        return Err(format!(
            "invalid Ed25519 public key length {} (expected {ED25519_PUBLIC_KEY_LEN})",
            raw.len()
        ));
    }
    Ok(raw)
}

/// Short, human friendly key identifier (hex of the first 8 key bytes) for UIs/logs.
/// Public keys are uniformly random, so a prefix is a fine short identifier.
pub fn key_id(b64: &str) -> String {
    match decode_public_key(b64) {
        Ok(raw) => raw.iter().take(8).map(|b| format!("{b:02x}")).collect(),
        Err(_) => "invalid".to_string(),
    }
}

/// Verifies `signature_b64` for (`shell`, `command`) against any of the trusted keys.
/// Returns the index of the key that matched.
pub fn verify_script_signature(
    trusted_keys: &[String],
    shell: Option<&str>,
    command: &str,
    signature_b64: &str,
) -> Result<usize, String> {
    if trusted_keys.is_empty() {
        return Err("no trusted signing keys configured in the local policy".to_string());
    }
    let sig = B64
        .decode(signature_b64.trim())
        .map_err(|e| format!("invalid base64 signature: {e}"))?;
    if sig.len() != ED25519_SIGNATURE_LEN {
        return Err(format!(
            "invalid signature length {} (expected {ED25519_SIGNATURE_LEN})",
            sig.len()
        ));
    }
    let msg = script_signing_message(shell, command);
    for (idx, key_b64) in trusted_keys.iter().enumerate() {
        let Ok(key) = decode_public_key(key_b64) else {
            continue;
        };
        if UnparsedPublicKey::new(&ED25519, &key)
            .verify(&msg, &sig)
            .is_ok()
        {
            return Ok(idx);
        }
    }
    Err("signature does not match any trusted key (script content or shell changed?)".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::rand::SystemRandom;
    use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};

    fn keypair() -> Ed25519KeyPair {
        let rng = SystemRandom::new();
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng).unwrap();
        Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
    }

    #[test]
    fn roundtrip_and_tamper_detection() {
        let kp = keypair();
        let pk = B64.encode(kp.public_key().as_ref());
        let cmd = "systemctl restart nginx";
        let sig = B64.encode(kp.sign(&script_signing_message(Some("bash"), cmd)).as_ref());
        let keys = vec![pk];

        assert_eq!(verify_script_signature(&keys, Some("bash"), cmd, &sig), Ok(0));
        // Alias normalisation: "BASH " is the same interpreter.
        assert!(verify_script_signature(&keys, Some("BASH "), cmd, &sig).is_ok());
        // Changed command / interpreter must fail.
        assert!(verify_script_signature(&keys, Some("bash"), "rm -rf /", &sig).is_err());
        assert!(verify_script_signature(&keys, Some("python"), cmd, &sig).is_err());
        // Unknown key must fail.
        let other = B64.encode(keypair().public_key().as_ref());
        assert!(verify_script_signature(&[other], Some("bash"), cmd, &sig).is_err());
        assert!(verify_script_signature(&[], Some("bash"), cmd, &sig).is_err());
    }
}
