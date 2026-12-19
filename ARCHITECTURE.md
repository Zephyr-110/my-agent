# Coco 架构地图

## 1. 系统一览

Coco 是一套自托管的个人 AI 助手。抠抠（Koukou）负责陪伴聊天，主人侧还保留社媒草稿流程。酷酷（Kuku）是主人的运维管家，能查主机状态、执行受控运维操作、发起审批。Coco 当前定位为自用兼作品展示，处于维护模式，恢复功能扩展由主人决定。人格定义见 [persona-identity.ts](apps/brain/src/memory/persona-identity.ts)，产品入口见 [README.md](README.md)，维护边界见 [ops-project-maintenance.md](seeds/skills/ops-project-maintenance.md)。

```mermaid
flowchart LR
    PC["主人 PC<br/>浏览器、本地仓库"] -->|"HTTPS / WSS"| Caddy
    APK["Android Console<br/>Capacitor APK"] -->|"HTTPS / WSS"| Caddy
    PC -->|"推送 main"| CI["GitHub Actions<br/>预构建产物"]
    CI -->|"经授权部署"| Brain
    CI -->|"经授权部署"| Hand
    CI -->|"经授权部署"| UI
    subgraph Box["盒子（Linux VPS）"]
        Caddy["Caddy"] -->|"静态文件"| UI["Web Console<br/>/opt/my-agent/www"]
        Caddy -->|"/api/*、/ws"| Brain["agent-brain<br/>Hono + RuntimeEngine"]
        Brain <-->|"Unix socket / NDJSON"| Hand["ops-hand<br/>Rust / root"]
        Brain <-->|"按用户分目录"| Data["SQLite + Markdown Vault"]
        Hand -->|"降权"| Shell["agent-ops Shell"]
        Hand -.->|"本地 /healthz 探活"| Brain
    end
    Brain -->|"公网 API（按角色选择主备）"| Providers["模型服务商（盒子外）"]
```

Brain 通过公网 API 调用盒子外的模型服务商，`LlmRouter` 按角色解析主目标和已配置的备用目标，遇到可回退错误时尝试备用。见 [llm.ts](apps/brain/src/adapters/llm.ts)。

## 2. 仓库布局

| 路径 | 职责 |
| --- | --- |
| [packages/shared/](packages/shared/) | pnpm 共享包 `@my-agent/shared`。`src/core/`、`src/ops/`、`src/pet/` 提供 Zod 契约、DTO、WS/UDS 消息、宠物能力接口及跨语言签名用的 `canonicalJson`。 |
| [apps/brain/](apps/brain/) | TypeScript 服务。入口在 `src/index.ts`，`runtime/` 编排任务，`gateway/` 接 HTTP/WS，`adapters/` 接模型、hand、通知、社媒与网页，`memory/` 持久化，`tenants/` 管账号与隔离，`ops/`、`persona/`、`boundary/` 落实人格能力和边界。 |
| [apps/ui/](apps/ui/) | React + Vite 控制台，Web 与 Android 复用；`src/platform/` 隔离浏览器与 Capacitor 接口，`android/` 是原生打包工程。 |
| [ops-hand/](ops-hand/) | 独立 Cargo 项目。Rust/Tokio 负责 IPC、系统查询、Shell 降权、L3 验签、etckeeper 与 Watchdog。 |
| [seeds/skills/](seeds/skills/) | 酷酷的运维技能模板，启动时复制到运行数据目录。 |
| [deploy/](deploy/)、[.github/workflows/](.github/workflows/) | systemd/Caddy 模板、部署与备份脚本，以及 Linux、Android 的构建发布。 |
| [scripts/](scripts/)、[docs/](docs/) | 导入边界检查、历史设计与截图。涉及现行行为时从入口追到实现和测试。 |

## 3. Brain 运行时

