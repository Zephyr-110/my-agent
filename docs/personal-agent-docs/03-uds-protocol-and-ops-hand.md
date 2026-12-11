# Rust `ops-hand` 接口文档与安全规范

## 1. 通信底座

- **传输层**：本地 Unix Domain Socket，路径 `/run/my-agent/hand.sock`，文件权限 `0660`（属主 `root`，属组 `agent-brain`），不监听任何 TCP 端口。
- **帧格式**：**NDJSON**（Newline-Delimited JSON，每条请求/响应为单行 JSON 加 `\n`）。

### 1.1 请求通用结构

```json
{
  "id": "req_01J...",
  "action": "shell.exec",
  "params": {},
  "approval_token": "optional_hmac_token",
  "timeout_ms": 30000
}
```

### 1.2 响应通用结构

```json
{
  "id": "req_01J...",
  "ok": true,
  "requires_approval": false,
  "data": {},
  "error": null
}
```

| 状态场景 | `ok` | `requires_approval` | `error` |
| :--- | :--- | :--- | :--- |
| 执行成功 | `true` | `false` | `null` |
| 命中 L3 高危规则且无有效令牌 | `false` | `true` | `{ "code": "APPROVAL_REQUIRED", "rule": "matched_rule_name", "message": "..." }` |
| 令牌验签/哈希不匹配或过期 | `false` | `false` | `{ "code": "INVALID_TOKEN", "message": "..." }` |
| 执行超时或进程异常 | `false` | `false` | `{ "code": "EXEC_ERROR", "message": "..." }` |

---

## 2. 接口动作清单（Actions）

### 2.1 `sys.metrics`（L1 只读，Heartbeat 0-Token 巡检使用）
采集宿主机实时指标。
- **Params**: `{}`
- **Response `data`**:
```json
{
  "cpu_usage_pct": 14.2,
  "load_avg": [0.31, 0.28, 0.22],
  "mem_total_mb": 3948,
  "mem_used_mb": 612,
  "swap_total_mb": 4096,
  "swap_used_mb": 0,
  "disk_root_used_pct": 24.5,
  "uptime_sec": 864200
}
```

### 2.2 `shell.exec`（全权 Shell 执行器）
在受控隔离环境中执行任意 Bash/CLI 命令，让 AI 如臂指使地排查、安装软件、改配置、操作 Docker/systemd。
- **Params**:
```json
{
  "command": "docker logs --tail 100 caddy",
  "cwd": "/opt/my-agent",
  "env_extra": {}
}
```
- **Response `data`**:
```json
{
  "exit_code": 0,
  "stdout": "...",
  "stderr": "",
  "truncated": false,
  "duration_ms": 142
}
```
- **输出截断保护**：单次 `stdout + stderr` 超过预设阈值（默认 32KB）时保留头尾并置 `truncated: true`，防止日志撑爆 LLM 上下文。

### 2.3 `backup.etckeeper`（配置快照提交、查史与回滚）

- `commit` 接受可选的 `message`，`log` 接受可选的 `limit`。
- `rollback` 接受可选的 `commit_hash`，省略时由 hand 使用 `HEAD~1`。Ops 工具与主人 API 均创建 L3 审批，hand 在执行前验证一次性 `approval_token`。
- 回滚的 `params_sha256` 覆盖发送给 hand 的 `params` 对象，即 `op` 与指定时的 `commit_hash`。审批单的展示命令和理由独立保存。

---

## 3. 安全护栏与防注入规范

### 3.1 防 Prompt Injection 物理隔离
1. **工具挂载隔离**：TS 后端在创建 `pet_social`、网页抓取、外部评论/私信解析等接触不可信文本的运行时实例时，**工具注册表物理剔除 `ops-hand` 客户端**。
2. **仅鉴权主会话可调用**：仅用户登录 Web/安卓端发起的会话，或本地纯定时巡检触发的运维 Sub-agent 允许调用 `ops-hand`。

### 3.2 密钥物理隔离
- `ops-hand` 启动 `shell.exec` 子进程前：
  1. 清理敏感环境变量（剥离 `LLM_*_KEY`、`X_API_*`、`HAND_HMAC_SECRET`、`MASTER_TOKEN`）。
  2. 通过独立运行用户或挂载命名空间/文件权限限制，禁止 `shell.exec` 读取 `/etc/my-agent/brain.env` 与 `/etc/my-agent/hand.toml`。

### 3.3 L3 高危黑名单拦截（`/etc/my-agent/hand.toml` 可配）
默认拦截并要求 `approval_token` 的命令模式：
- **防失联**：修改 `/etc/ssh/sshd_config`、执行 `ufw` / `iptables` / `nft` 变更规则、重启网络接口。
- **防自毁/毁数据**：针对 `/`、`/etc`、`/var/lib/my-agent`、`/opt/my-agent` 的递归删除（`rm -rf`）、`mkfs`、`dd`、`chmod -R 777 /`。
- **防越权**：修改 `ops-hand` 二进制、修改 `ops-hand.service`、读取 `/etc/my-agent/` 密钥文件。

### 3.4 一次性 HMAC 审批令牌规范
- **签发端（TS `approval/`）**：用户批准后，使用共享密钥 `HAND_HMAC_SECRET` 计算：
  - `payload = base64url({ req_id, action, params_sha256, exp, nonce })`（`exp` 默认当前时间 + 60 秒）
  - `token = payload + "." + base64url(HMAC_SHA256(secret, payload))`
- **校验端（Rust `guard.rs`）**：
  1. 验证签名合法性与 `exp > now`。
  2. 重新计算本次请求 `params` 的规范化 SHA-256，必须与 `params_sha256` 完全一致（防止 AI 临时偷换目标参数）。
  3. 校验 `nonce` 未在本地短时 LRU 缓存中出现过（严格一次性，防重放）。

---

## 4. Watchdog 自愈守护规范

`ops-hand` 内部独立 Tokio 协程每 **30 秒** 请求一次 `http://127.0.0.1:<brain_port>/healthz`：
- **单次自愈**：连续 3 次超时或非 200 响应 → 执行 `systemctl restart agent-brain`，抓取 `journalctl -u agent-brain -n 30` 并直连 ntfy 发送告警给用户。
- **防重启风暴**：若 **5 分钟内累计重启达到 3 次** → 停止自动拉起，发送最高优先级 ntfy 紧急告警，等待用户通过 SSH 或修复后手动恢复。
- **SSH 保活检查**：定期校验 `sshd` 存活状态，异常时立即尝试拉起并告警。
