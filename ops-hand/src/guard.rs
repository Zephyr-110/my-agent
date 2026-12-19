use crate::config::{HandConfig, L3RuleConfig, hmac_secret_fingerprint, normalize_secret};
use crate::protocol::canonical_json;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::Utc;
use hmac::{Hmac, Mac};
use lru::LruCache;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::num::NonZeroUsize;
use std::sync::Mutex;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct HmacTokenPayload {
    pub req_id: String,
    pub action: String,
    pub params_sha256: String,
    pub exp: i64,
    pub nonce: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GuardDecision {
    Allowed,
    RequiresApproval { rule: String, message: String },
    InvalidToken { message: String },
    Denied { code: String, message: String },
}

pub const MAX_SERVICE_STATUS_UNITS: usize = 10;
pub const DEFAULT_SERVICE_LOGS_LINES: u32 = 50;
pub const MIN_SERVICE_LOGS_LINES: u32 = 1;
pub const MAX_SERVICE_LOGS_LINES: u32 = 100;
pub const MAX_SERVICE_LOGS_SINCE_LEN: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedServiceLogsParams {
    pub unit: String,
    pub lines: u32,
    pub since: Option<String>,
}

pub fn is_valid_journal_since(since: &str) -> bool {
    if since.is_empty()
        || since.len() > MAX_SERVICE_LOGS_SINCE_LEN
        || since.trim().is_empty()
        || since.starts_with('-')
        || since.trim_start().starts_with('-')
    {
        return false;
    }
    since
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'_' | b':' | b'+' | b'.' | b'-'))
}

pub fn extract_service_logs_params(
    params: &Value,
    allowed_units: &[String],
) -> Result<ValidatedServiceLogsParams, (&'static str, String)> {
    let Some(map) = params.as_object() else {
        return Err((
            "INVALID_PARAMS",
            "sys.service_logs params must be a JSON object".to_string(),
        ));
    };

    for key in map.keys() {
        if !matches!(key.as_str(), "unit" | "lines" | "since") {
            return Err((
                "INVALID_PARAMS",
                format!("Unsupported parameter '{}' for sys.service_logs", key),
            ));
        }
    }

    let Some(unit_val) = map.get("unit") else {
        return Err((
            "INVALID_PARAMS",
            "'unit' is required for sys.service_logs".to_string(),
        ));
    };
    let Some(unit) = unit_val.as_str() else {
        return Err((
            "INVALID_PARAMS",
            "'unit' must be a string for sys.service_logs".to_string(),
        ));
    };
    if !is_valid_systemd_unit_name(unit) {
        return Err(("FORBIDDEN", format!("Invalid systemd unit name '{}'", unit)));
    }
    if !allowed_units.iter().any(|allowed| allowed == unit) {
        return Err((
            "FORBIDDEN",
            format!(
                "Systemd unit '{}' is not in allowed_systemd_units allowlist",
                unit
            ),
        ));
    }

    let lines = match map.get("lines") {
        None | Some(Value::Null) => DEFAULT_SERVICE_LOGS_LINES,
        Some(val) => {
            let Some(n) = val.as_u64() else {
                return Err((
                    "INVALID_PARAMS",
                    format!(
                        "'lines' must be a positive integer between {} and {}",
                        MIN_SERVICE_LOGS_LINES, MAX_SERVICE_LOGS_LINES
                    ),
                ));
            };
            if n < u64::from(MIN_SERVICE_LOGS_LINES) || n > u64::from(MAX_SERVICE_LOGS_LINES) {
                return Err((
                    "INVALID_PARAMS",
                    format!(
                        "'lines' must be between {} and {}",
                        MIN_SERVICE_LOGS_LINES, MAX_SERVICE_LOGS_LINES
                    ),
                ));
            }
            n as u32
        }
    };

    let since = match map.get("since") {
        None | Some(Value::Null) => None,
        Some(val) => {
            let Some(s) = val.as_str() else {
                return Err((
                    "INVALID_PARAMS",
                    "'since' must be a string for sys.service_logs".to_string(),
                ));
            };
            if !is_valid_journal_since(s) {
                return Err((
                    "INVALID_PARAMS",
                    "'since' must be 1..=32 chars of [0-9a-zA-Z _:+.-] and must not start with '-'"
                        .to_string(),
                ));
            }
            Some(s.to_string())
        }
    };

    Ok(ValidatedServiceLogsParams {
        unit: unit.to_string(),
        lines,
        since,
    })
}

pub fn is_valid_systemd_unit_name(unit: &str) -> bool {
    !unit.is_empty()
        && !unit.starts_with('-')
        && !unit.contains("..")
        && unit
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'@' | b'.' | b'_' | b'-'))
}