- **装配与配置。** `startBrainServer` 调用 `bootstrapBrain`，依次加载配置、迁移主人目录、打开 SQLite 与 Vault、播种技能，再装配模型路由、审批执行器、工具、轮次钩子和后台作业。普通租户通过 `findTenant` 获得自己的运行时。服务开始监听前启动作业，随后挂载 `/ws`。systemd 以 `EnvironmentFile` 注入配置，`loadEnvFile` 仅填补未设置的进程变量，多数配置可由显式覆盖参数替换。启动时，归一化后的 `MASTER_TOKEN` 短于 32 字符会记录警告并继续启动。开发默认使用 `.agent-data`，Linux 部署显式使用 `/var/lib/my-agent`。见 [index.ts](apps/brain/src/index.ts)、[config.ts](apps/brain/src/config.ts)。
- **轮次。** `POST /api/chat/sessions/:id/messages` 在当前租户内校验会话、附件和配额。`enqueueUserMessage` 保存用户消息，根据会话类型和租户能力确定任务模式，创建新任务或继续已有任务。`RuntimeEngine` 串行处理同一会话，读取最近至多 20 条未压缩记录并选取用户、助手消息，按角色路由发起模型轮次，经 WS 推送 `chat.delta`、`task.status` 等事件。执行注册工具后，结果回到模型上下文，结束时写助手消息、状态和用量指标。L3 审批和轮数用尽可保存 `checkpoint_json`，分别进入 `WAITING_APPROVAL`、`WAITING_CONTINUE`。Ops 的 `/shell` 快捷路径直接调用 hand。见 [chat.ts](apps/brain/src/gateway/routes/chat.ts)、[engine.ts](apps/brain/src/runtime/engine.ts)。
- **中断。** 中止运行中的任务或处于 `WAITING_APPROVAL` 的任务时，引擎把已流式输出的文本和已记录结果的工具调用保存为一条带 `[已中断]` 标记的助手消息。仅待审批或尚未执行的调用会被省略，文本和工具记录都为空时不写助手消息。任务进入 `ABORTED` 并清空检查点。后续轮次读到这条历史时，会同时获得已记录工具的名称和状态。见 [engine.ts](apps/brain/src/runtime/engine.ts)、[ops-tasks-observability.test.ts](apps/brain/src/ops-tasks-observability.test.ts)。
- **路由与提示词。** `LlmRouter` 从模型配置解析主备目标。常规运维走 `main_ops`，`subagent` 和 `heartbeat` 类型会话中的模型任务优先 `fast_worker`，未配置则回到 `main_ops`。投递到主会话的 Ops 定时任务也走 `main_ops`。宠物用 `pet_social`，梦境和压缩用 `memory_dream`。`TurnHookRegistry` 提供前置拦截、替换系统提示词、追加段落与结束回调。Ops 默认拼入 Vault 上下文、启用技能目录、`ops-actions-and-voice.md`、`ops-memory-management.md` 和 `ops-user-facing-language.md` 正文、工具与网页安全规则、已有会话摘要。部署包含新 seed 文件的版本并重启 `agent-brain` 后，启动流程将缺失的 `ops-user-facing-language.md` 复制到主人的 `skills/ops/`，保留已有技能副本，酷酷在下一轮加载已启用的白话表达规则。主人抠抠聊天由 `pet.companion` 注入宠物身份、资料和陪伴技能，社媒草稿另走 `buildPetSystemPrompt`。见 [engine.ts](apps/brain/src/runtime/engine.ts)、[llm.ts](apps/brain/src/adapters/llm.ts)、[turn-hooks.ts](apps/brain/src/runtime/turn-hooks.ts)、[ops-turn-hooks.ts](apps/brain/src/ops/ops-turn-hooks.ts)、[pet.ts](apps/brain/src/persona/pet.ts)。
- **工具。** `ToolRegistry.buildForTask` 用 `ops`、`pet`、`both` 和可用性检查同时裁剪模型定义与执行器。基础工具管记忆、会话检索与 `spawn_task`。Ops 工具管 Shell、指标、服务状态与日志、etckeeper、只读文件访问、网页抓取与搜索、outbox 文件交付。只读文件工具 `read_file`、`search_files` 和 `list_dir` 共用 `READ_FILE_ALLOWED_DIRS` 允许列表。`list_dir` 只列出目录的直接子项，跳过敏感路径与符号链接，最多返回 500 个普通文件或目录的名称、类型和字节大小，并标明是否截断。普通租户仅装配宠物工具。见 [tool-registry.ts](apps/brain/src/runtime/tool-registry.ts)、[base-tools.ts](apps/brain/src/runtime/base-tools.ts)、[read-only-fs-tools.ts](apps/brain/src/ops/read-only-fs-tools.ts)。
- **定时任务投递。** 控制台和 API 新建时默认选择 `target_session_id: "default"`。聊天工具省略目标时优先使用当前同人格会话，否则选用同人格默认会话。新增或修改显式会话 ID 时校验会话是否存在及人格是否匹配。执行时等待目标会话空闲并再次校验。选择默认目标，或原目标在执行时已不存在或与人格不兼容时，Ops 回退到 `sess_main`，Pet 回退到 `sess_pet`。默认会话也不可用时记录 `failed`、清空结果引用并尝试发出失败通知。`"new"` 和显式 `null`（含旧记录中的 `null`）表示每次创建一个带 `[定时任务]` 标记的会话。见 [scheduled-tasks.ts](apps/brain/src/runtime/scheduled-tasks.ts)、[scheduled-task-tools.ts](apps/brain/src/ops/scheduled-task-tools.ts)、[ScheduledTasksPanel.tsx](apps/ui/src/components/ScheduledTasksPanel.tsx)。
- **定时任务管理。** `delete_scheduled_task` 按 ID 永久删除调度记录。`disable_scheduled_task`、界面的「停用」和 Ops、Pet 定时任务 API 的 `DELETE` 路由都只停用调度并保留记录。宠物模式和普通租户只能管理自己库里的 Pet 定时任务。见 [scheduled-task-tools.ts](apps/brain/src/ops/scheduled-task-tools.ts)、[db.ts](apps/brain/src/memory/db.ts)、[ops.ts](apps/brain/src/gateway/routes/ops.ts)、[tenant.ts](apps/brain/src/gateway/routes/tenant.ts)。
- **心跳告警。** 主机 CPU、内存和根分区磁盘使用率达到 85% 时触发资源告警，默认每 60 秒采样一次。`HEARTBEAT.md` 的未勾选事项每 10 分钟检查一次。两类作业都直接把系统消息写入主人现有主会话，优先选启动时已有的 `sess_main`，并广播 `chat.system_notice` 刷新当前会话。它们不新建会话、不调用模型，也不发 ntfy。CPU、内存、磁盘和清单各自在 `app_settings` 持久化事件状态，首次异常写一条，持续异常只更新计数和最后观察时间，恢复后再次异常才写新消息。见 [index.ts](apps/brain/src/index.ts)、[heartbeat.ts](apps/brain/src/runtime/heartbeat.ts)、[health-check-job.ts](apps/brain/src/ops/health-check-job.ts)、[heartbeat-checklist-job.ts](apps/brain/src/runtime/heartbeat-checklist-job.ts)、[heartbeat-alerts.ts](apps/brain/src/runtime/heartbeat-alerts.ts)。
- **后台任务与预算。** `spawn_task` 创建独立 `subagent` 会话与带 `parent_task_id` 的任务，信号量限制为 3 路，状态和摘要回写父会话。一轮 LLM 往返记一轮，轮内多个工具共用该轮。主任务、子任务、定时任务默认分别为 60、50、30 轮，可用 `MAIN_MAX_TURNS`、`SUBAGENT_MAX_TURNS`、`SCHEDULED_TASK_MAX_TURNS` 配置，兼容对应 `*_MAX_STEPS`。单轮模型调用默认超时 45 秒。软上限触发无工具进度检查，模型报告完成即可收尾，确认仍需继续时默认最多自动增加两次等额预算，其他情形保存检查点并等用户继续。见 [config.ts](apps/brain/src/config.ts)、[engine.ts](apps/brain/src/runtime/engine.ts)、[step-limits-soft-continue.test.ts](apps/brain/src/step-limits-soft-continue.test.ts)。

