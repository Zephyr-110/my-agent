use crate::config::WatchdogConfig;
use chrono::Utc;
use serde_json::json;
use std::collections::VecDeque;
use std::time::Duration;
#[cfg(unix)]
use tokio::process::Command;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WatchdogAction {
    None,
    RestartBrain,
    StormHalted,
}

/// Pure, deterministic state machine for Watchdog self-healing and anti-restart-storm protection.
pub struct RestartTracker {
    failure_threshold: u32,
    max_restarts_in_window: usize,
    restart_window_sec: i64,
    consecutive_failures: u32,
    restart_timestamps: VecDeque<i64>,
    storm_halted: bool,
}

impl RestartTracker {
    pub fn new(
        failure_threshold: u32,
        max_restarts_in_window: usize,
        restart_window_sec: i64,
    ) -> Self {
        Self {
            failure_threshold,
            max_restarts_in_window,
            restart_window_sec,
            consecutive_failures: 0,
            restart_timestamps: VecDeque::new(),
            storm_halted: false,
        }
    }

    pub fn record_success(&mut self) {
        self.consecutive_failures = 0;
        self.storm_halted = false;
    }

    pub fn record_failure(&mut self, now_sec: i64) -> WatchdogAction {
        if self.storm_halted {
            return WatchdogAction::None;
        }
        self.consecutive_failures += 1;
        if self.consecutive_failures < self.failure_threshold {
            return WatchdogAction::None;
        }

        // Prune restart history outside sliding window
        while let Some(&oldest) = self.restart_timestamps.front() {
            if now_sec - oldest > self.restart_window_sec {
                self.restart_timestamps.pop_front();
            } else {
                break;
            }
        }

        self.consecutive_failures = 0;
        if self.restart_timestamps.len() >= self.max_restarts_in_window {
            self.storm_halted = true;
            return WatchdogAction::StormHalted;
        }

        self.restart_timestamps.push_back(now_sec);
        WatchdogAction::RestartBrain
    }

    #[cfg(test)]
    pub fn is_storm_halted(&self) -> bool {
        self.storm_halted
    }
}

pub async fn run_watchdog(cfg: WatchdogConfig) {
    if !cfg.enabled {
        tracing::info!("Watchdog disabled by config");
        return;
    }

    tracing::info!(
        "Watchdog started: polling {} every {}s",
        cfg.brain_health_url,
        cfg.interval_sec
    );

    let health_client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(cfg.request_timeout_sec))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let ntfy_client = reqwest::Client::builder()
        .timeout(Duration::from_secs(cfg.request_timeout_sec))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let mut tracker = RestartTracker::new(
        cfg.failure_threshold,
        cfg.max_restarts_in_window,
        cfg.restart_window_sec,
    );

    let mut ticker = tokio::time::interval(Duration::from_secs(cfg.interval_sec));
    let mut tick_count: u64 = 0;

    loop {
        ticker.tick().await;
        tick_count = tick_count.wrapping_add(1);

        let healthy = match health_client.get(&cfg.brain_health_url).send().await {
            Ok(resp) => resp.status().is_success(),
            Err(_) => false,
        };

        if healthy {
            tracker.record_success();
        } else {
            let now = Utc::now().timestamp();
            match tracker.record_failure(now) {
                WatchdogAction::None => {}
                WatchdogAction::RestartBrain => {
                    tracing::warn!("Brain unhealthy 3x; restarting {}", cfg.brain_service);
                    let logs = capture_journal_tail(&cfg.brain_service).await;
                    let restart_ok = restart_systemd_service(&cfg.brain_service).await;
                    let msg = format!(
                        "agent-brain 连续探活失败，已执行自动重启 (ok={})。\n最近日志：\n{}",
                        restart_ok, logs
                    );
                    send_ntfy_alert(&ntfy_client, &cfg, "[Watchdog] agent-brain 自动重启", &msg, 4).await;
                }
                WatchdogAction::StormHalted => {
                    tracing::error!("Restart storm detected! Halting auto-restart for {}", cfg.brain_service);
                    let logs = capture_journal_tail(&cfg.brain_service).await;
                    let msg = format!(
                        "紧急：agent-brain 5分钟内重启已达 {} 次，已熔断停止自动拉起，请通过 SSH 排查！\n最近日志：\n{}",
                        cfg.max_restarts_in_window, logs
                    );
                    send_ntfy_alert(&ntfy_client, &cfg, "[URGENT] agent-brain 重启风暴熔断", &msg, 5).await;
                }
            }
        }

        // Check sshd liveness every 4th tick (~2 min) on Linux
        if cfg.check_sshd && tick_count.is_multiple_of(4) {
            ensure_sshd_alive(&ntfy_client, &cfg).await;
        }
    }
}

