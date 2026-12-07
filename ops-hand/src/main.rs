mod config;
mod guard;
mod protocol;
mod server;
mod shell;
mod watchdog;

use config::HandConfig;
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

    let cfg = HandConfig::load(config_path.as_deref());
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