## 4. 记忆与技能

- **主记忆与专题。** 主人 Vault 是 `users/owner/memories/` 下的 Markdown。酷酷每轮加载 `酷酷身份.md` 和 `MEMORY.md`，加上今昨日记尾段和有界的 Dreaming 摘要。主记忆由概要与「主题索引」组成，代码上限 6,000 字符，溢出概要可入 `主记忆补充.md`；专题包括 `运维手册.md`、`主人档案.md`、`项目状态.md` 与 `daily/`。`INDEX.md` 仍维护独立的 200 行文件索引。旧记忆迁至 `归档/旧记忆/`，旧路径读取有归档回退，归档写入受限。见 [vault.ts](apps/brain/src/memory/vault.ts)、[ops-memory.ts](apps/brain/src/memory/ops-memory.ts)。
- **显式读写。** 注册名是 `memory_search`、`read_memory`、`write_memory`。`memory_search` 在 Markdown 内容上建临时 SQLite FTS 索引并处理短词，跨会话历史另用 `search_sessions` 和 `read_session`。Vault 文件写入会维护索引，Ops 也能用 `read_memory` 读 `skills/ops/` 手册。主人抠抠的 `read_memory` 通过公开路径白名单，包含 `PET_SOUL.md`、`public-memory.md`、`persona/`、`profile/`；其工具集没有记忆搜索、写入或跨会话搜索。普通租户的宠物可在自己的独立 Vault 中搜索、读写。见 [memory-search.ts](apps/brain/src/memory/memory-search.ts)、[base-tools.ts](apps/brain/src/runtime/base-tools.ts)、[pet-runtime.ts](apps/brain/src/tenants/pet-runtime.ts)。
- **权限差异。** 主人 Vault 同时存放公开层和酷酷的私有运维记忆。为隔离两者，主人抠抠的记忆工具只读公开层，搜索和写入留给酷酷。跨人格运维素材须脱敏后才进入宠物素材池。普通租户的 Vault 按账号独立装配，`privatePet` 模式把搜索和写入工具限定在该租户自己的 Vault。见 [index.ts](apps/brain/src/index.ts)、[base-tools.ts](apps/brain/src/runtime/base-tools.ts)、[pet-boundary.ts](apps/brain/src/boundary/pet-boundary.ts)、[pet-runtime.ts](apps/brain/src/tenants/pet-runtime.ts)。
- **工作记忆与 Dreaming。** `maybeCompactSession` 默认在 24 条未压缩消息时保留最近 10 条，先提取事实写入 `daily/YYYY-MM-DD.md`，再更新 `sessions.summary` 并标记旧消息已压缩。夜间作业默认按主机本地时间 03 时检查，整理今昨两天日记，可更新运维手册与 `ops/dream-latest.md`，经脱敏生成素材，再重建索引、清理超过 7 天的临时媒体、更新 `snapshots/about-you.json` 和尝试备份。见 [compaction.ts](apps/brain/src/memory/compaction.ts)、[dreaming-job.ts](apps/brain/src/memory/dreaming-job.ts)、[dreaming.ts](apps/brain/src/memory/dreaming.ts)。
- **跨人格素材。** Ops 日记共享、`write_memory` 提取的日记末条和 Dreaming 均通过 `crossPetSanitizationGate` 写入 `pet_snippets`。`public-memory.md` 提供可配置红线，`sanitizer.ts` 拦截凭证、明显私密内容与高敏个人身份信息，脱敏处理运维标识，个人敏感细节需通过无原文泄漏校验后才能转述。草稿反向走 `PetCapabilityPort`、客观边界探针、运维审阅和主人审批。当前启动装配没有注册用于转发普通对话摘要的 `createOpsTurnSnippetHook`。见 [pet-boundary.ts](apps/brain/src/boundary/pet-boundary.ts)、[ops-pet-bridge.ts](apps/brain/src/runtime/ops-pet-bridge.ts)、[sanitizer.ts](apps/brain/src/memory/sanitizer.ts)、[index.ts](apps/brain/src/index.ts)。
- **技能播种。** 仓库有 8 个 `seeds/skills/*.md` 模板，Brain 启动从探测到的目录或 `SEED_SKILLS_DIR` 复制到主人的 `skills/ops/`。同名文件一律保留，发新版模板、同步产物和重启均不会刷新已有运行时手册。更新现有技能时须经授权比对并合并运行副本。宠物技能独立由 `seedPetSkills` 初始化。见 [seed-skills.ts](apps/brain/src/ops/seed-skills.ts)、[skills-seed.test.ts](apps/brain/src/skills-seed.test.ts)、[seed-pet-skills.ts](apps/brain/src/persona/seed-pet-skills.ts)。

