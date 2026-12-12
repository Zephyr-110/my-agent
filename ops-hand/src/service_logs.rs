use crate::guard::ValidatedServiceLogsParams;
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::process::Command;

pub const SERVICE_LOGS_TIMEOUT_SECS: u64 = 5;
pub const SERVICE_LOGS_MAX_BYTES: usize = 32 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SysServiceLogsData {
    pub unit: String,
    pub lines_requested: u32,
    pub line_count: usize,
    pub truncated: bool,
    pub redacted: bool,
    pub logs: String,
}

struct RedactionPatterns {
    pem_block: Regex,
    pem_unclosed: Regex,
    json_header: Regex,
    http_header: Regex,
    bearer: Regex,
    known_prefix: Regex,
    env_assignment: Regex,
}

fn redaction_patterns() -> &'static RedactionPatterns {
    static PATTERNS: OnceLock<RedactionPatterns> = OnceLock::new();
    PATTERNS.get_or_init(|| RedactionPatterns {
        pem_block: Regex::new(
            r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
        )
        .unwrap(),
        pem_unclosed: Regex::new(r"(?m)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[^\r\n]*").unwrap(),
        json_header: Regex::new(
            r#"(?i)("(?:Authorization|Cookie|Set-Cookie|X-Api-Key)"\s*:\s*)"([^"\r\n]*)""#,
        )
        .unwrap(),
        http_header: Regex::new(
            r"(?im)\b(Authorization|Cookie|Set-Cookie|X-Api-Key)(\s*:\s*)([^\r\n]+)",
        )
        .unwrap(),
        bearer: Regex::new(r"(?i)\b(Bearer\s+)([A-Za-z0-9._~+/=-]+)").unwrap(),
        known_prefix: Regex::new(
            r"\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})",
        )
        .unwrap(),
        env_assignment: Regex::new(
            r#"\b([A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASSPHRASE)[A-Z0-9_]*)(\s*[=:]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s"'`,;)}\]]+)"#,
        )
        .unwrap(),
    })
}

/// Redacts ONLY credential secrets from service logs while preserving IP addresses,
/// ports, URL/file paths, HTTP status codes, and timestamps needed for ops debugging.
pub fn redact_service_logs(input: &str) -> (String, bool) {
    let p = redaction_patterns();
    let mut text = input.to_string();
    let mut redacted = false;

    if p.pem_block.is_match(&text) {
        text = p.pem_block.replace_all(&text, "[REDACTED]").into_owned();
        redacted = true;
    }
    if p.pem_unclosed.is_match(&text) {
        text = p.pem_unclosed.replace_all(&text, "[REDACTED]").into_owned();
        redacted = true;
    }

    text = p
        .json_header
        .replace_all(&text, |caps: &Captures| {
            if &caps[2] == "[REDACTED]" {
                caps[0].to_string()
            } else {
                redacted = true;
                format!("{}\"[REDACTED]\"", &caps[1])
            }
        })
        .into_owned();

    text = p
        .http_header
        .replace_all(&text, |caps: &Captures| {
            let val = caps[3].trim();
            if val == "[REDACTED]" || val == "\"[REDACTED]\"" {
                caps[0].to_string()
            } else {
                redacted = true;
                format!("{}{}[REDACTED]", &caps[1], &caps[2])
            }
        })
        .into_owned();

    text = p
        .bearer
        .replace_all(&text, |caps: &Captures| {
            redacted = true;
            format!("{}[REDACTED]", &caps[1])
        })
        .into_owned();

    if p.known_prefix.is_match(&text) {
        text = p.known_prefix.replace_all(&text, "[REDACTED]").into_owned();
        redacted = true;
    }

    text = p
        .env_assignment
        .replace_all(&text, |caps: &Captures| {
            let val = &caps[3];
            if val == "[REDACTED]" || val == "\"[REDACTED]\"" || val == "'[REDACTED]'" {
                caps[0].to_string()
            } else {
                redacted = true;
                format!("{}{}[REDACTED]", &caps[1], &caps[2])
            }
        })
        .into_owned();

    (text, redacted)
}