pub fn extract_requested_systemd_units(
    params: &Value,
    allowed_units: &[String],
) -> Result<Vec<String>, (&'static str, String)> {
    let mut raw_units: Vec<String> = Vec::new();
    match params {
        Value::Null => {}
        Value::Object(map) => {
            if let Some(unit_val) = map.get("unit")
                && !unit_val.is_null()
            {
                let Some(unit_str) = unit_val.as_str() else {
                    return Err(("BAD_REQUEST", "'unit' must be a string".to_string()));
                };
                raw_units.push(unit_str.to_string());
            }
            if let Some(units_val) = map.get("units")
                && !units_val.is_null()
            {
                let Some(arr) = units_val.as_array() else {
                    return Err((
                        "BAD_REQUEST",
                        "'units' must be an array of strings".to_string(),
                    ));
                };
                for item in arr {
                    let Some(unit_str) = item.as_str() else {
                        return Err((
                            "BAD_REQUEST",
                            "Every entry in 'units' must be a string".to_string(),
                        ));
                    };
                    raw_units.push(unit_str.to_string());
                }
            }
        }
        _ => {
            return Err((
                "BAD_REQUEST",
                "sys.service_status params must be a JSON object".to_string(),
            ));
        }
    }

    if raw_units.is_empty() {
        let defaults: Vec<String> = allowed_units
            .iter()
            .take(MAX_SERVICE_STATUS_UNITS)
            .cloned()
            .collect();
        for unit in &defaults {
            if !is_valid_systemd_unit_name(unit) {
                return Err((
                    "FORBIDDEN",
                    format!("Configured systemd unit '{}' has invalid characters", unit),
                ));
            }
        }
        return Ok(defaults);
    }

    if raw_units.len() > MAX_SERVICE_STATUS_UNITS {
        return Err((
            "BAD_REQUEST",
            format!(
                "At most {} systemd units may be queried per request",
                MAX_SERVICE_STATUS_UNITS
            ),
        ));
    }

    let mut deduped: Vec<String> = Vec::with_capacity(raw_units.len());
    for unit in raw_units {
        if !is_valid_systemd_unit_name(&unit) {
            return Err(("FORBIDDEN", format!("Invalid systemd unit name '{}'", unit)));
        }
        if !allowed_units.iter().any(|allowed| allowed == &unit) {
            return Err((
                "FORBIDDEN",
                format!(
                    "Systemd unit '{}' is not in allowed_systemd_units allowlist",
                    unit
                ),
            ));
        }
        if !deduped.contains(&unit) {
            deduped.push(unit);
        }
    }

    Ok(deduped)
}

struct CompiledRule {
    name: String,
    description: String,
    regex: Regex,
}

pub struct SecurityGuard {
    hmac_secret: Vec<u8>,
    hmac_secret_fp: String,
    rules: Vec<CompiledRule>,
    blocked_paths: Vec<String>,
    stripped_env_prefixes: Vec<String>,
    allowed_systemd_units: Vec<String>,
    used_nonces: Mutex<LruCache<String, i64>>,
}

impl SecurityGuard {
    pub fn from_config(cfg: &HandConfig) -> Self {
        let rules = cfg
            .l3_rules
            .iter()
            .filter_map(|r: &L3RuleConfig| match Regex::new(&r.pattern) {
                Ok(regex) => Some(CompiledRule {
                    name: r.name.clone(),
                    description: r.description.clone(),
                    regex,
                }),
                Err(err) => {
                    tracing::error!("Invalid L3 regex rule {}: {}", r.name, err);
                    None
                }
            })
            .collect();

        let clean_secret = normalize_secret(&cfg.hmac_secret);
        let hmac_secret_fp = hmac_secret_fingerprint(&clean_secret);

        Self {
            hmac_secret: clean_secret.into_bytes(),
            hmac_secret_fp,
            rules,
            blocked_paths: cfg.blocked_paths.clone(),
            stripped_env_prefixes: cfg
                .stripped_env_prefixes
                .iter()
                .map(|p| p.to_uppercase())
                .collect(),
            allowed_systemd_units: cfg.allowed_systemd_units.clone(),
            used_nonces: Mutex::new(LruCache::new(NonZeroUsize::new(4096).unwrap())),
        }
    }

    pub fn params_sha256(params: &Value) -> String {
        let canonical = canonical_json(params);
        let mut hasher = Sha256::new();
        hasher.update(canonical.as_bytes());
        hex::encode(hasher.finalize())
    }

