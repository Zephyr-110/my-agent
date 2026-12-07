use crate::config::HandConfig;
use crate::guard::{GuardDecision, SecurityGuard};
use crate::protocol::{UdsRequest, UdsResponse, UdsStreamChunk};
use crate::shell::{
    EtckeeperParams, ShellExecParams, StreamOutputChunk, collect_metrics, exec_etckeeper,
    exec_shell,
};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{Mutex, mpsc};

pub struct HandServerState {
    pub config: HandConfig,
    pub guard: SecurityGuard,
}

impl HandServerState {
    pub fn new(config: HandConfig) -> Self {
        let guard = SecurityGuard::from_config(&config);
        Self { config, guard }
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
        }

        let timeout_ms = req.timeout_ms.unwrap_or(self.config.default_timeout_ms);
        match req.action.as_str() {
            "sys.metrics" => {
                let data = tokio::task::spawn_blocking(collect_metrics)
                    .await
                    .unwrap_or_else(|_| serde_json::json!({}));
                UdsResponse::ok(req.id, data)
            }
            "shell.exec" => match serde_json::from_value::<ShellExecParams>(req.params) {
                Ok(params) => match exec_shell(
                    params,
                    timeout_ms,
                    self.config.max_output_bytes,
                    &self.guard,
                    self.config.shell_user.as_deref(),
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
                            if let Ok(encoded) = serde_json::to_string(&frame) {
                                if write_ndjson_line(&w_clone, &encoded).await.is_err() {
                                    break;
                                }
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
        let _ = std::fs::set_permissions(sock_path, perms);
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