## 5. SQLite 与租户

| 区域 | 主要表和用途 |
| --- | --- |
| 对话与执行 | `sessions`、`messages`、`messages_fts` 保存会话、消息、全文检索；`tasks` 保存父子关系、步数、状态、检查点与执行指标。 |
| 审批与审计 | `approvals` 保存批准、拒绝及执行信息；`ops_audit_logs` 保存运维审计。 |
| 宠物素材和草稿 | `pet_snippets` 是脱敏素材池，`social_posts` 是社媒草稿/发布记录，`pet_draft_reviews` 保存审阅状态。 |
| 定时任务 | `scheduled_tasks` 保存人格、调度、目标会话、下次执行时间及上次结果引用。 |
| 配置、身份与配额 | `llm_providers`、`llm_role_routes`、`app_settings`、`uploads`；主人库另存账号、邀请码、Passkey 和登录会话。各租户在自己的库里累计 `monthly_token_usage`，管理开关以 0 暂停普通账号模型调用，启用时继续计量。 |

`AgentDatabase` 负责建表和兼容迁移、WAL/外键、查询分页、FTS 写入、任务状态、审计和数据 DTO。`migrateOwnerLayout` 在打开主人库前把旧布局迁至 `users/owner/`，用 `VACUUM INTO` 快照并保留迁移备份。普通账号在 `users/usr_<32位十六进制>/` 下有独立 `agent.db`、Vault、上传和 WS hub，仍在同一 Brain 进程；它们共享主人配置的模型路由，各自计量。租户由认证主体选择，普通账号只装配 pet 会话、宠物作业及禁用版 hand，主人专属路由单独注册。见 [db.ts](apps/brain/src/memory/db.ts)、[layout.ts](apps/brain/src/tenants/layout.ts)、[accounts.ts](apps/brain/src/tenants/accounts.ts)、[quota.ts](apps/brain/src/tenants/quota.ts)、[multi-tenant.test.ts](apps/brain/src/multi-tenant.test.ts)。

## 6. ops-hand 与审批

- **传输与身份。** Linux 通过 `/run/my-agent/hand.sock`（模板权限 `0660`）传送逐行 JSON，请求有 `id`、`action`、`params` 及可选审批令牌，Shell 可分帧回传输出和最终结果。Windows 本地开发默认用回环 TCP。Brain 以 `agent-brain` 运行，只拥有应用数据和 IPC 所需权限；hand 以 root 运行以执行受控的系统查询、`/etc` 版本管理和 Watchdog 恢复。Watchdog 监测回环 `/healthz`，按失败次数和重启窗口控制恢复。见 [hand-client.ts](apps/brain/src/adapters/hand-client.ts)、[uds.ts](packages/shared/src/ops/uds.ts)、[server.rs](ops-hand/src/server.rs)、[watchdog.rs](ops-hand/src/watchdog.rs)。
- **Shell 与 sudo。** 生产模板必须设置 `shell_user = "agent-ops"`。已配置用户解析失败时 hand 拒绝启动；Unix 子进程清除附加组后降 UID/GID，再进入工作目录。Shell 子进程使用过滤后的环境，`agent-ops` 须与 `agent-brain` 组隔离。漏设 `shell_user` 会继承 hand 的执行身份。运维手册要求 sudo 只按获准服务开放 `restart`、`status`、`is-active`、`journalctl`，实际规则由盒子维护；Rust 的 `allowed_systemd_units` 是结构化状态和日志查询的独立白名单。见 [shell.rs](ops-hand/src/shell.rs)、[guard.rs](ops-hand/src/guard.rs)、[hand.toml.example](deploy/hand.toml.example)、[ops-project-maintenance.md](seeds/skills/ops-project-maintenance.md)。
- **风险分级。** L1 是只读操作口径，例如 `sys.metrics`；审批记录的枚举只有 L2、L3。L2 用于社媒草稿的主人审批。L3 包括 hand 规则命中的高危 Shell 和 etckeeper 回滚。Brain 将待批操作存入 SQLite，经 WS 和已配置的 ntfy 通知主人；批准后执行器调用 hand，复原挂起任务时带上审批结果。etckeeper 在手端管理 `/etc`，`commit`、`log` 无需 L3，`rollback` 必须验签，缺省目标为 `HEAD~1`。见 [enums.ts](packages/shared/src/core/enums.ts)、[service.ts](apps/brain/src/approval/service.ts)、[ops-tools.ts](apps/brain/src/ops/ops-tools.ts)、[shell.rs](ops-hand/src/shell.rs)。
- **签名约束。** Brain 签发默认 60 秒的 `HMAC-SHA256` 令牌，载荷含 `req_id`、`action`、规范化参数的 SHA-256、过期时间和随机 `nonce`。Rust 验证签名、有效期、动作、参数摘要，并用进程内 LRU 对 `nonce` 去重。L3 放行后 Shell 仍按 `shell_user` 降权。见 [hmac.ts](apps/brain/src/approval/hmac.ts)、[shell-approval-executor.ts](apps/brain/src/ops/shell-approval-executor.ts)、[guard.rs](ops-hand/src/guard.rs)。