    /// Inspects a request against L3 rules and validates any provided one-time HMAC token.
    pub fn check_request(
        &self,
        action: &str,
        params: &Value,
        approval_token: Option<&str>,
    ) -> GuardDecision {
        match action {
            "sys.metrics" => GuardDecision::Allowed,
            "sys.service_status" => {
                match extract_requested_systemd_units(params, &self.allowed_systemd_units) {
                    Ok(_) => GuardDecision::Allowed,
                    Err((code, message)) => GuardDecision::Denied {
                        code: code.to_string(),
                        message,
                    },
                }
            }
            "sys.service_logs" => {
                match extract_service_logs_params(params, &self.allowed_systemd_units) {
                    Ok(_) => GuardDecision::Allowed,
                    Err((code, message)) => GuardDecision::Denied {
                        code: code.to_string(),
                        message,
                    },
                }
            }
            "backup.etckeeper" => {
                let op = params
                    .get("op")
                    .and_then(|v| v.as_str())
                    .unwrap_or("commit");
                if op == "rollback" {
                    return self.require_or_verify_token(
                        action,
                        params,
                        approval_token,
                        "etckeeper_rollback",
                        "Rolling back /etc configuration requires L3 approval",
                    );
                }
                GuardDecision::Allowed
            }
            "shell.exec" => {
                let command = params
                    .get("command")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let cwd = params.get("cwd").and_then(|v| v.as_str()).unwrap_or("");

                // Check blocked secret paths explicitly first
                for blocked in &self.blocked_paths {
                    if command.contains(blocked) || cwd.contains(blocked) {
                        return self.require_or_verify_token(
                            action,
                            params,
                            approval_token,
                            "secret_file_access",
                            &format!("Access to isolated secret path '{}' is blocked", blocked),
                        );
                    }
                }

                // Check configured L3 blacklist patterns
                for rule in &self.rules {
                    if rule.regex.is_match(command) {
                        return self.require_or_verify_token(
                            action,
                            params,
                            approval_token,
                            &rule.name,
                            &rule.description,
                        );
                    }
                }

                GuardDecision::Allowed
            }
            _ => GuardDecision::Allowed,
        }
    }

    fn require_or_verify_token(
        &self,
        action: &str,
        params: &Value,
        approval_token: Option<&str>,
        rule_name: &str,
        description: &str,
    ) -> GuardDecision {
        let Some(token) = approval_token.filter(|t| !t.trim().is_empty()) else {
            return GuardDecision::RequiresApproval {
                rule: rule_name.to_string(),
                message: format!("Matched L3 rule '{}': {}", rule_name, description),
            };
        };

        match self.verify_hmac_token(token, action, params) {
            Ok(()) => GuardDecision::Allowed,
            Err(message) => GuardDecision::InvalidToken { message },
        }
    }

    pub fn verify_hmac_token(
        &self,
        token: &str,
        expected_action: &str,
        params: &Value,
    ) -> Result<(), String> {
        self.verify_hmac_token_at(token, expected_action, params, Utc::now().timestamp())
    }

    fn verify_hmac_token_at(
        &self,
        token: &str,
        expected_action: &str,
        params: &Value,
        now: i64,
    ) -> Result<(), String> {
        let parts: Vec<&str> = token.trim().split('.').collect();
        if parts.len() != 2 {
            return Err("Malformed approval token format".to_string());
        }
        let (payload_b64, sig_b64) = (parts[0], parts[1]);

        let provided_sig = URL_SAFE_NO_PAD
            .decode(sig_b64)
            .map_err(|_| "Invalid base64url signature".to_string())?;

        let mut mac = HmacSha256::new_from_slice(&self.hmac_secret)
            .map_err(|_| "HMAC secret initialization error".to_string())?;
        mac.update(payload_b64.as_bytes());
        mac.verify_slice(&provided_sig).map_err(|_| {
            format!(
                "HMAC signature verification failed (ops-hand secret_fp={}; verify HAND_HMAC_SECRET in /etc/my-agent/brain.env matches hmac_secret in /etc/my-agent/hand.toml and restart both services)",
                self.hmac_secret_fp
            )
        })?;

        let payload_bytes = URL_SAFE_NO_PAD
            .decode(payload_b64)
            .map_err(|_| "Invalid base64url payload".to_string())?;
        let payload: HmacTokenPayload = serde_json::from_slice(&payload_bytes)
            .map_err(|_| "Invalid JSON in token payload".to_string())?;

        if payload.exp <= now {
            return Err("Approval token has expired".to_string());
        }
        if payload.exp > now + 300 {
            return Err("Approval token expiry exceeds 300 seconds".to_string());
        }

        if payload.action != expected_action {
            return Err(format!(
                "Token action mismatch: expected '{}', got '{}'",
                expected_action, payload.action
            ));
        }

        let actual_hash = Self::params_sha256(params);
        if payload.params_sha256 != actual_hash {
            return Err("Token params_sha256 mismatch (parameter tampering detected)".to_string());
        }

        if payload.nonce.len() < 8 {
            return Err("Token nonce too short".to_string());
        }

        let mut cache = self
            .used_nonces
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let expired: Vec<_> = cache
            .iter()
            .filter(|(_, exp)| **exp <= now)
            .map(|(nonce, _)| nonce.clone())
            .collect();
        for nonce in expired {
            cache.pop(&nonce);
        }
        if cache.contains(&payload.nonce) {
            return Err("Approval token nonce already used (replay rejected)".to_string());
        }
        cache.put(payload.nonce, payload.exp);

        Ok(())
    }

