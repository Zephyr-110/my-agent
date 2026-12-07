# 系统架构、编排与四层记忆设计

## 1. 全局系统架构

```mermaid
flowchart TB
    UI["Web / 安卓客户端 (React + Capacitor)"] <-->|"HTTPS / WSS (Caddy + 个人域名)"| GW["1. Gateway 接入层"]
    GW --> RT["2. Runtime 编排与调度核心"]
    RT <-->|"L1-L4 记忆读写 / FTS5 跨会话查询"| MEM["4. Memory 双轨记忆层"]
    RT -->|"工具调用拦截"| APP["3. Approval 审批网关"]
    APP -->|"锁屏强推送"| NTFY["ntfy 推送服务"]
    MEM -->|"脱敏素材 + 隔离目录"| PET["5. Persona 宠物与 Skills 层"]
    PET -->|"草稿送审"| APP
    APP -->|"放行 / 签发一次性 HMAC Token"| ADP["6. Adapters 外部能力适配器"]
    ADP <-->|"UDS (hand.sock)"| HAND["Rust ops-hand (全权 Shell + Watchdog)"]
    ADP <-->|"隔离环境 (无 Shell 权限)"| SOC["X API / 抖音开放 CLI / LLM"]
```

### 后端 6 大模块边界

1. **`gateway/`**：Hono 路由、WebSocket 会话管理、Master Token / Passkey 鉴权、健康检查端点 `/healthz`。
2. **`runtime/`**：基于 Vercel AI SDK (`ai`) 的自定义状态机执行循环、Sub-agent 派生、Heartbeat 调度、熔断器与串行锁。
3. **`approval/`**：L1/L2/L3 风险分级器、审批单状态流转、面向 Rust 的短时 HMAC-SHA256 一次性令牌签发器。
4. **`memory/`**：SQLite（对话/摘要/FTS5）、Markdown Vault（文件索引与目录隔离）、Pre-Compaction Flush、Sanitizer、夜间 Dreaming 与冷备。
5. **`persona/`**：`skills/*.md` 动态加载器、电子宠物人设切换、对话触发型接单广子生成器。
6. **`adapters/`**：多厂商 LLM 路由、Rust UDS 客户端、X / 抖音 CLI 适配器、ntfy 客户端。

---

## 2. 轻量编排引擎（`runtime/`）

### 2.1 状态机流转
任务落盘在 SQLite `tasks` 表中，避免内存丢失与重型框架绑架：
- `PENDING` → `RUNNING`：调度器拾取或用户消息触发执行。
- `RUNNING` → `WAITING_APPROVAL`：遇到 L3 高危 Shell 命令、广子草稿或高敏回复，保存当前消息上下文与待执行 Tool Call 快照，**释放当前异步协程**并推送手机通知。
- `WAITING_APPROVAL` → `RUNNING`：用户在 Web/安卓端点击批准（或修改参数后批准），重新加载快照并带入一次性 Token 继续执行。
- 终态：`COMPLETED`、`FAILED`（触发熔断或异常）、`ABORTED`（用户主动中止）。

### 2.2 三线协同规则
- **主对话线**：高优响应，单轮上限 `maxSteps = 8`。遇到耗时任务（如深度排障、写长篇社媒规划）时调用 `spawn_task` 派生后台 Sub-agent，主对话立刻回复确认。
- **后台 Sub-agent**：独立上下文窗口（不污染主对话 10–15 轮窗口），上限 `maxSteps = 15`，完成后将精炼总结或审批卡片写回主会话。
- **Heartbeat 心跳线**：
  - **纯代码体检（0 Token）**：每 1–5 分钟通过 `ops-hand` 获取 `sys.metrics`，仅当阈值越界或进程异常时才唤醒 LLM。
  - **周期业务**：按 `HEARTBEAT.md` 推进跨天任务、触发无 Shell 权限的宠物日常起草。
  - **夜间任务**：每日凌晨运行 `memory_dream`、媒体清理与异地备份。