## 7. 网关与控制台

- **HTTP。** Hono 的公共入口包括 `/healthz`、`/api/healthz` 和登录、注册、Passkey 登录接口。其余 `/api/*` 先解析 Bearer 或 `agent_session` Cookie，再分派到租户。共享路由覆盖 `chat`、`uploads`、`vault`、宠物资料和定时任务；主人另有 `approvals`、`ops`、模型配置、社媒、Passkey 管理和 `admin`。在 `user_id` 查询参数指定租户会被拒绝。见 [gateway/app.ts](apps/brain/src/gateway/app.ts)、[gateway/routes/](apps/brain/src/gateway/routes/)。
- **登录与 WS。** 主人使用 Master Token 或 WebAuthn Passkey，普通账号使用邀请注册和密码，登录会话可撤销。Passkey 绑定允许的 Origin、RP ID 和短时 challenge。升级端校验 Origin（若提供）和主体，并拒绝 URL 查询参数 `token`，因为长期会话凭据或 Master Token 放进 URL 会泄漏到代理日志。同源 Web 通过 HttpOnly `agent_session` Cookie 升级，跨域 Android 先经已认证的 `POST /api/auth/ws-ticket` 获取 30 秒单次票据，再用 `ticket` 参数升级 `/ws`。支持自设请求头的客户端也可用 `Authorization: Bearer` 请求头。订阅运维指标限主人。见 [auth.ts](apps/brain/src/gateway/routes/auth.ts)、[passkey.ts](apps/brain/src/gateway/passkey.ts)、[ws-tickets.ts](apps/brain/src/gateway/ws-tickets.ts)、[index.ts](apps/brain/src/index.ts)、[ws.ts](apps/ui/src/lib/ws.ts)。
- **静态 UI 与 Android。** Caddy 从 `/opt/my-agent/www` 提供 Vite SPA 和深链接回退；开发时 Vite 代理 `/api`、`/ws`。Brain 的 `UI_DIST_DIR` 仍可被解析，当前 Hono 入口没有接入静态路由。Android 工作流构建同一前端、运行 Capacitor 同步，再由 Gradle 打包；手动触发或推 tag，签名齐备时产出 release APK，tag 可附加签名包，缺签名时产出 debug artifact。应用内更新经原生读取 `/downloads/version.json`，比较 `versionCode`，限定下载来源并在提供 `sha256` 时校验。见 [Caddyfile](deploy/Caddyfile)、[vite.config.ts](apps/ui/vite.config.ts)、[android-apk.yml](.github/workflows/android-apk.yml)、[appUpdate.ts](apps/ui/src/lib/appUpdate.ts)、[ApkInstallerPlugin.java](apps/ui/android/app/src/main/java/dev/myagent/console/ApkInstallerPlugin.java)。
- **登录恢复与加载。** 启动时有已保存的凭据则显示验证骨架屏，前端对 `GET /api/auth/me` 设置 10 秒超时。超时或连接异常时提供「重试」和「返回登录」，收到 401 或 403 则回到登录页并提示会话过期。主人聊天组件的首次加载与聊天历史读取共用 `ChatHistorySkeleton`。见 [App.tsx](apps/ui/src/App.tsx)、[api.ts](apps/ui/src/lib/api.ts)、[useAccountSession.ts](apps/ui/src/lib/useAccountSession.ts)、[ChatView.tsx](apps/ui/src/components/ChatView.tsx)。
- **控制台导航。** 主人从「家」经侧栏「后台」进入，默认打开「体检」，也可通过 `/console/:section` 进入指定分区。后台还有「审批历史」「原始记忆」「技能」「备份」和「设置」，分别使用 `/approvals`、`/vault`、`/vault?tab=skills`、`/vault?tab=backup` 和 `/settings`。体检支持 `/ops#health` 和 `/ops#snapshots`，设置子页使用 `/settings?section=…`，仍接受 `/settings/:section`。`/approvals/:id` 直达「家」中的审批卡片，`/memory` 进入独立的只读记忆散文。后台的「回家」返回主界面，家与后台间使用镜头转场，减少动态效果或背景图未就绪时用短淡入淡出。设置默认打开「模型凭证」，保存服务商凭证前需确认。技能页按人格分组，可查看指令并切换启用状态。见 [routes.ts](apps/ui/src/lib/routes.ts)、[App.tsx](apps/ui/src/App.tsx)、[ConsoleScreenView.tsx](apps/ui/src/components/console/ConsoleScreenView.tsx)、[useConsoleCamera.ts](apps/ui/src/lib/useConsoleCamera.ts)、[SettingsView.tsx](apps/ui/src/components/SettingsView.tsx)、[VaultSkills.tsx](apps/ui/src/components/memory/VaultSkills.tsx)。
- **界面样式。** `index.css` 集中定义字号、行高、留白、圆角和动效时序，两个人格共享布局尺度，通过 `data-theme="pet"` 与 `data-theme="ops"` 切换语义化的表面、文字、边框和状态色。组件共用按钮、卡片、输入控件和骨架屏样式，登录场景与转场样式分别位于 `login-scene.css` 和 `motion.css`。见 [index.css](apps/ui/src/index.css)、[login-scene.css](apps/ui/src/login-scene.css)、[motion.css](apps/ui/src/motion.css)。
- **唤醒句与系统消息。** 定时任务提示保留在消息库，并以用户消息进入模型历史。聊天界面按 `source: scheduled_task | heartbeat` 或旧内容标记隐藏定时任务及旧心跳唤醒句，仍显示任务回复。乐观消息匹配忽略唤醒句，重试遇到唤醒提示时不会重发更早的人类输入。当前心跳告警以「系统消息」显示，模型历史只载入用户与助手消息。见 [wakeupMessages.ts](apps/ui/src/lib/wakeupMessages.ts)、[ChatMessageItem.tsx](apps/ui/src/components/chat/ChatMessageItem.tsx)、[engine.ts](apps/brain/src/runtime/engine.ts)。

