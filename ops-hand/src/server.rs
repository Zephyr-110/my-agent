use crate::config::HandConfig;
use crate::guard::{
    GuardDecision, SecurityGuard, extract_requested_systemd_units, extract_service_logs_params,
};
use crate::protocol::{UdsRequest, UdsResponse, UdsStreamChunk};
use crate::service_logs::query_service_logs;
use crate::shell::{
    EtckeeperParams, ResolvedShellUser, ShellExecParams, StreamOutputChunk, collect_metrics,
    exec_etckeeper, exec_shell, resolve_shell_user,
};
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{Mutex, mpsc};

const SERVICE_STATUS_TIMEOUT_SECS: u64 = 5;
const SYSTEMCTL_SHOW_PROPERTIES: &str =
    "Id,LoadState,ActiveState,SubState,MainPID,MemoryCurrent,ActiveEnterTimestampMonotonic";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SystemdUnitStatus {
    pub unit: String,
    pub load_state: String,
    pub active_state: String,
    pub sub_state: String,
    pub main_pid: Option<u32>,
    pub memory_current_bytes: Option<u64>,
    pub active_enter_monotonic_us: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl SystemdUnitStatus {
    fn with_error(unit: &str, message: String) -> Self {
        Self {
            unit: unit.to_string(),
            load_state: "unknown".to_string(),
            active_state: "unknown".to_string(),
            sub_state: "unknown".to_string(),
            main_pid: None,
            memory_current_bytes: None,
            active_enter_monotonic_us: None,
            error: Some(message),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SysServiceStatusData {
    pub units: Vec<SystemdUnitStatus>,
}

pub fn parse_systemctl_show_output(requested_unit: &str, stdout: &str) -> SystemdUnitStatus {
    let mut unit = requested_unit.to_string();
    let mut load_state = String::new();
    let mut active_state = String::new();
    let mut sub_state = String::new();
    let mut main_pid: Option<u32> = None;
    let mut memory_current_bytes: Option<u64> = None;
    let mut active_enter_monotonic_us: Option<u64> = None;

    for raw_line in stdout.lines() {
        let line = raw_line.trim();
        let Some((key, raw_val)) = line.split_once('=') else {
            continue;
        };
        let val = raw_val.trim();
        match key {
            "Id" => {
                if !val.is_empty() {
                    unit = val.to_string();
                }
            }
            "LoadState" => load_state = val.to_string(),
            "ActiveState" => active_state = val.to_string(),
            "SubState" => sub_state = val.to_string(),
            "MainPID" => {
                main_pid = val.parse::<u32>().ok();
            }
            "MemoryCurrent" => {
                memory_current_bytes = if val == "[not set]" {
                    None
                } else {
                    val.parse::<u64>().ok().filter(|&bytes| bytes != u64::MAX)
                };
            }
            "ActiveEnterTimestampMonotonic" => {
                active_enter_monotonic_us = val.parse::<u64>().ok();
            }
            _ => {}
        }
    }

    SystemdUnitStatus {
        unit,
        load_state,
        active_state,
        sub_state,
        main_pid,
        memory_current_bytes,
        active_enter_monotonic_us,
        error: None,
    }
}

async fn query_single_systemd_unit(unit: &str) -> SystemdUnitStatus {
    let mut cmd = Command::new("systemctl");
    cmd.args([
        "show",
        "--no-pager",
        &format!("--property={}", SYSTEMCTL_SHOW_PROPERTIES),
        unit,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

    let child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            return SystemdUnitStatus::with_error(
                unit,
                format!("Failed to spawn systemctl: {}", err),
            );
        }
    };

    match tokio::time::timeout(
        Duration::from_secs(SERVICE_STATUS_TIMEOUT_SECS),
        child.wait_with_output(),
    )
    .await
    {
        Ok(Ok(output)) => {
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                let msg = if stderr.is_empty() {
                    format!("systemctl exited with status {}", output.status)
                } else {
                    format!("systemctl exited with status {}: {}", output.status, stderr)
                };
                return SystemdUnitStatus::with_error(unit, msg);
            }
            let stdout = String::from_utf8_lossy(&output.stdout);
            parse_systemctl_show_output(unit, &stdout)
        }
        Ok(Err(err)) => SystemdUnitStatus::with_error(
            unit,
            format!("Failed to read systemctl output: {}", err),
        ),
        Err(_) => SystemdUnitStatus::with_error(
            unit,
            format!(
                "systemctl show timed out after {}s",
                SERVICE_STATUS_TIMEOUT_SECS
            ),
        ),
    }
}

async fn query_systemd_units(units: &[String]) -> SysServiceStatusData {
    let mut results = Vec::with_capacity(units.len());
    for unit in units {
        results.push(query_single_systemd_unit(unit).await);
    }
    SysServiceStatusData { units: results }
}

pub struct HandServerState {
    pub config: HandConfig,
    pub guard: SecurityGuard,
    pub shell_user: Option<ResolvedShellUser>,
}

impl HandServerState {
    pub fn try_new(config: HandConfig) -> Result<Self, String> {
        let shell_user = resolve_shell_user(config.shell_user.as_deref())?;
        let guard = SecurityGuard::from_config(&config);
        Ok(Self {
            config,
            guard,
            shell_user,
        })
    }

    pub async fn handle_request(
        &self,
        req: UdsRequest,
        stream_tx: Option<mpsc::Sender<StreamOutputChunk>>,
    ) -> UdsResponse {
        match self
            .guard
            .check_request(&req.action, &req.params, req.approval_token.as_deref())
        {
            GuardDecision::Allowed => {}
            GuardDecision::RequiresApproval { rule, message } => {
                return UdsResponse::approval_required(req.id, rule, message);
            }
            GuardDecision::InvalidToken { message } => {
                return UdsResponse::err(req.id, "INVALID_TOKEN", message);
            }
            GuardDecision::Denied { code, message } => {
                return UdsResponse::err(req.id, code, message);
            }
        }

        let timeout_ms = req.timeout_ms.unwrap_or(self.config.default_timeout_ms);
        match req.action.as_str() {
            "sys.metrics" => {
                let data = tokio::task::spawn_blocking(collect_metrics)
                    .await
                    .unwrap_or_else(|_| serde_json::json!({}));
                UdsResponse::ok(req.id, data)
            }
            "sys.service_status" => match extract_requested_systemd_units(
                &req.params,
                &self.config.allowed_systemd_units,
            ) {
                Ok(units) => {
                    let data = query_systemd_units(&units).await;
                    UdsResponse::ok(req.id, serde_json::to_value(data).unwrap())
                }
                Err((code, message)) => UdsResponse::err(req.id, code, message),
            },
            "sys.service_logs" => match extract_service_logs_params(
                &req.params,
                &self.config.allowed_systemd_units,
            ) {
                Ok(params) => match query_service_logs(&params).await {
                    Ok(data) => UdsResponse::ok(req.id, serde_json::to_value(data).unwrap()),
                    Err(err) => UdsResponse::err(req.id, "EXEC_ERROR", err),
                },
                Err((code, message)) => UdsResponse::err(req.id, code, message),
            },
            "shell.exec" => match serde_json::from_value::<ShellExecParams>(req.params) {
                Ok(params) => match exec_shell(
                    params,
                    timeout_ms,
                    self.config.max_output_bytes,
                    &self.guard,
                    self.shell_user.as_ref(),
                    stream_tx,
                )
                .await
                {
                    Ok(data) => UdsResponse::ok(req.id, serde_json::to_value(data).unwrap()),
                    Err(err) => UdsResponse::err(req.id, "EXEC_ERROR", err),
                },
                Err(err) => UdsResponse::err(
                    req.id,
                    "BAD_REQUEST",
                    format!("Invalid shell.exec params: {}", err),
                ),
            },
            "backup.etckeeper" => match serde_json::from_value::<EtckeeperParams>(req.params) {
                Ok(params) => match exec_etckeeper(
                    params,
                    timeout_ms,
                    self.config.max_output_bytes,
                    &self.guard,
                )
                .await
                {
                    Ok(data) => UdsResponse::ok(req.id, data),
                    Err(err) => UdsResponse::err(req.id, "EXEC_ERROR", err),
                },
                Err(err) => UdsResponse::err(
                    req.id,
                    "BAD_REQUEST",
                    format!("Invalid backup.etckeeper params: {}", err),
                ),
            },
            other => UdsResponse::err(req.id, "BAD_REQUEST", format!("Unknown action '{}'", other)),
        }
    }
}

async fn write_ndjson_line<W: AsyncWrite + Unpin>(
    writer: &Arc<Mutex<W>>,
    line: &str,
) -> Result<(), std::io::Error> {
    let mut guard = writer.lock().await;
    guard.write_all(line.as_bytes()).await?;
    guard.write_all(b"\n").await?;
    guard.flush().await
}

async fn handle_ndjson_stream<S>(stream: S, state: Arc<HandServerState>)
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (reader, writer) = tokio::io::split(stream);
    let writer = Arc::new(Mutex::new(writer));
    let mut lines = BufReader::new(reader).lines();

    while let Ok(Some(line)) = lines.next_line().await {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<UdsRequest>(trimmed) {
            Ok(req) => {
                if req.stream && req.action == "shell.exec" {
                    let (tx, mut rx) = mpsc::channel::<StreamOutputChunk>(64);
                    let req_id = req.id.clone();
                    let w_clone = writer.clone();
                    let forwarder = tokio::spawn(async move {
                        while let Some(chunk) = rx.recv().await {
                            let frame = UdsStreamChunk {
                                id: req_id.clone(),
                                event: "output",
                                stream: if chunk.is_stderr { "stderr" } else { "stdout" },
                                chunk: chunk.text,
                            };
                            if let Ok(encoded) = serde_json::to_string(&frame)
                                && write_ndjson_line(&w_clone, &encoded).await.is_err()
                            {
                                break;
                            }
                        }
                    });
                    let resp = state.handle_request(req, Some(tx)).await;
                    let _ = forwarder.await;
                    resp
                } else {
                    state.handle_request(req, None).await
                }
            }
            Err(err) => UdsResponse::err(
                "unknown".to_string(),
                "BAD_REQUEST",
                format!("Invalid NDJSON request: {}", err),
            ),
        };

        let encoded = serde_json::to_string(&response).unwrap_or_else(|_| {
            r#"{"id":"unknown","ok":false,"requires_approval":false,"data":null,"error":{"code":"INTERNAL_ERROR","message":"serialization failure"}}"#.to_string()
        });
        if write_ndjson_line(&writer, &encoded).await.is_err() {
            break;
        }
    }
}

pub async fn run_server(state: Arc<HandServerState>) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        use std::path::Path;
        use tokio::net::UnixListener;

        let sock_path = Path::new(&state.config.socket_path);
        if let Some(parent) = sock_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create socket parent dir: {}", e))?;
        }
        if sock_path.exists() {
            let _ = std::fs::remove_file(sock_path);
        }

        let listener = UnixListener::bind(sock_path)
            .map_err(|e| format!("Failed to bind UDS {}: {}", sock_path.display(), e))?;
        let perms = std::fs::Permissions::from_mode(state.config.socket_mode);
        std::fs::set_permissions(sock_path, perms).map_err(|e| {
            let _ = std::fs::remove_file(sock_path);
            format!(
                "Failed to set UDS permissions {:o} on {}: {}",
                state.config.socket_mode,
                sock_path.display(),
                e
            )
        })?;
        tracing::info!("ops-hand listening on UDS {}", sock_path.display());

        if let Some(addr) = state.config.listen_tcp.clone() {
            let tcp_state = state.clone();
            tokio::spawn(async move {
                if let Err(err) = run_tcp_listener(&addr, tcp_state).await {
                    tracing::error!("TCP listener error: {}", err);
                }
            });
        }

        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let st = state.clone();
                    tokio::spawn(async move {
                        handle_ndjson_stream(stream, st).await;
                    });
                }
                Err(err) => {
                    tracing::error!("UDS accept error: {}", err);
                }
            }
        }
    }

    #[cfg(windows)]
    {
        let pipe_name = std::env::var("HAND_PIPE_NAME")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| r"\\.\pipe\my-agent-hand".to_string());
        let addr = state
            .config
            .listen_tcp
            .clone()
            .unwrap_or_else(|| "127.0.0.1:18791".to_string());

        let tcp_state = state.clone();
        let tcp_addr = addr.clone();
        tokio::spawn(async move {
            if let Err(err) = run_tcp_listener(&tcp_addr, tcp_state).await {
                tracing::warn!("TCP dev listener error ({}): {}", tcp_addr, err);
            }
        });

        run_named_pipe_listener(&pipe_name, state).await
    }
}