    /// Produces a sanitized environment map stripping all configured secret prefixes
    /// and blocking dangerous execution-hijack variables from `env_extra`.
    pub fn sanitize_env(&self, extra: Option<&HashMap<String, String>>) -> HashMap<String, String> {
        self.sanitize_env_with_base(std::env::vars(), extra)
    }

    fn sanitize_env_with_base<I>(
        &self,
        base: I,
        extra: Option<&HashMap<String, String>>,
    ) -> HashMap<String, String>
    where
        I: IntoIterator<Item = (String, String)>,
    {
        let mut out = HashMap::new();
        for (k, v) in base {
            if !self.is_secret_env(&k) && !Self::is_blocked_inherited_env(&k) {
                out.insert(k, v);
            }
        }
        if let Some(extra_map) = extra {
            for (k, v) in extra_map {
                if !self.is_secret_env(k) && !Self::is_blocked_extra_env(k) {
                    out.insert(k.clone(), v.clone());
                }
            }
        }
        out
    }

    pub fn is_blocked_extra_env(key: &str) -> bool {
        let upper = key.to_uppercase();
        upper.starts_with("LD_")
            || matches!(
                upper.as_str(),
                "BASH_ENV"
                    | "ENV"
                    | "PROMPT_COMMAND"
                    | "PATH"
                    | "IFS"
                    | "SHELLOPTS"
                    | "BASHOPTS"
            )
    }

    fn is_blocked_inherited_env(key: &str) -> bool {
        let upper = key.to_uppercase();
        upper.starts_with("LD_")
            || matches!(
                upper.as_str(),
                "BASH_ENV" | "ENV" | "PROMPT_COMMAND" | "IFS" | "SHELLOPTS" | "BASHOPTS"
            )
    }

