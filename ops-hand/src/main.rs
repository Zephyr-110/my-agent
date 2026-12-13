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

fn main() {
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

    // Resolve and cache shell_user ONCE on the single main thread before creating the Tokio
    // runtime (avoids thread-safety issues and fails fast if configured shell_user is invalid).
    let state = match HandServerState::try_new(cfg) {
        Ok(s) => Arc::new(s),
        Err(err) => {
            tracing::error!("Fatal shell_user privilege-drop error: {}", err);
            std::process::exit(1);
        }
    };

    let secret_fp = hmac_secret_fingerprint(&state.config.hmac_secret);
    let shell_user_display = match state.shell_user.as_ref() {
        Some(u) => format!("{} (uid={}, gid={})", u.username, u.uid, u.gid),
        None => "<current-user>".to_string(),
    };
    tracing::info!(
        "ops-hand initialized (config={}, shell_user={}, hmac_secret_fp={})",
        config_path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "<default>".to_string()),
        shell_user_display,
        secret_fp
    );
    if state.config.hmac_secret.starts_with("REPLACE_WITH_") {
        tracing::warn!(
            "ops-hand hmac_secret is still a placeholder! Update /etc/my-agent/hand.toml to match /etc/my-agent/brain.env HAND_HMAC_SECRET."
        );
    }

    #[cfg(unix)]
    if unsafe { libc::geteuid() } == 0 && state.shell_user.is_none() {
        tracing::warn!(
            "ops-hand is running as root without shell_user configured! Set shell_user = \"agent-ops\" in hand.toml so OS permissions enforce /etc/my-agent secret isolation."
        );
    }

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap_or_else(|err| {
            tracing::error!("Fatal Tokio runtime init error: {}", err);
            std::process::exit(1);
        });

    runtime.block_on(async move {
        let watchdog_cfg = state.config.watchdog.clone();
        tokio::spawn(async move {
            watchdog::run_watchdog(watchdog_cfg).await;
        });

        if let Err(err) = run_server(state).await {
            tracing::error!("ops-hand server terminated with error: {}", err);
            std::process::exit(1);
        }
    });
}