#[cfg(windows)]
async fn run_named_pipe_listener(
    pipe_name: &str,
    state: Arc<HandServerState>,
) -> Result<(), String> {
    use tokio::net::windows::named_pipe::ServerOptions;

    let mut server = ServerOptions::new()
        .first_pipe_instance(true)
        .create(pipe_name)
        .map_err(|e| format!("Failed to create Named Pipe {}: {}", pipe_name, e))?;

    tracing::info!(
        "ops-hand listening on Windows Named Pipe {} (local IPC)",
        pipe_name
    );

    loop {
        server
            .connect()
            .await
            .map_err(|e| format!("Named Pipe accept error: {}", e))?;
        let connected = server;
        server = ServerOptions::new()
            .create(pipe_name)
            .map_err(|e| format!("Failed to create next Named Pipe instance: {}", e))?;

        let st = state.clone();
        tokio::spawn(async move {
            handle_ndjson_stream(connected, st).await;
        });
    }
}

async fn run_tcp_listener(addr: &str, state: Arc<HandServerState>) -> Result<(), String> {
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("Failed to bind TCP {}: {}", addr, e))?;
    tracing::info!("ops-hand listening on TCP {} (dev loopback)", addr);
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                let st = state.clone();
                tokio::spawn(async move {
                    handle_ndjson_stream(stream, st).await;
                });
            }
            Err(err) => {
                tracing::error!("TCP accept error: {}", err);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_running_service_systemctl_show_output() {
        let output = "\
Id=agent-brain.service
LoadState=loaded
ActiveState=active
SubState=running
MainPID=4210
MemoryCurrent=134217728
ActiveEnterTimestampMonotonic=987654321
";
        let parsed = parse_systemctl_show_output("agent-brain.service", output);
        assert_eq!(
            parsed,
            SystemdUnitStatus {
                unit: "agent-brain.service".to_string(),
                load_state: "loaded".to_string(),
                active_state: "active".to_string(),
                sub_state: "running".to_string(),
                main_pid: Some(4210),
                memory_current_bytes: Some(134_217_728),
                active_enter_monotonic_us: Some(987_654_321),
                error: None,
            }
        );
        let json = serde_json::to_value(&parsed).unwrap();
        assert!(json.get("error").is_none());
    }

    #[test]
    fn parses_inactive_service_and_not_set_memory_current_as_null() {
        let output = "\
Id=caddy.service
LoadState=loaded
ActiveState=inactive
SubState=dead
MainPID=0
MemoryCurrent=[not set]
ActiveEnterTimestampMonotonic=0
";
        let parsed = parse_systemctl_show_output("caddy.service", output);
        assert_eq!(parsed.unit, "caddy.service");
        assert_eq!(parsed.load_state, "loaded");
        assert_eq!(parsed.active_state, "inactive");
        assert_eq!(parsed.sub_state, "dead");
        assert_eq!(parsed.main_pid, Some(0));
        assert_eq!(parsed.memory_current_bytes, None);
        assert_eq!(parsed.active_enter_monotonic_us, Some(0));
        assert_eq!(parsed.error, None);

        let json = serde_json::to_value(&parsed).unwrap();
        assert_eq!(json["memory_current_bytes"], serde_json::Value::Null);
    }

    #[test]
    fn handles_non_numeric_or_max_memory_current_gracefully() {
        let output_non_num = "\
Id=ops-hand.service
LoadState=loaded
ActiveState=active
SubState=running
MainPID=101
MemoryCurrent=infinity
ActiveEnterTimestampMonotonic=555
";
        let parsed1 = parse_systemctl_show_output("ops-hand.service", output_non_num);
        assert_eq!(parsed1.memory_current_bytes, None);
        assert_eq!(parsed1.main_pid, Some(101));

        let output_u64_max = format!(
            "Id=ops-hand.service\nLoadState=loaded\nActiveState=active\nSubState=running\nMainPID=101\nMemoryCurrent={}\nActiveEnterTimestampMonotonic=555\n",
            u64::MAX
        );
        let parsed2 = parse_systemctl_show_output("ops-hand.service", &output_u64_max);
        assert_eq!(parsed2.memory_current_bytes, None);
    }

    #[tokio::test]
    async fn handle_request_rejects_disallowed_unit_with_forbidden() {
        let state = HandServerState::try_new(HandConfig::default()).unwrap();
        let resp = state
            .handle_request(
                UdsRequest {
                    id: "req_svc_deny".to_string(),
                    action: "sys.service_status".to_string(),
                    params: serde_json::json!({ "unit": "sshd.service" }),
                    approval_token: None,
                    timeout_ms: None,
                    stream: false,
                },
                None,
            )
            .await;
        assert!(!resp.ok);
        assert!(!resp.requires_approval);
        assert_eq!(resp.error.as_ref().map(|e| e.code.as_str()), Some("FORBIDDEN"));
    }

    #[test]
    fn try_new_fails_closed_when_configured_shell_user_is_unresolvable() {
        let cfg = HandConfig {
            shell_user: Some("nonexistent_ops_hand_user_99999".to_string()),
            ..HandConfig::default()
        };
        let err = HandServerState::try_new(cfg)
            .err()
            .expect("HandServerState::try_new must reject unresolvable shell_user");
        assert!(err.contains("nonexistent_ops_hand_user_99999"));
    }

    #[tokio::test]
    async fn handle_request_validates_service_logs_unit_and_params() {
        let state = HandServerState::try_new(HandConfig::default()).unwrap();

        let forbidden = state
            .handle_request(
                UdsRequest {
                    id: "req_logs_deny".to_string(),
                    action: "sys.service_logs".to_string(),
                    params: serde_json::json!({ "unit": "sshd.service", "lines": 20 }),
                    approval_token: None,
                    timeout_ms: None,
                    stream: false,
                },
                None,
            )
            .await;
        assert!(!forbidden.ok);
        assert!(!forbidden.requires_approval);
        assert_eq!(
            forbidden.error.as_ref().map(|e| e.code.as_str()),
            Some("FORBIDDEN")
        );

        let invalid = state
            .handle_request(
                UdsRequest {
                    id: "req_logs_bad".to_string(),
                    action: "sys.service_logs".to_string(),
                    params: serde_json::json!({
                        "unit": "agent-brain.service",
                        "since": "-10 minutes ago"
                    }),
                    approval_token: None,
                    timeout_ms: None,
                    stream: false,
                },
                None,
            )
            .await;
        assert!(!invalid.ok);
        assert!(!invalid.requires_approval);
        assert_eq!(
            invalid.error.as_ref().map(|e| e.code.as_str()),
            Some("INVALID_PARAMS")
        );
    }
}
