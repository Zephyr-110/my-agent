# TS `brain` 对外 REST & WebSocket 接口文档

## 1. 认证与基础约定

- **传输加密**：自有域名经 Caddy 自动签发 HTTPS / WSS。
- **鉴权方式**：所有 `/api/*`（除 `/api/healthz` 外）与 `/ws` 连接必须携带：
  - `Authorization: Bearer <session_token>`（或 Passkey 登录后颁发的 HttpOnly Cookie）。
- **统一响应包体**：
  - 成功：`{ "ok": true, "data": ... }`
  - 失败：`{ "ok": false, "error": { "code": "STRING", "message": "STRING" } }`

---

## 2. REST API 清单

### 2.1 健康检查（供 Rust Watchdog 本地探活）
- **`GET /api/healthz`**（仅监听 `127.0.0.1` 或允许本地免鉴权）
  - 返回：`{ "ok": true, "uptime_sec": 1234, "sqlite": "ok" }`

### 2.2 对话与任务（Chat & Tasks）
- **`GET /api/chat/sessions`** — 获取会话列表（含类型 `main` / `subagent` / `pet` 及最近活跃时间）。
- **`GET /api/chat/sessions/:id/messages?limit=30&before_id=...`** — 分页获取会话消息与关联任务卡片。
- **`POST /api/chat/sessions/:id/messages`** — 发送用户消息。
  - Request: `{ "content": "帮我去发个广子吐槽我一下", "attachments": [] }`
  - Response: `{ "message_id": "...", "task_id": "..." }`（流式内容通过 `/ws` 推送）。
- **`POST /api/chat/tasks/:taskId/abort`** — 强制中止正在运行或挂起的任务。

### 2.3 审批箱（Approvals）
- **`GET /api/approvals?status=PENDING`** — 获取待审批/历史审批列表。
- **`POST /api/approvals/:id/decide`** — 提交审批决策。
  - Request:
    ```json
    {
      "decision": "approve" | "edit_and_approve" | "reject",
      "edited_payload": { "text": "可选：修改后的发帖文案或命令" },
      "reason": "可选：拒绝理由"
    }
    ```
  - 行为：批准后若是 L3 Shell 命令，网关自动签发 60s 一次性 HMAC Token 并唤醒对应 `task_id` 继续执行；若是社媒草稿，则调用对应适配器发布。

### 2.4 运维面板与审计（Ops）
- **`GET /api/ops/metrics`** — 代理获取 Rust `ops-hand` 当前系统指标。
- **`GET /api/ops/audit-logs?limit=50`** — 分页查询 AI 在机器上执行过的 Shell 命令时间线、退出码与耗时。
- **`POST /api/ops/etckeeper/rollback`** — 触发 `/etc` 配置回滚（进入高危确认流程）。

### 2.5 记忆库与 Skills（Vault & Skills）
- **`GET /api/vault/files`** — 列出 `memories/` 与 `skills/` 目录树。
- **`GET /api/vault/file?path=memories/USER.md`** — 读取指定 Markdown 文件内容。
- **`PUT /api/vault/file`** — 在线编辑保存 Markdown 文件（校验路径防越界）。
- **`PATCH /api/vault/skills/:name`** — 启用/停用指定 Skill（`{ "enabled": true }`）。

### 2.6 电子宠物与营业台（Pet & Social）
- **`GET /api/pet/snippets?used=false`** — 查看脱敏素材池待用切片。
- **`GET /api/pet/posts?platform=x|douyin`** — 查看 X 与抖音历史发帖记录及状态。
- **`POST /api/pet/trigger-daily`** — 手动触发一次宠物日常起草（生成草稿进入审批或直接发布）。

### 2.7 模型与系统设置（Settings）
- **`GET /api/settings/models`** — 获取已配置的 Provider（API Key 脱敏返回 `sk-***1234`）与 4 个角色路由槽位。
- **`PUT /api/settings/models/providers/:id`** — 新增或更新模型厂商凭证（`protocol`, `baseURL`, `apiKey`）。
- **`PUT /api/settings/models/routes/:role`** — 更新 `main_ops` / `fast_worker` / `memory_dream` / `pet_social` 的主模型、Fallback 与 `providerOptions`。

---

## 3. WebSocket `/ws` 实时协议

连接地址：`wss://<your-domain>/ws?token=<session_token>`

### Server → Client 推送事件

| `type` | `payload` 核心字段 | 触发时机 |
| :--- | :--- | :--- |
| `chat.delta` | `{ session_id, task_id, delta_text }` | 主对话或 Sub-agent 流式吐字 |
| `chat.tool_call` | `{ session_id, task_id, tool, status, summary }` | 模型调用工具开始/完成 |
| `task.status` | `{ task_id, status, step, max_steps, summary }` | 任务状态变更（如进入挂起/完成/熔断） |
| `approval.created` | `{ approval_id, risk_level, category, title, preview }` | 产生新审批单（前端角标 +1 并弹卡片） |
| `ops.shell_output` | `{ task_id, command, chunk, stream: "stdout" \| "stderr" }` | `shell.exec` 实时输出流 |
| `ops.metrics` | `{ cpu_usage_pct, mem_used_mb, disk_root_used_pct }` | 面板打开时每 5 秒推送一次 |

### Client → Server 控制消息
- `{ "type": "ping" }` → 回复 `{ "type": "pong" }`
- `{ "type": "subscribe_ops", "enabled": true }` → 开启/关闭实时系统指标推送

---

## 4. ntfy 锁屏推送载荷规范

当出现 **新 L3 审批单** 或 **Watchdog 异常告警** 时，推送至用户私有 ntfy Topic：

```json
{
  "topic": "my-agent-private-xxx",
  "title": "[待审批] L3 高危运维命令",
  "message": "任务尝试修改 Caddy 配置并重启服务，点击查看详情并批复。",
  "priority": 4,
  "tags": ["warning", "shield"],
  "click": "https://<your-domain>/approvals/apr_01J..."
}
```
- `priority`: 普通草稿审批为 `3`（默认）；L3 高危命令与 Watchdog 宕机告警为 `4` 或 `5`（突破静音强提醒）。
- `click`: 安卓端通过 Capacitor Deep Link 直接拉起 App 并跳转对应审批卡片。