    pub fn is_secret_env(&self, key: &str) -> bool {
        let upper = key.to_uppercase();
        self.stripped_env_prefixes
            .iter()
            .any(|prefix| upper == *prefix || upper.starts_with(prefix))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sign_token(secret: &str, payload: &HmacTokenPayload) -> String {
        let payload_bytes = serde_json::to_vec(payload).unwrap();
        let payload_b64 = URL_SAFE_NO_PAD.encode(payload_bytes);
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(payload_b64.as_bytes());
        let sig_b64 = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!("{}.{}", payload_b64, sig_b64)
    }

    #[test]
    fn intercepts_l3_commands_and_allows_safe_commands() {
        let guard = SecurityGuard::from_config(&HandConfig::default());

        assert_eq!(
            guard.check_request("shell.exec", &json!({ "command": "ls -la /tmp" }), None),
            GuardDecision::Allowed
        );

        let ssh_res = guard.check_request(
            "shell.exec",
            &json!({ "command": "sed -i 's/22/2222/' /etc/ssh/sshd_config" }),
            None,
        );
        assert!(matches!(
            ssh_res,
            GuardDecision::RequiresApproval { ref rule, .. } if rule == "sshd_config_change"
        ));

        let rm_res = guard.check_request(
            "shell.exec",
            &json!({ "command": "rm -rf /var/lib/my-agent" }),
            None,
        );
        assert!(matches!(
            rm_res,
            GuardDecision::RequiresApproval { ref rule, .. } if rule == "destructive_rm_rf"
        ));

        let secret_res = guard.check_request(
            "shell.exec",
            &json!({ "command": "cat /etc/my-agent/brain.env" }),
            None,
        );
        assert!(matches!(
            secret_res,
            GuardDecision::RequiresApproval { ref rule, .. } if rule == "secret_file_access"
        ));

        let glob_secret_res = guard.check_request(
            "shell.exec",
            &json!({ "command": "cat /etc/my-ag*/brain.*" }),
            None,
        );
        assert!(matches!(
            glob_secret_res,
            GuardDecision::RequiresApproval { ref rule, .. } if rule == "secret_file_access"
        ));
    }

    #[test]
    fn limits_signed_token_lifetime_and_prunes_expired_nonces() {
        let cfg = HandConfig::default();
        let guard = SecurityGuard::from_config(&cfg);
        let params = json!({ "command": "ufw allow 443/tcp" });
        let now = Utc::now().timestamp();
        let verify = |exp, nonce: &str| {
            let payload = HmacTokenPayload {
                req_id: "req_expiry".to_string(),
                action: "shell.exec".to_string(),
                params_sha256: SecurityGuard::params_sha256(&params),
                exp,
                nonce: nonce.to_string(),
            };
            let token = sign_token(&cfg.hmac_secret, &payload);
            guard.verify_hmac_token_at(&token, "shell.exec", &params, now)
        };
        assert!(verify(now + 301, "nonce_expiry").is_err());
        guard
            .used_nonces
            .lock()
            .unwrap()
            .put("stale_nonce".into(), now);
        assert!(verify(now + 60, "nonce_expiry").is_ok());
        assert!(!guard.used_nonces.lock().unwrap().contains("stale_nonce"));
        assert!(verify(now + 60, "nonce_expiry").is_err());
        assert!(verify(now + 300, "nonce_boundary").is_ok());
    }

    #[test]
    fn validates_hmac_token_once_and_rejects_replay_and_tampering() {
        let cfg = HandConfig::default();
        let guard = SecurityGuard::from_config(&cfg);
        let params = json!({ "command": "ufw allow 443/tcp" });
        let payload = HmacTokenPayload {
            req_id: "req_1".to_string(),
            action: "shell.exec".to_string(),
            params_sha256: SecurityGuard::params_sha256(&params),
            exp: Utc::now().timestamp() + 60,
            nonce: "nonce_unique_12345".to_string(),
        };
        let token = sign_token(&cfg.hmac_secret, &payload);

        // Tampered params fail
        let tampered = guard.check_request(
            "shell.exec",
            &json!({ "command": "ufw disable" }),
            Some(&token),
        );
        assert!(matches!(tampered, GuardDecision::InvalidToken { .. }));

        // Exact params succeed first time
        let ok = guard.check_request("shell.exec", &params, Some(&token));
        assert_eq!(ok, GuardDecision::Allowed);

        // Replay rejected
        let replay = guard.check_request("shell.exec", &params, Some(&token));
        assert!(matches!(replay, GuardDecision::InvalidToken { .. }));
    }

    #[test]
    fn verifies_exact_typescript_generated_golden_hmac_token() {
        let cfg = HandConfig {
            hmac_secret: "golden-shared-secret-2026".to_string(),
            ..Default::default()
        };
        let guard = SecurityGuard::from_config(&cfg);

        // Token produced by apps/brain/src/approval/hmac.ts signApprovalToken()
        let ts_token = "eyJyZXFfaWQiOiJyZXFfZ29sZGVuXzAxIiwiYWN0aW9uIjoic2hlbGwuZXhlYyIsInBhcmFtc19zaGEyNTYiOiI0ZmE4OGU5ZjZkOGU1MDJlZGNlZWZmZmY2NWVlY2M4ODYyOTc3MDRjYWFjNDBmOTgzODAxOGEwMDgyMzM5MmE5IiwiZXhwIjo0MTAyNDQ0ODAwLCJub25jZSI6Im5vbmNlX2dvbGRlbl8wMDAxIn0.7HUQ5IsNw0p7szV7RIGCZzE2mZWgirPgN7eGg-rXcrw";
        let params = json!({ "command": "ufw allow 443/tcp", "cwd": "/etc/caddy" });

        let now = 4_102_444_800 - 60;
        let verify = || guard.verify_hmac_token_at(ts_token, "shell.exec", &params, now);
        assert_eq!(verify(), Ok(()));
        // Second use must be rejected as replay
        assert!(verify().unwrap_err().contains("replay"));
    }

    #[test]
    fn matches_shared_params_sha256_vectors() {
        let vectors: Vec<Value> = serde_json::from_str(include_str!(
            "../../packages/shared/test-fixtures/approval-params.json"
        ))
        .unwrap();
        for vector in vectors {
            assert_eq!(
                SecurityGuard::params_sha256(&vector["params"]),
                vector["sha256"].as_str().unwrap(),
                "{}",
                vector["name"]
            );
        }
    }

    #[test]
    fn etckeeper_requires_a_fresh_token_bound_to_the_rollback_target() {
        let cfg = HandConfig::default();
        let guard = SecurityGuard::from_config(&cfg);
        let action = "backup.etckeeper";
        let params = json!({ "op": "rollback", "commit_hash": "12ab34cd" });
        assert!(matches!(
            guard.check_request(action, &params, None),
            GuardDecision::RequiresApproval { ref rule, .. } if rule == "etckeeper_rollback"
        ));
        let token = sign_token(
            &cfg.hmac_secret,
            &HmacTokenPayload {
                req_id: "req_rollback".to_string(),
                action: action.to_string(),
                params_sha256: SecurityGuard::params_sha256(&params),
                exp: Utc::now().timestamp() + 60,
                nonce: "rollback_regression".to_string(),
            },
        );
        let different_target = json!({ "op": "rollback", "commit_hash": "34cd56ef" });
        assert!(matches!(
            guard.check_request(action, &different_target, Some(&token)),
            GuardDecision::InvalidToken { .. }
        ));
        assert_eq!(
            guard.check_request(action, &params, Some(&token)),
            GuardDecision::Allowed
        );
        assert!(matches!(
            guard.check_request(action, &params, Some(&token)),
            GuardDecision::InvalidToken { .. }
        ));
    }

    #[test]
    fn strips_sensitive_env_vars() {
        let guard = SecurityGuard::from_config(&HandConfig::default());
        assert!(guard.is_secret_env("LLM_ANTHROPIC_KEY"));
        assert!(guard.is_secret_env("HAND_HMAC_SECRET"));
        assert!(guard.is_secret_env("MASTER_TOKEN"));
        assert!(guard.is_secret_env("X_API_SECRET"));
        assert!(!guard.is_secret_env("PATH"));
        assert!(!guard.is_secret_env("HOME"));
    }

    #[test]
    fn allows_consecutive_echo_and_readonly_ops_hand_inspection_but_blocks_tamper() {
        let guard = SecurityGuard::from_config(&HandConfig::default());
        for i in 1..=5 {
            assert_eq!(
                guard.check_request("shell.exec", &json!({ "command": format!("echo {}", i) }), None),
                GuardDecision::Allowed
            );
        }

        // Read-only status inspection must NOT false-trigger L3 ops_hand_tamper
        assert_eq!(
            guard.check_request(
                "shell.exec",
                &json!({ "command": "systemctl status ops-hand.service --no-pager" }),
                None
            ),
            GuardDecision::Allowed
        );
        assert_eq!(
            guard.check_request(
                "shell.exec",
                &json!({ "command": "ls -la /opt/my-agent/bin/ops-hand" }),
                None
            ),
            GuardDecision::Allowed
        );

        // Mutating ops-hand actions MUST still require L3 approval
        assert!(matches!(
            guard.check_request(
                "shell.exec",
                &json!({ "command": "systemctl stop ops-hand.service" }),
                None
            ),
            GuardDecision::RequiresApproval { ref rule, .. } if rule == "ops_hand_tamper"
        ));
        assert!(matches!(
            guard.check_request(
                "shell.exec",
                &json!({ "command": "rm -f /opt/my-agent/bin/ops-hand" }),
                None
            ),
            GuardDecision::RequiresApproval { ref rule, .. } if rule == "ops_hand_tamper"
        ));
    }

    #[test]
    fn normalizes_hmac_secret_and_reports_diagnostic_fingerprint_on_mismatch() {
        let cfg = HandConfig {
            hmac_secret: "  \"quoted-shared-secret-123\" \r\n".to_string(),
            ..Default::default()
        };
        let guard = SecurityGuard::from_config(&cfg);
        let params = json!({ "command": "ufw allow 80/tcp" });
        let payload = HmacTokenPayload {
            req_id: "req_norm".to_string(),
            action: "shell.exec".to_string(),
            params_sha256: SecurityGuard::params_sha256(&params),
            exp: Utc::now().timestamp() + 60,
            nonce: "nonce_norm_0001".to_string(),
        };
        let valid_token = sign_token("quoted-shared-secret-123", &payload);
        assert_eq!(
            guard.check_request("shell.exec", &params, Some(&valid_token)),
            GuardDecision::Allowed
        );

        let wrong_token = sign_token("different-secret", &payload);
        let err = guard.check_request("shell.exec", &params, Some(&wrong_token));
        assert!(matches!(
            err,
            GuardDecision::InvalidToken { ref message } if message.contains("ops-hand secret_fp=")
        ));
    }

    #[test]
    fn allows_whitelisted_systemd_units_and_defaults_on_empty_params() {
        let guard = SecurityGuard::from_config(&HandConfig::default());

        assert_eq!(
            guard.check_request(
                "sys.service_status",
                &json!({ "unit": "caddy.service" }),
                None
            ),
            GuardDecision::Allowed
        );
        assert_eq!(
            guard.check_request(
                "sys.service_status",
                &json!({ "units": ["agent-brain.service", "ops-hand.service"] }),
                None
            ),
            GuardDecision::Allowed
        );
        assert_eq!(
            guard.check_request("sys.service_status", &json!({}), None),
            GuardDecision::Allowed
        );
        assert_eq!(
            guard.check_request("sys.service_status", &json!({ "units": [] }), None),
            GuardDecision::Allowed
        );
    }

    #[test]
    fn rejects_non_whitelisted_and_malicious_systemd_units() {
        let guard = SecurityGuard::from_config(&HandConfig::default());

        // Non-whitelisted valid unit
        assert!(matches!(
            guard.check_request(
                "sys.service_status",
                &json!({ "unit": "sshd.service" }),
                None
            ),
            GuardDecision::Denied { ref code, .. } if code == "FORBIDDEN"
        ));

        // Mixed allowlist + non-allowlist array must be rejected
        assert!(matches!(
            guard.check_request(
                "sys.service_status",
                &json!({ "units": ["caddy.service", "sshd.service"] }),
                None
            ),
            GuardDecision::Denied { ref code, .. } if code == "FORBIDDEN"
        ));

        // Command injection & path traversal & whitespace & flag injection
        for bad in [
            "caddy.service; rm -rf /",
            "../etc/passwd",
            "caddy.service && id",
            "caddy.service\nsshd.service",
            "--host=evil",
            "",
        ] {
            assert!(
                matches!(
                    guard.check_request("sys.service_status", &json!({ "unit": bad }), None),
                    GuardDecision::Denied { ref code, .. } if code == "FORBIDDEN"
                ),
                "expected FORBIDDEN for {:?}",
                bad
            );
        }

        // Exceeding 10 units per request is rejected
        let too_many: Vec<&str> = vec!["caddy.service"; MAX_SERVICE_STATUS_UNITS + 1];
        assert!(matches!(
            guard.check_request("sys.service_status", &json!({ "units": too_many }), None),
            GuardDecision::Denied { ref code, .. } if code == "BAD_REQUEST"
        ));
    }

    #[test]
    fn allows_valid_service_logs_params_and_defaults_lines_to_50() {
        let cfg = HandConfig::default();
        let guard = SecurityGuard::from_config(&cfg);

        assert_eq!(
            guard.check_request(
                "sys.service_logs",
                &json!({ "unit": "agent-brain.service" }),
                None
            ),
            GuardDecision::Allowed
        );
        let parsed_default = extract_service_logs_params(
            &json!({ "unit": "agent-brain.service" }),
            &cfg.allowed_systemd_units,
        )
        .unwrap();
        assert_eq!(
            parsed_default,
            ValidatedServiceLogsParams {
                unit: "agent-brain.service".to_string(),
                lines: 50,
                since: None,
            }
        );

        let full = json!({
            "unit": "caddy.service",
            "lines": 100,
            "since": "15 minutes ago"
        });
        assert_eq!(
            guard.check_request("sys.service_logs", &full, None),
            GuardDecision::Allowed
        );
        let parsed_full =
            extract_service_logs_params(&full, &cfg.allowed_systemd_units).unwrap();
        assert_eq!(parsed_full.lines, 100);
        assert_eq!(parsed_full.since.as_deref(), Some("15 minutes ago"));

        assert_eq!(
            guard.check_request(
                "sys.service_logs",
                &json!({ "unit": "ops-hand.service", "lines": 1, "since": "2026-12-12 10:00:00" }),
                None
            ),
            GuardDecision::Allowed
        );
    }

    #[test]
    fn rejects_invalid_and_disallowed_service_logs_params() {
        let guard = SecurityGuard::from_config(&HandConfig::default());

        // Non-whitelisted unit -> FORBIDDEN
        assert!(matches!(
            guard.check_request("sys.service_logs", &json!({ "unit": "sshd.service" }), None),
            GuardDecision::Denied { ref code, .. } if code == "FORBIDDEN"
        ));
        // Invalid unit name injection -> FORBIDDEN
        assert!(matches!(
            guard.check_request(
                "sys.service_logs",
                &json!({ "unit": "caddy.service; id" }),
                None
            ),
            GuardDecision::Denied { ref code, .. } if code == "FORBIDDEN"
        ));
        // Missing unit -> INVALID_PARAMS
        assert!(matches!(
            guard.check_request("sys.service_logs", &json!({}), None),
            GuardDecision::Denied { ref code, .. } if code == "INVALID_PARAMS"
        ));
        // Out-of-range or non-positive-int lines -> INVALID_PARAMS
        for bad_lines in [json!(0), json!(-5), json!(101), json!(1.5), json!("20")] {
            assert!(
                matches!(
                    guard.check_request(
                        "sys.service_logs",
                        &json!({ "unit": "agent-brain.service", "lines": bad_lines }),
                        None
                    ),
                    GuardDecision::Denied { ref code, .. } if code == "INVALID_PARAMS"
                ),
                "expected INVALID_PARAMS for lines={:?}",
                bad_lines
            );
        }
        // Leading '-' or disallowed characters or >32 chars in since -> INVALID_PARAMS
        for bad_since in [
            "-15 minutes ago",
            " --follow",
            "",
            "   ",
            "15m; rm -rf /",
            "2026-12-12$(id)",
            "123456789012345678901234567890123",
        ] {
            assert!(
                matches!(
                    guard.check_request(
                        "sys.service_logs",
                        &json!({ "unit": "agent-brain.service", "since": bad_since }),
                        None
                    ),
                    GuardDecision::Denied { ref code, .. } if code == "INVALID_PARAMS"
                ),
                "expected INVALID_PARAMS for since={:?}",
                bad_since
            );
        }
        // Unsupported extra parameter (e.g. grep / follow) -> INVALID_PARAMS
        assert!(matches!(
            guard.check_request(
                "sys.service_logs",
                &json!({ "unit": "agent-brain.service", "grep": ".*" }),
                None
            ),
            GuardDecision::Denied { ref code, .. } if code == "INVALID_PARAMS"
        ));
    }

    #[test]
    fn blocks_dangerous_env_extra_keys_from_sanitized_env() {
        let guard = SecurityGuard::from_config(&HandConfig::default());
        let mut extra = HashMap::new();
        let blocked_keys = [
            "LD_PRELOAD",
            "LD_LIBRARY_PATH",
            "LD_AUDIT",
            "ld_preload",
            "BASH_ENV",
            "bash_env",
            "ENV",
            "PROMPT_COMMAND",
            "PATH",
            "path",
            "IFS",
            "SHELLOPTS",
            "BASHOPTS",
        ];
        for key in blocked_keys {
            extra.insert(key.to_string(), "/tmp/evil".to_string());
        }
        extra.insert("OPENAI_API_KEY".to_string(), "sk-secret".to_string());
        extra.insert("SAFE_APP_ENV".to_string(), "ok".to_string());

        // With empty base env, none of the blocked keys (including PATH) appear in the output map.
        let clean = guard.sanitize_env_with_base(std::iter::empty(), Some(&extra));
        for key in blocked_keys {
            assert!(
                !clean.contains_key(key),
                "blocked env_extra key '{}' must not appear in output map",
                key
            );
        }
        assert!(!clean.contains_key("OPENAI_API_KEY"));
        assert_eq!(clean.get("SAFE_APP_ENV").map(String::as_str), Some("ok"));

        // Against the real process environment, blocked keys are absent and PATH is never overwritten.
        let live = guard.sanitize_env(Some(&extra));
        for key in blocked_keys {
            if key.eq_ignore_ascii_case("PATH") {
                assert_ne!(
                    live.get(key).map(String::as_str),
                    Some("/tmp/evil"),
                    "env_extra must not overwrite PATH"
                );
            } else {
                assert!(
                    !live.contains_key(key),
                    "blocked env_extra key '{}' must not appear in live output map",
                    key
                );
            }
        }
        assert_eq!(live.get("SAFE_APP_ENV").map(String::as_str), Some("ok"));
    }

    #[test]
    fn recovers_from_poisoned_used_nonces_mutex() {
        let cfg = HandConfig::default();
        let guard = SecurityGuard::from_config(&cfg);
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _lock = guard.used_nonces.lock().unwrap();
            panic!("simulate panic while holding used_nonces lock");
        }));
        assert!(guard.used_nonces.is_poisoned());

        let params = json!({ "command": "ufw allow 443/tcp" });
        let payload = HmacTokenPayload {
            req_id: "req_poison".to_string(),
            action: "shell.exec".to_string(),
            params_sha256: SecurityGuard::params_sha256(&params),
            exp: Utc::now().timestamp() + 60,
            nonce: "nonce_poison_recovery_01".to_string(),
        };
        let token = sign_token(&cfg.hmac_secret, &payload);

        assert_eq!(
            guard.check_request("shell.exec", &params, Some(&token)),
            GuardDecision::Allowed
        );
        assert!(matches!(
            guard.check_request("shell.exec", &params, Some(&token)),
            GuardDecision::InvalidToken { .. }
        ));
    }
}