## 8. 部署与验收

- **CI 产物。** `ci-release.yml` 在主分支推送、PR 和手动触发时运行检查。TS 作业检查边界、构建、跑 Shared/Brain 测试与 UI lint。Rust 作业测试并构建 Linux `x86_64-unknown-linux-musl`。两项通过且事件是推送 `main` 时更新滚动预发布标签 `latest`、完整提交 SHA 与资产 SHA-256。两项资产为 `ops-hand-x86_64-unknown-linux-musl` 和 `my-agent-ts-bundle.zip`，后者含 Brain、UI、Shared 产物、技能模板、Office 依赖清单和 Shared 安装脚本。VPS 部署由授权人员按发布流程另行执行。见 [ci-release.yml](.github/workflows/ci-release.yml)、[ops-release-rollout.md](seeds/skills/ops-release-rollout.md)。
- **盒子布局。** `/opt/my-agent/` 放 `bin/ops-hand`、`brain/dist`、`www`、`seeds/skills` 和脚本；`/etc/my-agent/` 放 `brain.env` 与 `hand.toml`；`/var/lib/my-agent/` 放各用户数据与备份。systemd 运行 `agent-brain.service`、`ops-hand.service`，备份另有 `agent-backup.service`、`agent-backup.timer`。Caddy 反代 `/api/*` 和 `/ws*` 到 `127.0.0.1:8787`，拦截外部 `/healthz`；`/api/healthz` 由 Brain 处理。见 [systemd/](deploy/systemd/)、[Caddyfile](deploy/Caddyfile)、[deploy-sync.sh](deploy/scripts/deploy-sync.sh)。
- **产物替换。** 部署前将 release 的提交 SHA 与对应 Actions run 对齐，核对两个资产的 SHA-256。hand 先写 `ops-hand.new` 再原子替换。Brain 升级要同步安装同一产物内的 `packages/shared/dist` 和 `package.json`，用 `install-brain-shared.sh` 替换旧运行包或源码软链，在 Brain 工作目录验证 `@my-agent/shared` 解析到 `node_modules/@my-agent/shared/dist/index.js`。只换 Brain 会继续加载旧协议。2C4G 盒子使用预构建产物。见 [install-brain-shared.sh](deploy/scripts/install-brain-shared.sh)、[ops-release-rollout.md](seeds/skills/ops-release-rollout.md)。
- **静态缓存与 HMAC 指纹。** Caddy 让 HTML 重验证，哈希资产可缓存一年，部分静态媒体单独缓存。前端仍旧时比较构建包、盒子和公网入口的 `index.html` 引用的 JS/CSS 哈希，定位源站文件、浏览器或 CDN；实际 CDN 配置与清缓存方式待核实。服务启动后查 `systemctl is-active` 与回环 `/healthz` 的 `ok`，主人鉴权时响应另带 `sqlite` 和运行时长。Brain 的 `handHmacFp` 应等于 hand 的 `hmac_secret_fp`，两者是归一化共享密钥的 SHA-256 前 8 位。换密钥属于双端变更，授权后同时更新并重启，验收只记录指纹。见 [Caddyfile](deploy/Caddyfile)、[auth.ts](apps/brain/src/gateway/routes/auth.ts)、[ops-release-rollout.md](seeds/skills/ops-release-rollout.md)、[ops-hand-connectivity.md](seeds/skills/ops-hand-connectivity.md)。
- **备份密钥审计。** 提交前扫描备份文本及未加密的主人 SQLite 快照中的指定文本字段。凭据模式独立检查。运行时凭据去掉首尾空白后至少 16 字符才参与原值检查，匹配要求原值完整且两端不紧接 Unicode 字母、组合标记、数字或连接标点。发现问题时本次备份停止提交和推送。见 [backup.ts](apps/brain/src/memory/backup.ts)。

