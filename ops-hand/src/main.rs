mod config;
mod guard;
mod protocol;
mod server;
mod service_logs;
mod shell;
mod watchdog;

use config::{HandConfig, hmac_secret_fingerprint};
use server::{HandServerState, run_server};
use std::path::PathBuf;
use std::sync::Arc;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let config_path = std::env::args()
        .skip_while(|a| a != "--config")
        .nth(1)
        .or_else(|| std::env::var("HAND_CONFIG").ok())
        .map(PathBuf::from)
        .or_else(|| {
            let default_linux = PathBuf::from("/etc/my-agent/hand.toml");
            if default_linux.exists() {
                Some(default_linux)
            } else {
                None
            }
        });

    let cfg = match HandConfig::load(config_path.as_deref()) {
        Ok(c) => c,
        Err(err) => {
            tracing::error!("Fatal config error: {}", err);
            std::process::exit(1);
        }
    };

    let secret_fp = hmac_secret_fingerprint(&cfg.hmac_secret);
    tracing::info!(
        "ops-hand initialized (config={}, shell_user={}, hmac_secret_fp={})",
        config_path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "<default>".to_string()),
        cfg.shell_user.as_deref().unwrap_or("<current-user>"),
        secret_fp
    );
    if cfg.hmac_secret.starts_with("REPLACE_WITH_") {
        tracing::warn!(
            "ops-hand hmac_secret is still a placeholder! Update /etc/my-agent/hand.toml to match /etc/my-agent/brain.env HAND_HMAC_SECRET."
        );
    }

    #[cfg(unix)]
    if unsafe { libc::geteuid() } == 0 && cfg.shell_user.as_deref().unwrap_or("").trim().is_empty() {
        tracing::warn!(
            "ops-hand is running as root without shell_user configured! Set shell_user = \"agent-ops\" in hand.toml so OS permissions enforce /etc/my-agent secret isolation."
        );
    }
    let watchdog_cfg = cfg.watchdog.clone();
    let state = Arc::new(HandServerState::new(cfg));

    tokio::spawn(async move {
        watchdog::run_watchdog(watchdog_cfg).await;
    });

    if let Err(err) = run_server(state).await {
        tracing::error!("ops-hand server terminated with error: {}", err);
        std::process::exit(1);
    }
}
