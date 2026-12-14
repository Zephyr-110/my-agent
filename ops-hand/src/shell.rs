use crate::guard::SecurityGuard;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::process::Stdio;
use std::time::{Duration, Instant};
use sysinfo::{Disks, System};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio::time::timeout;

#[derive(Debug, Clone, Deserialize)]
pub struct ShellExecParams {
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env_extra: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShellExecData {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
    pub duration_ms: u64,
}

#[derive(Debug, Clone)]
pub struct StreamOutputChunk {
    pub is_stderr: bool,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EtckeeperParams {
    pub op: String,
    #[allow(dead_code)]
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    pub commit_hash: Option<String>,
    #[allow(dead_code)]
    #[serde(default)]
    pub limit: Option<u32>,
}

pub fn collect_metrics() -> Value {
    let mut sys = System::new_all();
    sys.refresh_cpu_usage();
    std::thread::sleep(Duration::from_millis(120));
    sys.refresh_cpu_usage();
    sys.refresh_memory();

    let cpu_usage_pct = (sys.global_cpu_usage() as f64 * 10.0).round() / 10.0;
    let cpu_cores = sys.cpus().len();
    let load = System::load_average();
    let mem_total_mb = sys.total_memory() / (1024 * 1024);
    let mem_used_mb = sys.used_memory() / (1024 * 1024);
    let swap_total_mb = sys.total_swap() / (1024 * 1024);
    let swap_used_mb = sys.used_swap() / (1024 * 1024);

    let disks = Disks::new_with_refreshed_list();
    let (disk_root_used_pct, disk_root_used_gb, disk_root_total_gb) = disks
        .iter()
        .find(|d| {
            let mp = d.mount_point().to_string_lossy();
            mp == "/" || mp == "C:\\" || mp == "C:/"
        })
        .or_else(|| disks.first())
        .map(|d| {
            let total = d.total_space();
            if total == 0 {
                (0.0, 0.0, 0.0)
            } else {
                let used = total.saturating_sub(d.available_space());
                let pct = (((used as f64 / total as f64) * 1000.0).round()) / 10.0;
                let gb_div = 1024.0 * 1024.0 * 1024.0;
                let used_gb = ((used as f64 / gb_div) * 10.0).round() / 10.0;
                let total_gb = ((total as f64 / gb_div) * 10.0).round() / 10.0;
                (pct, used_gb, total_gb)
            }
        })
        .unwrap_or((0.0, 0.0, 0.0));

    json!({
        "cpu_usage_pct": cpu_usage_pct,
        "cpu_cores": cpu_cores,
        "load_avg": [
            (load.one * 100.0).round() / 100.0,
            (load.five * 100.0).round() / 100.0,
            (load.fifteen * 100.0).round() / 100.0,
        ],
        "mem_total_mb": mem_total_mb,
        "mem_used_mb": mem_used_mb,
        "swap_total_mb": swap_total_mb,
        "swap_used_mb": swap_used_mb,
        "disk_root_used_pct": disk_root_used_pct,
        "disk_root_used_gb": disk_root_used_gb,
        "disk_root_total_gb": disk_root_total_gb,
        "uptime_sec": System::uptime(),
    })
}

pub fn truncate_head_tail(input: &str, max_bytes: usize) -> (String, bool) {
    if input.len() <= max_bytes {
        return (input.to_string(), false);
    }
    if max_bytes < 64 {
        return (input.chars().take(max_bytes).collect(), true);
    }
    let marker = "\n... [output truncated to protect context budget] ...\n";
    let avail = max_bytes.saturating_sub(marker.len());
    let head_budget = avail / 2;
    let tail_budget = avail - head_budget;

    let mut head_end = head_budget.min(input.len());
    while head_end > 0 && !input.is_char_boundary(head_end) {
        head_end -= 1;
    }

    let mut tail_start = input.len().saturating_sub(tail_budget);
    while tail_start < input.len() && !input.is_char_boundary(tail_start) {
        tail_start += 1;
    }

    let combined = format!("{}{}{}", &input[..head_end], marker, &input[tail_start..]);
    (combined, true)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedShellUser {
    pub uid: u32,
    pub gid: u32,
    pub username: String,
    pub home_dir: String,
}

/// Resolves the configured `shell_user` once (intended for single-threaded startup before Tokio
/// spawns worker threads). Returns `Ok(None)` only when `shell_user` is unconfigured/blank.
/// Returns `Err` (fail-closed) whenever a `shell_user` is configured but cannot be resolved, so
/// `ops-hand` refuses to start or silently fall back to root.
pub fn resolve_shell_user(shell_user: Option<&str>) -> Result<Option<ResolvedShellUser>, String> {
    let Some(username) = shell_user.map(str::trim).filter(|u| !u.is_empty()) else {
        return Ok(None);
    };

    #[cfg(unix)]
    {
        use std::ffi::{CStr, CString};
        use std::mem::MaybeUninit;

        let c_name = CString::new(username).map_err(|_| {
            format!(
                "Configured shell_user '{}' contains an invalid NUL byte",
                username
            )
        })?;

        let initial_size = unsafe { libc::sysconf(libc::_SC_GETPW_R_SIZE_MAX) };
        let mut buf_len: usize = if initial_size > 0 {
            (initial_size as usize).clamp(1024, 65_536)
        } else {
            16_384
        };

        loop {
            let mut pwd = MaybeUninit::<libc::passwd>::zeroed();
            let mut result: *mut libc::passwd = std::ptr::null_mut();
            let mut buf: Vec<libc::c_char> = vec![0; buf_len];

            let rc = unsafe {
                libc::getpwnam_r(
                    c_name.as_ptr(),
                    pwd.as_mut_ptr(),
                    buf.as_mut_ptr(),
                    buf.len(),
                    &mut result,
                )
            };

            if rc == libc::ERANGE && buf_len < 1024 * 1024 {
                buf_len *= 2;
                continue;
            }
            if rc != 0 {
                return Err(format!(
                    "Failed to resolve configured shell_user '{}': {}",
                    username,
                    std::io::Error::from_raw_os_error(rc)
                ));
            }
            if result.is_null() {
                return Err(format!(
                    "Configured shell_user '{}' not found in /etc/passwd; refusing to fall back to root",
                    username
                ));
            }

            let pwd = unsafe { pwd.assume_init() };
            let home_dir = if pwd.pw_dir.is_null() {
                "/tmp".to_string()
            } else {
                let raw = unsafe { CStr::from_ptr(pwd.pw_dir) }
                    .to_string_lossy()
                    .trim()
                    .to_string();
                if raw.is_empty() {
                    "/tmp".to_string()
                } else {
                    raw
                }
            };

            return Ok(Some(ResolvedShellUser {
                uid: pwd.pw_uid,
                gid: pwd.pw_gid,
                username: username.to_string(),
                home_dir,
            }));
        }
    }

    #[cfg(not(unix))]
    {
        Err(format!(
            "Configured shell_user '{}' cannot be resolved on this non-Unix platform; refusing to run without privilege drop",
            username
        ))
    }
}

/// Drops supplementary groups, primary GID, and UID in the forked child before `exec`.
/// Uses only async-signal-safe syscalls and zero heap allocations. Fails closed on every error
/// (including `EPERM` from `setgroups`) so inherited groups such as `agent-brain` can never leak.
#[cfg(unix)]
unsafe fn drop_unix_privileges(
    uid: libc::uid_t,
    gid: libc::gid_t,
    cwd: Option<&std::ffi::CStr>,
) -> std::io::Result<()> {
    // 1. Clear ALL supplementary groups while still holding CAP_SETGID.
    if unsafe { libc::setgroups(0, std::ptr::null()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // 2. Set primary GID (real, effective, and saved set-group-ID when privileged).
    if unsafe { libc::setgid(gid) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // 3. Set UID last (irreversibly drops root across real, effective, and saved set-user-ID).
    if unsafe { libc::setuid(uid) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    // 4. Verify dropped credentials before exec.
    if unsafe { libc::getuid() } != uid
        || unsafe { libc::geteuid() } != uid
        || unsafe { libc::getgid() } != gid
        || unsafe { libc::getegid() } != gid
    {
        return Err(std::io::Error::from_raw_os_error(libc::EPERM));
    }
    #[cfg(target_os = "linux")]
    {
        let ngroups = unsafe { libc::getgroups(0, std::ptr::null_mut()) };
        if ngroups != 0 {
            return Err(std::io::Error::from_raw_os_error(libc::EPERM));
        }
    }
    // 5. Apply working directory AFTER dropping privileges so OS permissions enforce cwd access.
    if let Some(dir) = cwd
        && unsafe { libc::chdir(dir.as_ptr()) } != 0
    {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

pub async fn exec_shell(
    params: ShellExecParams,
    timeout_ms: u64,
    max_output_bytes: usize,
    guard: &SecurityGuard,
    shell_user: Option<&ResolvedShellUser>,
    stream_tx: Option<mpsc::Sender<StreamOutputChunk>>,
) -> Result<ShellExecData, String> {
    let start = Instant::now();
    #[allow(unused_mut)]
    let mut sanitized_env = guard.sanitize_env(params.env_extra.as_ref());

    #[cfg(unix)]
    let (mut cmd, apply_cwd_via_command, effective_cwd) = {
        let mut c = Command::new("/bin/bash");
        // Non-login, non-interactive clean bash: never sources /root/.bash_profile or ~/.bashrc
        c.arg("--noprofile")
            .arg("--norc")
            .arg("-c")
            .arg(&params.command);
        // Isolate shell and all spawned descendants in their own process group so timeouts
        // can reliably SIGKILL the entire tree (-pgid).
        c.process_group(0);

        let explicit_cwd = params
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let (apply_via_cmd, resolved_cwd) = if let Some(u) = shell_user {
            sanitized_env.insert("HOME".to_string(), u.home_dir.clone());
            sanitized_env.insert("USER".to_string(), u.username.clone());
            sanitized_env.insert("LOGNAME".to_string(), u.username.clone());
            sanitized_env.insert("SHELL".to_string(), "/bin/bash".to_string());
            let fallback_cwd = if std::path::Path::new(&u.home_dir).is_dir() {
                u.home_dir.clone()
            } else {
                "/tmp".to_string()
            };
            let target_cwd = explicit_cwd.unwrap_or(fallback_cwd);
            let cwd_cstr = std::ffi::CString::new(target_cwd)
                .map_err(|_| "Invalid cwd containing NUL byte".to_string())?;
            let target_uid: libc::uid_t = u.uid;
            let target_gid: libc::gid_t = u.gid;
            // SAFETY: `drop_unix_privileges` invokes only async-signal-safe libc syscalls and
            // performs zero heap allocations; `cwd_cstr` is allocated in the parent before fork.
            unsafe {
                c.pre_exec(move || unsafe {
                    drop_unix_privileges(target_uid, target_gid, Some(cwd_cstr.as_c_str()))
                });
            }
            (false, None)
        } else {
            (true, explicit_cwd)
        };
        sanitized_env
            .entry("PATH".to_string())
            .or_insert_with(|| "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin".to_string());
        (c, apply_via_cmd, resolved_cwd)
    };

    #[cfg(windows)]
    let (mut cmd, apply_cwd_via_command, effective_cwd): (Command, bool, Option<String>) = {
        let _ = shell_user;
        let mut c = Command::new("powershell");
        c.arg("-NoProfile")
            .arg("-NonInteractive")
            .arg("-Command")
            .arg(&params.command);
        let explicit_cwd = params
            .cwd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        (c, true, explicit_cwd)
    };

    cmd.env_clear();
    cmd.envs(&sanitized_env);
    if apply_cwd_via_command && let Some(cwd) = effective_cwd {
        cmd.current_dir(cwd);
    }
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("Failed to spawn shell process: {}", err))?;

    let mut child_stdout = child.stdout.take();
    let mut child_stderr = child.stderr.take();

    let stream_tx_out = stream_tx.clone();
    let out_task = tokio::spawn(async move {
        let mut collected = Vec::new();
        if let Some(ref mut reader) = child_stdout {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        let slice = &buf[..n];
                        // Cap in-memory buffer at 2MB to protect 2C4G VPS RAM
                        if collected.len() < 2 * 1024 * 1024 {
                            collected.extend_from_slice(slice);
                        }
                        if let Some(ref tx) = stream_tx_out {
                            let text = String::from_utf8_lossy(slice).to_string();
                            let _ = tx.send(StreamOutputChunk { is_stderr: false, text }).await;
                        }
                    }
                    Err(_) => break,
                }
            }
        }
        collected
    });

    let stream_tx_err = stream_tx;
    let err_task = tokio::spawn(async move {
        let mut collected = Vec::new();
        if let Some(ref mut reader) = child_stderr {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        let slice = &buf[..n];
                        if collected.len() < 1024 * 1024 {
                            collected.extend_from_slice(slice);
                        }
                        if let Some(ref tx) = stream_tx_err {
                            let text = String::from_utf8_lossy(slice).to_string();
                            let _ = tx.send(StreamOutputChunk { is_stderr: true, text }).await;
                        }
                    }
                    Err(_) => break,
                }
            }
        }
        collected
    });

    let status = match timeout(Duration::from_millis(timeout_ms), child.wait()).await {
        Ok(Ok(s)) => s,
        Ok(Err(err)) => {
            out_task.abort();
            err_task.abort();
            let _ = out_task.await;
            let _ = err_task.await;
            return Err(format!("Shell execution I/O error: {}", err));
        }
        Err(_) => {
            #[cfg(unix)]
            if let Some(pid) = child.id()
                && let Ok(pgid) = libc::pid_t::try_from(pid)
                && pgid > 0
            {
                // SAFETY: `child` was spawned with `process_group(0)`, so its PID equals its PGID.
                // Signaling `-pgid` with SIGKILL terminates the shell and all background descendants.
                unsafe {
                    libc::kill(-pgid, libc::SIGKILL);
                }
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
            out_task.abort();
            err_task.abort();
            let _ = out_task.await;
            let _ = err_task.await;
            return Err(format!("Shell command timed out after {}ms", timeout_ms));
        }
    };

    let raw_stdout_bytes = out_task.await.unwrap_or_default();
    let raw_stderr_bytes = err_task.await.unwrap_or_default();

    let duration_ms = start.elapsed().as_millis() as u64;
    let exit_code = status.code().unwrap_or(-1);
    let raw_stdout = String::from_utf8_lossy(&raw_stdout_bytes).to_string();
    let raw_stderr = String::from_utf8_lossy(&raw_stderr_bytes).to_string();

    let combined_len = raw_stdout.len() + raw_stderr.len();
    let (stdout, stderr, truncated) = if combined_len > max_output_bytes {
        let stdout_budget = (max_output_bytes * 3) / 4;
        let stderr_budget = max_output_bytes.saturating_sub(stdout_budget);
        let (s_out, t1) = truncate_head_tail(&raw_stdout, stdout_budget);
        let (s_err, t2) = truncate_head_tail(&raw_stderr, stderr_budget);
        (s_out, s_err, t1 || t2)
    } else {
        (raw_stdout, raw_stderr, false)
    };

    Ok(ShellExecData {
        exit_code,
        stdout,
        stderr,
        truncated,
        duration_ms,
    })
}

pub async fn exec_etckeeper(
    params: EtckeeperParams,
    timeout_ms: u64,
    max_output_bytes: usize,
    guard: &SecurityGuard,
) -> Result<Value, String> {
    #[cfg(windows)]
    {
        let _ = (timeout_ms, max_output_bytes, guard);
        if params.op == "log" {
            return Ok(json!({
                "op": "log",
                "exit_code": 0,
                "commits": [
                    { "hash": "HEAD", "date": "dev-local", "message": "etckeeper log is Linux-only (simulated)" }
                ],
                "stdout": "",
                "stderr": "",
            }));
        }
        Ok(json!({
            "op": params.op,
            "exit_code": 0,
            "stdout": "etckeeper is only active on Linux hosts (simulated OK on Windows dev)",
            "stderr": "",
            "commit_hash": params.commit_hash,
        }))
    }

    #[cfg(unix)]
    {
        if params.op == "log" {
            let limit = params.limit.unwrap_or(15).min(50);
            let res = exec_shell(
                ShellExecParams {
                    command: format!(
                        "etckeeper vcs log -n {} --pretty=format:'%h|%ci|%s'",
                        limit
                    ),
                    cwd: Some("/etc".to_string()),
                    env_extra: None,
                },
                timeout_ms,
                max_output_bytes,
                guard,
                None,
                None,
            )
            .await?;

            let commits: Vec<Value> = res
                .stdout
                .lines()
                .filter_map(|line| {
                    let mut parts = line.splitn(3, '|');
                    let hash = parts.next()?.trim();
                    let date = parts.next()?.trim();
                    let message = parts.next()?.trim();
                    Some(json!({ "hash": hash, "date": date, "message": message }))
                })
                .collect();

            return Ok(json!({
                "op": "log",
                "exit_code": res.exit_code,
                "commits": commits,
                "stdout": res.stdout,
                "stderr": res.stderr,
            }));
        }

        let command = match params.op.as_str() {
            "commit" => {
                let msg = params
                    .message
                    .unwrap_or_else(|| "ai: automated /etc snapshot".to_string())
                    .replace('\'', "'\"'\"'");
                format!(
                    "etckeeper commit '{}' && etckeeper vcs rev-parse HEAD",
                    msg
                )
            }
            "rollback" => {
                let target = params
                    .commit_hash
                    .clone()
                    .unwrap_or_else(|| "HEAD~1".to_string());
                if !(4..=64).contains(&target.len())
                    || !target.as_bytes()[0].is_ascii_alphanumeric()
                    || !target
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '~' | '^' | '-' | '_' | '.'))
                {
                    return Err("Invalid commit_hash format".to_string());
                }
                format!(
                    "etckeeper vcs checkout {} -- . && etckeeper commit 'ai: rollback /etc to {}'",
                    target, target
                )
            }
            other => return Err(format!("Unsupported etckeeper op: {}", other)),
        };

        let res = exec_shell(
            ShellExecParams {
                command,
                cwd: Some("/etc".to_string()),
                env_extra: None,
            },
            timeout_ms,
            max_output_bytes,
            guard,
            None,
            None,
        )
        .await?;

        Ok(json!({
            "op": params.op,
            "exit_code": res.exit_code,
            "stdout": res.stdout,
            "stderr": res.stderr,
            "commit_hash": params.commit_hash,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::HandConfig;

    #[test]
    fn truncates_large_output_preserving_head_and_tail() {
        let big = format!("START-{}-END", "x".repeat(50_000));
        let (out, truncated) = truncate_head_tail(&big, 1024);
        assert!(truncated);
        assert!(out.starts_with("START-"));
        assert!(out.ends_with("-END"));
        assert!(out.len() <= 1024);
    }

    #[tokio::test]
    async fn executes_basic_shell_command_and_streams_chunks() {
        let guard = SecurityGuard::from_config(&HandConfig::default());
        let (tx, mut rx) = mpsc::channel(16);
        let res = exec_shell(
            ShellExecParams {
                command: "echo hello-ops-hand-stream".to_string(),
                cwd: None,
                env_extra: None,
            },
            10_000,
            32 * 1024,
            &guard,
            None,
            Some(tx),
        )
        .await
        .unwrap();

        let mut streamed = String::new();
        while let Ok(chunk) = rx.try_recv() {
            streamed.push_str(&chunk.text);
        }

        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.contains("hello-ops-hand-stream"));
        assert!(streamed.contains("hello-ops-hand-stream"));
        assert!(!res.truncated);
    }

    #[test]
    fn resolve_shell_user_returns_none_when_unconfigured() {
        assert_eq!(resolve_shell_user(None).unwrap(), None);
        assert_eq!(resolve_shell_user(Some("")).unwrap(), None);
        assert_eq!(resolve_shell_user(Some("   ")).unwrap(), None);
    }

    #[test]
    fn resolve_shell_user_fails_closed_for_nonexistent_user() {
        let err = resolve_shell_user(Some("nonexistent_ops_hand_user_99999"))
            .expect_err("configured nonexistent shell_user must fail closed");
        assert!(err.contains("nonexistent_ops_hand_user_99999"));
    }

    #[cfg(unix)]
    #[test]
    fn resolve_shell_user_resolves_root_account() {
        let user = resolve_shell_user(Some("root"))
            .expect("root user must resolve on Unix")
            .expect("Some(root)");
        assert_eq!(user.uid, 0);
        assert_eq!(user.username, "root");
        assert!(!user.home_dir.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn exec_shell_clears_supplementary_groups_or_fails_closed() {
        let guard = SecurityGuard::from_config(&HandConfig::default());
        if unsafe { libc::geteuid() } == 0 {
            let candidate = ["agent-ops", "nobody"]
                .into_iter()
                .find_map(|name| resolve_shell_user(Some(name)).ok().flatten())
                .expect("expected agent-ops or nobody user on Unix host");

            let res = exec_shell(
                ShellExecParams {
                    command: "id -u; id -g; id -G".to_string(),
                    cwd: None,
                    env_extra: None,
                },
                10_000,
                32 * 1024,
                &guard,
                Some(&candidate),
                None,
            )
            .await
            .expect("privileged drop to configured shell_user must succeed");

            assert_eq!(res.exit_code, 0);
            let lines: Vec<&str> = res.stdout.lines().map(str::trim).collect();
            assert_eq!(lines.len(), 3, "unexpected id output: {:?}", lines);
            assert_eq!(lines[0], candidate.uid.to_string());
            assert_eq!(lines[1], candidate.gid.to_string());
            // Only the primary gid remains; all parent supplementary groups (e.g. agent-brain) are cleared.
            assert_eq!(lines[2], candidate.gid.to_string());
        } else {
            // Without CAP_SETGID, setgroups(0, null) returns EPERM and spawn must fail closed
            // instead of silently running with inherited supplementary groups.
            let unpriv = ResolvedShellUser {
                uid: unsafe { libc::getuid() },
                gid: unsafe { libc::getgid() },
                username: "self".to_string(),
                home_dir: "/tmp".to_string(),
            };
            let err = exec_shell(
                ShellExecParams {
                    command: "id".to_string(),
                    cwd: None,
                    env_extra: None,
                },
                10_000,
                32 * 1024,
                &guard,
                Some(&unpriv),
                None,
            )
            .await
            .expect_err("unprivileged setgroups failure must fail closed");
            assert!(err.contains("Failed to spawn shell process"));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn exec_shell_timeout_kills_background_process_group_and_finishes_readers() {
        let guard = SecurityGuard::from_config(&HandConfig::default());
        let pid_file = std::env::temp_dir().join(format!(
            "ops_hand_pgid_cleanup_{}_{}.pid",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::remove_file(&pid_file);

        let (tx, mut rx) = mpsc::channel(32);
        let err = exec_shell(
            ShellExecParams {
                command: format!(
                    "sleep 30 & echo $! > '{}'; echo hi; sleep 30",
                    pid_file.display()
                ),
                cwd: None,
                env_extra: None,
            },
            400,
            32 * 1024,
            &guard,
            None,
            Some(tx),
        )
        .await
        .expect_err("command with sleep 30 must time out");
        assert!(err.contains("timed out"), "unexpected error: {}", err);

        // Output reader tasks must be cleaned up promptly so the stream channel closes.
        let mut streamed = String::new();
        let closed_promptly = timeout(Duration::from_millis(500), async {
            while let Some(chunk) = rx.recv().await {
                streamed.push_str(&chunk.text);
            }
        })
        .await
        .is_ok();
        assert!(
            closed_promptly,
            "stream channel must close promptly after timeout"
        );
        assert!(
            streamed.contains("hi"),
            "expected 'hi' in streamed output, got {:?}",
            streamed
        );

        let bg_pid: libc::pid_t = std::fs::read_to_string(&pid_file)
            .expect("background sleep pid file must exist")
            .trim()
            .parse()
            .expect("background sleep pid must be an integer");
        let _ = std::fs::remove_file(&pid_file);

        // Poll briefly for init/subreaper to finish reaping the SIGKILLed background sleep.
        let mut gone = false;
        for _ in 0..50 {
            let rc = unsafe { libc::kill(bg_pid, 0) };
            if rc == -1 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
                gone = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            gone,
            "background sleep (pid {}) should have been terminated with its process group",
            bg_pid
        );
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn exec_shell_timeout_aborts_output_reader_tasks() {
        let guard = SecurityGuard::from_config(&HandConfig::default());
        let (tx, mut rx) = mpsc::channel(32);
        let err = exec_shell(
            ShellExecParams {
                command: "Write-Output hi; Start-Sleep -Seconds 30".to_string(),
                cwd: None,
                env_extra: None,
            },
            800,
            32 * 1024,
            &guard,
            None,
            Some(tx),
        )
        .await
        .expect_err("command with Start-Sleep must time out");
        assert!(err.contains("timed out"), "unexpected error: {}", err);

        let closed_promptly = timeout(Duration::from_millis(500), async {
            while rx.recv().await.is_some() {}
        })
        .await
        .is_ok();
        assert!(
            closed_promptly,
            "stream channel must close promptly after timeout"
        );
    }
}