### 排障入口

Brain 日志用 `journalctl -u agent-brain.service -n 100 --no-pager`，hand 日志用 `journalctl -u ops-hand.service -n 100 --no-pager`。服务名见 [agent-brain.service](deploy/systemd/agent-brain.service)、[ops-hand.service](deploy/systemd/ops-hand.service)。

| 症状 | 第一检查点 |
| --- | --- |
| 酷酷不回复 | 在控制台的「角色路由」确认 `main_ops` 绑定了模型，且对应服务商已配置凭据。失败时对照同一时段的 Brain journal 和会话任务状态。见 [SettingsView.tsx](apps/ui/src/components/SettingsView.tsx)、[llm.ts](apps/brain/src/adapters/llm.ts)、[engine.ts](apps/brain/src/runtime/engine.ts)。 |
| WS 连不上 | 在客户端网络面板先查 `/ws` 握手状态，核对 Origin 和第 7 节对应的认证方式。跨域端同时查 `POST /api/auth/ws-ticket` 是否成功。见 [index.ts](apps/brain/src/index.ts)、[auth.ts](apps/brain/src/gateway/routes/auth.ts)、[Caddyfile](deploy/Caddyfile)。 |
| hand 探活失败 | 先查 hand journal，按 `hand.toml` 中的 `[watchdog].brain_health_url` 在盒子本机请求 Brain，确认返回 2xx。模板指向本机 `/healthz`，该端点在 SQLite 检查失败时返回 503。见 [hand.toml.example](deploy/hand.toml.example)、[watchdog.rs](ops-hand/src/watchdog.rs)、[auth.ts](apps/brain/src/gateway/routes/auth.ts)。 |
| 前端仍是旧版 | 先比较浏览器收到的 `index.html` 与盒子上的 `/opt/my-agent/www/index.html` 引用的 JS/CSS 哈希。Caddy 模板要求 HTML 重验证，实际 CDN 配置待核实。见 [Caddyfile](deploy/Caddyfile)、[deploy-sync.sh](deploy/scripts/deploy-sync.sh)。 |

### 本地跑起来

1. PC 安装 Node.js、pnpm 和 Rust 后，在 Windows 仓库根目录运行 `pnpm install --frozen-lockfile` 和 `pnpm build:shared`，让 Brain 与 UI 能解析共享包的构建产物。见根 [package.json](package.json)、[Shared package.json](packages/shared/package.json)、[README.md](README.md)。
2. Brain 启动有本地默认配置。需要自定义时，把 `BRAIN_ENV_PATH` 指向本地配置文件的绝对路径，变量名参考 [brain.env.example](deploy/brain.env.example)，例如用 `MASTER_TOKEN` 设置本地登录凭据。使用自定义 `HAND_HMAC_SECRET` 时，Brain 和 hand 须使用同一值。Windows 默认的 hand 回环 TCP 地址与 Brain 的连接默认值匹配。见 [config.ts](apps/brain/src/config.ts)、[config.rs](ops-hand/src/config.rs)。
3. 打开三个终端，在仓库根目录依次运行 `pnpm dev:hand`、`pnpm dev:brain`、`pnpm dev:ui`。浏览器打开 `http://localhost:5173`，访问同源 `/api/healthz` 确认返回 `ok: true`，再走一遍改动涉及的页面或接口。Brain 的开发脚本用 `tsx watch`，Vite 负责 UI 更新及 `/api`、`/ws` 代理。改 Shared 后重跑 `pnpm build:shared`，改 Rust 后重启 `pnpm dev:hand`。需要验证模型回复时，在本地设置页配置服务商和 `main_ops`。见根 [package.json](package.json)、[Brain package.json](apps/brain/package.json)、[vite.config.ts](apps/ui/vite.config.ts)、[auth.ts](apps/brain/src/gateway/routes/auth.ts)、[SettingsView.tsx](apps/ui/src/components/SettingsView.tsx)。

## 9. 运维权限与变更流程