async fn restart_systemd_service(service: &str) -> bool {
    #[cfg(unix)]
    {
        Command::new("systemctl")
            .arg("restart")
            .arg(service)
            .status()
            .await
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(windows)]
    {
        let _ = service;
        false
    }
}

#[allow(dead_code)]
pub fn slice_utf8_tail(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut start = s.len().saturating_sub(max_bytes);
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    s[start..].to_string()
}

async fn capture_journal_tail(service: &str) -> String {
    #[cfg(unix)]
    {
        match Command::new("journalctl")
            .args(["-u", service, "-n", "30", "--no-pager"])
            .output()
            .await
        {
            Ok(out) => {
                let s = String::from_utf8_lossy(&out.stdout);
                slice_utf8_tail(&s, 1500)
            }
            Err(e) => format!("(failed to collect journalctl: {})", e),
        }
    }
    #[cfg(windows)]
    {
        let _ = service;
        "(journalctl unavailable on Windows)".to_string()
    }
}

async fn ensure_sshd_alive(client: &reqwest::Client, cfg: &WatchdogConfig) {
    #[cfg(unix)]
    {
        let active = Command::new("sh")
            .args(["-c", "systemctl is-active --quiet sshd || systemctl is-active --quiet ssh"])
            .status()
            .await
            .map(|s| s.success())
            .unwrap_or(true);
        if !active {
            tracing::error!("sshd is not active! Attempting recovery...");
            let recovered = Command::new("sh")
                .args(["-c", "systemctl start sshd || systemctl start ssh"])
                .status()
                .await
                .map(|s| s.success())
                .unwrap_or(false);
            let msg = format!("检测到 sshd 服务异常停止，已尝试自动拉起 (ok={})。", recovered);
            send_ntfy_alert(client, cfg, "[URGENT] sshd 异常告警", &msg, 5).await;
        }
    }
    #[cfg(windows)]
    {
        let _ = (client, cfg);
    }
}

async fn send_ntfy_alert(
    client: &reqwest::Client,
    cfg: &WatchdogConfig,
    title: &str,
    message: &str,
    priority: u8,
) {
    let (Some(url), Some(topic)) = (&cfg.ntfy_url, &cfg.ntfy_topic) else {
        tracing::warn!("ntfy not configured; alert suppressed: {} - {}", title, message);
        return;
    };

    let mut payload = json!({
        "topic": topic,
        "title": title,
        "message": message,
        "priority": priority,
        "tags": ["warning", "rotating_light"],
    });
    if let Some(base) = &cfg.public_base_url {
        payload["click"] = json!(format!("{}/ops", base.trim_end_matches('/')));
    }

    let mut req = client.post(url).json(&payload);
    if let Some(token) = &cfg.ntfy_token {
        req = req.bearer_auth(token);
    }
    if let Err(err) = req.send().await {
        tracing::error!("Failed to send ntfy alert: {}", err);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watchdog_triggers_restart_after_three_failures_and_halts_on_storm() {
        let mut tracker = RestartTracker::new(3, 3, 300);

        // 1st restart after 3 failures
        assert_eq!(tracker.record_failure(100), WatchdogAction::None);
        assert_eq!(tracker.record_failure(130), WatchdogAction::None);
        assert_eq!(tracker.record_failure(160), WatchdogAction::RestartBrain);

        // 2nd restart
        assert_eq!(tracker.record_failure(190), WatchdogAction::None);
        assert_eq!(tracker.record_failure(220), WatchdogAction::None);
        assert_eq!(tracker.record_failure(250), WatchdogAction::RestartBrain);

        // 3rd restart
        assert_eq!(tracker.record_failure(280), WatchdogAction::None);
        assert_eq!(tracker.record_failure(310), WatchdogAction::None);
        assert_eq!(tracker.record_failure(340), WatchdogAction::RestartBrain);

        // 4th attempt within 300s window -> storm halted!
        assert_eq!(tracker.record_failure(370), WatchdogAction::None);
        assert_eq!(tracker.record_failure(400), WatchdogAction::None);
        assert_eq!(tracker.record_failure(430), WatchdogAction::StormHalted);
        assert!(tracker.is_storm_halted());

        // Subsequent failures stay halted until healthy recovery
        assert_eq!(tracker.record_failure(460), WatchdogAction::None);
        tracker.record_success();
        assert!(!tracker.is_storm_halted());
    }

    #[test]
    fn slices_multibyte_utf8_chinese_logs_without_panicking() {
        // Test every byte alignment (0, 1, 2) inside 3-byte UTF-8 Chinese characters
        let base = "主脑日志告警测试：进程异常退出，准备重启。".repeat(80);
        for prefix in ["", "a", "ab"] {
            let input = format!("{}{}", prefix, base);
            assert!(input.len() > 1500);
            let tail = slice_utf8_tail(&input, 1500);
            assert!(tail.len() <= 1500);
            assert!(!tail.is_empty());
            assert!(input.ends_with(&tail));
        }
    }
}
