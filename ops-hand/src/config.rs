use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct L3RuleConfig {
    pub name: String,
    pub pattern: String,
    pub description: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct WatchdogConfig {
    pub enabled: bool,
    pub brain_health_url: String,
    pub interval_sec: u64,
    pub request_timeout_sec: u64,
    pub failure_threshold: u32,
    pub max_restarts_in_window: usize,
    pub restart_window_sec: i64,
    pub brain_service: String,
    pub check_sshd: bool,
    pub ntfy_url: Option<String>,
    pub ntfy_topic: Option<String>,
    pub ntfy_token: Option<String>,
    pub public_base_url: Option<String>,
}

impl Default for WatchdogConfig {
    fn default() -> Self {
        Self {
            enabled: cfg!(unix),
            brain_health_url: "http://127.0.0.1:8787/healthz".to_string(),
            interval_sec: 30,
            request_timeout_sec: 5,
            failure_threshold: 3,
            max_restarts_in_window: 3,
            restart_window_sec: 300,
            brain_service: "agent-brain".to_string(),
            check_sshd: cfg!(unix),
            ntfy_url: None,
            ntfy_topic: None,
            ntfy_token: None,
            public_base_url: None,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct HandConfig {
    pub socket_path: String,
    pub socket_mode: u32,
    pub listen_tcp: Option<String>,
    pub hmac_secret: String,
    pub max_output_bytes: usize,
    pub default_timeout_ms: u64,
    pub shell_user: Option<String>,
    pub blocked_paths: Vec<String>,
    pub stripped_env_prefixes: Vec<String>,
    pub l3_rules: Vec<L3RuleConfig>,
    pub watchdog: WatchdogConfig,
}

impl Default for HandConfig {
    fn default() -> Self {
        Self {
            socket_path: "/run/my-agent/hand.sock".to_string(),
            socket_mode: 0o660,
            listen_tcp: if cfg!(windows) {
                Some("127.0.0.1:18791".to_string())
            } else {
                None
            },
            hmac_secret: "dev-hand-hmac-secret-change-me".to_string(),
            max_output_bytes: 32 * 1024,
            default_timeout_ms: 30_000,
            shell_user: None,
            blocked_paths: vec![
                "/etc/my-agent/brain.env".to_string(),
                "/etc/my-agent/hand.toml".to_string(),
            ],
            stripped_env_prefixes: vec![
                "LLM_".to_string(),
                "X_API_".to_string(),
                "ANTHROPIC_".to_string(),
                "OPENAI_".to_string(),
                "GOOGLE_".to_string(),
                "GEMINI_".to_string(),
                "DEEPSEEK_".to_string(),
                "QWEN_".to_string(),
                "KIMI_".to_string(),
                "OPENROUTER_".to_string(),
                "HAND_HMAC_SECRET".to_string(),
                "MASTER_TOKEN".to_string(),
                "NTFY_TOKEN".to_string(),
                "DOUYIN_".to_string(),
            ],
            l3_rules: default_l3_rules(),
            watchdog: WatchdogConfig::default(),
        }
    }
}

pub fn default_l3_rules() -> Vec<L3RuleConfig> {
    vec![
        L3RuleConfig {
            name: "sshd_config_change".to_string(),
            pattern: r"(?i)/etc/ssh/sshd_config|sshd_config\.d".to_string(),
            description: "Modifying SSH daemon configuration risks host lockout".to_string(),
        },
        L3RuleConfig {
            name: "firewall_mutation".to_string(),
            pattern: r"(?i)\b(ufw|iptables|ip6tables|nft|firewall-cmd)\b".to_string(),
            description: "Modifying host firewall rules risks host lockout".to_string(),
        },
        L3RuleConfig {
            name: "network_restart".to_string(),
            pattern: r"(?i)\b(ip\s+link\s+set\s+\S+\s+down|ifdown|nmcli\s+.*(down|delete)|systemctl\s+(stop|disable|restart)\s+(sshd|ssh|networking|systemd-networkd))\b".to_string(),
            description: "Disabling network interfaces or SSH daemon risks host lockout".to_string(),
        },
        L3RuleConfig {
            name: "destructive_rm_rf".to_string(),
            pattern: r"(?i)\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(/(\s|$|\*)|/etc\b|/var/lib/my-agent\b|/opt/my-agent\b)|rm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+(/(\s|$|\*)|/etc\b|/var/lib/my-agent\b|/opt/my-agent\b)".to_string(),
            description: "Recursive force deletion of critical system or agent paths".to_string(),
        },
        L3RuleConfig {
            name: "disk_format_or_wipe".to_string(),
            pattern: r"(?i)\b(mkfs(\.\w+)?|wipefs|fdisk|parted|dd\s+.*of=/dev/)\b".to_string(),
            description: "Disk partitioning, formatting, or raw device overwrite".to_string(),
        },
        L3RuleConfig {
            name: "chmod_root_recursive".to_string(),
            pattern: r"(?i)\bchmod\s+-R\s+777\s+/(\s|$)".to_string(),
            description: "Recursive world-writable permissions on root filesystem".to_string(),
        },
        L3RuleConfig {
            name: "ops_hand_tamper".to_string(),
            pattern: r"(?i)(/opt/my-agent/bin/ops-hand|ops-hand\.service|systemctl\s+(stop|disable|mask)\s+ops-hand)".to_string(),
            description: "Modifying or stopping ops-hand daemon or service definition".to_string(),
        },
        L3RuleConfig {
            name: "secret_file_access".to_string(),
            pattern: r"(?i)/etc/my-ag\S*|/etc/my-agent\b|\bbrain\.env\b|\bhand\.toml\b".to_string(),
            description: "Attempting to access isolated agent secret configuration directory or files".to_string(),
        },
        L3RuleConfig {
            name: "power_control".to_string(),
            pattern: r"(?i)\b(shutdown|poweroff|halt|reboot|init\s+[06])\b".to_string(),
            description: "Host shutdown or reboot operation".to_string(),
        },
    ]
}

impl HandConfig {
    pub fn load(path: Option<&Path>) -> Self {
        let mut cfg = if let Some(p) = path {
            match std::fs::read_to_string(p) {
                Ok(raw) => toml::from_str::<HandConfig>(&raw).unwrap_or_else(|err| {
                    tracing::error!("Failed to parse config {}: {}, falling back to defaults", p.display(), err);
                    HandConfig::default()
                }),
                Err(_) => HandConfig::default(),
            }
        } else {
            HandConfig::default()
        };

        if let Ok(secret) = std::env::var("HAND_HMAC_SECRET") {
            if !secret.trim().is_empty() {
                cfg.hmac_secret = secret;
            }
        }
        if let Ok(sock) = std::env::var("HAND_SOCKET_PATH") {
            if !sock.trim().is_empty() {
                cfg.socket_path = sock;
            }
        }
        if let Ok(tcp) = std::env::var("HAND_LISTEN_TCP") {
            if !tcp.trim().is_empty() {
                cfg.listen_tcp = Some(tcp);
            }
        }
        if let Ok(url) = std::env::var("BRAIN_HEALTH_URL") {
            if !url.trim().is_empty() {
                cfg.watchdog.brain_health_url = url;
            }
        }
        if let Ok(enabled) = std::env::var("WATCHDOG_ENABLED") {
            cfg.watchdog.enabled = matches!(enabled.as_str(), "1" | "true" | "TRUE" | "yes");
        }
        if let Ok(ntfy_url) = std::env::var("NTFY_URL") {
            if !ntfy_url.trim().is_empty() {
                cfg.watchdog.ntfy_url = Some(ntfy_url);
            }
        }
        if let Ok(ntfy_topic) = std::env::var("NTFY_TOPIC") {
            if !ntfy_topic.trim().is_empty() {
                cfg.watchdog.ntfy_topic = Some(ntfy_topic);
            }
        }
        if let Ok(ntfy_token) = std::env::var("NTFY_TOKEN") {
            if !ntfy_token.trim().is_empty() {
                cfg.watchdog.ntfy_token = Some(ntfy_token);
            }
        }
        if let Ok(public_url) = std::env::var("PUBLIC_BASE_URL") {
            if !public_url.trim().is_empty() {
                cfg.watchdog.public_base_url = Some(public_url);
            }
        }

        cfg
    }
}