酷酷可维护获准的其他盒子项目，包括拉取并部署已审产物、检查版本和文件归属、看日志、查数据、清磁盘、按服务白名单恢复运行。仓库是代码的唯一事实来源，盒子故障的证据和修复工单回到 PC。酷酷权限关闭 `my-agent` 本体代码写入、自己的 Brain/hand 启停及相关 sudo；其他项目的 `.env` 等密钥文件为 root 独占。Coco 的 `brain.env` 基线另为 `root:agent-brain 0640`，只向 Brain 组提供读取，`hand.toml` 为 `root:root 0600`。权限分配由 Linux 和 sudo 规则落实，技能记录运维职责。见 [ops-project-maintenance.md](seeds/skills/ops-project-maintenance.md)、[agent-brain.service](deploy/systemd/agent-brain.service)、[hand.toml.example](deploy/hand.toml.example)。

治理顺序是 **工单 → 派发 → 验收 → 部署**。工单写明现状、目标、范围、约束、可勾选验收和回滚要求。主人将代码任务派到 PC 仓库，执行者提交测试与构建证据，验收通过后再由获授权者按对应 SHA 部署并核对服务、日志及版本。`spawn_task` 是 Brain 内部的后台会话，工单派发按运维流程办理。见 [ops-work-order.md](seeds/skills/ops-work-order.md)、[ops-project-maintenance.md](seeds/skills/ops-project-maintenance.md)、[ops-release-rollout.md](seeds/skills/ops-release-rollout.md)。

## 10. 已知债务与待核实事项

- **备份激活待配置。** 仓库已有 Dreaming 触发、备份 watchdog、systemd timer 和恢复手册。`BACKUP_GIT_REMOTE` 默认空，允许本地备份的调用仍可在本地保存快照。配置 `BACKUP_PASSPHRASE` 会加密主人 SQLite 快照，并纳入普通租户的加密备份。生产 timer、私有远端与恢复演练状态须在获授权后查主机。见 [backup.ts](apps/brain/src/memory/backup.ts)、[backup-cold.sh](deploy/scripts/backup-cold.sh)、[BACKUP-RECOVERY-RUNBOOK.md](deploy/BACKUP-RECOVERY-RUNBOOK.md)。
- **编辑 `brain.env` 的权限决策待定。** 设置页确认新增或替换模型 Key 后调用 `upsertEnvFileKey`。模板的 `root:agent-brain 0640` 组合使 Brain 进程写入时会遇到 `EACCES`，systemd 的 `ReadWritePaths` 保留挂载可写性，文件权限仍由 Linux 判定。运维手册记录了调整文件写权限或采用外置密钥写入两种待主人确认的方向。见 [llm.ts](apps/brain/src/adapters/llm.ts)、[config.ts](apps/brain/src/config.ts)、[ops-hand-connectivity.md](seeds/skills/ops-hand-connectivity.md)。
- **本地客户端设计已延期。** 这是工单记录的状态，当前跟踪文件中未找到该设计记录或对应的独立 PC 客户端，细节待主人提供原记录。现有 PC 路径为浏览器控制台和本地开发仓库。
- **`spawn_task` 历史上的假成功。** 提交 `234eb14`、`bc4798d` 修复了未恢复的 Shell 失败和直达 `/shell` 子任务的状态，`c26c737` 补充父会话写回。当前引擎在普通收尾路径检查子任务最后一次 Shell 的错误或非零退出码，另对直达路径设失败摘要；判断结果时同时查 `tasks.status`、退出码和父会话写回，重现问题用现有回归测试。见 [engine.ts](apps/brain/src/runtime/engine.ts)、[subagent-shell-status.test.ts](apps/brain/src/subagent-shell-status.test.ts)、[ops-tasks-observability.test.ts](apps/brain/src/ops-tasks-observability.test.ts)。

## 11. 安全开工清单

1. 在 PC 仓库核对工作树与主分支，先读工单、入口和相关测试。代码更改从仓库开始，盒子接收已验收产物。
2. 根目录运行 `pnpm install --frozen-lockfile`、`pnpm check:boundaries`、`pnpm build`、`pnpm test`。Brain 的 Office 附件测试需要在 Python 虚拟环境安装 `apps/brain/requirements-office.txt`，通过 `OFFICE_PYTHON` 指向该解释器。
3. UI 运行 `pnpm --filter @my-agent/ui test` 和 `pnpm --filter @my-agent/ui lint`；hand 运行 `cargo test --manifest-path ops-hand/Cargo.toml`，Unix IPC、身份切换与 systemd 相关验收使用 Linux。改协议时同时验证 Shared、调用方和 Rust，Android 安装与更新补做真实设备验收。
4. 按改动路径验证账号、人格、目标会话及审批状态。提交前审查 diff 和工作树，确认作者、提交者使用主人身份 `Zephyr-110 <3014905387@qq.com>`。按工单提交及推送，部署时复核 commit、产物摘要、健康检查与前端版本。
5. 凭据、生产数据、sudo/用户组、Caddy 和 systemd 配置、`my-agent` 自部署/重启、`/etc` 回滚与外发都由主人明确授权。只读排查从状态、脱敏日志和版本证据开始。

本地命令以根 [package.json](package.json)、[README.md](README.md) 和 [ci-release.yml](.github/workflows/ci-release.yml) 为准；导入边界由 [check-boundaries.mjs](scripts/check-boundaries.mjs) 和 [boundaries.allowlist.json](scripts/boundaries.allowlist.json) 管理。