/// Truncates `s` to at most `max_bytes` bytes on a valid UTF-8 character boundary.
pub fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> (&str, bool) {
    if s.len() <= max_bytes {
        return (s, false);
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    (&s[..end], true)
}

pub fn format_service_logs_data(
    unit: &str,
    lines_requested: u32,
    raw_output: &str,
    max_bytes: usize,
) -> SysServiceLogsData {
    let (redacted_text, redacted) = redact_service_logs(raw_output);
    let (truncated_slice, truncated) = truncate_utf8_bytes(&redacted_text, max_bytes);
    let logs = truncated_slice.to_string();
    let line_count = if logs.is_empty() {
        0
    } else {
        logs.lines().count()
    };

    SysServiceLogsData {
        unit: unit.to_string(),
        lines_requested,
        line_count,
        truncated,
        redacted,
        logs,
    }
}

pub async fn query_service_logs(
    params: &ValidatedServiceLogsParams,
) -> Result<SysServiceLogsData, String> {
    let lines_arg = params.lines.to_string();
    let mut cmd = Command::new("journalctl");
    cmd.args([
        "-u",
        &params.unit,
        "-n",
        &lines_arg,
        "--no-pager",
        "--output=short-iso",
    ]);
    if let Some(ref since) = params.since {
        cmd.args(["--since", since]);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = cmd
        .spawn()
        .map_err(|err| format!("Failed to spawn journalctl: {}", err))?;

    match tokio::time::timeout(
        Duration::from_secs(SERVICE_LOGS_TIMEOUT_SECS),
        child.wait_with_output(),
    )
    .await
    {
        Ok(Ok(output)) => {
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(if stderr.is_empty() {
                    format!("journalctl exited with status {}", output.status)
                } else {
                    format!("journalctl exited with status {}: {}", output.status, stderr)
                });
            }
            let stdout = String::from_utf8_lossy(&output.stdout);
            Ok(format_service_logs_data(
                &params.unit,
                params.lines,
                &stdout,
                SERVICE_LOGS_MAX_BYTES,
            ))
        }
        Ok(Err(err)) => Err(format!("Failed to read journalctl output: {}", err)),
        Err(_) => Err(format!(
            "journalctl timed out after {}s",
            SERVICE_LOGS_TIMEOUT_SECS
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncates_at_32_kib_on_valid_utf8_boundary() {
        // Each '中' is 3 bytes in UTF-8; 11_000 chars = 33_000 bytes (> 32 KiB)
        let chinese = "中".repeat(11_000);
        assert!(chinese.len() > SERVICE_LOGS_MAX_BYTES);

        let data = format_service_logs_data(
            "agent-brain.service",
            50,
            &chinese,
            SERVICE_LOGS_MAX_BYTES,
        );
        assert!(data.truncated);
        assert!(!data.redacted);
        assert!(data.logs.len() <= SERVICE_LOGS_MAX_BYTES);
        // 32768 % 3 == 2 -> boundary backs up to 32766 bytes (10922 chars)
        assert_eq!(data.logs.len(), 32_766);
        assert!(std::str::from_utf8(data.logs.as_bytes()).is_ok());
        assert_eq!(data.line_count, 1);

        // Under cap -> not truncated
        let small = "2026-12-12T10:00:00+0800 host caddy[1]: ready\n";
        let small_data =
            format_service_logs_data("caddy.service", 20, small, SERVICE_LOGS_MAX_BYTES);
        assert!(!small_data.truncated);
        assert_eq!(small_data.line_count, 1);
        assert_eq!(small_data.lines_requested, 20);
    }

    #[test]
    fn redacts_credentials_while_preserving_ips_ports_paths_status_and_timestamps() {
        let raw = "\
2026-12-12T20:10:01+0800 vps caddy[101]: 192.168.1.50:54321 GET /api/ops/tasks?limit=30 -> 200 OK (14ms)
2026-12-12T20:10:02+0800 vps agent-brain[202]: upstream error on http://10.0.0.5:8787/v1/chat status=502
2026-12-12T20:10:03+0800 vps agent-brain[202]: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig
2026-12-12T20:10:04+0800 vps agent-brain[202]: Cookie: my_agent_session=secretcookie123; theme=ops
2026-12-12T20:10:05+0800 vps agent-brain[202]: Set-Cookie: sid=freshsecret; Path=/; HttpOnly
2026-12-12T20:10:06+0800 vps agent-brain[202]: X-Api-Key: custom_api_key_999
2026-12-12T20:10:07+0800 vps agent-brain[202]: fallback Bearer tok_abc123.xyz_456
2026-12-12T20:10:08+0800 vps agent-brain[202]: openai=sk-proj1234567890abcdef google=AIzaSyA1234567890abcdefghij gh=ghp_1234567890abcdefghij slack=xoxb-1234567890-abcdef
2026-12-12T20:10:09+0800 vps agent-brain[202]: HAND_HMAC_SECRET=\"topsecret-hmac\" BACKUP_PASSPHRASE=my-pass-phrase DB_PASSWORD=hunter2
-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEAsomethingsecretline1
MIIEowIBAAKCAQEAsomethingsecretline2
-----END RSA PRIVATE KEY-----
";

        let (out, redacted) = redact_service_logs(raw);
        assert!(redacted);

        // Diagnostic fields MUST remain intact
        assert!(out.contains("2026-12-12T20:10:01+0800"));
        assert!(out.contains("192.168.1.50:54321"));
        assert!(out.contains("/api/ops/tasks?limit=30"));
        assert!(out.contains("200 OK"));
        assert!(out.contains("http://10.0.0.5:8787/v1/chat"));
        assert!(out.contains("status=502"));

        // Every credential MUST be redacted
        assert!(!out.contains("eyJhbGciOiJIUzI1NiJ9"));
        assert!(!out.contains("secretcookie123"));
        assert!(!out.contains("freshsecret"));
        assert!(!out.contains("custom_api_key_999"));
        assert!(!out.contains("tok_abc123.xyz_456"));
        assert!(!out.contains("sk-proj1234567890abcdef"));
        assert!(!out.contains("AIzaSyA1234567890abcdefghij"));
        assert!(!out.contains("ghp_1234567890abcdefghij"));
        assert!(!out.contains("xoxb-1234567890-abcdef"));
        assert!(!out.contains("topsecret-hmac"));
        assert!(!out.contains("my-pass-phrase"));
        assert!(!out.contains("hunter2"));
        assert!(!out.contains("somethingsecretline1"));

        assert!(out.contains("Authorization: [REDACTED]"));
        assert!(out.contains("Cookie: [REDACTED]"));
        assert!(out.contains("Set-Cookie: [REDACTED]"));
        assert!(out.contains("X-Api-Key: [REDACTED]"));
        assert!(out.contains("Bearer [REDACTED]"));
        assert!(out.contains("HAND_HMAC_SECRET=[REDACTED]"));
        assert!(out.contains("BACKUP_PASSPHRASE=[REDACTED]"));
        assert!(out.contains("DB_PASSWORD=[REDACTED]"));
    }

    #[test]
    fn clean_operational_logs_are_untouched_with_redacted_false() {
        let clean = "\
2026-12-12T20:15:00+0800 vps agent-brain[202]: Listening on 127.0.0.1:8787
2026-12-12T20:15:01+0800 vps agent-brain[202]: POST /api/chat/sessions/ses_1/messages 202 prompt_tokens=120 completion_tokens=45
";
        let (out, redacted) = redact_service_logs(clean);
        assert!(!redacted);
        assert_eq!(out, clean);
    }
}