### 2.3 熔断与并发锁
- **重复报错熔断**：同一任务中，相同 `tool_name + error_signature` 连续出现 2–3 次即强制跳出循环并转人工告警。
- **并发与浏览器锁**：后台任务全局最多并发 3 个；涉及浏览器或抖音 CLI 的重型任务强制加**全局串行互斥锁（同时最多 1 个）**，防止 2C4G 内存溢出。
- **跨会话按需查询**：正常对话不跨窗口注入历史；主脑暴露 `search_sessions(query)` 与 `read_session(session_id, limit)` 两个只读工具（宠物模式禁用），仅在用户提及过往对话时主动查询。

---

## 3. 多厂商模型统一与角色路由

通过 Vercel AI SDK (`ai`) 统一调用接口与 Zod Tool 定义，底层接入 4 个 Provider 包：
- `@ai-sdk/anthropic`
- `@ai-sdk/google`
- `@ai-sdk/openai`
- `@ai-sdk/openai-compatible`（用于 DeepSeek、Qwen、Kimi、OpenRouter 及任意兼容中转站）

配置层将 **Provider 凭证池** 与 **Role 路由槽位** 解耦：
- **`main_ops`**：主对话、服务器排障、复杂规划（配最强推理模型）。
- **`fast_worker`**：定时异常分析、简单后台子任务。
- **`memory_dream`**：Pre-Compaction Flush 与夜间 Dreaming（大上下文 + 低成本模型）。
- **`pet_social`**：电子宠物日常与吐槽广子文案（文风灵动模型）。

每个槽位支持配置：`providerId`、`modelId`、`temperature`、`maxTokens`、`fallback`（主模型 429/5xx 自动切换）、`providerOptions`（用于透传 Prompt Caching 等厂商特性）。

---

## 4. 四层记忆体系（参考 OpenClaw / nanoMuse / Claude Code 最佳实践）

| 层级 | 载体与生命周期 | 注入/加载方式 | 核心规则 |
| :--- | :--- | :--- | :--- |
| **L1 常驻层** | `SOUL.md`（或 `PET_SOUL.md`）、`USER.md`、`INDEX.md`、`HEARTBEAT.md` | 每次对话固定注入 System Prompt（控在 2–4K tokens） | `INDEX.md` 硬上限 **200 行**，仅存 `相对路径 — 一句话描述` |
| **L2 工作层** | SQLite 最近 10–15 轮消息 + 今/昨两天 `daily/YYYY-MM-DD.md` | 随当前会话动态拼装 | 对话超轮次压缩前必须先执行 **Pre-Compaction Flush** 提取事实写入 `daily/` |
| **L3 专题库** | `ops/*.md`、`projects/*.md`、`persona/*.md`、`profile/freelance-card.md` | 模型查看 `INDEX.md` 后按需调用 `read_memory(path)` | **目录隔离**：宠物模式物理禁读 `ops/` 与 `projects/`；**可信度隔离**：外网网页/评论严禁直接写入核心记忆 |
| **L4 夜间整理** | 凌晨 `memory_dream` 定时任务 | 后台批处理 + `git commit` | 合并当日 `daily/` 至专题 `.md`、清理冲突过时条目、更新 `INDEX.md`、提取脱敏素材进 `pet_snippets` |

### 异地冷备与媒体回收
- **冷备**：每日 Dreaming 结束后，将 `memories/` 推送至私有 Git 仓库，并将加密后的 `agent.db` 快照上传至外部对象存储（如 Cloudflare R2）。
- **媒体清理**：`media_tmp/` 下超过 7 天的已发布图片/视频由定时任务自动清除。

---

## 5. Skills 插槽与对话触发广子

- **Skills 插槽（`/var/lib/my-agent/skills/*.md`）**：采用轻量前置元数据（YAML Frontmatter: `name`, `description`, `mode`, `enabled`）+ Markdown 指令正文。用户可直接放入调优后的开源宠物/社媒 Skill，在 UI 中一键启用/停用。
- **吐槽广子机制**：
  - 不设自动化定时广子配额。
  - 当用户在对话中发出宣传指令（如“帮我去发个广子”），主脑将意图路由至宠物文案管线：读取 `profile/freelance-card.md` + 近期 `daily/` 真实干活记录 + 已启用的宠物 Skill，生成**“夸赞业务能力 + 可爱吐槽主人”**风格的草稿，强制写入 `approvals` 队列并推手机确认后发布。
