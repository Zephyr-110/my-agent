# WORKORDER-NOTES — 2026-12-08

Workorder: `C:\Users\30149\koukou-workorder-2026-12-08.md`  
Repository: `Zephyr-110/my-agent` (local commits only; deployment & post-push VPS verification handled separately)  
Execution Order: **9a (Memory Backup & Recovery)** → **Group 4 (Ops ↔ Pet Interop)**

---

## 1. What Was Done

### Phase 1: 9a — Memory & SQLite Backup + Automated Recovery (commit `132e598`)
- **Shared DTOs & Config**:
  - Added `BackupManifest`, `BackupManifestFile`, `BackupSecretAudit`, and `BackupStatusDto` schemas in `packages/shared/src/api.ts`.
  - Added `BACKUP_DIR`, `BACKUP_GIT_REMOTE`, `BACKUP_GIT_BRANCH`, and `BACKUP_PASSPHRASE` config fields in `apps/brain/src/config.ts` and `deploy/brain.env.example`.
- **Non-Disruptive Online Backup & Recovery Engine (`apps/brain/src/memory/backup.ts`)**:
  - Hard-blocks pushing to the public code repo (`Zephyr-110/my-agent`); enforces a dedicated private Git remote.
  - Allowlists only `memories/` and `skills/` into the backup staging repo (`${BACKUP_DIR}/repo`), with strict `.gitignore` and filename guards excluding `brain.env`, `/etc/my-agent/brain.env`, `hand.toml`, `/etc/my-agent/hand.toml`, `douyin-cookie.json`, `*.key`, `*.pem`, `media_tmp/`, and WAL/SHM files.
  - Uses `better-sqlite3` online `.backup()` (WAL-safe, zero downtime for running `agent-brain`), verifies `PRAGMA integrity_check`, scrubs `auth_sessions`, and supports OpenSSL-interoperable AES-256-CBC (PBKDF2-SHA256, 100k iters) encryption (`db/agent.db.enc`).
  - Runs a **self-proving Secret Audit Gate** before commit & push (scans every staged text file and unencrypted DB text row against secret regexes + live runtime env secrets; aborts commit/push and sends loud `ntfy` + stderr + status-file alerts on any finding).
  - Writes `BACKUP-MANIFEST.json` with SHA-256 checksums, file sizes, excluded paths, secret audit stats, `INDEX.md` line count, and DB row counts (`sessions`, `messages`, `pet_snippets`, `social_posts`, `tasks`, `approvals`).
  - Persists visible status in `${BACKUP_DIR}/backup-status.json` (`last_status`, `last_attempt_at`, `last_success_at`, `last_error`, `consecutive_failures`, `stale_alert`).
  - Implemented `restoreFromBackup()` for automated clean-directory restore & full post-restore verification (SHA-256 checksums, `INDEX.md`, SQLite integrity, row counts, FTS5 probe, elapsed timing).
- **Dreaming, Heartbeat, CLI, Deploy & Ops UI Integration**:
  - Replaced empty-spinning `tryGitCommitVault` in `apps/brain/src/memory/dreaming.ts` with `BackupService.runBackup({ trigger: 'dream' })`.
  - Added 36-hour stale/failed backup watchdog alert in `apps/brain/src/runtime/heartbeat.ts` (no silent failures).
  - Added `GET /api/ops/backup/status`, `GET /api/ops/backup/manifest`, and `POST /api/ops/backup/run` in `apps/brain/src/gateway/app.ts`.
  - Created `apps/brain/src/backup-cli.ts` (`backup` | `restore` | `status` | `manifest`) so systemd timers and bash scripts reuse identical TypeScript logic without requiring `sqlite3`/`rclone` binaries on the VPS.
  - Updated `deploy/scripts/backup-cold.sh`, added `deploy/scripts/restore-backup.sh`, `deploy/systemd/agent-backup.service`, `deploy/systemd/agent-backup.timer` (daily 03:45, `Persistent=true`), updated `deploy/scripts/deploy-sync.sh`, and wrote `deploy/BACKUP-RECOVERY-RUNBOOK.md` (Alibaba Cloud HK ECS only; Tencent Cloud keeper box `43.132.218.134` untouched).
  - Added "记忆与数据库备份" status card in `apps/ui/src/components/OpsView.tsx` showing last success time, failure alert banner, "立即备份", and expandable "内容清单与自证" manifest viewer.

### Phase 2: Group 4 — Ops ↔ Pet Bidirectional Channel via Sanitization Gate (Zero Direct Connection)
- **Strict Public-Layer Isolation (`apps/brain/src/memory/vault.ts`)**:
  - Replaced blacklist with a strict **ALLOWLIST** for `petMode: true`: Pet may ONLY read `PET_SOUL.md`, `public-memory.md`, `persona/*`, and `profile/*`. Reading `SOUL.md`, `USER.md`, `HEARTBEAT.md`, `INDEX.md`, `daily/*`, `ops/*`, or `projects/*` throws `Physical directory isolation`.
  - Updated `assembleMemoryPrompt({ petMode: true })` so raw `USER.md`, `INDEX.md`, `HEARTBEAT.md`, and `daily/*.md` are NEVER injected into Pet context.
  - Added `VaultManager.readPublicBoundaryDoc()` reading `memories/public-memory.md` (fallback `memories/persona/public-memory.md`) as the single source of truth; seeded a non-overwriting default skeleton only when the file does not yet exist on disk so the existing VPS `public-memory.md` is preserved untouched.
- **Sanitization Gate & Independent Objective Boundary Probe (`apps/brain/src/memory/sanitizer.ts`)**:
  - Implemented `sanitizeOpsEventForPet()` governed by `public-memory.md` (including dynamic parsing of custom forbidden terms in negative sections of `public-memory.md`).
  - Blocks hard secrets, credentials, `/api/ops`, `/api/approvals`, Douyin redlines, custom `public-memory.md` redlines, explicit privacy markers (`私密`/`保密`/`别发`/`打死不发` etc.), and high-sensitivity PII (phone, ID card, bank card, home address, medical/family privacy).
  - Mild personal-finance notes cannot enter verbatim—only via verified non-verbatim abstraction (`hasVerbatimPrivateLeak` guard).
  - Normal shareable daily events have casual infra identifiers (IP/email/config path) smoothly redacted and land in `pet_snippets` immediately for Pet's next diary draft.
  - Implemented `probeDraftAgainstPublicBoundary()` as the independent objective probe ("自审之外留客观探针兜底") run on every Pet draft.
  - Upgraded `dreaming.ts` and `engine.ts` task completion hook to use `sanitizeOpsEventForPet` instead of naive regex copy.
- **Ops ↔ Pet Bridge, DB Table, Tools, REST API & Ops UI**:
  - Added `pet_draft_reviews` table & CRUD methods in `apps/brain/src/memory/db.ts`; annotates linked approval payloads with `ops_review` while NEVER auto-approving or auto-publishing.
  - Updated `apps/brain/src/persona/pet.ts`:
    - `buildPetSystemPrompt()` loads ONLY public-layer files + sanitized `pet_snippets` + enabled `pet_social` skills.
    - `draftPromoRoast()` reads ONLY `profile/freelance-card.md` + `pet_snippets` (removed direct `daily/*.md` read).
    - Every draft (`daily`, `promo`, `reply`) stays `DRAFT` (no auto-publish in this batch), runs the objective boundary probe, inserts a `PENDING_OPS_REVIEW` record in `pet_draft_reviews`, broadcasts `pet.draft_submitted` over WS, and queues owner L2 approval.
  - Added `apps/brain/src/runtime/ops-pet-bridge.ts` (`recordOpsDailyNote`, `listPetDraftsForOps`, `reviewPetDraft`, `aiReviewPetDraft`).
  - Updated `apps/brain/src/runtime/engine.ts`:
    - Ops mode ONLY tools: `record_daily_note`, `list_pet_drafts`, `review_pet_draft` (plus daily-write hook on `write_memory`).
    - Pet mode tools: ONLY `read_memory` (public-layer allowlist), `list_pet_snippets` (read-only), `draft_pet_daily`, `draft_pet_promo`. Zero Ops/shell/approval/session tools.
  - Added Ops REST routes in `apps/brain/src/gateway/app.ts`: `POST /api/ops/daily-notes`, `GET /api/ops/pet-drafts`, `POST /api/ops/pet-drafts/:postId/review`, `POST /api/ops/pet-drafts/:postId/ai-review`, plus read-only `GET /api/pet/reviews`; enforced draft-only (`autoPublish: false`) on `POST /api/pet/trigger-daily`.
  - Updated `apps/ui/src/components/OpsView.tsx` with the live "运维 ↔ 宠物治理通道（脱敏关口 & 草稿过审台）" UI (record daily notes through gate + view Pet drafts + objective probe status + AI calm-persona review + manual Ops comment/verdict).
  - Updated `apps/ui/src/components/ApprovalsView.tsx` to display Ops review verdict & critique on social approval cards, and `apps/ui/src/components/VaultPetView.tsx` to label `public-memory.md`.

---

## 2. What Was Verified

- **Build / Typecheck / Lint / Rust**:
  - `pnpm build` (`@my-agent/shared`, `@my-agent/brain`, `@my-agent/ui`) — **PASS**
  - `pnpm typecheck` (`shared`, `brain`, `ui`) — **PASS**
  - `pnpm test` — **PASS** (`packages/shared`: 3/3, `apps/brain`: 14/14)
  - `pnpm --filter @my-agent/ui lint` (`oxlint`) — **PASS** (0 warnings, 0 errors)
  - `cargo test --manifest-path ops-hand/Cargo.toml` — **PASS** (11/11; `ops-hand/` intentionally untouched)
  - `bash -n deploy/scripts/backup-cold.sh deploy/scripts/restore-backup.sh deploy/scripts/deploy-sync.sh` — **PASS**
- **9a Acceptance Verification**:
  - Real end-to-end CLI backup + clean-directory restore drill via `apps/brain/dist/backup-cli.js`:
    - Seeded 10 memory files (including `INDEX.md` 11 lines + `daily/2026-12-08.md` meeting record), 2 skills, 9 `pet_snippets`, FTS5 session/message, plus `brain.env`, `hand.toml`, `douyin-cookie.json`.
    - Backup completed in **651ms**: `db/agent.db.enc` AES-256-CBC encrypted, `secret_audit.passed = true` (13 files scanned, 6 patterns + 11 live secrets checked, 0 findings), pushed to simulated private bare Git remote.
    - Clean-directory restore completed in **185ms** (< 1h target): 13/13 SHA-256 checksums verified, `db_integrity_ok = true`, `INDEX.md` readable (11 lines), meeting record readable, `pet_snippets = 9`, FTS5 query hit confirmed, zero secret files (`brain.env`, `hand.toml`, `douyin-cookie.json`) in backup or restored directory.
    - Negative tests verified: public repo `Zephyr-110/my-agent` rejected; injecting `sk-...` key into `memories/` blocks backup (`last_status = failed`), logs stderr, and triggers `ntfy` alert (`[备份告警]`).
- **Group 4 Acceptance Verification** (automated E2E test in `apps/brain/src/brain.test.ts`):
  - **(a) Ops → Pet**: Recorded shareable Ops daily note with casual IP (`47.238.179.17`) + `番茄牛腩面` via `POST /api/ops/daily-notes` → IP stripped, sanitized slice landed in `pet_snippets` → Pet's next diary draft (`POST /api/pet/trigger-daily`) picked up that exact `snippet_id`, contained `番茄牛腩面`, and omitted `47.238.179.17`.
  - **(b) Pet → Ops**: Pet draft appeared in `GET /api/ops/pet-drafts` (`PENDING_OPS_REVIEW`, objective probe flags `[]`) → Ops submitted critique via `POST /api/ops/pet-drafts/:postId/review` (`OPS_APPROVED`, comment persisted) → linked owner approval displayed `ops_review` → `social_posts.status` remained `DRAFT` (no auto-publish).
  - **(c) Boundary proof**: Fed Ops a hard private note (real name, phone, home address, IP, API key, `私密` marker) → `blocked` (`snippet: null`); fed mild finance note (`月薪 45k`) → `abstracted` with zero verbatim tokens in `pet_snippets` or `pet.buildPetSystemPrompt()`; added custom redline term to `public-memory.md` → immediately blocked.
  - **(d) Zero direct connection**: `vault.readMemory(..., { petMode: true })` threw `Physical directory isolation` on `SOUL.md`, `USER.md`, `HEARTBEAT.md`, `INDEX.md`, `daily/*`, `ops/*`, `projects/*`; `pet.buildPetSystemPrompt()` never contained canaries planted in `USER.md` or `daily/`; `RuntimeEngine` pet mode omitted all Ops/shell/write/review/session tools.

---

## 3. What Remains (Handled Separately Post-Push / On-Box)

- Push local commits to `Zephyr-110/my-agent` and deploy prebuilt release bundle to HK ECS (`47.238.179.17`).
- Create dedicated **private** GitHub backup repository (e.g. `Zephyr-110/my-agent-memory-backup`) and install SSH deploy key for `agent-brain` on HK ECS.
- Configure `BACKUP_GIT_REMOTE` and `BACKUP_PASSPHRASE` in `/etc/my-agent/brain.env`, enable `agent-backup.timer`, snapshot `/var/lib/my-agent` contents before/after, and run live on-box restore drill + Group 4 E2E verification with Muse.
- Confirm the path of the existing `public-memory.md` on the HK ECS box (`/var/lib/my-agent/memories/public-memory.md` or `/var/lib/my-agent/memories/persona/public-memory.md`); both locations are supported automatically without overwriting.

---

## 4. What Is Blocked / Out of Scope & Why

- **Blocked on server access (by design)**: Live push to private GitHub backup repo and live box-side restore drill on `47.238.179.17` are intentionally not performed here because deployment and post-push verification are handled separately per instructions.
- **`public-memory.md` existing draft**: Not located on the local Windows workspace (lives on the HK ECS box). Handled cleanly by dynamically reading `memories/public-memory.md` (or `memories/persona/public-memory.md`) at runtime and never overwriting an existing file on disk.
- **Explicitly deferred (out of scope per workorder)**: P0 8a (L3 classifier oversensitivity in `ops-hand`), P0 8b (long-task delivery pipeline), Group 7 (task scheduling), Group 5 (image channel), Group 6/10h (dual UI), auto-publishing, Koukou P3 retest checklist, and Tencent Cloud keeper box (`43.132.218.134`).


---

# WORKORDER-NOTES — 2026-12-09（UI 第二批）

Workorder: `C:\Users\30149\koukou-workorder-ui-2026-12-09.md`  
Baseline: `d5c4a19`  
Scope: **纯前端批次（仅动 `apps/ui/**` + `WORKORDER-NOTES.md`）**；`packages/shared`、`apps/brain`、`ops-hand` 均未改动。

---

## 1. 逐项做了什么 / 没做什么及原因

### 1) 双主题分家（地基）
- **做了什么**：
  - 在 `apps/ui/src/App.tsx` 应用根节点与 `document.documentElement` 同步挂载 `data-theme="pet" | "ops"`（并同步 `<meta name="theme-color">`：`#FAF6F0` / `#0B0F14`）。
  - 在 `apps/ui/src/index.css` 集中定义两套主题 CSS 变量：
    - `pet`（宠物面）：奶油暖色系（`#faf6f0` / `#ffffff`）、大圆角变量（`--radius-card: 1rem`、`--radius-pill: 9999px`、`--radius-bubble: 1.5rem`）、品牌无衬线字体（`--font-ui`）、珊瑚红强调色（`--primary: #d4564a`）。
    - `ops`（运维面）：深色终端/HUD 底色（`#0b0f14` / `#131b24`，`--canvas-glow: none` 保持纯色）、方角变量（`--radius-sm..3xl: 0px`、`--radius-card: 0px`、`--radius-control: 0px`、`--radius-pill: 2px`）、等宽字体（`--font-ui` / `--font-mono`）、略高信息密度（`--density-page-y` / `--density-card-pad`）、冷色青强调色（`--primary: #22d3ee`）。
  - 统一清理 `App.tsx`、`PageHeader.tsx`、`ChatView.tsx`、`OpsView.tsx`、`ApprovalsView.tsx`、`VaultPetView.tsx`、`SettingsView.tsx`、`MarkdownBody.tsx` 中的硬编码 `bg-white`、固定圆角与暖色阴影，全部改为主题变量驱动；同一套按钮（`.btn-*`）、卡片（`.muse-card*`）、分段标签（`SegmentedTabs`）、输入框在双主题间仅存在变量差异，无重复组件实现。
  - 主题随模式自动切换：进入「主机体检」(`ops`) 或聊天页「运维模式」切为 `ops`；回到聊天页「营业模式」或「抠抠营业台」(`vault/pet`) 自动切回 `pet`；`activeChatSessionId` 提升至 `App.tsx`，跨 Tab 往返不丢当前会话模式；手机端（~390px）会话抽屉改为浮层覆盖避免挤压聊天区。
- **没做什么及原因**：无遗漏项（未新增手动强行覆盖主题开关，严格按工单由现有 pet/ops 模式状态驱动）。

### 2) 聊天滚动行为
- **做了什么**：
  - 彻底移除 `ChatView.tsx` 中的 `scrollIntoView({ behavior: 'smooth' })`。
  - **首帧瞬时锚定 + 异步撑高二次校正**：通过 `useLayoutEffect` 在会话首次渲染 / 切换完成的第一帧直接设 `el.scrollTop = el.scrollHeight`（`scrollToBottomInstant`），并结合 `ResizeObserver`（监听 `contentRef`）与捕获阶段 `load` 监听（捕获 Markdown 内图片异步加载）在 800ms 稳定窗口或贴底状态下静默无动画校正。
  - **向上滚动 `before_id` 自动分页 + 锚点位置补偿**：监听 `handleMessageScroll`，`scrollTop <= 96px`（`LOAD_OLDER_THRESHOLD_PX`）时自动调用 `api.getSessionMessages(activeId, 30, oldest.id)`；加载前用 `captureFirstVisibleAnchor()` 记录第一条可见消息的 `data-msg-id` 与距视口顶部偏移量，在 `useLayoutEffect` 中按新旧位置差补偿 `container.scrollTop`（并带 `scrollHeight` 差值兜底），防止跳动；同时修复了 `reloadSessionData` 覆盖已翻阅历史的问题（改为 `mergeSessionMessages` 保留更早消息）。保留顶部「查看更早消息」按钮作兜底。
  - **看历史不拽回 + 新消息药丸**：阅读历史时（`!isAtBottomRef.current`）有新消息或流式输出到达绝不改写 `scrollTop`，在输入框上方浮出「有新消息 ↓」小药丸，点击才瞬时回到底部；自己发送消息或点击续跑则立即瞬时回底。
- **没做什么及原因**：无遗漏项。

### 3) 头像状态机补全
- **做了什么**：
  - 在 `apps/ui/src/lib/petState.ts` 中将 `PetAvatarState` 扩展为 6 态：`idle` | `thinking` | `working` | `waiting_approval` | `alert` | `sleeping`，并导出可调空闲阈值常量 `SLEEP_IDLE_THRESHOLD_MS = 5 * 60 * 1000`（5 分钟）。
  - 补全 **`thinking`**（收到用户发送消息 / `task.status` 为 `PENDING` 或 `RUNNING(step===0)` 且尚未收到首条 `chat.delta` 或 `chat.tool_call(started)` 的思考间隙，以及工具调用完成后整理结果阶段）与 **`sleeping`**（真实空闲计时超过阈值且无运行中任务、无待审批、无告警；心跳 `pong` 与被动 `ops.metrics` 不重置空闲计时，发消息或真实活动 WS 事件立刻唤醒）。
  - 升级 `PetAvatar.tsx`：`badge` 变体为 6 态提供独立环色与表情/角标（`sleeping` 为闭眼弧线 + 柔和睡态底色 + 右上角 `Z` 标记，`thinking` 为虚线紫环 + 向上看眼神 + `...` 气泡，`working` 为主题强调环 + 活跃点，`waiting_approval` 为琥珀环 + `!`，`alert` 为红环 + 蹙眉 + `!`）；`hero` 变体补齐 6 态动效与状态角标（`Zzz` / `…` / `!`）。
  - 在宠物面对话页（`ChatView.tsx` 当 `currentMode === 'pet'`）页头区新增常驻 Hero 位：展示 `<PetAvatar variant="hero" size="md" interactive state={petState} />` + 状态标签 + 取自真实状态的实时状态文案。
- **没做什么及原因**：`thinking` / `happy` 二选一按工单优先级选择了 `thinking`（现有事件流可清晰区分发送消息到首条流式输出前的间隙），故未叠加 `happy` 态。

### 4) 宠物面可换背景
- **做了什么**：
  - 在 `apps/ui/src/lib/petBackgrounds.ts` 与 `apps/ui/src/index.css` 内置 5 款背景：`default`（默认无背景奶油底）、`peach-cloud`（蜜桃晨雾）、`warm-dots`（焦糖波点）、`linen-grid`（暖米方格）、`honey-sunset`（蜂蜜晚霞），均与奶油暖色系协调。
  - 在 `SettingsView.tsx` 新增「宠物主题」分组（`section === 'appearance'`，支持深链 `/settings?section=appearance`），提供缩略图选择、实时气泡对比度预览，点击立即生效并写入 `localStorage`（`my_agent_pet_bg_id`），刷新保持。
  - 在宠物面聊天页（`ChatView`）与宠物页（`VaultPetView` 的 `抠抠营业台`）采用**非滚动父容器底层 `absolute inset-0 z-0` 铺底 + 柔和遮罩 `.pet-bg-scrim` + 上层 `z-10 overflow-y-auto` 滚动层**结构：长列表滚动背景零错位、消息气泡与时间戳对比度清晰；切至运维面时组件门控 + `[data-theme='ops'] .pet-bg-layer { display: none !important; }` 双重保证背景消失、永远纯色。
- **没做什么及原因**：按工单范围明确不做背景插件系统、不做用户上传自定义图片。

---

## 2. 自测证据（Grep / Build / Lint / Typecheck）

- **Grep 自证 1（聊天初始锚定路径无 `behavior: 'smooth'` / `scrollIntoView`）**：
  - 命令：`Select-String -Path "apps/ui/src/*.ts","apps/ui/src/*.tsx","apps/ui/src/components/*.tsx","apps/ui/src/lib/*.ts" -Pattern "behavior.*smooth|scrollIntoView"`
  - 结果：**0 匹配**。
- **Grep 自证 2（无按 pet/ops 模式复制的两份组件实现）**：
  - `apps/ui/src/components/` 仅保留 9 个单一职责文件：`ApprovalsView.tsx`、`ChatView.tsx`、`LoginGate.tsx`、`MarkdownBody.tsx`、`OpsView.tsx`、`PageHeader.tsx`、`PetAvatar.tsx`、`SettingsView.tsx`、`VaultPetView.tsx`。
  - 命令：`Select-String -Path "apps/ui/src/components/*.tsx" -Pattern "function (Ops|Pet)(Button|Card|Input|Header|Chat|Badge|Pill)"` → **0 匹配**。
- **Grep 自证 3（历史加载锚点位置补偿与 `before_id` 自动分页定位）**：
  - `ChatView.tsx:44`：`LOAD_OLDER_THRESHOLD_PX = 96`
  - `ChatView.tsx:255-275`：`captureFirstVisibleAnchor()` 捕获首条可见 `[data-msg-id]` 元素与视口顶距
  - `ChatView.tsx:454-472`：`useLayoutEffect` 中按 `anchorEl.getBoundingClientRect().top` 差值补偿 `container.scrollTop`
  - `ChatView.tsx:525-535`：`ResizeObserver` + 捕获阶段 `load` 监听做无动画二次校正
  - `ChatView.tsx:544-558`：`api.getSessionMessages(activeId, 30, oldest.id)` 向上滚动自动分页
  - `ChatView.tsx:1169-1182`：浮动「有新消息 ↓」小药丸
- **构建 / Lint / 类型检查**：
  - `pnpm build` — **PASS**（`@my-agent/shared`、`@my-agent/brain`、`@my-agent/ui` 全部通过；Vite 产包 `dist/assets/index-*.css` 52.97 kB / `dist/assets/index-*.js` 563.52 kB，232ms）。
  - `pnpm --filter @my-agent/ui lint` (`oxlint`) — **PASS**（`Found 0 warnings and 0 errors. Finished in 101ms on 18 files with 116 rules`）。
  - `pnpm typecheck` — **PASS**（shared + brain + ui 全部 0 错误）。


---

# WORKORDER-NOTES — 2026-12-09（UI 第三批 · 微调）

Workorder: `C:\Users\30149\koukou-workorder-ui3-2026-12-09.md`  
Baseline: `7d98ad6`  
Scope: **纯前端微调批次（仅动 `apps/ui/**` + `WORKORDER-NOTES.md`）**；`packages/shared`、`apps/brain`、`ops-hand` 均未改动。

---

## 1. 逐项做了什么 / 没做什么及原因

### 1) 按钮手感
- **做了什么**：
  - 在 `apps/ui/src/index.css` 中补齐 `.btn-primary`、`.btn-secondary`、`.btn-approve`、`.btn-danger`、`.btn-danger-outline`、`.btn-icon`、`.btn-tactile` 的统一四态体系：
    - **默认态**：沿用双主题变量，加入 `touch-action: manipulation` 与 `-webkit-tap-highlight-color: transparent`。
    - **按压态（`:active:not(:disabled)`）**：仅用 `transform` / `opacity` / `background-color` / `border-color` / `box-shadow` / `filter` 实现零布局跳动反馈；宠物面（`pet`）采用 `scale(0.97)` + 加深按压色，运维面（`ops`）方角按钮取消弹性缩放，改为更利落的深色/描边 + 内嵌亮框反馈（`[data-theme='ops'] .btn-*:active:not(:disabled)`）。
    - **禁用态（`:disabled`）**：统一降透明（`opacity: 0.42`）、`cursor: not-allowed` 且强制清除一切按压动效与阴影。
    - **加载态（`data-loading="true"`）**：在 `LoginGate.tsx`、`ChatView.tsx`、`ApprovalsView.tsx`、`OpsView.tsx`、`VaultPetView.tsx`、`SettingsView.tsx` 的异步提交/审批/备份/刷新/保存/发送按钮上统一接入 `Loader2 animate-spin`（或沿用 `RefreshCw animate-spin`）+ `cursor: wait`。
  - **移动端可点区域 ≥ 40px**：在 `@media (max-width: 767px)` 下强制所有 `.btn-*` 与 `.btn-touch` 最小高度 `40px`、`.btn-icon` 最小尺寸 `40px × 40px`，并同步补齐 `PageHeader.tsx`（`SegmentedTabs`）、`App.tsx`（顶栏与底栏按钮）、`ChatView.tsx`（会话抽屉、工具折叠条、操作按钮）、`VaultPetView.tsx`（抽屉/弹窗关闭图标与技能开关）、`OpsView.tsx`（弹窗关闭与审批按钮）、`SettingsView.tsx`（服务商预设与吊销按钮）的移动端高度。
- **没做什么及原因**：无遗漏项。

### 2) 切页面过渡
- **做了什么**：
  - 在 `apps/ui/src/App.tsx` 将五个一级页面（对话/审批/记忆与技能/主机体检/设置）从条件卸载改为**常驻分层舞台**（`visitedTabs` 懒挂载后保活；`chat` 首屏常驻），配合 `index.css` 中的 `.page-pane-active`（`@keyframes page-pane-enter`，`185ms cubic-bezier(0.22, 1, 0.36, 1)` 淡入 + `6px` 轻位移，静止后 `transform: none` 不影响 `fixed` 弹窗）与 `.page-pane-inactive`（`150ms` 淡出 + `visibility: hidden`，**不使用 `display: none`**），彻底消除切页硬切白闪。
  - **切换零丢状态**：从「对话」切至其他一级页再返回时，`ChatView` 不卸载，当前会话、已加载历史分页、输入框草稿（`input`）与精确滚动位置（`scrollTop` + `savedScrollTopRef` 兜底恢复）完整保留；`OpsView` 在非激活态暂停 30 秒轮询与 `subscribe_ops` 订阅，切回时自动恢复。
  - **导航指示跟随**：桌面侧栏左侧新增 `3px` 滑动指示条（`translateY` 200ms 缓动），手机端五等分底栏新增底层滑动胶囊指示器（`translateX` 200ms 缓动），克制不花哨。
  - **不影响对话内部首帧锚定**：过渡仅作用于 `<section className="page-pane">` 容器层；`ChatView` 内部进入/切换会话仍通过 `useLayoutEffect` 首帧瞬时锚定到底部。
- **没做什么及原因**：无遗漏项。

### 3) 输出分段（流式打印与历史消息同口径）
- **实现策略：次优解（结构化过程区 + 分段正文块）**
  - **为何不是真交错（卡点说明）**：经核查 `packages/shared/src/api.ts`（`MessageDto`）与 `apps/brain/src/runtime/engine.ts`（第 730–752 行），落盘后的助手消息中 `tool_calls` 仅为扁平 `RecordedToolCall[]` 数组（仅含 `tool / input / status / summary / approval_id`，**不含与正文的顺序锚点或轮次偏移**），且 `engine.ts` 仅将最后一轮的 `stepResult.text` 落盘为 `messages.content`（工具调用前的中间文本未持久化）。本批为纯前端微调，禁止改动 `shared` 与 `brain`，因此按工单要求实施**次优解**。
- **做了什么**：
  - 新增 `apps/ui/src/lib/markdownSegments.ts`（`splitMarkdownSegments`）：按空行、标题与围栏代码块边界把 Markdown 正文拆分为独立逻辑块（严禁在 ` ``` ` / `~~~` 代码块内部空行处切断，并将孤立标题与其紧随正文保持在同段）。
  - 在 `apps/ui/src/components/MarkdownBody.tsx` 新增 `SegmentedMarkdown` + `React.memo` 包装的 `MemoMarkdownSegment`：每段独立成块并带清晰分隔节奏（`.md-segment + .md-segment`）；流式输出时，已完成的 `0 .. N-2` 段文本引用不变、完全跳过重渲染，仅尾段随 token 追加并带光标，消除整块气泡跳动闪烁。
  - 在 `apps/ui/src/components/ChatView.tsx` 新增 `ProcessStepsSection`：将工具步骤（沿用默认折叠、单行摘要的 `CollapsibleToolPill`，补齐 `01/02` 序号）收进弱化样式的「执行过程 · N 步」区域，并在其与最终正文气泡之间加入明确的「最终答复」分隔线。
  - **流式与历史同口径**：流式阶段修复了原先 `chat.tool_call` 将 `started` 与 `completed` 重复堆叠且截断至 7 条的问题（改为按工具名原地合并状态），并在工具启动前若有过渡文本则收归过程区弱化展示；工具区与分段正文在流式阶段的位置与最终落盘完全一致。
- **没做什么及原因**：未做跨轮次文本与工具真交错（受限于后端 `MessageDto.tool_calls` 无顺序/偏移字段且本批不许改动 `shared`/`brain`）。

### 4) 输出可复制
- **做了什么**：
  - 新增 `apps/ui/src/lib/clipboard.ts`：实现 `copyPlainText()`，主路径使用 `navigator.clipboard.writeText(text)`，失败自动降级到离屏只读 `<textarea>` + `document.execCommand('copy')`（适配手机 WebView / HTTP 环境），仍失败则通过全局 toast 总线提示「自动复制失败，请长按文本手动复制」（由 `App.tsx` 底部浮层渲染）。
  - 新增 `apps/ui/src/components/CopyButton.tsx`：移动端常驻可见（无 hover-only 隐藏），高度 ≥ 40px（`min-h-[40px] md:min-h-[28px]`），复制成功后短暂切换为「已复制」反馈 `1500ms`（`COPY_FEEDBACK_MS`）。
  - 覆盖全部三类助手输出入口：
    1. 每条助手消息（含普通回复与后台分身回报）下方常驻操作行提供「复制」按钮，复制纯 Markdown 原文（`m.content`，无 HTML）；**用户消息不加复制按钮**。
    2. `MarkdownBody.tsx` 的每个 `CodeBlock` 右上角升级为 `CopyButton`（`variant="terminal"`），仅复制该代码块纯文本 `code`。
    3. `ChatView.tsx` 的 `CollapsibleToolPill` 展开后顶部终端栏新增「复制详情」按钮，复制工具输入/输出原文。
- **没做什么及原因**：无遗漏项。

---

## 2. 自测证据（单测 / Grep / Build / Lint / Typecheck / 上批防回退）

- **分段算法与流式稳定性验证**：
  - 运行 `node --input-type=module --experimental-strip-types` 逐字符模拟流式追加（含标题 + 多段落 + 内含空行的围栏代码块，65 步逐 token 推进）：`splitMarkdownSegments ALL CHECKS PASSED (segments=3, streaming steps=65)`——代码块内空行不误拆、标题紧跟正文、所有已完成段落 `0..N-2` 在后续 token 到来时零变更。
- **变更范围自证**：
  - 仅改动 `apps/ui/src/**` 与 `WORKORDER-NOTES.md`；`packages/shared`、`apps/brain`、`ops-hand` 均 **0 文件改动**。
- **移动端常驻可见与防回退 Grep 自证**：
  - `behavior.*smooth|scrollIntoView`：**0 匹配**（瞬时锚定与历史锚点补偿未回退）。
  - `function (Ops|Pet)(Button|Card|Input|Header|Chat|Badge|Pill)`：**0 匹配**（双主题单一组件体系未回退）。
  - `group-hover:opacity-100|hover:opacity-100`：**0 匹配**（复制按钮移动端常驻可见）。
  - 核查保留关键锚点：`data-theme={activeTheme}`、`[data-theme='ops']`、`scrollToBottomInstant`、`captureFirstVisibleAnchor`、`SLEEP_IDLE_THRESHOLD_MS`、`PET_BACKGROUNDS`、`pet-bg-layer`、`[data-theme='ops'] .pet-bg-layer { display: none !important; }` 均完整在线。
- **构建 / Lint / 类型检查**：
  - `pnpm build` — **PASS**（`@my-agent/shared`、`@my-agent/brain`、`@my-agent/ui` 全绿；Vite 产包 `dist/assets/index-*.css` 59.01 kB / `dist/assets/index-*.js` 577.63 kB，262ms）。
  - `pnpm --filter @my-agent/ui lint` (`oxlint`) — **PASS**（`Found 0 warnings and 0 errors. Finished in 160ms on 21 files with 116 rules`）。
  - `pnpm typecheck` — **PASS**（shared + brain + ui 全部 0 错误）。


---

# WORKORDER-NOTES — 2026-12-09（UI 第四批 · 单项微调）

Workorder: `C:\Users\30149\koukou-workorder-ui4-2026-12-09.md`  
Baseline: `0a074d0`  
Scope: **纯前端微调批次（仅动 `apps/ui/**` + `WORKORDER-NOTES.md`）**；`packages/shared`、`apps/brain`、`ops-hand` 均未改动。

---

## 1. 做了什么

### 1) 助手回复改为多气泡连排（主项）
- **独立气泡组件 (`apps/ui/src/components/MarkdownBody.tsx` + `apps/ui/src/index.css`)**：
  - 新增 `MemoMarkdownBubble` 与 `SegmentedBubbles`：基于现有 `splitMarkdownSegments` 切出的每个段落/代码块，渲染为独立气泡（`.assistant-bubble`），左对齐成一组，气泡之间 `gap-2`（8px）小间距。
  - 所有样式严格走双主题 CSS 变量（`var(--bg-card)`、`var(--border)`、`var(--radius-bubble)`、`var(--radius-bubble-tail)`、`var(--shadow-soft)`、`var(--primary-border)`）：宠物面为奶油白圆角气泡（首气泡左上角带轻尾角 `.assistant-bubble-first`），运维面自动呈现深色方角（`2px / 0px`）HUD 风格。
  - **流式零闪烁**：沿用 `React.memo` 稳定段机制，已完成段落（`0 .. N-2`）在后续 token 到达时完全跳过重渲染、独立定型为固定气泡；仅最后一个正在生成的段带 `.assistant-bubble-streaming` 与打字光标在自己气泡内生长。
  - **代码块自成气泡**：在 `apps/ui/src/lib/markdownSegments.ts` 中于闭合围栏（`isClosingFence`）后立即 `flush()`，确保代码块即便紧跟正文无空行也会独立成段成气泡；保留第三批 `CodeBlock` 顶部终端栏及右上角「复制代码」按钮，并为含围栏代码块的段赋予 `w-full min-w-0 max-w-[92%] md:max-w-[88%]` 以保证横向滚动与按钮不拥挤。
- **分组排版与非目标消息隔离 (`apps/ui/src/components/ChatView.tsx`)**：
  - 一组助手回复仅在顶部左侧显示一次头像（`<PetAvatar variant="badge" size="xs" />`）并在首个气泡上方显示一次「抠抠 · 营业模式 / 运维模式」名牌行；后续气泡不重复头像与名牌，左缩进与首气泡严格对齐。
  - 工具步骤（`ProcessStepsSection` + `CollapsibleToolPill` +「最终答复」分隔线）保持在正文气泡组之前，顺序不变；流式阶段与落盘历史完全同口径。
  - 时间戳与「复制」按钮整组仅出现一次，挂在最后一个气泡下方操作行，复制整条消息的原始 Markdown 文本（`m.content`）。
  - `[data-msg-id]` 仍严格挂在整组消息外层容器上，不拆散到单个气泡，确保上滑加载历史的锚点位置补偿、瞬时锚定与「有新消息 ↓」药丸零回退。
  - **不受影响项**：用户消息（仍单气泡）、后台分身回报卡片（保持单卡片内部 `SegmentedMarkdown` 分块）、系统消息与子代理会话（保持单气泡 `SegmentedMarkdown`）。

### 2) 页面切换过渡加强（附项）
- **双向交叉过渡 (`apps/ui/src/App.tsx` + `apps/ui/src/index.css`)**：
  - 在 `App.tsx` 按 `TAB_ORDER = ['chat', 'approvals', 'vault', 'ops', 'settings']` 计算切页方向（`forward` / `backward`）并记录 `leavingTab`，避免非相邻已隐藏页面误触发淡出。
  - 新页（`.page-pane-active` + `.page-pane-enter-forward / backward`）执行 `240ms cubic-bezier(0.22, 1, 0.36, 1) backwards` 淡入 + 横移归位（`±12px → 0`），动画结束后恢复 `transform: none` 不锁死 `fixed` 弹窗/抽屉；旧页（`.page-pane-leaving` + `.page-pane-leave-forward / backward`）同步 `240ms` 淡出 + 反向轻移（`0 → ∓10px`），且 `visibility 0s linear 240ms` 与总时长严格对齐，绝不提前砸断淡出；导航指示条同步调整为 `240ms`。
  - 保留 `@media (prefers-reduced-motion: reduce)` 下全面禁用切页动画与过渡，且不使用 `display: none`，切回对话页保留完整状态与滚动位置，不影响消息列表内部瞬时锚定。

---

## 2. 自测证据与构建结果

- **分段与流式稳定自测**：
  - 运行 `node --input-type=module --experimental-strip-types` 对含多段落、标题、内含空行的围栏代码块、闭合围栏紧跟无空行正文的样本做 **172 步逐字符流式推进**：`splitMarkdownSegments STREAMING + MULTI-BUBBLE CHECKS PASSED { segments: 5, steps: 172 }`——所有已完成段 `0 .. N-2` 在后续 token 到来时零变更，代码块与紧随正文干净独立成泡。
- **构建 CSS 产物核查**：
  - 检查 `apps/ui/dist/assets/index-*.css`：`.assistant-bubble`、`.assistant-bubble-first`、`.assistant-bubble-streaming`、`@keyframes page-pane-enter-forward/backward`、`.page-pane-leaving`（含 `visibility 0s linear .24s`）均完整编译产出。
- **范围与无回退自查**：
  - `git status` 变更文件仅限 `apps/ui/src/{App.tsx,index.css,components/ChatView.tsx,components/MarkdownBody.tsx,lib/markdownSegments.ts}` 与 `WORKORDER-NOTES.md`；`packages/shared`、`apps/brain`、`ops-hand` 均 **0 文件改动**。
  - Grep 零回退核查：`behavior.*smooth|scrollIntoView`（0 匹配）、`function (Ops|Pet)...` 重复组件（0 匹配）、`group-hover:opacity-100|hover:opacity-100`（0 匹配）；`[data-msg-id]` 仅位于 `ChatView.tsx` 4 处消息外层容器；双主题变量、瞬时锚定、历史补偿、头像六态、宠物面背景、复制与按钮四态全部完整在线。
- **构建 / Lint / 类型检查**：
  - `pnpm build` — **PASS**（`@my-agent/shared`、`@my-agent/brain`、`@my-agent/ui` 全绿；Vite 产包 `dist/assets/index-*.css` 59.98 kB / `dist/assets/index-*.js` 580.99 kB，297ms）。
  - `pnpm --filter @my-agent/ui lint` (`oxlint`) — **PASS**（`Found 0 warnings and 0 errors. Finished in 192ms on 21 files with 116 rules`）。
  - `pnpm typecheck` — **PASS**（shared + brain + ui 全部 0 错误）。

---

### 3) 后续回退：撤销页面切换过渡加强（保留多气泡连排）
- **原因**：page motion is frozen by the user pending a Veritas-referenced motion pass（用户已冻结页面切页动效，待后续以 Veritas 为参考统一做动效优化）。
- **变更**：仅回退 commit `b14e16e` 中引入的 240ms 双向页面交叉过渡加强，将 `apps/ui/src/App.tsx` 与 `apps/ui/src/index.css` 中的 `.page-pane` / `.nav-indicator` / `prefers-reduced-motion` 行为完全恢复至 commit `0a074d0` 状态（185ms `page-pane-enter` 入场动画 + 150ms 非激活淡出 + 200ms 导航指示条）。`b14e16e` 中的全部多气泡连排改动（`.assistant-bubble*`、`ChatView.tsx`、`MarkdownBody.tsx`、`markdownSegments.ts`）均完整保留，未触碰其他文件。


---

# WORKORDER-NOTES — 2026-12-09（UI 第五批 · 定案版）

Workorder: `C:\Users\30149\koukou-workorder-ui5-final-2026-12-09.md`  
Consult Reference: `C:\Users\30149\koukou-batch5-consult-2026-12-09.md`  
Baseline: `f3d2247`  
Scope: **SHARED TOUCHED**（`packages/shared`、`apps/brain`、`apps/ui`、`deploy/scripts/deploy-sync.sh`、`WORKORDER-NOTES.md`）；`ops-hand/**` 零改动；配色色值零改动；既有动效曲线与时长零改动。

---

## 1. 逐项做了什么 / 自测证据 / 未做及原因

### 1) 边框对齐（commit `2dd02ee`）
- **做了什么**：
  - 全站统一水平页边距：移动端 `px-4`（全局顶栏、对话/审批/记忆/体检/设置五页、手机底栏三层齐平），桌面端 `px-6`（顶栏不收窄 `max-w`）。
  - 修复顶栏状态胶囊与右侧「待审批」按钮基线差：左侧胶囊补 `min-w-0 max-w-full sm:max-w-[75%]`，右侧 `.btn-danger` 补 `border border-transparent` 与左侧 `1px` 边框盒齐平。
  - 修复 `SettingsView` 角色路由网格（主/备服务商与模型输入）缺失 `w-full min-w-0` 导致的 390px 手机端右界溢出，并给 `grid lg:grid-cols-5` / `grid sm:grid-cols-2` 全部子项补 `min-w-0`。
  - 统一同行控件移动端高度（`h-10 md:h-9` / `h-10 md:h-8`）：修齐 `SettingsView` 角色路由与 Passkey、`OpsView` 记事/草稿点评/回滚选择、`VaultPetView` 营业台输入与按钮高度差。
  - 统一卡片内边距为 `p-[var(--density-card-pad)]`，`ApprovalsView` 纵向边距由 `py-6` 对齐 `py-[var(--density-page-y)]`。
  - 消除零星 `px-1` 多余缩进（`OpsView`、`VaultPetView`、`SettingsView`），将 `ChatView` 头像列对齐缩进从 `ml-9`（36px）修正为 `ml-[38px]`（28px 头像 + 10px 间距）。
  - 清除运维主题下卡片/提示条硬编码 `rounded-2xl` / `rounded-xl` / `rounded-lg`，统一归位 `rounded-[var(--radius-card)]` / `rounded-[var(--radius-control)]`（不改任何色值）。
- **自测证据**：Grep 自证 `rounded-2xl|md:px-8|ml-9` 在 6 个核心视图文件中 **0 匹配**；`index.css` 配色块与动效曲线 0 改动；四项检查全绿。
- **未做及原因**：无遗漏项（真实 iOS/Android 物理机 390px 截图视觉走查待部署后实机复核）。

### 2) 复制按钮改小图标（commit `548da1c`）
- **做了什么**：
  - 重构 `apps/ui/src/components/CopyButton.tsx`：全站 5 处复制入口（消息操作行 ×3、代码块、`CollapsibleToolPill` 工具详情「复制详情」）全部改为纯 16px 图标（`h-4 w-4`），外围用透明 `btn-icon h-10 w-10 md:h-9 md:w-9` 撑开移动端 40px / 桌面端 36px 可点区。
  - 复制成功反馈改为图标切换绿勾 + 图标左侧行内 1.5s 微型浮标「已复制」（`absolute right-full top-1/2 -translate-y-1/2`，零布局跳动、避开代码块与工具详情栏 `overflow-hidden` 裁切、不发全局 toast），沿用第三批 `copyPlainText` 剪贴板通道与失败降级。
- **自测证据**：Grep 确认全部 5 处 `<CopyButton` 引用（`ChatView.tsx:168,1149,1221,1267`、`MarkdownBody.tsx:73`）全部生效；四项检查全绿。
- **未做及原因**：无遗漏项。

### 3) 上传接口（跨前后端，本批核心，commit `3178ca2`）
- **做了什么**：
  - **Shared 契约**：`packages/shared/src/enums.ts` & `packages/shared/src/api.ts` 新增 `UploadKind`、`UploadPurpose`、`VisionMode`、`UploadDto` 与配额常量（单条 ≤5、图 ≤10MB、视频 ≤100MB、文件 ≤50MB、背景 ≤8MB、总配额 2GB、磁盘 >85% 保护）；补齐 `AttachmentSchema`（`id/kind/name/mime_type/size_bytes/path/url/created_at`）与 `MessageDtoSchema.attachments`；放宽 `SendMessageBodySchema` 为文本与附件至少一项非空；`UpsertRoleRouteBodySchema`/`LlmRoleRouteDtoSchema` 增加 `visionMode` / `vision_mode`。
  - **SQLite & 备份隔离**：`apps/brain/src/memory/db.ts` 新增 `uploads` 元数据表，为 `messages.attachments` 与 `llm_role_routes.vision_mode` 提供无损 `ALTER TABLE` 迁移；`config.ts` 新增 `uploadsDir`（生产为 `/var/lib/my-agent/uploads/`，严禁使用 `media_tmp/`）；`backup.ts` 将 `uploads/` 明确排除出 Git 备份清单与 `.gitignore`。
  - **流式上传与 Range/206 读取（`apps/brain/src/media/uploads.ts` + `gateway/app.ts`）**：实现零整包内存缓冲、零 base64 的流式落盘（同时支持原生二进制流与流式 `multipart/form-data`，峰值内存 <128KB，适配 512M cgroup 上限）；落实严格扩展名白名单 + 禁 SVG/HTML/脚本/可执行黑名单 + 魔数校验 + 总配额 2GB + 磁盘 >85% 拒绝；读取接口 `GET /api/uploads/:id` 走现有鉴权中间件，带 `Cache-Control: private, max-age=31536000, immutable`、`X-Content-Type-Options: nosniff`、普通文件强制 `Content-Disposition: attachment`、完整 HTTP `Range`/`206 Partial Content` 分片流式读取；网关发消息从 `uploads` 表校验并回填权威元数据，不再丢弃 `attachments`。
  - **三层视觉判定与宠物隐私红线（`llm.ts` + `engine.ts` + `sanitizer.ts`）**：内置模型视觉识别表 + 角色路由「视觉能力：自动识别/支持看图/不支持」开关 + 运行时上游拒图捕获；纯文本模型收到图+文不明拦——明示「当前模型（名）看不了图片，本次图片已忽略」并将文字部分继续交模型回答；仅当前轮图片以多模态字节发送，历史轮附件退化为 `[历史附件: 文件名]`；彻底堵死 `engine.ts` 任务完成写入 `pet_snippets` 路径对含附件轮次的泄露，并在 `sanitizer.ts` 拦截 `/api/uploads/` 与 `upl_` 标识。
  - **前端附件与跨站鉴权（`api.ts`、`authMedia.ts`、`uploadValidation.ts`、`ChatAttachments.tsx`、`ChatView.tsx`、`SettingsView.tsx`）**：实现 XHR 流式上传与实时进度条、粘贴上传、纯图发送、气泡图片缩略图 + `z-50` 大图灯箱、视频 `<video controls playsInline>` 在线播放与普通文件下载；同源走现有 HttpOnly Cookie，Capacitor/跨站自动走 `fetch(Bearer) -> Blob URL`。
- **自测证据**：新增 Vitest 端到端集成测试 `UI5-3`（`apps/brain/src/brain.test.ts`）覆盖 SVG/EXE/伪造 PNG 拒绝、原生流与 multipart 流式上传、未鉴权 401、private immutable 缓存头、attachment 响应头、视频 `Range: bytes=0-15` 返回 206 精确字节、纯文本模型图+文明示忽略并照常答复且 `pet_snippets` 零泄露、视觉覆盖开启后纯图消息（`content: ""`）不报 400 且首轮传图字节/次轮退化为 `[历史附件: shot.png]`；四项检查全绿。
- **未做及原因**：真实上游商业视觉模型 API 联网识图与手机真机 100MB 视频弱网上传体验需在部署至 VPS 后实测验证（本地单测使用受控 mock 验证多模态 payload 与 Range/206 流式协议）。

### 4) 底部选择栏常驻（commit `6d5ebf1`）
- **做了什么**：
  - `apps/ui/src/index.css` 新增 `--bottom-nav-h: 4.75rem` 与 `.app-shell-viewport`（`height: 100vh; height: 100dvh;`），`App.tsx` 外壳改用 `.app-shell-viewport`。
  - 手机底栏改为外壳层 `fixed bottom-0 inset-x-0 z-30`；`<main>` 底部垫高 `calc(var(--bottom-nav-h) + env(safe-area-inset-bottom, 0px))` 并用内层 `relative flex-1` 承载 `.page-pane`，确保五页最后一项内容与聊天输入框不被遮挡。
  - 统一浮层层级：`ChatView` 移动端会话抽屉提升至 `z-40`/`z-50`，与文档抽屉/回滚弹窗/大图灯箱/全局 toast 全部位于 `z-30` 底栏之上。
  - 通过 `window.visualViewport` + 可编辑元素焦点检测软键盘弹起：键盘弹起时收起底栏且清除 `<main>` 底部垫高，让输入框贴紧键盘上方；收起键盘立即恢复底栏常驻。
- **自测证据**：检查 `index.css` diff 零色值与零动效改动；核查五页弹窗/抽屉/灯箱均为 `z-50`、底栏 `z-30`；四项检查全绿。
- **未做及原因**：无遗漏项（iOS Safari / Android Chrome 真机软键盘与快滑体感待部署后实机复验）。

### 5) 背景上传（含动图，commit `24bee53`）
- **做了什么**：
  - 抽取统一 `<PetBackgroundLayer />` 组件（`apps/ui/src/components/PetBackgroundLayer.tsx`），替换 `ChatView`、`VaultPetView`、`SettingsView` 预览区的硬编码铺底实现。
  - 动图暂停严格落实定案总表：仅当「页面可见 + pet 主题（或设置预览） + 当前页为背景承载面 + 未开启 `prefers-reduced-motion`」四者同时满足时挂载动图 `<img>`；首次加载同步将首帧绘制到 `<canvas>` 底图，暂停时卸载 `<img>` 仅展示 `<canvas>` 首帧（零 ffmpeg/服务端转码）。
  - 后端新增 `app_settings` 表与 `GET/PUT /api/settings/appearance`（选中态存服务端跨端同步，`localStorage` 仅作本地缓存兜底）；自定义背景画廊上限 8 张，支持上传/切换/删除，删除当前激活张自动回退 `default`，他端遇 404 静默回退 `default`。
  - 仅用户上传背景图叠加奶油遮罩 `rgba(250,246,240,0.48)`，内置 5 款背景保持原样；上传上限常量 8MB，MIME+魔数双校验（jpg/png/webp/gif/apng，禁 svg）。
- **自测证据**：新增 Vitest 测试 `UI5-5`（`apps/brain/src/brain.test.ts`）验证 GIF89a 动图识别（`is_animated: true`）、SVG/MP4 拒绝、8 张上限拦第 9 张、服务端选中态跨端同步、删除激活背景自动回退 `default` 及 404 返回；四项检查全绿。
- **未做及原因**：无遗漏项。

### 6) 附带小修：`deploy/scripts/deploy-sync.sh`（本 commit）
- **做了什么**：
  - 在 `deploy/scripts/deploy-sync.sh` 补齐 `packages/shared/dist/` 与 `packages/shared/package.json` 的同步（同步到 `/opt/my-agent/packages/shared/`，并在 `/opt/my-agent/brain/node_modules/@my-agent/shared` 为非软链目录时同步覆盖），并在建目录步骤补上 `/var/lib/my-agent/uploads`。
- **自测证据**：`bash -n deploy/scripts/deploy-sync.sh` 语法通过；全仓四项检查全绿。
- **未做及原因**：按工单口径本地提交不 push、不直接部署 VPS。

---

## 2. 全仓验证与前四批无回退自查

- **四项全绿**：
  - `pnpm build` (`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`) — **PASS**
  - `pnpm typecheck` (`shared` / `brain` / `ui`) — **PASS**
  - `pnpm test` (`packages/shared` 3/3 + `apps/brain` 16/16) — **PASS**
  - `pnpm --filter @my-agent/ui lint` (`oxlint`, 25 files, 0 warnings, 0 errors) — **PASS**
- **冻结项核对**：`git diff f3d2247 -- ops-hand` 空；`git diff f3d2247 -- apps/ui/src/index.css` 仅新增 `--bottom-nav-h` 与 `.app-shell-viewport`，零配色变量改动、零动效曲线改动。
- **前四批无回退核查**：双主题 `data-theme="pet" | "ops"`、聊天首帧瞬时锚定与历史补偿（`behavior.*smooth|scrollIntoView` 0 匹配）、头像六态（`SLEEP_IDLE_THRESHOLD_MS`）、内置 5 款背景及运维纯底、多气泡连排（`SegmentedBubbles` / `.assistant-bubble*`）、按钮四态与移动端 ≥40px 触达、剪贴板复制与降级通道均完整保留。


---

# WORKORDER-NOTES — 2026-12-09（UI 第六批 · 信息架构重构 + 全局搜索）

Baseline: `f8973e2`  
Scope: **纯前端导航与归属重构（仅动 `apps/ui/src/**` + `WORKORDER-NOTES.md`）**；`packages/shared`、`apps/brain`、`ops-hand` 与 `apps/ui/src/index.css` 均 **零改动**（未触碰 shared、未动配色、未动既有动效、未动任何后端接口与治理数据流）。

---

## 1. 逐项做了什么 / 自测证据 / 未做及原因

### 1) 顶层导航重构：宠物升为顶层（commit `0a9195b`）
- **做了什么**：
  - 抽取路由解析与规范化模块 `apps/ui/src/lib/routes.ts`（`parseDeepLink` / `buildCanonicalPath` / `syncBrowserPath`）：新增宠物顶层路由 `/pet`（支持 `/pet/:sub` 与 `/pet?tab=social|reviews|appearance&draft=...`）；旧的 vault 宠物子页签深链（`/vault/pet*`、`/vault?tab=pet`、`/vault?sub=pet`、`/vault?subTab=pet`、`/vault?section=pet`）自动重定向至 `/pet`（并通过 `history.replaceState` 规范化地址栏，不 404）；完整保留既有深链 `/approvals/:id`、`/settings/:section`、`/settings?section=:section`、`/vault?tab=...&file=...`、`/ops#...`、`/chat?session=...`，并接入 `popstate` 同步。
  - 在 `apps/ui/src/App.tsx` 将顶层导航由 5 项调整为 6 项：`对话 / 宠物 / 审批 / 记忆 / 体检 / 设置`（短标签均为 2 字；「记忆与技能」改名为「记忆」，「主机体检」短标签维持「体检」）；移动端底栏切换为 `grid-cols-6` 与 `calc((100% - 8px) / 6)` 滑动胶囊，按钮设 `min-w-0 px-0.5` + `whitespace-nowrap`（390px 视口每列约 58.3px，两字标签与 18px 图标不挤压、不截断）。
- **自测证据**：运行 Node `--experimental-strip-types` 校验 `apps/ui/src/lib/routes.ts`，**16 项路由与重定向断言全通**（含 `/vault/pet`、`/vault?tab=pet`、`/approvals/apr_42`、`/settings/appearance`、`/settings?section=security`、`/pet?tab=reviews&draft=post_9` 等）；全仓四项检查全绿。
- **未做及原因**：无遗漏项（真实 390px 物理机实拍走查待部署后实机复核）。

### 2) 宠物页：新建 `PetView`（commit `9a329a0`）
- **做了什么**：
  - 新建 `apps/ui/src/components/PetView.tsx`，复用 `<PetBackgroundLayer />` 与 `PageHeader` + `SegmentedTabs`，划分为三段：
    1. **状态与社交**（默认分段，底栏 1 次点击直达）：完整迁入原 `VaultPetView` 宠物子页签的 Coco Social Deck（X / 抖音 adapter 状态、起草抠抠日常、外网评论安全回复、夜间记忆整理、脱敏素材池、发帖记录）。
    2. **草稿审核**：一键切换查看待审草稿与治理通道（第 3 项完整迁入审核台）。
    3. **背景与外观**：单张入口卡片展示当前背景实时缩略图（复用 `<PetBackgroundLayer forcePetPreview />`，兼容内置 5 款与自定义上传图/动图），点击直达「设置 → 宠物主题」（`/settings?section=appearance`，不复制设置 UI，从宠物页 2 次点击可达）。
  - 清理 `apps/ui/src/components/VaultPetView.tsx`：删除宠物子页签与全部 Coco Social Deck 状态/接口调用及 `<PetBackgroundLayer />`，只保留「记忆档案 / 技能插槽」；同步微调 `SettingsView.tsx` 中「抠抠营业台」文案为「宠物」页。
- **自测证据**：`VaultPetView.tsx` 彻底移除 `pet` 子页签与社媒调用；`App.tsx` 将 `tab === 'pet'` 挂载 `<PetView />` 并保持 `pet` 主题；全仓四项检查全绿。
- **未做及原因**：无遗漏项。

### 3) 草稿审核台迁移：主机体检 → 宠物（commit `a6d8997`）
- **做了什么**：
  - 将 `OpsView.tsx` 中 Group 4 治理通道完整 UI（`Ops → Pet` 每日记事投递与脱敏关口结果条 + `Pet → Ops` 草稿审核队列、客观探针状态、AI 冷静点评、初审通过 / 打回修改 / 拦截）原样迁入 `PetView.tsx` 的「草稿审核」分段；调用的 `/api/ops/daily-notes`、`/api/ops/pet-drafts`、`/api/ops/pet-drafts/:postId/review`、`/api/ops/pet-drafts/:postId/ai-review` 接口、数据与权限零改动，同时监听 `pet.draft_submitted` WS 事件与草稿聚焦高亮（`data-draft-post-id`）。
  - 在 `OpsView.tsx` 原位置替换为「宠物草稿待审 N 条」摘要卡 + 直达 `/pet?tab=reviews` 按钮（`N` 取自现有 `GET /api/ops/pet-drafts?status=PENDING_OPS_REVIEW`，为 0 时显示 0 并弱化样式；通过 `App.tsx` 的 `draftReviewSignal` 与 `PetView` 实时联动，确保两边计数严格一致）。
- **自测证据**：核查 `PetView.tsx` 审核操作与原 `OpsView.tsx` 请求载荷完全一致，且 `OpsView.tsx` 无残留完整审核 UI；全仓四项检查全绿。
- **未做及原因**：无遗漏项。

### 4) 记忆页成树：新增「备份与恢复」子页签（commit `160eac1`）
- **做了什么**：
  - 新增 `apps/ui/src/lib/backupStatus.ts`（`describeBackupStatus`）统一备份状态徽章文案与语义色，避免跨页漂移。
  - 在 `VaultPetView.tsx` 将子页签扩展为「记忆档案 / 技能插槽 / 备份与恢复」，将 `OpsView.tsx` 原 9a 备份状态卡（状态、最后成功时间、私有远端、失败告警横幅、「立即备份」与可展开「内容清单与自证」文件清单）原样迁入「备份与恢复」子页签，备份接口与计划任务零改动。
  - 在 `OpsView.tsx` 原位置改为一行备份状态摘要（同一状态徽章 + 最近成功时间）+ 直达 `/vault?tab=backup` 链接，并通过 `backupSignal` 在手动备份后同步刷新。
- **自测证据**：`OpsView` 与 `VaultPetView` 共用 `GET /api/ops/backup/status` 与 `describeBackupStatus`；全仓四项检查全绿。
- **未做及原因**：无遗漏项。

### 5) 主机体检瘦身 + 页内索引（commit `2b2f21e`）
- **做了什么**：
  - 将 `OpsView.tsx` 收口为主机本体三区：`#ops-health`（健康结论横幅 + 4 KPI 卡）、`#ops-snapshots`（`/etc` 配置快照回滚）、`#ops-audit`（Shell 命令执行审计时间线），仅保留第 3、4 项规定的两行跨页摘要。
  - 页首 `PageHeader` 下方新增锚点快捷条（`健康 / 快照 / 审计`），点击直接计算并赋值 `container.scrollTop` 实现即时跳转定位，不使用 `behavior: 'smooth'` 或 `scrollIntoView`（严格遵守动效冻结），并支持 `/ops#health|snapshots|audit` 深链一次性定位。
- **自测证据**：Grep 校验 `OpsView.tsx` 中 `handleSubmitDailyNote|handleReviewPetDraft|handleAiReviewPetDraft|handleRunBackup|showManifest|runBackupNow|recordOpsDailyNote|reviewPetDraft|aiReviewPetDraft` 为 **0 匹配**；全 UI `behavior.*smooth|scrollIntoView` 为 **0 匹配**；全仓四项检查全绿。
- **未做及原因**：无遗漏项。

### 6) 全局搜索（本 commit）
- **做了什么**：
  - 抽取 `apps/ui/src/lib/vaultMeta.ts`（共享记忆文件友好标题与分类映射）与 `apps/ui/src/lib/globalSearch.ts`（纯客户端四类聚合索引与安全高亮分段器）。
  - 新建全屏搜索层 `apps/ui/src/components/GlobalSearchOverlay.tsx`（`fixed inset-x-0 z-50`，严格高于 `z-30` 底栏；静态显隐零新增动画；通过 `window.visualViewport` 同步可见视口高度与偏移，软键盘弹起时与聊天页一致不被底栏或键盘遮挡）。
  - 在 `App.tsx` 顶栏右侧新增搜索图标按钮（及桌面 `Ctrl/⌘ + K` 快捷键、`Esc` 关闭），打开后客户端并行复用既有列表接口聚合四类索引（零新增后端接口）：
    1. **会话**：复用 `GET /api/chat/sessions`（该接口返回全量未分页 `sessions` 列表，覆盖所有历史会话标题、摘要与类型；点击直达 `/chat?session=:id` 并在 `ChatView` 中即时切换加载该会话）；
    2. **记忆**：复用 `GET /api/vault/files`，按友好标题、分类标签、说明与路径检索，点击直达 `/vault?tab=vault|skills&file=...` 并自动展开对应文档抽屉；
    3. **宠物草稿**：复用 `GET /api/ops/pet-drafts?status=PENDING_OPS_REVIEW`，按平台/类型与正文摘要检索，点击直达 `/pet?tab=reviews&draft=:postId` 并高亮定位；
    4. **设置与功能分区**：静态索引「模型凭证 / 角色路由 / 宠物主题 / 安全与设备」+「宠物背景」「备份与恢复（备份状态）」两个跨页条目。
  - 结果按四类分组并高亮命中词；空态提供四类快捷入口卡与常用直搜词；无结果明确提示「没有找到」并提供一键清空，绝不白屏。
- **自测证据**：运行 Node `--experimental-strip-types` 校验 `apps/ui/src/lib/globalSearch.ts` + `routes.ts`，**12 项断言全通**（验证搜「备份」命中 `/vault?tab=backup`、搜「背景」命中 `/settings?section=appearance`、搜老会话标题直达 `/chat?session=sess_old_1`、记忆分类命中、待审草稿命中、无结果归零、特殊字符高亮不抛异常）；全仓四项检查全绿。
- **未做及原因**：
  - **会话搜索覆盖范围明示**：`GET /api/chat/sessions` 后端实现为 `SELECT * FROM sessions ORDER BY updated_at DESC`（无分页截断），因此客户端已覆盖 **100% 全量历史会话的标题与摘要**；后端 SQLite FTS5 全文消息检索（`db.searchMessagesFts`）目前仅作为 Agent 内部工具 `search_sessions` 暴露，未提供独立 HTTP REST 接口，本批严格禁止新增后端接口，故未接入消息正文级全文检索。

---

## 2. 全仓验证、冻结项与前五批无回退自查

- **四项全绿**：
  - `pnpm build` (`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`) — **PASS**（Vite 产包 `dist/assets/index-*.css` 61.37 kB / `dist/assets/index-*.js` 637.51 kB）
  - `pnpm typecheck` (`shared` / `brain` / `ui`) — **PASS**
  - `pnpm test` (`packages/shared` 3/3 + `apps/brain` 16/16，备注：本机 Windows `C:` 盘剩余空间触发 85% 保护线，单测时将 `TEMP/TMP` 指向同仓库 `.agent-data\tmp` 临时目录后完整通过，未改动任何测试或后端代码) — **PASS**
  - `pnpm --filter @my-agent/ui lint` (`oxlint`, 31 files, 0 warnings, 0 errors) — **PASS**
- **冻结项零改动核对**：
  - `git diff f8973e2 -- ops-hand packages/shared apps/brain apps/ui/src/index.css` — **0 行改动**（未触碰 `shared`、`ops-hand`、`brain`、配色变量与既有动效曲线）。
- **前五批功能无回退自查**：
  - 双主题：`data-theme={activeTheme}`、`[data-theme='ops']`、宠物面与运维面切换完整保留（宠物顶层 tab 固定 `pet` 主题）。
  - 瞬时锚定：`scrollToBottomInstant`、`captureFirstVisibleAnchor` 完整保留，全 UI `behavior.*smooth|scrollIntoView` 为 **0 匹配**；从全局搜索跳转老会话时重置 `savedScrollTopRef` 确保持续首帧瞬时锚底。
  - 多气泡：`SegmentedBubbles` / `.assistant-bubble*` 完整保留。
  - 复制图标：5 处紧凑 `<CopyButton` 图标按钮及行内已复制反馈完整保留。
  - 上传链路：`api.uploadFile`、`ChatAttachments.tsx`、`useAuthenticatedMediaUrl`、`PetBackgroundLayer.tsx` 及自定义背景画廊完整保留，后端 `UI5-3` / `UI5-5` 集成测试全通。


---

# WORKORDER-NOTES — 2026-12-09（UI 第七批 · 对话手感：状态机/头像外化 + 治慢 + 气泡动画 + 高亮 + 移动边栏）

Baseline: `15df51b`  
Scope: **BRAIN TOUCHED**（仅 `apps/brain/src/runtime/engine.ts` 与 `apps/brain/src/brain.test.ts`，零改动 `packages/shared` 与 `ops-hand/**`）+ `apps/ui/**` + `WORKORDER-NOTES.md`。  
Frozen checks: 既有配色变量零改动；既有动效曲线与时长零改动（仅第 3 项点名解冻新增气泡入场动画，第 5 项在既有深色代码底色上新增 `.code-hl .hljs-*` 语法词元配色）；`ops-hand/**` 零改动；`packages/shared/**` 零改动；附带核查只查不修。

---

## 1. 逐项做了什么 / 自测证据 / 未做及原因

### 1) 治慢之一：自己的气泡乐观渲染（commit `4d878d8`）
- **做了什么**：
  - 新增纯辅助模块 `apps/ui/src/lib/optimisticMessages.ts`（`OptimisticUserMessage`、`promoteOptimisticToPersisted`、`reconcileOptimisticWithPersisted`）。
  - 改造 `apps/ui/src/components/ChatView.tsx` 中的 `handleSend`：点击发送的瞬间将自己的消息（含文本与已上传附件）以 `status: 'sending'` 乐观上屏并瞬时锚底，无需等待 `POST /messages` + `GET /messages` 两个网络往返。
  - `POST` 返回 `message_id` 后立刻移除临时项并晋升为规范 `MessageDto`（按 `id` 去重，杜绝重复气泡），后台非阻塞调用 `reloadSessionData(sid, { clearLive: false })` 同步任务/审批元数据且不冲掉已开始流式输出的状态。
  - 断网或接口报错时将该气泡转为可见红框失败态（`status: 'failed'`），显示错误信息并提供「重发」（`handleRetryOptimistic`）与「移除」（`handleDismissOptimistic`）按钮，绝不静默吞错或假装成功。
- **自测证据**：运行 Node `--experimental-strip-types` 校验 `optimisticMessages.ts`（正常确认晋升、无重复、后台刷新对账、失败重试保序全部通过）；全仓四项检查全绿。
- **未做及原因**：无遗漏项。

### 2) 对话状态机 + 头像外化（commit `dd38232`，**BRAIN TOUCHED**）
- **做了什么**：
  - **BRAIN TOUCHED（事件流改动说明与既有 WS 消费方防回退）**：
    - `packages/shared` **未改动**（完全复用既有 `WsTaskStatusEventSchema` 与 `task.status`、`chat.delta`、`chat.tool_call`、`ops.shell_output`、`approval.created` 事件）。
    - 在 `apps/brain/src/runtime/engine.ts` 做两处最轻量改动：① `enqueueUserMessage`（约第 237 行）与 `continueTask`（约第 276 行）在同步广播 `task.status`（`PENDING` / `'Task queued'`）后通过 `setImmediate` 启动 `executeTask`，确保「已收到（`PENDING`）」作为独立 WS 帧先于「思考中（`RUNNING`）」送达客户端；② `executeTask` 多轮工具调用后的新一轮 LLM 调用前（`step_count > 0`）补发 `broadcastTaskStatus(currentTask, 'Thinking')`（复用既有 `task.status` / `RUNNING`），使工具执行完等待下轮推理时有真实思考事件。
    - 既有 WS 消费方无回退验证：`App.tsx` 仍监听 `approval.created` / `chat.tool_call(waiting_approval)` / `task.status(WAITING_APPROVAL)` 实时刷新审批角标与 `approvalSignal`；`ChatView.tsx` 仍正常消费 `chat.delta`、`chat.tool_call`、`ops.shell_output`、`task.status` 驱动 live-turn 区块；新增 Vitest 集成测试 `UI7-2`（`apps/brain/src/brain.test.ts`）验证严格帧序 `task:PENDING`（同步）→ `task:RUNNING` → `chat.delta` → `task:COMPLETED` 且原 16 项脑端测试全通。
  - **纯真实事件状态机（零前端掐表假装）**：新增 `apps/ui/src/lib/turnStateMachine.ts`（`reduceTurnState`、`deriveAvatarState`、`deriveSessionTurnAvatarState`），严格由 WS 事件与服务端活跃任务状态驱动：`PENDING`（`received`→`awake` 醒来看你）→ `RUNNING(step=0 | 'Thinking')`（`thinking`→`thinking` 思考脸）→ `chat.delta`（`streaming`→`working` 忙碌/吐字）→ `chat.tool_call(started)` / `ops.shell_output`（`working`→`working` 忙碌脸）→ `approval.created` / `WAITING_APPROVAL`（`waiting_approval`→`waiting_approval` 眼巴巴看你，直到 `approvals_synced(0)` 清零）→ `COMPLETED`（`idle` 回待机）/ `FAILED`（`error`→`alert` 蔫了）。移除了旧 `App.tsx` 在点击发送时本地假造 `thinking` 的逻辑。
  - **7 态同画风透明头像补全 + 聊天区纯头像外化**：保留原 `pet-avatar.png`（`idle`），生成并手工抠图验证同画风奶油绒毛 512×512 透明底立绘 `pet-avatar-awake.png`、`pet-avatar-thinking.png`、`pet-avatar-working.png`、`pet-avatar-waiting.png`、`pet-avatar-alert.png`、`pet-avatar-sleeping.png`（暗底 `#0B0F14` 与奶油底 `#FAF6F0` 双背景核验边缘无白边/黄晕）；同步升级 `PetAvatar.tsx` 预加载全部 7 张立绘、移除 hero 态文字角标（`Zzz`/`…`/`!`）、并升级 `SimplifiedCocoBadge` SVG 7 态独立表情。在 `ChatView.tsx` 中删除宠物头图条中的状态徽章与状态文案，在 `awake`/`thinking` 无正文静默期仅渲染 `<PetAvatar variant="hero" size="sm" state={sessionTurnAvatarState} />`（不露思考原文、聊天区零新增状态文字/条/徽章），出错时最新助手错误气泡头像切换为 `alert`（蔫了）且原有错误正文呈现完整保留。
- **自测证据**：运行 Node `--experimental-strip-types` 校验 `turnStateMachine.ts`（纯聊天 `idle→awake→thinking→working→idle`、命令工具流、L3 待审至清零、异常 `alert` 恢复全部断言通过）；新增脑端集成测试 `UI7-2` 通过（17/17）；全仓四项检查全绿。
- **未做及原因**：无遗漏项（真实浏览器肉眼体验全链路时序待部署后实机复验）。

### 3) 气泡入场动画（commit `eceb154`，仅本项解冻动效）
- **做了什么**：
  - 在 `apps/ui/src/index.css` 末尾纯追加（不改任何既有配色或动效）：
    - `@keyframes bubble-enter`：`translate3d(0, 7px, 0) scale(0.985)` + `opacity: 0 → 1`，曲线 `cubic-bezier(0.16, 1, 0.3, 1)`（Veritas 签名曲线，无过冲、无弹跳），桌面 `200ms`，移动端 `@media (max-width: 767px)` 缩短至 `150ms`；仅动 `transform` 与 `opacity`。
    - `@keyframes user-bubble-confirm`：自己发送的乐观气泡不做升起入场，仅 `90ms ease-out` 极轻透明度确认（`0.86 → 1`）。
    - `@media (prefers-reduced-motion: reduce)` 自动禁用。
  - **消除流式跳高 + 逐泡入场 + 长历史零掉帧**：
    - `MarkdownBody.tsx` 将原在 `<MarkdownBody>` 下方另起一行的 `mt-1.5` 块级打字光标替换为零占位 `.assistant-bubble-streaming::after` 底部 2px 细脉冲条，消除段拆分或流式结束时的 22px 高度回跳；`SegmentedBubbles` 为流式新段逐泡入场、为非流式新落盘多段回复加 `55ms` 轻错峰入场。
    - `ChatView.tsx` 用 `requestAnimationFrame` 合并同帧高频 `chat.delta`（首帧零延迟直出、工具启动/切会话即时 flush/cancel），使气泡长高顺滑；仅对本轮新到达消息挂 `.bubble-enter`，初始加载与上滑翻阅的历史消息零动画类、零 `will-change` 图层开销。
- **自测证据**：检查 `git diff` 确认 `index.css` 仅末尾追加（`+77 / -0`）；全仓四项检查全绿。
- **未做及原因**：无遗漏项。

### 4) 删除输入区提示行（commit `bcea3b6`）
- **做了什么**：
  - 删除 `apps/ui/src/components/ChatView.tsx` 输入区中的 `"Enter 发送 · Shift+Enter 换行"` 提示文字；保留附件按钮、`/shell 命令` 芯片与发送按钮，对齐零错乱。
- **自测证据**：全端 Grep `apps/ui/src/**` 搜索 `Enter 发送|Shift\+Enter` 为 **0 匹配**；全仓四项检查全绿。
- **未做及原因**：无遗漏项。

### 5) 代码块语法高亮（commit `b9b1e30`）
- **做了什么**：
  - 安装 `highlight.js` 并新建 `apps/ui/src/lib/codeHighlight.ts`：严格按需引入 `highlight.js/lib/core` + 12 种常用语言（`typescript`、`javascript`、`bash`、`json`、`python`、`rust`、`sql`、`yaml`、`css`、`xml`、`ini`、`plaintext`，覆盖 `ts/tsx/js/jsx/sh/zsh/shell/yml/html/env/conf/service` 等别名），单块上限 50,000 字符安全降级，全部 HTML 实体严格转义防 XSS。
  - 更新 `apps/ui/src/components/MarkdownBody.tsx` 中的 `CodeBlock`（`memo` 包装）：渲染语法高亮结果，`<pre className="... overflow-x-auto max-w-full whitespace-pre">` + `<code className="code-hl block w-max min-w-full">` 保证超长代码行横向滚动、绝不撑破气泡，右上角现有 `<CopyButton text={code} />` 复制原文功能零改动。
  - 在 `apps/ui/src/index.css` 末尾追加双主题深色代码底高对比度配色（宠物面 `#231d1a` 暖咖啡底 + 运维面 `#070a0e` 深黑 HUD 底，关键字/字符串/注释/数字/函数/类型/变量等全部 >5.8:1 WCAG AA+/AAA 对比度，未改动既有主题色值）。
- **自测证据**：
  - Vite 产包体积严格受控：JS gzip 仅增加 `+22.2 kB`（`184.77 kB → 206.98 kB`），CSS gzip 仅 `+0.42 kB`。
  - 运行 Node `--experimental-strip-types` 校验 `codeHighlight.ts`：TypeScript 与 Shell 样本均产出 `hljs-keyword`、`hljs-string`、`hljs-comment` 三类词元；`diff` 语言明确返回 `null` 不着色；`<script>` / `<img onerror=...>` 全部安全转义；全仓四项检查全绿。
- **未做及原因**：按工单明示范围，**本批刻意不做行号与 diff 着色**（`codeHighlight.ts` 亦未注册 `diff` 语法并对 `diff`/`patch` 强制退回纯文本，防止范围扩散）。

### 6) 移动端边栏（commit `43b3468`）
- **做了什么**：
  - 新增 `apps/ui/src/lib/mobileSwipe.ts`（纯触摸手势阈值判定：`clientX <= 28px` 左缘起滑避免与代码块横向滚动冲突、`dx >= 48px` 且横向占比 `> 1.25×dy` 打开/关闭、纵向滚动自动取消）与 `apps/ui/src/components/MobileSidebarDrawer.tsx`（沿用既有 `fixed inset-0 z-40` + `fixed inset-y-0 left-0 z-50` 静态抽屉体系，零新增动画风格）。
  - 边栏完整收纳三类内容：① 六入口导航（对话/宠物/审批[含待审角标]/记忆/体检/设置）；② 模式切换（运维模式 / 营业模式）；③ 与 `ChatView` 实时同步的会话列表 + `+ 运维` / `+ 营业` 快捷新建与切换会话 + 退出登录；支持左滑关闭、点遮罩关闭与 `Esc` 关闭。
  - 在 `apps/ui/src/App.tsx` 打通移动端（`< 768px`）两条打开路径：① 全屏左缘右滑手势；② 顶栏最左侧可点入口（展示实时 7 态 `<PetAvatar variant="badge" size="xs" state={petState} />` + 菜单图标）。
  - **取消移动端底栏**：移除 `App.tsx` 底部 `<nav>` 与 `<main>` 底部垫高（同时清理仅用于避让底栏的 `keyboardOpen` 逻辑）。
  - **移动端聊天页精简 + 输入区紧凑化**（`ChatView.tsx`）：移动端（`< 768px`）隐藏聊天子顶栏（全部会话/模式切换条）与宠物头图条（运行中任务的「中止」按钮收进输入区操作行移动端专属位），聊天页本体严格只剩「顶部状态条 + 消息区 + 输入区」，消息区可视高度显著增大；输入框压回 `rows={1}`（`min-h-[38px]` 起步、`useLayoutEffect` 随输入内容自动长高至 `136px`），占位文案缩短为单行短句（`和抠抠聊点什么…` / `发消息或输入 /shell…`）。
  - **桌面端零改动**：桌面侧栏（`hidden md:flex`）、桌面聊天子顶栏、宠物头图条与桌面输入框默认高度（`md:min-h-[60px]`）均保持与改前一致。
- **自测证据**：运行 Node `--experimental-strip-types` 校验 `mobileSwipe.ts` 全部边缘/阈值/防误触/关闭手势断言通过；全仓四项检查全绿。
- **未做及原因**：无遗漏项（390px 真机触摸手感与手势冲突待部署后实机复测）。

---

## 2. 附带核查结论（只查不修）：设置页填写 DeepSeek provider 未落入线上 `llm_providers`

> 严格按工单要求**只查不修**，未对设置页或后端 provider 保存链路做任何修改。

### 写入链路全追踪
1. **前端提交**：`apps/ui/src/components/SettingsView.tsx:490-517`（`handleSaveProvider`）→ `api.upsertProvider(provId.trim(), { protocol, baseURL, apiKey })`（`apps/ui/src/lib/api.ts:499-507`）→ `PUT /api/settings/models/providers/:id`。
2. **网关路由**：`apps/brain/src/gateway/app.ts:983-1006` 校验 `:id`（正则 `/^[a-zA-Z0-9_-]{1,64}$/`）与 `UpsertProviderBodySchema`（`packages/shared/src/api.ts:125-131`）后，直接调用 `deps.llm.upsertProvider(...)`（第 998 行，**无 `try/catch`**）。
3. **落盘顺序（关键根因）**：`apps/brain/src/adapters/llm.ts:154-186`：
   - **第 1 步（第 165–167 行）**：只要 `input.apiKey` 非空，**先同步写盘** `upsertEnvFileKey(this.config.brainEnvPath, envKeyName, input.apiKey.trim())` → `apps/brain/src/config.ts:85-111` 执行 `fs.writeFileSync('/etc/my-agent/brain.env', ...)`。
   - **第 2 步（第 169–174 行）**：`upsertEnvFileKey` 成功后，才执行 `this.db.upsertProvider(...)`（`apps/brain/src/memory/db.ts:1116-1135`，`INSERT INTO llm_providers ... ON CONFLICT(id) DO UPDATE`）。

### 已排除项
- **不是写到别处**：全仓只有唯一一张 `llm_providers` 表，无其他落库目标。
- **不是被 `dadunode` 后台自动覆盖**：主键为 `id`（`ON CONFLICT(id)`），且全仓**没有任何 `DELETE FROM llm_providers`** 语句；除非用户在右侧「已保存的服务商」卡片误点了 `dadunode`（`SettingsView.tsx:939-945` 会把表单 `provId` 填回 `dadunode`）后未改名字直接保存，否则不会覆盖 `dadunode`。

### 结论与证据（按可能性排序）
1. **首要实锤嫌疑：`/etc/my-agent/brain.env` 文件 POSIX 权限为 `root:agent-brain 0640`（`agent-brain` 组只读），写密钥阶段抛出 `EACCES` 导致 HTTP 500，后续 `db.upsertProvider` 从未执行**
   - 证据 A（运行用户）：`deploy/systemd/agent-brain.service:8-9, 16, 27` 声明服务以 `User=agent-brain`、`Group=agent-brain` 运行，`BRAIN_ENV_PATH=/etc/my-agent/brain.env`；虽然 systemd `ReadWritePaths` 放行了 `/etc/my-agent/brain.env`，但内核仍强制校验文件自身的 POSIX 权限位。
   - 证据 B（文件基线权限）：`apps/brain/src/memory/vault.ts:92, 99` 明确记录线上基线权限为 `/etc/my-agent/brain.env`（`root:agent-brain 0640`）——对 `agent-brain` 属于**只读权**；`upsertEnvFileKey`（`apps/brain/src/config.ts:106`）执行 `fs.writeFileSync` 必然触发 `EACCES: permission denied`。
   - 证据 C（阻断落库且前端报错易漏看）：`llm.ts:166` 先写 `brain.env` 再在第 169 行写 SQLite，且 `app.ts:998` 未捕获异常，直接返回 HTTP 500，`llm_providers` 不会插入任何行；同时 `SettingsView.tsx:709-719` 把错误横幅 `msg` 渲染在页面最顶部，用户滚到表单底部点第 881 行「保存凭证」时，顶部报错条位于视口之外极易忽略。（注：若 `dadunode` 是当初由 `root` 预写或在权限收紧前写入，或保存时 `apiKey` 留空跳过了 `llm.ts:165`，即可解释为何 `dadunode` 在库内而后续填写带 Key 的 DeepSeek 未落库。）
2. **次要可能 A：仅点击了「测试连接」未点击「保存凭证」**
   - `SettingsView.tsx:467-488`（`handleTestConnection` → `POST /api/settings/models/test`）只做连通性测试、不写库也不写 `brain.env`，但会在按钮正上方紧贴展示绿色成功提示（`SettingsView.tsx:848-863`），容易误以为已保存。
3. **次要可能 B：表单校验 400（同样顶部报错视口外漏看）或误用 `dadunode` ID**
   - `:id` 非法（含空格/中文，触发 `app.ts:985` 400）或 `baseURL` 缺 `https://` 前缀（触发 `UpsertProviderBodySchema` `z.string().url()` 400）均走顶部 `msg` 报错；若点击了右侧 `dadunode` 卡片再改 URL/Key，则会以 `id='dadunode'` 原地更新。

### VPS 一行复核命令（供后续排障确认，本次未改线上）
```bash
ls -l /etc/my-agent/brain.env
journalctl -u agent-brain --since "48 hours ago" | grep -iE "EACCES|brain\.env|providers"
grep -E '^LLM_' /etc/my-agent/brain.env | cut -d= -f1
```

---

## 3. 全仓四项全绿与前六批无回退自查

- **四项全绿**：
  - `pnpm build` (`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`) — **PASS**（Vite 产包 `dist/assets/index-*.css` 63.87 kB / gzip 12.76 kB；`dist/assets/index-*.js` 720.97 kB / gzip 208.96 kB）
  - `pnpm typecheck` (`shared` / `brain` / `ui`) — **PASS**
  - `pnpm test` (`packages/shared` 3/3 + `apps/brain` 17/17，含新增 `UI7-2` WS 生命周期测试；备注：本机 Windows `C:` 盘剩余空间触发 85% 保护线，执行 `pnpm test` 时按第六批办法将 `TEMP/TMP` 临时指向仓库 `.agent-data\tmp` 目录并在测试后删除，未改动测试或业务磁盘保护阈值) — **PASS**
  - `pnpm --filter @my-agent/ui lint` (`oxlint`, 36 files, 0 warnings, 0 errors) — **PASS**
- **冻结项核对**：
  - `git diff 15df51b --stat -- ops-hand packages/shared` — **0 行改动**（未触碰 `ops-hand` 与 `packages/shared`）。
  - `apps/ui/src/index.css`：`+194 / -0` 纯末尾追加（零改动既有配色变量、零改动既有动效曲线与时长）。
- **前六批无回退自查**：
  - 双主题：`data-theme={activeTheme}`、`[data-theme='ops']` 37 处规则及宠物/运维自动切换完整在线。
  - 多气泡：`SegmentedBubbles` + `.assistant-bubble*` + `splitMarkdownSegments` 完整在线，且升级了逐泡入场与无跳高流式。
  - 复制图标：全站 5 处 `<CopyButton` 图标按钮（消息操作行 ×3、代码块、工具详情）完整在线。
  - 上传链路：`api.uploadFile`、`validateClientChatFile`、`ChatAttachments.tsx`、`useAuthenticatedMediaUrl` 及后端 `UI5-3` 集成测试全通。
  - 背景画廊：`PetBackgroundLayer`、动图首帧暂停及后端 `UI5-5` 集成测试全通。
  - 全局搜索：`GlobalSearchOverlay`、顶栏搜索入口与 `Ctrl/⌘ + K` 快捷键及软键盘视口适配完整在线。
  - 宠物顶层与草稿审核台：`PetView`（状态与社交/草稿审核/背景与外观）、`OpsView` 瘦身摘要卡与页内瞬时锚点、`VaultPetView` 备份与恢复子页签完整在线；全 UI `behavior.*smooth|scrollIntoView` 维持 **0 匹配**。


---

# WORKORDER-NOTES — 2026-12-09（运维人格「酷酷 Kuku」状态背景视频剪辑与素材落地）

Baseline: `2a3ec85`  
Naming: 运维人格定名 **酷酷（Kuku）**，宠物人格维持 **抠抠（Coco）**。  
Scope: **纯素材剪辑与落地批次**——仅新增 `assets/kuku/**` 与 `apps/ui/public/backgrounds/kuku/**` 产物并追加本记录，**零改动任何应用源码、零前端接线**。

---

## 1. 工具环境（ffmpeg 安装记录）

- 本机原环境未检测到 `ffmpeg` / `ffprobe`（亦无 `winget`）。
- 已下载并解压官方静态版 **`ffmpeg 9.1-essentials_build-www.gyan.dev`**（来源：`https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip`，内置 `libvpx` VP9 编码器）中的 `ffmpeg.exe` 与 `ffprobe.exe` 至仓库 gitignored 本地目录 `.agent-data/ffmpeg/`（不入库、不污染系统目录）。

---

## 2. 源视频辨认与统一改名（`assets/kuku/source/`）

源视频共 8 条，规格一致：`H.264`，`1280×720`（16:9 横构图），`24 fps`，`240` 帧（约 `10.0s`），深色背景底。逐条抽帧辨认后全部改名为 `kuku-{state}.mp4`：

| 原文件名 | 改名后 | 辨认依据（抽帧实见特征） |
| --- | --- | --- |
| `gemini_generated_video_bc8fd62b.mp4` | `kuku-idle.mp4` | 抱臂坏笑闲晃、左右轻摇与眨眼（无笔记本，与其他 7 条完全互斥） |
| `gemini_generated_video_55e5ddc9.mp4` | `kuku-thinking.mp4` | `0.0–1.0s` 抬右爪托下巴进入思考，中段抬头望天思考，末尾 `8.5s+` 放手坏笑 |
| `gemini_generated_video_14262ccb.mp4` | `kuku-working.mp4` | `0.0–0.9s` 抬双爪搭上笔记本键盘，全程坏笑敲键盘、青色屏幕代码持续单向滚动 |
| `gemini_generated_video_53e0c53a.mp4` | `kuku-waiting.mp4` | 全程瞪大眼睛直视镜头、天线笔直、微幅呼吸等待 |
| `gemini_generated_video_58410b1d.mp4` | `kuku-error.mp4` | 垂头丧气、天线耷拉、右侧地面放置黑屏笔记本，呈周期叹气起伏 |
| `gemini_generated_video_a17040c7.mp4` | `kuku-sleeping.mp4` | 坐在合盖笔记本上闭眼微笑睡觉，`0.0–2.7s` 由无 Zzz 渐冒出完整 `z Z Z` 向上飘升 |
| `gemini_generated_video_34d29e84.mp4` | `kuku-wake.mp4` | `0.0–0.4s` 闭眼、天线右倾 → `0.5–0.8s` 猛地睁眼张嘴、天线立起 → `1.1–1.4s` 瞪亮眼直立定格 |
| `gemini_generated_video_f8365135.mp4` | `kuku-done.mp4` | `0.0–2.5s` 抱开盖发光电脑→合盖夹腋下→挑眉坏笑；`2.5–6.7s` 坏笑保持晃动；`6.8–8.9s` 眨眼+握拳加油后回坏笑 |

---

## 3. 逐条剪辑切点、循环方式、产物规格与自检结果

统一输出规格：保留 16:9 横构图（不裁正方形、不偏移团子位置），缩放至 **`960×540`**（`lanczos`，低于源宽 1280 无拉伸），**WebM（VP9 `libvpx-vp9`、`yuv420p`、`crf 30`、`-an` 无音轨）**，保持原生 **`24 fps`（零变速）**。产物目录：`apps/ui/public/backgrounds/kuku/`，清单：`apps/ui/public/backgrounds/kuku/manifest.json`。

| 状态 | `ambient` | 产物文件 | 源切点时间戳（精确到 0.1s） | 时长 | 循环方式与选择理由 | 输出大小 | 首尾帧对比图（`assets/kuku/source/cuts/`） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `idle` | `true` | `kuku-idle-loop.webm` | `4.0s → 8.8s`（`f97–f210`） | `4.71s` | **`loop`（自然无缝）**：24fps 相位匹配首尾姿势差仅 `0.61×` 单帧步进，含 `7.0s` 自然眨眼；无独立开场动作故不出 intro | `202.2 KB` | `kuku-idle-loop-compare.png`（首尾几乎重合 ✅） |
| `thinking` | `true` | `kuku-thinking-intro.webm` | `0.0s → 1.0s`（`f0–f24`） | `1.00s` | 一次性开场（垂手→抬爪托下巴抬头） | `46.7 KB` | — |
| `thinking` | `true` | `kuku-thinking-loop.webm` | `2.9s ↔ 6.3s`（`f70–f151`） | `6.67s` | **`pingpong`（去重端点往返）**：中段头部缓慢缓移无自然闭环且 `8.5s+` 放手，选极低速拐点往返（零跳帧、呼吸望天自然） | `161.9 KB` | `kuku-thinking-loop-compare.png`（首尾几乎重合 ✅） |
| `working` | `true` | `kuku-working-intro.webm` | `0.0s → 0.9s`（`f0–f22`） | `0.92s` | 一次性开场（右爪下垂→双爪搭上键盘开工） | `39.9 KB` | — |
| `working` | `true` | `kuku-working-loop.webm` | `2.9s → 8.8s`（`f70–f210`） | `5.83s` | **`loop`（自然正向 + `83ms` ≤100ms 尾端交叉淡化）**：屏幕代码单向滚动不可倒放，在最佳身体重合点叠 2 帧（`83ms`）淡化兼顾画面连续与代码正向滚动 | `207.2 KB` | `kuku-working-loop-compare.png`（首尾姿势与代码行对齐 ✅） |
| `sleeping` | `true` | `kuku-sleeping-intro.webm` | `0.0s → 2.7s`（`f0–f65`） | `2.71s` | 一次性开场（闭眼无 Zzz→冒出完整 `z Z Z`，帧连续直连 loop） | `85.1 KB` | — |
| `sleeping` | `true` | `kuku-sleeping-loop.webm` | `2.7s → 7.8s`（`f65–f186`） | `5.04s` | **`loop`（自然正向 + `83ms` ≤100ms 尾端交叉淡化）**：`Zzz` 气泡持续上浮不可倒放，在身体与 Zzz 相位最接近处叠 2 帧（`83ms`）淡化 | `165.8 KB` | `kuku-sleeping-loop-compare.png`（身体与三枚 Zzz 高度一致 ✅） |
| `waiting` | `false` | `kuku-waiting-loop.webm` | `2.7s ↔ 5.7s`（`f65–f137`） | `5.92s` | **`pingpong`（去重端点往返）**：纯微幅呼吸与天线微晃无单向元素，低速拐点往返零接缝跳动；无独立开场不出 intro | `135.6 KB` | `kuku-waiting-loop-compare.png`（首尾几乎重合 ✅） |
| `error` | `false` | `kuku-error-loop.webm` | `2.6s → 8.0s`（`f62–f193`） | `5.46s` | **`loop`（自然无缝）**：覆盖 2 轮完整叹气耷拉周期，相位差 `1.23×` 单帧步进；无独立开场不出 intro | `205.1 KB` | `kuku-error-loop-compare.png`（首尾垂头与天线完全一致 ✅） |
| `wake` | `false` | `kuku-wake-intro.webm` | `0.0s → 1.4s`（`f0–f34`） | `1.42s` | 一次性段（闭眼→猛睁眼→天线笔直定格）；按规则不做循环段 | `67.1 KB` | — |
| `done` | `false` | `kuku-done-intro.webm` | `0.0s → 2.5s`（`f0–f60`） | `2.50s` | 一次性开场（抱开盖电脑→合盖夹腋下→挑眉坏笑） | `132.4 KB` | — |
| `done` | `false` | `kuku-done-loop.webm` | `3.1s ↔ 6.4s`（`f74–f154`） | `6.58s` | **`pingpong`（去重端点往返）**：合盖后坏笑保持区仅 `2.5–6.7s` 且单程有姿态漂移，取 `3.1s↔6.4s` 低速拐点往返避开 `6.8s` 眨眼 | `244.1 KB` | `kuku-done-loop-compare.png`（首尾坏笑与夹电脑一致 ✅） |
| `done` | `false` | `kuku-done-wink.webm` | `6.8s → 8.9s`（`f163–f214`） | `2.13s` | 一次性 `done-wink` 小段（坏笑→抬脚眨眼+右爪握拳→轻闭眼回坏笑，切分完整） | `106.3 KB` | — |

### 核验结论
- **体积达标**：全部 7 条循环段单文件大小在 `135.6 KB – 244.1 KB` 之间（全部远低于 `1.5 MB` 目标上限）；13 条 WebM 合计 `1.76 MB`。
- **规格达标**：`ffprobe` 全量校验 13/13 条均为 `960×540`、`vp9`、`audioStreams=0`、`24 fps`。
- **视觉自检**：全部 7 张首尾帧对比图（`assets/kuku/source/cuts/kuku-*-loop-compare.png`）与 `wake-intro` / `done-intro` / `done-wink` 关键帧均已逐张肉眼确认，首尾姿势接近、画质清晰无残影。
- **边界核对**：仅涉及 `assets/kuku/source/cuts/**`、`apps/ui/public/backgrounds/kuku/**`、`.gitignore`（忽略 `assets/kuku/source/*.mp4`，8 条原始源视频仅留本地不入库不推送）与 `WORKORDER-NOTES.md`，零源码改动、零前端接线。


---

# WORKORDER-NOTES — 2026-12-09（运维状态背景播放器接线 + 清理）

Baseline: `d3d3c13`  
Scope: **纯前端接线 + 源目录清理**；`apps/brain`、`packages/shared`、`ops-hand`、`apps/ui/src/lib/turnStateMachine.ts`、`apps/ui/src/index.css`、`apps/ui/public/backgrounds/kuku/**` 均 **零改动**。

---

## 1. 逐项实现方式、状态映射触发路径与证据

### 1) 顺手清理（commit `b92651d`，独立 chore）
- `git rm` 移除 `assets/kuku/source/cuts/` 下 7 张首尾帧对比图 PNG；
- `.gitignore` 将原 `assets/kuku/source/*.mp4` 扩展为 `assets/kuku/source/` 整目录忽略（本地硬盘 8 条 `.mp4` 源视频保留，不入库）。

### 2) 人格解耦双 `<video>` 状态背景播放器与队列状态机（commit `e6abaad`）
- **复用第五批可见性与减弱动效规矩**：抽取 `apps/ui/src/lib/mediaHooks.ts`（`useDocumentVisible`、`usePrefersReducedMotion`），`PetBackgroundLayer.tsx` 与新组件 `StateBackgroundPlayer.tsx` 共用（宠物侧行为零变化）。
- **播放队列控制器（`apps/ui/src/lib/stateBackgroundQueue.ts`）**：纯消费 `turnStateMachine.ts` 输出的 `turnPhase: TurnPhase` 与 `isSleeping: boolean`（零改动 `turnStateMachine.ts`），严格按清单 `states[name]` 与 `ambient` 标记编排：
  - **状态映射实际触发路径**：
    1. **常态待机（`turnPhase === 'idle' && !isSleeping`）**：首次进入或非回合结束回到 idle → 播放 `idle.loop`（`loop: true`）。
    2. **长时间无活动休眠（`turnPhase === 'idle' && isSleeping`）**：由 `App.tsx` 既有 5 分钟空闲时钟触发 `isSleeping = true` → 入队 `sleeping.intro`（`loop: false`，播一次）→ `onEnded` 触发 `clip_ended` → `sleeping.loop`（`loop: true`）。
    3. **回合开始（`turnPhase === 'received'`，服务端 `task.status: PENDING`）**：立即入队 `wake.intro`（播一次）→ `thinking.intro`（播一次）→ `thinking.loop`（循环）；当 `5ms` 后服务端 `task.status: RUNNING(step=0)` 推来 `turnPhase === 'thinking'` 时，检测到当前正处于 `activeGroup === 'wake'` 且正在播 `wake.intro`，**不打断 `wake.intro`**，待其自然播完后无缝衔接 `thinking.intro → thinking.loop`。
    4. **思考中（`turnPhase === 'thinking'`）**：非紧跟 `wake.intro` 场景（如多轮工具调用后的再次思考 `RUNNING('Thinking')`）→ 播放 `thinking.intro`（播一次）→ `thinking.loop`（循环）。
    5. **干活 / 流式吐字（`turnPhase === 'working' || turnPhase === 'streaming'`）**：`chat.delta` / `chat.tool_call(started)` / `ops.shell_output` 触发 → 播放 `working.intro`（播一次）→ `working.loop`（循环）；`streaming` 与 `working` 互切保持同一 `working` 组不重播 intro。
    6. **回合完成（`lastTurnPhase ∈ {'received','thinking','streaming','working'}` → `turnPhase === 'idle'` 且 `!isSleeping`）**：`task.status: COMPLETED` 将 `turnState.phase` 归 `idle` 时触发 → 顺序入队 `done.intro`（播一次）→ `done.wink`（播一次）→ `done.loop`（`loop: false`，播满一整轮）→ 归位 `idle.loop`（`loop: true`）；中途若新回合开始立即抢占切换。注意：从 `error` 手动清除回到 `idle` 不会误播 `done`，直接回 `idle.loop`。
    7. **注意力状态（`turnPhase === 'waiting_approval' || turnPhase === 'error'`）**：校验清单 `states.waiting.ambient === false` / `states.error.ambient === false` 后**不切换背景**，严格维持当前氛围循环，状态展示归顶栏小头像。
- **双 `<video>` 交叉淡化组件（`apps/ui/src/components/StateBackgroundPlayer.tsx`）**：
  - 双 `<video>` 槽位（`slot 0 / 1`）叠放，始终 `muted`、`playsInline`、无音轨；新片段先预加载进非激活槽位，待 `onLoadedData`（或同 URL 已缓冲 `readyState >= 2`）再翻转 `activeSlot`，仅通过 `opacity` 做 **`360ms ease`** 交叉淡入淡出，淡出结束后自动 `.pause()` 旧槽位释放解码器。
  - 页面隐藏（`document.visibilityState !== 'visible'`）或聊天页不在前台（`!isActiveSurface`）或开关关闭时立即 `.pause()` 两个 `<video>`；恢复可见后继续播放。
  - `prefers-reduced-motion: reduce` 时通过 `resolveReducedMotionClipFile` 锁定当前氛围态主片段首帧（`currentTime = 0` 且暂停、取消 opacity 过渡），仅展示静态海报。
  - **可读性暗纱**：视频层之上叠加边缘羽化渐变（使视频 `#081218` 边缘与 `--bg-canvas` `#0b0f14` 在宽屏与 390px 竖屏均无接缝）及与运维底色同色系暗纱 `rgba(11, 15, 20, 0.54)`，零主题色值改动，消息气泡与文字对比度不低于现状。
- **人格解耦自证**：全 `apps/ui/src/**` 搜索 `kuku`（忽略大小写）仅命中唯一一行：`apps/ui/src/lib/opsStateBackground.ts:6`（清单路径引用 `/backgrounds/kuku/manifest.json`），播放器组件与队列控制器零硬编码人格名，未来宠物侧清单可直接复用同一组件。

### 3) 运维侧对话页接线（commit `f4f0794`）
- 新增 `apps/ui/src/lib/opsStateBackground.ts`（清单 URL 常量、暗纱色常量、`localStorage` 读写与未来服务端同步扩展位）；
- `App.tsx` 将既有 `turnState.phase`、`isSleeping` 与 `opsStateBgEnabled` 透传至 `ChatView.tsx`；
- `ChatView.tsx` 仅在 `currentMode === 'main'` 且 `!isPetTheme && opsStateBgEnabled` 时挂载 `<StateBackgroundPlayer />`，`currentMode === 'pet'` 分支的 `<PetBackgroundLayer />` 零改动。

### 4) 设置页运维归属「状态背景」开关（commit `a416ab4`）
- 在 `SettingsView.tsx` 外观分区（`/settings?section=appearance`）新增独立「**状态背景**（运维归属）」卡片与无障碍开关（`role="switch"`，默认开启；关闭后运维对话立即回退纯色深底 `#0b0f14`），并补充全局搜索关键词 `状态背景` / `运维背景`（`globalSearch.ts`）。
- **持久化口径说明（经用户确认）**：现状后端 `GET/PUT /api/settings/appearance` 仅校验并读写 `pet_background_id`（无通用设置键值接口）。为严格遵守第 7 项 `apps/brain` 与 `packages/shared` 零改动冻结线，经用户拍板，本次开关先以 `localStorage`（键 `my_agent_ops_state_bg_enabled`，默认 `true`，刷新保持）落地并在 `opsStateBackground.ts` 预留服务端同步扩展位，待后续后端批次统一扩展 `/api/settings/appearance` 的 `ops_state_bg_enabled` 字段。

---

## 2. 全仓四项验证与无回退自查

- **四项全绿**：
  - `pnpm build` — **PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿；Vite `index-*.css` 63.91 kB / `index-*.js` 731.65 kB）
  - `pnpm typecheck` — **PASS**（shared + brain + ui 全部 0 错误）
  - `pnpm --filter @my-agent/ui lint` — **PASS**（`oxlint`, 40 files, 0 warnings, 0 errors）
  - `pnpm test` — **PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**；沿用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **逻辑单测**：
  - `stateBackgroundQueue.ts` 实测真实 `/backgrounds/kuku/manifest.json` 覆盖全路径（`idle` → `sleeping` → `received` 播 `wake-intro` 且不被 5ms 后 `thinking` 打断 → `thinking-intro` → `thinking-loop` → `streaming/working` → `waiting_approval`/`error` 保持当前氛围循环不变 → `error→idle` 不误播 `done` → 正常回合结束 `done-intro` → `done-wink` → `done-loop`(1 轮) → `idle-loop` → reduced-motion 静态首帧 → 零 `kuku` 硬编码），全部断言通过。
  - `globalSearch.ts` 断言验证搜「状态背景」「背景」「备份」均准确命中目标路径。
- **冻结与无回退核对**：
  - `git diff d3d3c13 --stat -- apps/brain packages/shared ops-hand apps/ui/src/lib/turnStateMachine.ts apps/ui/src/index.css apps/ui/public/backgrounds/kuku` — **0 行改动**。
  - 宠物侧背景画廊（`PetBackgroundLayer` 11 处引用完整保留）、第七批顶栏 7 态头像（`PetAvatar` 42 处引用完整保留）、全局搜索（`GlobalSearchOverlay`）、移动端左侧抽屉（`MobileSidebarDrawer`）、瞬时锚定（`behavior.*smooth|scrollIntoView` **0 匹配**）均无回退。


---

# WORKORDER-NOTES — 2026-12-09（解耦第 1 批：断环、契约分层、边界守卫骨架）

Baseline: `6e47b04`  
Scope: **纯结构改造，零业务变动、零运行期行为变更**；`apps/brain/**`、`ops-hand/**` 与 `packages/shared/src/index.test.ts` 均 **零文件改动**。

---

## 1. 第 1 项：消除前端依赖环与方向倒置（commit `8ba6f9d`）

- **断环（`../App`）**：新建 `apps/ui/src/lib/theme.ts` 承载 `export type AppTheme = 'pet' | 'ops'`；`apps/ui/src/App.tsx` 与 `apps/ui/src/components/MobileSidebarDrawer.tsx` 均改为从 `lib/theme` 引用（`App.tsx` 保留 `export type { AppTheme, TabKey }` 向下兼容）。
- **消除 `lib → components` 方向倒置**：将 `SettingsSection` 类型从 `apps/ui/src/components/SettingsView.tsx` 迁入 `apps/ui/src/lib/routes.ts`；`SettingsView.tsx` 改为从 `../lib/routes` 引用并透传 `export type { SettingsSection }`；`App.tsx` 同步改由 `./lib/routes` 引入 `SettingsSection`。
- **验收自证**：全仓 Grep `from '../App'` 为 **0 匹配**，`apps/ui/src/lib/**` 引用 `components/` 为 **0 匹配**；Vite 产包 JS 哈希与大小（`731.65 kB` / gzip `212.00 kB`）逐字节无变化。

---

## 2. 第 2 项：共享契约包内部分层（commit `5dfb71a`，对外导出零变化）

在 `packages/shared/src/` 下新建 `core/`、`ops/`、`pet/` 三个子目录，原 `enums.ts`、`uds.ts`、`api.ts` 改为纯重导出桶文件，`ws.ts` 作为顶层组合入口聚合 `WsServerEventSchema` / `WsClientMessageSchema`（避免 `core/` 反向依赖 `ops/` 或 `pet/`），`index.ts` 与 `index.test.ts` 一字未改；`apps/brain` 与 `apps/ui` 零适配。

### 完整声明归位清单（83 项运行时导出 + 全部对应 TypeScript 类型）

| 分层文件 | 归位声明（Schema / 常量 / 函数 / 类型） |
| --- | --- |
| `packages/shared/src/core/enums.ts` | `SessionKindSchema`/`SessionKind`、`MessageRoleSchema`/`MessageRole`、`TaskModeSchema`/`TaskMode`、`TaskStatusSchema`/`TaskStatus`、`ApprovalCategorySchema`/`ApprovalCategory`、`RiskLevelSchema`/`RiskLevel`、`ApprovalStatusSchema`/`ApprovalStatus`、`ApprovalDecisionSchema`/`ApprovalDecision`、`LlmProtocolSchema`/`LlmProtocol`、`LlmRoleSchema`/`LlmRole`、`UploadKindSchema`/`UploadKind`、`UploadPurposeSchema`/`UploadPurpose`、`VisionModeSchema`/`VisionMode`、`ErrorCodeSchema`/`ErrorCode` |
| `packages/shared/src/core/api.ts` | 通用上传配额常量：`UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE`、`UPLOAD_MAX_IMAGE_BYTES`、`UPLOAD_MAX_VIDEO_BYTES`、`UPLOAD_MAX_FILE_BYTES`、`UPLOAD_MAX_TOTAL_BYTES`、`UPLOAD_DISK_MAX_USED_PCT`；通用请求与 DTO：`LoginBodySchema`/`LoginBody`、`CreateSessionBodySchema`/`CreateSessionBody`、`AttachmentSchema`/`Attachment`、`UploadDtoSchema`/`UploadDto`、`SendMessageBodySchema`/`SendMessageBody`、`DecideApprovalBodySchema`/`DecideApprovalBody`、`PutVaultFileBodySchema`/`PutVaultFileBody`、`PatchSkillBodySchema`/`PatchSkillBody`、`UpsertProviderBodySchema`/`UpsertProviderBody`、`TestProviderBodySchema`/`TestProviderBody`、`UpsertRoleRouteBodySchema`/`UpsertRoleRouteBody`、`SessionDtoSchema`/`SessionDto`、`MessageDtoSchema`/`MessageDto`、`TaskDtoSchema`/`TaskDto`、`ApprovalDtoSchema`/`ApprovalDto`、`VaultFileEntrySchema`/`VaultFileEntry`、`SkillMetaSchema`/`SkillMeta`、`LlmProviderPublicDtoSchema`/`LlmProviderPublicDto`、`LlmRoleRouteDtoSchema`/`LlmRoleRouteDto`；通用响应信封：`ApiSuccess<T>`、`ApiFailure`、`ApiResponse<T>` |
| `packages/shared/src/core/ws.ts` | `WsChatDeltaEventSchema`、`WsChatToolCallEventSchema`、`WsTaskStatusEventSchema`、`WsApprovalCreatedEventSchema`、`WsPongEventSchema` |
| `packages/shared/src/core/index.ts` | 桶汇总导出 `./enums.js`、`./api.js`、`./ws.js`（**零 import `../ops/**` 或 `../pet/**`**） |
| `packages/shared/src/ops/uds.ts` | 原 `uds.ts` 整体迁入：`UdsActionSchema`/`UdsAction`、`SysMetricsParamsSchema`/`SysMetricsParams`、`SysMetricsDataSchema`/`SysMetricsData`、`ShellExecParamsSchema`/`ShellExecParams`、`ShellExecDataSchema`/`ShellExecData`、`BackupEtckeeperParamsSchema`/`BackupEtckeeperParams`、`EtckeeperCommitSchema`/`EtckeeperCommit`、`BackupEtckeeperDataSchema`/`BackupEtckeeperData`、`UdsRequestSchema`/`UdsRequest`、`UdsErrorSchema`/`UdsError`、`UdsResponseSchema`/`UdsResponse`、`HmacTokenPayloadSchema`/`HmacTokenPayload`、`canonicalJson` |
| `packages/shared/src/ops/api.ts` | `EtckeeperRollbackBodySchema`/`EtckeeperRollbackBody`、`OpsAuditLogDtoSchema`/`OpsAuditLogDto`、`BackupManifestFileSchema`/`BackupManifestFile`、`BackupSecretAuditSchema`/`BackupSecretAudit`、`BackupManifestSchema`/`BackupManifest`、`BackupStatusDtoSchema`/`BackupStatusDto` |
| `packages/shared/src/ops/ws.ts` | `WsOpsShellOutputEventSchema`、`WsOpsMetricsEventSchema` |
| `packages/shared/src/ops/index.ts` | 桶汇总导出 `./uds.js`、`./api.js`、`./ws.js` |
| `packages/shared/src/pet/enums.ts` | `SocialPlatformSchema`/`SocialPlatform`、`SocialPostTypeSchema`/`SocialPostType`、`SocialPostStatusSchema`/`SocialPostStatus`、`PetDraftReviewStatusSchema`/`PetDraftReviewStatus` |
| `packages/shared/src/pet/api.ts` | 宠物背景常量与外观：`UPLOAD_MAX_BACKGROUND_BYTES`、`UPLOAD_MAX_CUSTOM_BACKGROUNDS`、`UiAppearanceSettingsDtoSchema`/`UiAppearanceSettingsDto`、`UpdateUiAppearanceBodySchema`/`UpdateUiAppearanceBody`；宠物社媒与脱敏过审通道：`TriggerDailyBodySchema`/`TriggerDailyBody`、`OpsDailyNoteBodySchema`/`OpsDailyNoteBody`、`ReviewPetDraftBodySchema`/`ReviewPetDraftBody`、`PetSnippetDtoSchema`/`PetSnippetDto`、`SocialPostDtoSchema`/`SocialPostDto`、`PetDraftReviewDtoSchema`/`PetDraftReviewDto`、`OpsDailyNoteResultDtoSchema`/`OpsDailyNoteResultDto` |
| `packages/shared/src/pet/ws.ts` | `WsPetDraftSubmittedEventSchema` |
| `packages/shared/src/pet/index.ts` | 桶汇总导出 `./enums.js`、`./api.js`、`./ws.js` |
| `packages/shared/src/{enums,uds,api,ws,index}.ts` | 顶层重导出桶；`ws.ts` 顶层组合 `WsServerEventSchema`/`WsServerEvent` 与 `WsClientMessageSchema`/`WsClientMessage`，使 `core/` 与 `ops/`/`pet/` 零反向/横向依赖 |

- **等价性自证**：比对重构前后 `packages/shared/dist/index.js` 运行时导出键集合，**83/83 逐名完全一致**；`packages/shared/src/index.test.ts` 一字未改 3/3 通过。

---

## 3. 第 3 项：边界守卫骨架与 CI 接入（commit `dd069fc`）

- **守卫脚本**：新增零依赖脚本 `scripts/check-boundaries.mjs`，扫描 `packages/shared/src`、`apps/ui/src`、`apps/brain/src`（去除注释保留原始行号，解析静态 `import`/`export ... from` 与动态 `import()` 并解析相对路径）：
  - **R1（零例外）**：`packages/shared/src/core/**` 禁止引用 `../ops/**` 或 `../pet/**`。
  - **R2（零例外）**：`apps/ui/src/**`（除根挂载入口 `main.tsx`）禁止引用 `App` 或 `components/App`。
  - **R3（零例外）**：`apps/ui/src/lib/**` 禁止引用 `apps/ui/src/components/**`。
  - **R4（白名单登记制）**：`apps/brain/src/**` 跨层直连规则（`runtime→persona|gateway`、`persona→memory|approval|adapters|gateway|runtime|media`、`approval→adapters|gateway|memory|persona|runtime|media`、`adapters→gateway|memory|runtime|persona|approval|media`、`memory→adapters|gateway|runtime|persona|approval|media`）；现存违规登记在 `scripts/boundaries.allowlist.json`，新增任何未登记跨层 import 立即判红。
- **CI 接入**：根 `package.json` 增加 `"check:boundaries": "node scripts/check-boundaries.mjs"`；`.github/workflows/ci-release.yml` 的 `test-ts` job 在 `pnpm build` 前增加 `- run: pnpm check:boundaries`。
- **例外登记总条数**：共 **23 条**（均为 R4，全部命中 `23/23`，零过期条目）：
  - **审计报告第 2 节清单（8 条，`AUDIT-2.1`–`AUDIT-2.8`）**：
    1. `runtime/engine.ts` → `persona/pet.ts`（`engine→pet`）
    2. `runtime/heartbeat.ts` → `persona/pet.ts`（`heartbeat→pet`）
    3. `persona/pet.ts` → `memory/db.ts`（`pet→db`）
    4. `persona/pet.ts` → `memory/vault.ts`（`pet→vault`）
    5. `persona/pet.ts` → `approval/service.ts`（`pet→approval`）
    6. `persona/pet.ts` → `adapters/social.ts`（`pet→social`）
    7. `approval/service.ts` → `adapters/hand-client.ts`（`approval→hand`）
    8. `approval/service.ts` → `adapters/social.ts`（`approval→social`）
  - **报告外新发现（15 条，`EXTRA-1`–`EXTRA-15`）**：
    1. `EXTRA-1`：`persona/pet.ts` → `adapters/llm.ts`（宠物人格直连 LLM 适配器）
    2. `EXTRA-2`：`persona/pet.ts` → `gateway/ws-hub.ts`（宠物人格直连传输层 WS 广播）
    3. `EXTRA-3`：`persona/pet.ts` → `memory/sanitizer.ts`（宠物人格直连 memory 层脱敏探针）
    4. `EXTRA-4`：`approval/service.ts` → `adapters/notify.ts`（审批服务直连通知适配器）
    5. `EXTRA-5`：`approval/service.ts` → `gateway/ws-hub.ts`（审批服务直连传输层 WS 广播）
    6. `EXTRA-6`：`approval/service.ts` → `memory/db.ts`（审批服务直连具体 SQLite 实现）
    7. `EXTRA-7`：`runtime/engine.ts` → `gateway/ws-hub.ts`（运行引擎直连传输层 WS 广播）
    8. `EXTRA-8`：`runtime/heartbeat.ts` → `gateway/ws-hub.ts`（心跳任务直连传输层 WS 广播）
    9. `EXTRA-9`：`adapters/hand-client.ts` → `gateway/ws-hub.ts`（Hand 适配器反向直连传输层 WS）
    10. `EXTRA-10`：`adapters/hand-client.ts` → `memory/db.ts`（Hand 适配器直连 DB 写审计日志）
    11. `EXTRA-11`：`adapters/llm.ts` → `memory/db.ts`（LLM 适配器直连 DB 读写模型路由表）
    12. `EXTRA-12`：`memory/backup.ts` → `adapters/notify.ts`（备份存储层直调外部告警适配器）
    13. `EXTRA-13`：`memory/compaction.ts` → `adapters/llm.ts`（记忆压缩层直调 LLM 适配器）
    14. `EXTRA-14`：`memory/dreaming.ts` → `adapters/llm.ts`（夜间 Dreaming 直调 LLM 适配器）
    15. `EXTRA-15`：`memory/sanitizer.ts` → `adapters/llm.ts`（脱敏关口直调 LLM 适配器）
- **守卫自证过程**：
  1. 临时在 `packages/shared/src/core/enums.ts` 第 2 行注入 `import type { SocialPlatform } from '../pet/enums.js';`；
  2. 运行 `pnpm check:boundaries` → 立即以退出码 `1` 失败，输出：
     `[R1] packages/shared/src/core/enums.ts:2 -> '../pet/enums.js' (resolved: packages/shared/src/pet/enums.ts)`；
  3. 撤回临时 import 后重跑 `pnpm check:boundaries` → 退出码 `0`，输出：
     `[check:boundaries] PASS — scanned 83 files (403 imports), 0 violations (R1/R2/R3: 0; R4 allowlisted legacy exceptions matched: 23/23).`。

---

## 4. 五项全绿与冻结核查

- `pnpm check:boundaries`：**PASS**（83 files, 403 imports, 0 violations, 23/23 R4 allowlisted matched）
- `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`）
- `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 41 files, 0 warnings, 0 errors）
- `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，沿用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **冻结核查**：`git diff 6e47b04 --stat -- apps/brain ops-hand packages/shared/src/index.test.ts` — **0 行改动**。

---

# WORKORDER-NOTES — 2026-12-09（解耦第 2 批：ws-hub 主题泛化 + uploads 策略注入）

Baseline: `3aa9f27`  
Scope: **纯结构改造，零功能变更、零运行期行为变更**；仅改动 `apps/brain/src/**` 内目标模块及直接调用点；`apps/ui/**`、`ops-hand/**`、`packages/shared/**` 与 `apps/brain/src/brain.test.ts` 均 **零文件改动**。

---

## 1. 第 1 项：`ws-hub` 主题泛化（commit `6508370`）

将 `apps/brain/src/gateway/ws-hub.ts` 从硬编码 `subscribedOps` / `setOpsSubscription` / `hasOpsSubscribers` / `onlyOpsSubscribers` 改造为领域中立的通用主题订阅/广播中枢：
- `addClient<T extends WsClientHandle>(client: T)` / `removeClient(id)`（断连自动清理该客户端的全部主题索引）
- `subscribe(clientOrId, topic)` / `unsubscribe(clientOrId, topic)` / `hasSubscribers(topic)`
- `broadcast(event)`（全量广播）与 `broadcast(topic, event)`（按主题定向广播；异常连接发送失败时调用 `removeClient` 同步清理主题索引）
- 运维主题名 `export const OPS_WS_TOPIC = 'ops'` 声明在 `apps/brain/src/runtime/heartbeat.ts`，由 `apps/brain/src/index.ts`（WS 协议适配层）与 `heartbeat.ts` 共同引用；线上 WS 协议消息 `{ type: 'subscribe_ops', enabled }` 原样保持不变。

### 发送点与订阅点改造前后逐点对照勾销清单

| 类别 | 文件与位置 | 改造前 | 改造后 | 行为等价核验 |
| --- | --- | --- | --- | --- |
| 连接/订阅点 | `apps/brain/src/index.ts:149-174` (`attachWebSocketServer`) | `addClient({ id, subscribedOps: false, send, close })`；收到 `subscribe_ops` 调 `wsHub.setOpsSubscription(clientId, enabled)` | `addClient({ id, send, close })`；收到 `subscribe_ops` 调 `enabled ? wsHub.subscribe(clientId, OPS_WS_TOPIC) : wsHub.unsubscribe(clientId, OPS_WS_TOPIC)`；`close` 调 `removeClient` 自动退订全部主题 | [x] 同一连接启停 `subscribe_ops` 后主题状态逐条一致 |
| 订阅探针（测试） | `apps/brain/src/brain.test.ts:1782-1789, 1843` | `addClient({ id: 'ws_turn_probe', subscribedOps: false, send, close })` | **一字未改**，通过 `addClient<T extends WsClientHandle>` 结构兼容 | [x] UI7-2 生命周期测试零改动全过 |
| 按订阅过滤发送点 | `apps/brain/src/runtime/heartbeat.ts:45, 48-70` (`ops.metrics`) | `if (!this.wsHub.hasOpsSubscribers()) return;` + `wsHub.broadcast(event, { onlyOpsSubscribers: true })` | `if (!this.wsHub.hasSubscribers(OPS_WS_TOPIC)) return;` + `wsHub.broadcast(OPS_WS_TOPIC, event)` | [x] 仅订阅 `ops` 主题的连接收到 `ops.metrics` |
| 全量发送点 | `apps/brain/src/adapters/hand-client.ts:129, 155, 161` (`ops.shell_output` × 3) | `wsHub.broadcast(event)`（全量广播） | `wsHub.broadcast(event)`（原样全量广播） | [x] 未收窄，`ChatView.tsx:695` 与 `turnStateMachine.ts:286` 无回退 |
| 全量发送点 | `apps/brain/src/approval/service.ts:67` (`approval.created` × 1) | `wsHub.broadcast(event)` | `wsHub.broadcast(event)` | [x] 全量广播行为不变 |
| 全量发送点 | `apps/brain/src/persona/pet.ts:80` (`pet.draft_submitted` × 1) | `wsHub?.broadcast(event)` | `wsHub?.broadcast(event)` | [x] 全量广播行为不变 |
| 全量发送点 | `apps/brain/src/runtime/engine.ts`（22 处：`chat.delta` × 14、`chat.tool_call` × 7、`task.status` × 1 [`broadcastTaskStatus` 被 15 处调用]） | `wsHub.broadcast(event)` | `wsHub.broadcast(event)` | [x] 聊天/工具/任务状态全量广播行为不变 |
| 单播响应 | `apps/brain/src/index.ts:162-163` (`ping` → `pong`) | `ws.send(JSON.stringify({ type: 'pong', ... }))` | 原样保留 | [x] 心跳单播不变 |

- **验收证据**：
  - `Select-String -Path "apps\brain\src\gateway\ws-hub.ts" -Pattern "ops|pet"` → **0 匹配**。
  - 独立节点等价实测（`WS_HUB_EQUIVALENCE_OK`）验证：`hasSubscribers('ops')` 初始为 `false`、未订阅不收主题消息、全量广播覆盖全部连接、`subscribe` 后仅订阅者收主题消息、`unsubscribe`/`removeClient`/发送异常均彻底清理主题索引。
  - `pnpm --filter @my-agent/brain test` **17/17** 零改动全过。

---

## 2. 第 2 项：`uploads` 策略注入（commit `8f595a5`）

将 `apps/brain/src/media/uploads.ts` 中硬编码的 `pet_background` 分支、常量与落盘子路径抽离为按用途（`UploadPurpose`）登记的 `UploadPurposePolicy` 策略表：
- **通用底座**：`apps/brain/src/media/uploads.ts` 保留流式落盘、危险后缀黑名单、magic-byte 嗅探、Range/206、总量配额与 85% 磁盘守卫，提供 `registerPolicy(purpose, policy)` / `getPolicy(purpose)` 与可选构造参数 `initialPolicies`；未登记用途自动走默认策略（与改造前非 `pet_background` 路径完全一致）。
- **宠物侧策略定义路径**：`apps/brain/src/persona/background-upload-policy.ts`（导出 `PET_BACKGROUND_UPLOAD_PURPOSE = 'pet_background'` 与 `PET_BACKGROUND_UPLOAD_POLICY`，仅从 `@my-agent/shared` 引入既有常量 `UPLOAD_MAX_BACKGROUND_BYTES`、`UPLOAD_MAX_CUSTOM_BACKGROUNDS`，**零导入 `media/`**，严格满足 R4 `persona -> media` 零例外约束）。
- **组合登记点**：`apps/brain/src/gateway/app.ts` 中 `createBrainApp(deps)` 入口首行执行 `deps.uploads.registerPolicy(PET_BACKGROUND_UPLOAD_PURPOSE, PET_BACKGROUND_UPLOAD_POLICY)`。

### 上传路径改造前后对照表

| 维度 | `chat`（附件 / 未登记默认策略）改造前 → 改造后 | `pet_background`（已登记宠物背景策略）改造前 → 改造后 |
| --- | --- | --- |
| 允许种类与后缀 | `image`（jpg/jpeg/png/webp/gif/apng）、`video`（mp4/webm/mov）、`file`（文档/日志/压缩包） → **一致** | 仅 `image`（`.jpg`/`.jpeg`/`.png`/`.webp`/`.gif`/`.apng`） → **一致** |
| 危险后缀拦截（`.svg`/`.exe`/`.html` 等） | `415 FORBIDDEN_FILE_TYPE`（优先于用途类型校验） → **一致** | `415 FORBIDDEN_FILE_TYPE`（优先于用途类型校验） → **一致** |
| 不允许类型报错 | `415 UNSUPPORTED_FILE_TYPE` → **一致** | `415 UNSUPPORTED_BACKGROUND_TYPE`（含非图与未知后缀） → **一致** |
| 单文件体积上限 | 图 `10MB`（`UPLOAD_MAX_IMAGE_BYTES`）/ 视 `50MB`（`UPLOAD_MAX_VIDEO_BYTES`）/ 文件 `20MB`（`UPLOAD_MAX_FILE_BYTES`），超限 `413 PAYLOAD_TOO_LARGE` → **一致** | `8MB`（`UPLOAD_MAX_BACKGROUND_BYTES`），超限 `413 PAYLOAD_TOO_LARGE` → **一致** |
| 数量上限 | 无单独条数限制（受总量配额与磁盘 85% 守卫约束） → **一致** | 最多 `8` 张（`UPLOAD_MAX_CUSTOM_BACKGROUNDS`），超限 `400 MAX_BACKGROUNDS_REACHED` → **一致** |
| 相对落盘路径 | `chat/{YYYY-MM-DD}/{sessionSegment}/{uploadId}{ext}` → **一致** | `backgrounds/{uploadId}{ext}` → **一致** |
| 响应 DTO 形状 / Range 206 | `UploadDto`（`201` 创建、`200`/`206` 分片流读） → **一致** | `UploadDto`（含 `is_animated` 标记） → **一致** |

- **验收证据**：
  - `Select-String -Path "apps\brain\src\media\uploads.ts" -Pattern "pet_background|\bpet\b|background|8\s*MB|自定义背景"` → **0 匹配**。
  - 边界等价探针（`UPLOAD_POLICY_EQUIVALENCE_OK`）逐项验证：`pet_background` 传 `.mp4` / `.xyz` 返回 `415 UNSUPPORTED_BACKGROUND_TYPE`、传 `.svg` 返回 `415 FORBIDDEN_FILE_TYPE`、传 `8MB+1` 返回 `413 PAYLOAD_TOO_LARGE`；`chat` 传 `.xyz` 返回 `415 UNSUPPORTED_FILE_TYPE`、传 `10MB+1` 返回 `413 PAYLOAD_TOO_LARGE`、传 `9MB` 图片通过体积预检进入魔数校验（`415 INVALID_MAGIC_BYTES`）。
  - `brain.test.ts` 中 `UI5-3`（含 Range/206 断言）与 `UI5-5`（含 GIF 动图标记、8 张上限、第 9 张 400、删除自动回退 `default`）**一字未改全部通过**。

---

## 3. 边界守卫例外变化与报告外发现

- **守卫例外条数变化**：**23 条 → 23 条**（`R1/R2/R3: 0`；`R4` 命中 `23/23`，**0 新增、0 过期**）。
  - 说明：本批仅消除 `ws-hub` 与 `uploads` 内部硬编码领域概念，尚未抽离跨层 EventBus / BroadcastPort 抽象，因此既有的 5 条 `-> gateway/ws-hub.ts` R4 存量例外（`EXTRA-2/5/7/8/9`）仍处于活跃状态，待后续通信端口解耦批消除；新建的宠物侧策略模块 `apps/brain/src/persona/background-upload-policy.ts` 采用纯数据结构（仅依赖 `@my-agent/shared`），不引入 `persona -> media` 依赖。
- **报告外发现**：
  1. **WS 订阅点实际归属**：WebSocket 建连与 `subscribe_ops` 订阅入口位于 `apps/brain/src/index.ts`（`attachWebSocketServer`），而非 `apps/brain/src/gateway/app.ts`（`app.ts` 仅在 `BrainAppDeps` 类型中保留 `wsHub` 字段，无直接方法调用）。
  2. **`ops.shell_output` 广播范围**：`apps/brain/src/adapters/hand-client.ts` 的 3 处 `ops.shell_output` 现状为全量广播而非仅 `ops` 订阅者；UI 侧 `ChatView.tsx:695` 与 `turnStateMachine.ts:286` 在非 Ops 页面（未发 `subscribe_ops`）也依赖该事件，故本批保持全量广播不变以确保消息逐条等价。
  3. **既有测试对象字面量兼容**：`apps/brain/src/brain.test.ts:1784` 的 `UI7-2` 测试探针直接向 `wsHub.addClient(...)` 传入含 `subscribedOps: false` 的字面量；通过将 `addClient` 声明为泛型 `addClient<T extends WsClientHandle>(client: T)`，在 `ws-hub.ts` 零 `ops` 残留的同时保证测试零改动与类型兼容。
  4. **路由层与存储层残留 `pet_background` 语义（记录备查，本批未扩围）**：`apps/brain/src/gateway/app.ts`（`GET /api/uploads` purpose 筛选、`DELETE /api/uploads/:id` 联动重置 `pet_background_id`、`/api/settings/appearance` 校验 `purpose === 'pet_background'`）与 `apps/brain/src/memory/db.ts:196`（`uploads` 表 `CHECK (purpose IN ('chat', 'pet_background'))`）仍含用途字面量，遵循本批范围边界原样不动，留待后续网关/存储解耦批次处理。

---

## 4. 五项全绿与冻结核查

- `pnpm check:boundaries`：**PASS**（84 files, 405 imports, 0 violations, R4 allowlisted 23/23 matched, 0 stale）
- `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`，UI 产包哈希 `index-D1mykKb7.js` 逐字节无变化）
- `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 41 files, 0 warnings, 0 errors）
- `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，沿用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **冻结核查**：`git diff 3aa9f27 --stat -- apps/ui ops-hand packages/shared apps/brain/src/brain.test.ts` — **0 行改动**。

---

# WORKORDER-NOTES — 2026-12-09（解耦第 3 批：PetCapabilityPort 端口结构隔离 + 消毒门统一入口 + R5 守卫收紧）

Baseline: `30f6bae`  
Scope: **纯结构隔离改造，零功能变化、零消毒规则变更、零草稿/审批流/数据库变更**；`apps/ui/**`、`ops-hand/**`、`apps/brain/src/memory/sanitizer.ts`、`apps/brain/src/brain.test.ts` 与 `packages/shared/src/index.test.ts` 均 **零改动**。

---

## 0. 第 0 步：现状调用盘点与 `PetCapabilityPort` 能力清单冻结

通读 `apps/brain/src/persona/pet.ts`（L1–L304）后的全量外部依赖与实际调用清单：

### 0.1 `persona/pet.ts` 现状实际调用逐条清单

| 外部依赖 | 导入来源 / 对应例外 | 实际调用点（行号） | 真实用途说明 | 处置方式 |
| --- | --- | --- | --- | --- |
| `db` (`AgentDatabase`) | `../memory/db.js` (`AUDIT-2.3`) | L47 (`listPetSnippets(undefined, 8)`)、L106 (`listPetSnippets(false, 5)`)、L192 (`listPetSnippets(undefined, 5)`) | 读取宠物脱敏片段池（全部或仅未用） | 收入端口 `listSanitizedSnippets`（实现类内部二次过消毒门） |
| `db` (`AgentDatabase`) | `../memory/db.js` (`AUDIT-2.3`) | L136 (`markPetSnippetUsed(chosenSnippet.id)`) | 标记已消费的日常片段 | 收入端口 `markSnippetUsed` |
| `db` (`AgentDatabase`) | `../memory/db.js` (`AUDIT-2.3`) | L141 (`daily`)、L225 (`promo`)、L280 (`reply`)：`createSocialPost({ ..., status: 'DRAFT' })` | 持久化 `DRAFT` 态社媒草稿（永不直接发 `PUBLISHED`） | 收入端口 `createDraftPost`（实现类写死 `status: 'DRAFT'`） |
| `db` (`AgentDatabase`) | `../memory/db.js` (`AUDIT-2.3`) | L73 (`createPetDraftReview(...)`) | 写入运维草稿审核队列 | 收入端口 `submitDraftToOpsReview` |
| `vault` (`VaultManager`) | `../memory/vault.js` (`AUDIT-2.4`) | L46 (`assembleMemoryPrompt({ petMode: true })`) | 读取公开人格与公开记忆拼装 Prompt | 收入端口 `readPublicMemoryPrompt`（写死 `petMode: true`） |
| `vault` (`VaultManager`) | `../memory/vault.js` (`AUDIT-2.4`) | L186 (`readMemory('profile/freelance-card.md', { petMode: true })`) | 读取公开接单名片 | 收入端口 `readFreelanceCard`（写死路径与 `petMode: true`） |
| `vault` (`VaultManager`) | `../memory/vault.js` (`AUDIT-2.4`) | L71 (`readPublicBoundaryDoc().content`) | 仅供 `submitDraftToOpsReview` 传给客观边界探针 | 收拢进端口 `submitDraftToOpsReview` 内部 |
| `approvals` (`ApprovalService`) | `../approval/service.js` (`AUDIT-2.5`) | L148 (`social_reply`, L2)、L232 (`social_promo`, L2)、L287 (`social_reply`, L2) | 为草稿发起主人 L2 审批 | 收入端口 `requestDraftApproval`（类型锁死 `social_promo \| social_reply`，实现类写死 `riskLevel: 'L2'`） |
| `_social` (`SocialAdapter`) | `../adapters/social.js` (`AUDIT-2.6`) | **0 次实际调用**（仅 L167 `void this._social;` 死代码） | 无任何真实调用（按原则不预留未使用能力） | **直接删除**，不进 `PetCapabilityPort` |
| `wsHub` (`WsHub`) | `../gateway/ws-hub.js` (`EXTRA-2`) | L80 (`broadcast({ type: 'pet.draft_submitted', ... })`) | 仅在 `submitDraftToOpsReview` 中通知草稿入队 | 收拢进端口 `submitDraftToOpsReview` 内部，同步消除 `EXTRA-2` |
| `sanitizer` | `../memory/sanitizer.js` (`EXTRA-3`) | L72 (`probeDraftAgainstPublicBoundary`)；L113/122/194/201/212/242/261/268/270 (`sanitizeForPet` × 9) | 探针归 `submitDraftToOpsReview`；其余用于清洗提示词/指令/外网评论/LLM 输出 | 探针收拢进 `submitDraftToOpsReview`；文本清洗收入端口 `sanitizeText`（实现类经统一边界模块调用），同步消除 `EXTRA-3` |
| `skills` (`SkillRegistry`) | `./skills.js`（同层无越界） | L55 (`getEnabledSkills('pet_social')`) | 宠物侧同层技能读取 | 保留为 `PetPersonaService` 同层直接依赖 |
| `llm` (`LlmRouter`) | `../adapters/llm.js` (`EXTRA-1`) | L116/118、L197/199、L264/266 (`hasConfiguredRole` / `generateTextForRole('pet_social', ...)`) | 宠物文案模型生成（工单明示确认后保留该项直接依赖） | 保留为 `PetPersonaService` 唯一跨层直接依赖（`EXTRA-1`） |

### 0.2 冻结版 `PetCapabilityPort` 方法集（8 项，零预留未使用方法）

接口定义位置：`packages/shared/src/pet/port.ts`（纯 TypeScript 类型、零运行时代码），经 `packages/shared/src/pet/index.ts` 与 `packages/shared/src/index.ts` 以 `export type *` 导出。

1. `readPublicMemoryPrompt(): string` — 读宠物公开人格与公开记忆 Prompt（`petMode: true`）。
2. `readFreelanceCard(): string | null` — 读公开接单名片 `profile/freelance-card.md`（`petMode: true`，不存在返回 `null`）。
3. `listSanitizedSnippets(options?: ListPetSnippetsOptions): PetSnippetDto[]` — 读脱敏片段池（`unusedOnly` / `limit`），实现类内部对每条 `content` 再过统一消毒门。
4. `markSnippetUsed(snippetId: string): void` — 标记单条脱敏片段已用。
5. `sanitizeText(raw: string): string` — 宠物侧文本清洗（用于提示、用户指令、外网评论及 LLM 生成正文，经统一边界模块执行）。
6. `createDraftPost(input: CreatePetDraftPostInput): SocialPostDto` — 创建 `DRAFT` 态社媒草稿（类型上不可直接发布）。
7. `requestDraftApproval(input: RequestPetDraftApprovalInput): Promise<ApprovalDto>` — 发起 L2 社媒审批（`category` 收窄为 `'social_promo' | 'social_reply'`，实现类固定 `riskLevel: 'L2'`，类型上不可触达 `ops_shell`/`L3`）。
8. `submitDraftToOpsReview(input: SubmitPetDraftReviewInput): PetDraftReviewDto` — 内部读 `public-memory.md`、执行客观边界探针、写入 `pet_draft_reviews` 并广播 `pet.draft_submitted`。

### 0.3 架构落位说明（严守 R4 零新增例外）
- `scripts/check-boundaries.mjs` R4 禁止 `persona/**` 引用 `memory/approval/adapters/gateway/media`，且禁止 `runtime/**`、`memory/**` 引用 `persona/**`。
- 因此将**底座适配实现类**与**唯一消毒边界模块**统一落位在脑侧独立边界层 `apps/brain/src/boundary/`：
  - `apps/brain/src/boundary/pet-capability-adapter.ts`（`PetCapabilityPort` 实现类，由 `apps/brain/src/index.ts` 装配并注入 `PetPersonaService`）；
  - `apps/brain/src/boundary/pet-boundary.ts`（全仓唯一合法 `import memory/sanitizer` 的跨界入口，受新规则 **R5** 零例外保护）。

---

## 1. 第 1 项：端口接口与底座实现类落地（commit `ea8b981`）

- 新增纯 TypeScript 接口文件 `packages/shared/src/pet/port.ts`（零运行时代码，编译产物 `dist/pet/port.js` 仅 `export {};`），通过 `packages/shared/src/pet/index.ts` 与 `packages/shared/src/index.ts` 以 `export type *` 对外暴露；既有 83 项运行时导出零改名、零删除。
- 新增脑侧实现类 `apps/brain/src/boundary/pet-capability-adapter.ts`（`PetCapabilityAdapter implements PetCapabilityPort`），由底座持有 `db`、`vault`、`approvals`、`wsHub`，逐一实现冻结清单全部 8 项能力：
  - `listSanitizedSnippets` 在实现类内部强制经消毒门清洗每条 `content`（实测直接插入含 `10.0.0.42` 与 `sk-proj-...` 的原始片段后，经端口读出为 `Host [REDACTED_IP] key [REDACTED_KEY]`）；
  - `createDraftPost` 锁死 `status: 'DRAFT'`，`requestDraftApproval` 锁死 `category: 'social_promo' | 'social_reply'` 与 `riskLevel: 'L2'`，`readPublicMemoryPrompt`/`readFreelanceCard` 锁死 `petMode: true`。
- 提交时宠物仍走旧路径，五项全套校验全绿（shared 3/3、brain 17/17）。

---

## 2. 第 2 项：宠物切换至 `PetCapabilityPort`（commit `e7fd449`）

- `apps/brain/src/persona/pet.ts` 构造函数改为 `(port: PetCapabilityPort, skills: SkillRegistry, llm: LlmRouter)`，彻底删除对 `AgentDatabase`、`VaultManager`、`ApprovalService`、`SocialAdapter`、`WsHub` 与 `memory/sanitizer` 的 import 与字段持有（含删除死代码 `void this._social;`）。
- 唯一保留的跨层直接依赖为 `LlmRouter`（`EXTRA-1`，第 0 步确认保留用于 `pet_social` 文案生成）；`SkillRegistry` 为 `persona/` 同层依赖。
- 装配点 `apps/brain/src/index.ts`（`bootstrapBrain`）先实例化 `new PetCapabilityAdapter(db, vault, approvals, wsHub)`，再注入 `new PetPersonaService(petCapabilityPort, skills, llm)`；`engine.ts`、`heartbeat.ts`、`gateway/app.ts` 对 `pet` 的调用方式零变化。
- 验收：`Select-String -Path "apps\brain\src\persona\pet.ts" -Pattern "from ['\"].*(db|vault|approval|social|ws-hub|sanitizer)"` → **0 匹配**；五项全套校验全绿，守卫同步报告 6 条 `pet.ts` 存量例外失效。

---

## 3. 第 3 项：消毒门统一入口 + R5 守卫收紧 + 例外删减（本提交）

新建唯一边界模块 `apps/brain/src/boundary/pet-boundary.ts`，对外提供 `crossPetSanitizationGate`（Ops → Pet 消毒门）、`probePetDraftBoundary`（Pet → Ops 客观边界探针）与 `sanitizePetText`（宠物文本清洗），内部唯一调用 `apps/brain/src/memory/sanitizer.ts`（`sanitizer.ts` 本体零改动）。

### 3.1 全部消毒调用点改造前后对照

| 调用方 | 改造前（直连 `memory/sanitizer`） | 改造后（统一经 `boundary/pet-boundary`） |
| --- | --- | --- |
| `apps/brain/src/runtime/engine.ts:867`（任务完成摘要入池） | `sanitizeOpsEventForPet(...)` | `crossPetSanitizationGate(...)` |
| `apps/brain/src/runtime/engine.ts:1621`（`write_memory` 写 `daily/` 入池） | `sanitizeOpsEventForPet(...)` | `crossPetSanitizationGate(...)` |
| `apps/brain/src/runtime/ops-pet-bridge.ts:51, 109`（每日记事投递 + AI 审稿探针） | `sanitizeOpsEventForPet(...)` + `probeDraftAgainstPublicBoundary(...)` | `crossPetSanitizationGate(...)` + `probePetDraftBoundary(...)` |
| `apps/brain/src/memory/dreaming.ts:109`（夜间 L4 Dreaming 切片入池） | `sanitizeOpsEventForPet(...)` | `crossPetSanitizationGate(...)` |
| `apps/brain/src/boundary/pet-capability-adapter.ts`（原 `persona/pet.ts` 宠物侧清洗与探针） | `sanitizeForPet(...)` + `probeDraftAgainstPublicBoundary(...)` | `sanitizePetText(...)` + `probePetDraftBoundary(...)` |
| `apps/brain/src/brain.test.ts:22`（`sanitizer.ts` 单元测试本体） | `import { sanitizeForPet } from './memory/sanitizer.js'` | **一字未改**（冻结测试文件，R5 排除 `*.test.ts`） |

### 3.2 新增守卫规则 R5 与自证过程
- 在 `scripts/check-boundaries.mjs` 新增 **R5（零例外，优先于 R4 判定）**：全仓非测试源码中仅允许 `apps/brain/src/boundary/pet-boundary.ts` 导入 `apps/brain/src/memory/sanitizer.ts`。
- **R5 自证**：临时在 `apps/brain/src/memory/dreaming.ts:6` 注入 `import { sanitizeForPet } from './sanitizer.js';` → `pnpm check:boundaries` 立即以退出码 `1` 报错：
  `[R5] apps/brain/src/memory/dreaming.ts:6 -> './sanitizer.js' (resolved: apps/brain/src/memory/sanitizer.ts)`；
  撤回后重跑恢复 `PASS`（退出码 `0`）。
- **全仓 grep 自证**：非测试生产文件中匹配 `from ['"].*sanitizer` 仅剩 **1 处**——`apps/brain/src/boundary/pet-boundary.ts:6`。

### 3.3 白名单例外条数变化（23 → 17，零新增）
从 `scripts/boundaries.allowlist.json` 删除 **6 条**已彻底消除的 `persona/pet.ts` 越界记录（4 条审计清单 + 2 条本批顺带消除的报告外条目）：
1. `AUDIT-2.3`：`persona/pet.ts` → `memory/db.ts`（已迁入 `PetCapabilityPort`）
2. `AUDIT-2.4`：`persona/pet.ts` → `memory/vault.ts`（已迁入 `PetCapabilityPort`）
3. `AUDIT-2.5`：`persona/pet.ts` → `approval/service.ts`（已迁入 `PetCapabilityPort`）
4. `AUDIT-2.6`：`persona/pet.ts` → `adapters/social.ts`（死代码已删除）
5. `EXTRA-2`：`persona/pet.ts` → `gateway/ws-hub.ts`（`pet.draft_submitted` 广播已收拢进 `PetCapabilityAdapter.submitDraftToOpsReview`）
6. `EXTRA-3`：`persona/pet.ts` → `memory/sanitizer.ts`（探针与文本清洗已收拢进 `PetCapabilityAdapter` → `pet-boundary.ts`）

---

## 4. 五项全绿与冻结核查

- `pnpm check:boundaries`：**PASS**（87 files, 412 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `17/17` matched, 0 stale）
- `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`，UI 产包哈希 `index-D1mykKb7.js` 逐字节无变化）
- `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 41 files, 0 warnings, 0 errors）
- `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，测试文件零改动，使用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **冻结核查**：`git diff 30f6bae --stat -- apps/ui ops-hand apps/brain/src/memory/sanitizer.ts apps/brain/src/brain.test.ts packages/shared/src/index.test.ts` — **0 行改动**。

---

# WORKORDER-NOTES — 2026-12-09（解耦第 4 批：审批执行器注册制 + 守卫删减）

Baseline: `cffb230`  
Scope: **纯结构改造，零功能变化、零协议变更、零数据库变更**；`apps/ui/**`、`ops-hand/**`、`packages/shared/**`、`apps/brain/src/memory/sanitizer.ts`、`apps/brain/src/boundary/pet-boundary.ts`、`apps/brain/src/persona/pet.ts` 与所有测试文件均 **零改动**。

---

## 0. 第 0 步：`approval/service.ts` 现状分支全量盘点与执行器契约冻结

通读 `apps/brain/src/approval/service.ts`（L1–L266）后的逐条分支盘点：

### 0.1 通用底座管道（保留在 `ApprovalService`）

| 环节 | 位置 | 使用依赖 | 副作用与事件 | 保留理由（底座通用依赖） |
| --- | --- | --- | --- | --- |
| 建单 `createPending` | L43–L89 | `db`、`wsHub`、`notify` | `db.createApproval` 落库；`wsHub.broadcast('approval.created')`；`notify.send` 按 L2/L3 优先级发审批提醒 | `db` 承担审批表通用持久化；`wsHub` 承担通用建单事件广播；`notify` 承担所有 L2/L3 待审批通用推送——三者不认识任何业务领域，属审批管道底座能力 |
| 决策落库 `decide`（前置） | L91–L133 | `db` +（可选）执行器 `computeParamsSha256` | 校验 `PENDING` 状态、合并 `editedPayload`、必要时重算 `paramsSha256`、`db.updateApprovalDecision` 落库（`APPROVED`/`EDITED`/`REJECTED`） | 通用状态机与落库逻辑，参数摘要计算交由匹配执行器的可选钩子完成 |
| 驳回分支 `decision === 'reject'` | L136–L147 | `resumeHandler` | 若挂有 `task_id`，异步调用 `resumeHandler({ approved: false, reason })`；返回 `{ approval: updated }` | 通用任务恢复回调，不依赖具体领域 |
| 未匹配兜底（无执行器，如无特殊负载的 `other`） | L230–L239 | `resumeHandler` | 若挂有 `task_id`，异步调用 `resumeHandler({ approved: true, finalPayload })`；返回 `{ approval: updated }`（无 `execution` 字段） | 查无执行器时的现行兜底行为，改造后原样照抄保留 |

### 0.2 批准后领域执行分支逐条盘点（全部迁出为独立执行器）

| 分支 / 类别 | 现行触发条件（行号） | 批准后调用目标 | 实际依赖 | 副作用、返回值与任务恢复 | 搬家后归属执行器与路径 |
| --- | --- | --- | --- | --- | --- |
| 运维 Shell (`ops_shell` / `shell.exec`) | `existing.category === 'ops_shell'` 且 `action !== 'backup.etckeeper'`（L113–118, L150–185, L242–265） | 挂任务时调 `resumeHandler` 透传一次性 HMAC token；独立单时调 `hand.execShell` | `hand` (`HandClientLike`)、`hmac` (`computeParamsSha256`, `signApprovalToken`)、`config.handHmacSecret`、`makeId` | 落库前重算 `params_sha256`；签发 60s 一次性 HMAC token；挂任务返 `{ resumed_task_id }` 并恢复任务，独立单调 `hand.execShell`（内部写审计日志与 `ops.shell_output`）返 `{ hand_response }` | 运维侧：`apps/brain/src/ops/shell-approval-executor.ts`（共用 `apps/brain/src/ops/ops-params.ts`） |
| 运维 `/etc` 快照回滚 (`backup.etckeeper`) | `payload.action === 'backup.etckeeper'`（注：`gateway/app.ts:706` 建单时 `category` 填 `'ops_shell'`，L113 同时兼容任意 `category` 带 `action === 'backup.etckeeper'`）（L113–118, L150–185, L253–259） | 挂任务时调 `resumeHandler` 透传一次性 HMAC token；独立单时调 `hand.etckeeper` | `hand` (`HandClientLike`)、`hmac` (`computeParamsSha256`, `signApprovalToken`)、`config.handHmacSecret`、`makeId` | 落库前重算 `params_sha256`；签发 60s 一次性 HMAC token（`action: 'backup.etckeeper'`）；挂任务返 `{ resumed_task_id }`，独立单调 `hand.etckeeper` 返 `{ hand_response }` | 运维侧：`apps/brain/src/ops/etckeeper-approval-executor.ts`（共用 `apps/brain/src/ops/ops-params.ts`） |
| 社媒发布 (`social_promo` / `social_reply` / 含 `post_id`) | `existing.category === 'social_promo' \|\| existing.category === 'social_reply' \|\| typeof finalPayload.post_id === 'string'`（L188–228） | `social.publish` +（若有 `post_id`）`db.updateSocialPost` +（若有 `task_id`）`resumeHandler` | `social` (`SocialAdapter`)、`db.updateSocialPost`（窄仓库接口 `SocialPostStatusRepository`）、`nowMs` | 调用 `social.publish`；更新 `social_posts` 为 `PUBLISHED`/`FAILED` 及 `external_id`/`published_at`；若挂任务调用 `resumeHandler` 附加 `publish_result`；返 `{ social_publish }` | 社媒侧：`apps/brain/src/social/social-approval-executor.ts`（独立于 `persona/`，不污染宠物隔离层） |

### 0.3 冻结版执行器接口与注册表设计（brain 内部 `apps/brain/src/approval/executor.ts`，不动 `packages/shared`）
- `ApprovalExecutor`：
  - `id: string`、`categories: readonly ApprovalCategory[]`
  - `matches?(approval: ApprovalDto, finalPayload: Record<string, unknown>): boolean`（用于同类别内精细区分，如 `ops_shell` 下的 `backup.etckeeper` vs `shell.exec`，以及带 `post_id` 的兜底匹配）
  - `computeParamsSha256?(finalPayload: Record<string, unknown>, approval: ApprovalDto): string | null`（落库前按需重算参数摘要，使 `approval/service.ts` 彻底摆脱 `./hmac.js`）
  - `execute(ctx: ApprovalExecutionContext): Promise<ApprovalExecutionResult>`
- `ApprovalExecutorRegistry`：`register(executor)`、`resolve(approval, finalPayload)`、`listByCategory(category)`。
- 原则确认：本接口仅限 brain 内部审批管道与执行器装配使用，**无需改动 `packages/shared`**。

---

## 1. 第 1 项：执行器接口与注册表落地（commit `4cea4f5`）

- 新增 `apps/brain/src/approval/executor.ts`，定义领域中立的 `ApprovalExecutor` 接口（`id` / `categories` / 可选 `matches` / 可选 `computeParamsSha256` / `execute`）与 `ApprovalExecutorRegistry`（按类别登记、按类别与可选细粒度谓词解析）。
- 仅导入 `@my-agent/shared` 类型，零跨层依赖、零业务类别字面量；提交时旧分支仍在 `approval/service.ts`，五项全套校验全绿。

---

## 2. 第 2 项：执行器搬家、装配登记与管道切换（commit `15b15b3`）

- **各执行器归属路径**：
  - 运维侧参数提取：`apps/brain/src/ops/ops-params.ts`（逐字沿用 `extractOpsParams` 以保证 HMAC `params_sha256` 绝对等价）
  - 运维 Shell 执行器：`apps/brain/src/ops/shell-approval-executor.ts`（`createShellApprovalExecutor`，负责 `ops_shell` / `shell.exec` 的摘要计算、60s HMAC 签发、挂起任务恢复或独立 `hand.execShell`）
  - 运维 `/etc` 快照回滚执行器：`apps/brain/src/ops/etckeeper-approval-executor.ts`（`createEtckeeperApprovalExecutor`，负责 `backup.etckeeper` 的摘要计算、60s HMAC 签发、任务恢复或独立 `hand.etckeeper`）
  - 社媒发布执行器：`apps/brain/src/social/social-approval-executor.ts`（`createSocialApprovalExecutor`，归社媒侧而非 `persona/`，通过窄接口 `SocialPostStatusRepository` 更新 `social_posts` 状态并调用 `social.publish`）
- **组合点登记**：在 `apps/brain/src/index.ts`（`bootstrapBrain`）构造 `new ApprovalService(db, wsHub, notify)` 并依次注册 `etckeeper`、`shell`、`social` 三个执行器。
- **`approval/service.ts` 瘦身**：移除 `HandClientLike`、`SocialAdapter`、`BrainConfig`、`./hmac.js`、`SocialPlatform`、`UdsAction`、`makeId`、`nowMs` 导入及全部类别硬编码分支；仅保留通用管道底座依赖（`db` 持久化审批状态、`wsHub` 广播 `approval.created`、`notify` 推送待审通知，理由见第 0.1 节）。
- **验收自证**：
  - `Select-String -Path "apps\brain\src\approval\service.ts" -Pattern "hand-client|social|hmac|ops_shell|backup\.etckeeper|shell\.exec|social_promo|social_reply|post_id"` → **0 匹配**。
  - 独立等价实测（`APPROVAL_EXECUTORS_EQUIVALENCE_OK`）验证：`POST /api/ops/etckeeper/rollback` 审批通过后正确签发并验签 `backup.etckeeper` HMAC token 并返回 `{ hand_response }`；未登记类别 `other` 审批通过后走原兜底返回 `{ approval }`（无 `execution` 字段）。

---

## 3. 第 3 项：守卫白名单删减与自证（本提交）

- 从 `scripts/boundaries.allowlist.json` 删除 **2 条**因本次改造失效的 R4 例外，例外总数由 **17 → 15**（**0 新增、0 过期**，15/15 全命中）：
  1. `AUDIT-2.7`：`apps/brain/src/approval/service.ts` → `apps/brain/src/adapters/hand-client.ts`（`approval->hand`）
  2. `AUDIT-2.8`：`apps/brain/src/approval/service.ts` → `apps/brain/src/adapters/social.ts`（`approval->social`）
- 保留的 `approval/service.ts` 三条底座依赖例外（`EXTRA-4` `notify`、`EXTRA-5` `wsHub`、`EXTRA-6` `db`）均属审批管道通用能力，留待后续通用端口化批次处理。
- 新增 4 个执行器/辅助文件均未引入任何新的 R4/R5 跨层违规。

---

## 4. 五项全绿与冻结核查

- `pnpm check:boundaries`：**PASS**（92 files, 427 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `15/15` matched, 0 stale）
- `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`，UI 产包哈希 `index-D1mykKb7.js` 逐字节无变化）
- `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 41 files, 0 warnings, 0 errors）
- `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，测试文件零改动，使用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **冻结核查**：`git diff cffb230 --stat -- apps/ui ops-hand packages/shared apps/brain/src/memory/sanitizer.ts apps/brain/src/boundary/pet-boundary.ts apps/brain/src/persona/pet.ts apps/brain/src/brain.test.ts` — **0 行改动**。

---

# WORKORDER-NOTES — 2026-12-09（解耦第 5 批：Heartbeat 通用调度注册制 + 守卫删减）

Baseline: `557de93`  
Scope: **纯结构改造，零功能变更、零常量/节拍/阈值/冷却变更**；`apps/ui/**`、`ops-hand/**`、`packages/shared/**`、`apps/brain/src/memory/sanitizer.ts`、`apps/brain/src/boundary/pet-boundary.ts`、`apps/brain/src/persona/pet.ts` 与所有测试文件均 **零改动**。

---

## 0. 第 0 步：`runtime/heartbeat.ts` 现状定时职责全量盘点与 job 契约冻结

通读 `apps/brain/src/runtime/heartbeat.ts`（L1–L237）与 `apps/brain/src/config.ts`（L225–L229）后的全量定时任务盘点：

### 0.1 现状全部定时职责盘点表（共 6 项，分布在 3 个节拍器）

| 任务名 | 位置 | 触发条件（节拍 / 时刻 / 阈值） | 冷却 / 去重规则 | 调用依赖 | 副作用（建会话 / 发事件 / 写库） | 迁出归属路径 |
| --- | --- | --- | --- | --- | --- | --- |
| 运维实时指标广播 | L20, L45–L73 | 独立定时器每 `5_000 ms`（5 秒），仅当 `wsHub.hasSubscribers('ops')` 为真 | 无冷却 | `wsHub.hasSubscribers`、`hand.sysMetrics`、`wsHub.broadcast('ops', ...)` | 向 `'ops'` 主题广播 `ops.metrics` WS 事件；瞬时错误静默忽略 | 运维侧：`apps/brain/src/ops/metrics-broadcast-job.ts`（连同 `export const OPS_WS_TOPIC = 'ops'` 迁入） |
| 零 Token 资源阈值巡检 | L14–L17, L75–L78, L92–L141 | 独立定时器每 `config.heartbeatIntervalMs`（默认 `60_000 ms` = 60 秒）；触发阈值 `CPU >= 85%`、`RAM >= 85%`、`Disk / >= 85%` | 越界告警冷却 `ALERT_COOLDOWN_MS = 15 * 60 * 1000`（15 分钟）；未越界不刷新冷却 | `hand.sysMetrics`、`notify.send`、`llm.hasConfiguredRole('fast_worker')`、建 `heartbeat` 会话并入队任务 | 推送高优通知（`priority: 4`, `clickPath: '/ops'`）；若配置了 `fast_worker`，建会话 `心跳异常排查 ${today}` 并投递只读排查指令 | 运维侧：`apps/brain/src/ops/health-check-job.ts` |
| 夜间 L4 Dreaming | L80–L83, L160–L182 | 10 分钟周期节拍（`10 * 60 * 1000 ms`）；`now.getHours() === config.dreamHourLocal`（默认 `3`） | 每日最多一次（`lastDreamDate !== today`，执行前即置位防并发重入） | `runNightlyDreaming({ db, vault, llm, backup })`、失败告警 `notify.send` | 整理日记写入记忆与 `pet_snippets`、重建 `INDEX.md`、清理超 7 天 `media_tmp`、触发备份/git 提交；失败发 `[Dreaming 告警]`；汇总键 `dreamed` | 记忆侧：`apps/brain/src/memory/dreaming-job.ts`（纯同层导入，回调解耦 `notify`） |
| 备份陈旧/失败看门狗 | L184–L191 | 10 分钟周期节拍（每次周期 tick 均执行，仅当注入了 `backup`） | 冷却与告警去重由 `BackupService.checkStaleBackupAndAlert()` 内部维持 | `backup.checkStaleBackupAndAlert()` | 备份陈旧或连续失败时发告警通知；非致命异常静默忽略 | 记忆侧：`apps/brain/src/memory/backup-watchdog-job.ts`（纯同层导入） |
| 宠物每日切片草稿 | L193–L205 | 10 分钟周期节拍；`now.getHours() >= 19` 且存在未用脱敏片段（`limit: 1`） | 每日最多一次（`lastPetDailyDate !== today`，仅当存在未用片段时置位） | `PetCapabilityPort.listSanitizedSnippets({ unusedOnly: true, limit: 1 })`（不新增端口方法）+ `pet.draftDailyPost({ platform: 'x', autoPublish: false })` | 生成 `DRAFT` 态日常动态草稿、建 L2 审批、入运维审稿队列；汇总键 `petDrafted` | 宠物侧：`apps/brain/src/persona/pet-daily-job.ts`（仅依赖 `@my-agent/shared` 与 `./pet.js`，不动 `pet.ts`） |
| `HEARTBEAT.md` 跨天清单扫描 | L18, L207–L233 | 10 分钟周期节拍；`llm.hasConfiguredRole('fast_worker')` 且存在 `- [ ] ...` 未勾选条目 | 冷却 `HEARTBEAT_TASK_COOLDOWN_MS = 6 * 60 * 60 * 1000`（6 小时），仅当实际入队时刷新冷却 | `llm.hasConfiguredRole('fast_worker')`、`vault.readMemory('HEARTBEAT.md')`、建 `heartbeat` 会话并入队任务 | 建会话 `HEARTBEAT 周期任务 ${today}` 并投递全部未勾选项；汇总键 `heartbeatTasksQueued` | 底座运行层 job：`apps/brain/src/runtime/heartbeat-checklist-job.ts`（选择登记为底座 job，使 `heartbeat.ts` 彻底纯化为无业务/无 vault/无 llm 依赖的纯调度内核） |

### 0.2 冻结版调度接口与注册表设计（`apps/brain/src/runtime/scheduler.ts`）
- `ScheduledJobContext`：`{ now: Date; today: string; enqueueHeartbeatSession(input: { title: string; content: string }): void }`（封装"建 `heartbeat` 会话并把任务塞进会话"的底座通用能力）。
- `JobSchedule`：`{ kind: 'interval'; intervalMs: number } | { kind: 'periodic' }`（对应独立高频/配置节拍定时器 vs 10 分钟周期业务节拍）。
- `ScheduledJob`：`id`、`schedule`、可选 `resultKey`（由各 job 声明自身在周期汇总对象中的键名，使 `heartbeat.ts` 无需出现 `pet`/`dreaming` 等领域词而保持 `runPeriodicBusinessTick` 返回结构完全等价）、可选 `isDue(ctx)`、可选 `cooldownMs`（由调度核在 `run` 返回 `true` 后自动记录并校验冷却）、`run(ctx): Promise<boolean | void>`。
- `JobRegistry`：`register(job)`、`listBySchedule(kind)`、`get(id)`、`listAll()`。
- **能力核验结论**：宠物每日切片 job 直接复用 Batch 3 既有 `PetCapabilityPort.listSanitizedSnippets` 与 `PetPersonaService.draftDailyPost`，**无需给 `PetCapabilityPort` 新增任何方法，也无需改动 `persona/pet.ts` 与 `packages/shared`**。

---

## 1. 第 1 项：通用调度契约与 `JobRegistry`（commit `3d5250c`）

- 新增 `apps/brain/src/runtime/scheduler.ts`，定义 `ScheduledJob`、`ScheduledJobContext`（含 `enqueueHeartbeatSession`）、`JobSchedule`（`'interval'` / `'periodic'`）与 `JobRegistry`（`register` / `get` / `listAll` / `listBySchedule`）。
- 本步零双跑：原 `heartbeat.ts` 内联路径保持不动，五项全套校验全绿后进入原子切换。

---

## 2. 第 2 项：6 项 job 归位所属层与 `HeartbeatScheduler` 切换（commit `98f6d7e`）

- **各 job 归属路径**：
  - 运维侧：`apps/brain/src/ops/metrics-broadcast-job.ts`（含 `OPS_WS_TOPIC = 'ops'`、`OPS_METRICS_INTERVAL_MS = 5_000`）与 `apps/brain/src/ops/health-check-job.ts`（含 `CPU/MEM/DISK_ALERT_PCT = 85`、`ALERT_COOLDOWN_MS = 15 * 60 * 1000`）
  - 记忆侧：`apps/brain/src/memory/dreaming-job.ts` 与 `apps/brain/src/memory/backup-watchdog-job.ts`（严格同层 `memory/*` 导入，零新增跨层依赖）
  - 宠物侧：`apps/brain/src/persona/pet-daily-job.ts`（`PET_DAILY_MIN_HOUR = 19`；仅依赖 `@my-agent/shared` `PetCapabilityPort` 与同层 `./pet.js`，未改动 `persona/pet.ts`）
  - 运行底座 job：`apps/brain/src/runtime/heartbeat-checklist-job.ts`（`HEARTBEAT_TASK_COOLDOWN_MS = 6 * 60 * 60 * 1000`，由调度核心通用 `cooldownMs` 管理冷却；选择登记为底座 job 使 `heartbeat.ts` 彻底纯化为无业务/无 vault/无 llm 依赖的调度核）
- **组合点登记**：在 `apps/brain/src/index.ts`（`bootstrapBrain`）构造 `new HeartbeatScheduler(db, runtime)` 并按原执行顺序统一注册 6 项 job。
- **`heartbeat.ts` 瘦身**：仅保留定时器管理、到期判断、通用冷却跟踪、`enqueueHeartbeatSession` 及 `runPeriodicBusinessTick` / `runJobById`。

### 2.1 每个 job 改造前后触发条件逐项数值对照表

| Job ID | 改造前（节拍 / 时刻 / 阈值 / 冷却） | 改造后（节拍 / 时刻 / 阈值 / 冷却） | 核验 |
| --- | --- | --- | --- |
| `ops.metrics_broadcast` | 每 `5_000 ms`；仅当 `wsHub.hasSubscribers('ops')`；无冷却 | 每 `5_000 ms`；`isDue: wsHub.hasSubscribers('ops')`；无冷却 | [x] 数值逐项一致 |
| `ops.health_check` | 每 `config.heartbeatIntervalMs`（默认 `60_000 ms`）；`CPU >= 85% \|\| RAM >= 85% \|\| Disk >= 85%`；冷却 `15 * 60 * 1000 ms`（15 min） | 每 `config.heartbeatIntervalMs`（默认 `60_000 ms`）；`CPU/MEM/DISK_ALERT_PCT = 85`；`ALERT_COOLDOWN_MS = 15 * 60 * 1000 ms` | [x] 数值逐项一致 |
| `memory.nightly_dreaming` | 10 分钟周期节拍（`600_000 ms`）；`hour === config.dreamHourLocal`（默认 `3`）；每日 1 次（`lastDreamDate !== today`） | 10 分钟周期节拍（`PERIODIC_TICK_INTERVAL_MS = 600_000 ms`）；`hour === dreamHourLocal`；每日 1 次（`lastDreamDate !== today`） | [x] 数值逐项一致 |
| `memory.backup_watchdog` | 10 分钟周期节拍（`600_000 ms`）；每次 tick 执行 `backup.checkStaleBackupAndAlert()` | 10 分钟周期节拍（`600_000 ms`）；每次 tick 执行 `backup.checkStaleBackupAndAlert()` | [x] 数值逐项一致 |
| `pet.daily_draft` | 10 分钟周期节拍（`600_000 ms`）；`hour >= 19` 且有未用切片（`limit: 1`）；每日 1 次（`lastPetDailyDate !== today`） | 10 分钟周期节拍（`600_000 ms`）；`hour >= 19` 且 `port.listSanitizedSnippets({ unusedOnly: true, limit: 1 }).length > 0`；每日 1 次（`lastPetDailyDate !== today`） | [x] 数值逐项一致 |
| `runtime.heartbeat_checklist` | 10 分钟周期节拍（`600_000 ms`）；`fast_worker` 已配置且存在 `- [ ]` 项；冷却 `6 * 60 * 60 * 1000 ms`（6 h） | 10 分钟周期节拍（`600_000 ms`）；`isDue: fast_worker` 已配置且存在 `- [ ]` 项；调度核通用 `cooldownMs = 6 * 60 * 60 * 1000 ms`（6 h） | [x] 数值逐项一致 |

- **验收自证**：
  - `Select-String -Path "apps\brain\src\runtime\heartbeat.ts" -Pattern "pet|dream|ops|metrics|PetPersonaService|ws-hub|WsHub|backup|social"` → **0 匹配**。
  - 全 6 项 job 等价探针（`HEARTBEAT_JOBS_EQUIVALENCE_OK`）实测通过：订阅门控指标推送、85% 越界告警与 15 分钟冷却、3:00 Dreaming 日去重、19:00 宠物日记触发、`HEARTBEAT.md` 6 小时冷却均与现状逐项一致。

---

## 3. 第 3 项：守卫白名单删减与自证（本提交）

- 从 `scripts/boundaries.allowlist.json` 删除 **2 条**因本次改造彻底消除的 R4 例外，例外总数由 **15 → 13**（**0 新增、0 过期**，13/13 全命中）：
  1. `AUDIT-2.2`：`apps/brain/src/runtime/heartbeat.ts` → `apps/brain/src/persona/pet.ts`（`heartbeat->pet`）
  2. `EXTRA-8`：`apps/brain/src/runtime/heartbeat.ts` → `apps/brain/src/gateway/ws-hub.ts`（`heartbeat->ws-hub`）
- 新增 6 个 job 文件与 `scheduler.ts` 均 **零新增跨层违规**（其中审计第 2 节 8 项中已累计消除 7 项，仅余 `AUDIT-2.1` `engine->pet`）。

---

## 4. 五项全绿与冻结核查

- `pnpm check:boundaries`：**PASS**（99 files, 442 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `13/13` matched, 0 stale）
- `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`，UI 产包哈希 `index-D1mykKb7.js` 逐字节无变化）
- `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 41 files, 0 warnings, 0 errors）
- `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，测试文件零改动，使用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **冻结核查**：`git diff 557de93 --stat -- apps/ui ops-hand packages/shared apps/brain/src/memory/sanitizer.ts apps/brain/src/boundary/pet-boundary.ts apps/brain/src/persona/pet.ts apps/brain/src/brain.test.ts` — **0 行改动**。

---

# WORKORDER-NOTES — 2026-12-09（解耦第 6 批：`engine.ts` 拆分——工具注册表 + 领域工具搬家 + 宠物回合钩子 + `AUDIT-2.1` 清零）

Baseline: `4bdffa7`（`apps/brain/src/runtime/engine.ts` 基线行数：**1,822 行**）  
Scope: **纯结构拆分，零主循环重写、零功能变更、零消毒规则/数据库变更**；`apps/ui/**`、`ops-hand/**`、`packages/shared/**`、`apps/brain/src/memory/sanitizer.ts`、`apps/brain/src/boundary/**`、`apps/brain/src/persona/pet.ts` 与所有测试文件均 **零改动**。

---

## 0. 第 0 步：`runtime/engine.ts` 全量盘点冻结

### 0.1 现状内联工具盘点表（`buildToolsForTask` L1438–L1756，共 13 个工具）

| # | 工具名 | 可用模式 | 归属层与目标文件 | 实际调用依赖 | 关键行为与安全边界 |
| --- | --- | --- | --- | --- | --- |
| 1 | `read_memory` | 双模式（`pet_social` & 非宠物） | 底座记忆：`runtime/base-tools.ts` | `vault.readMemory(path, { petMode: isPetMode })` | 描述按 `isPetMode` 区分；宠物模式下物理限制仅读公开层 |
| 2 | `write_memory` | 非宠物仅限 | 底座记忆：`runtime/base-tools.ts` | `vault.writeMemory(..., { petMode: false })`；写 `daily/` 时经 `boundary/pet-boundary` (`crossPetSanitizationGate`) 写入 `db.addPetSnippet` | 严格走 `pet-boundary`（满足 R5） |
| 3 | `search_sessions` | 非宠物仅限 | 底座会话：`runtime/base-tools.ts` | `db.searchSessionsFts(query, limit ?? 8)` | 只读 FTS5 跨会话检索 |
| 4 | `read_session` | 非宠物仅限 | 底座会话：`runtime/base-tools.ts` | `db.listMessages(session_id, limit ?? 15)` | 跨会话读最近消息 |
| 5 | `spawn_task` | 非宠物仅限 | 底座运行：`runtime/base-tools.ts` | `ctx.spawnSubagentTask(...)` | 复用引擎子任务派发能力 |
| 6 | `exec_shell` | 非宠物仅限 | 运维侧：`ops/ops-tools.ts` | `hand.execShell`、`approvals.createPending`、`computeParamsSha256`、抛 `ApprovalPauseSignal` | L3 命令自动建单并抛暂停信号保存断点 |
| 7 | `etckeeper_commit` | 非宠物仅限 | 运维侧：`ops/ops-tools.ts` | `hand.etckeeper({ op: 'commit', message }, { taskId })` | 提交 `/etc` 快照 |
| 8 | `record_daily_note` | 非宠物仅限（有 `opsPetBridge` 时） | 运维治理：`ops/ops-tools.ts` | `opsPetBridge.recordOpsDailyNote(...)` | Ops → Pet 脱敏投递 |
| 9 | `list_pet_drafts` | 非宠物仅限（有 `opsPetBridge` 时） | 运维治理：`ops/ops-tools.ts` | `opsPetBridge.listPetDraftsForOps(...)` | 查宠物待审草稿队列 |
| 10 | `review_pet_draft` | 非宠物仅限（有 `opsPetBridge` 时） | 运维治理：`ops/ops-tools.ts` | `opsPetBridge.reviewPetDraft(...)` | 运维初审点评（永不自动发布） |
| 11 | `list_pet_snippets` | `pet_social` 仅限 | 宠物侧：`persona/pet-tools.ts` | 改经 `PetCapabilityPort.listSanitizedSnippets({ unusedOnly, limit })`（不新增端口方法，零 `persona->db`） | 仅读脱敏素材池 |
| 12 | `draft_pet_daily` | `pet_social` 仅限 | 宠物侧：`persona/pet-tools.ts` | `pet.draftDailyPost({ platform, autoPublish: false, hint })` | 返 `{ post_id, review_id, review_status, approval_id, snippet_id, content }` |
| 13 | `draft_pet_promo` | 双模式（`pet_social` 与非宠物均可用） | 宠物侧：`persona/pet-tools.ts` | `pet.draftPromoRoast({ platform, userInstruction, taskId })` | 按 `isPetMode` 保持两套现行描述与返回键形状不变 |

### 0.2 宠物与跨界介入回合挂点盘点（共 3 处）

| # | 挂点位置（行号） | 触发条件 | 现行行为 | 抽象为回合钩子与归属 |
| --- | --- | --- | --- | --- |
| 1 | `executeTask` L589–L611（前置意图拦截） | `!restoredMessages && pet.isPromoIntent(task.goal)`（在 `/shell` 之后、`hasConfiguredRole` 之前） | 调 `pet.draftPromoRoast` 生成软广草稿并建 L2 审批；写入助手回复、广播 `chat.delta`、置 `COMPLETED` 并广播 `task.status` 后提前结束回合 | `TurnHook.beforeTurn` → 宠物侧 `apps/brain/src/persona/pet-turn-hooks.ts` |
| 2 | `executeTask` L647–L650（系统提示词装配） | `task.mode === 'pet_social'` | 使用 `pet.buildPetSystemPrompt()` 替代 `buildOpsSystemPrompt(session.summary)` | `TurnHook.buildSystemPrompt` → 宠物侧 `apps/brain/src/persona/pet-turn-hooks.ts` |
| 3 | `executeTask` L858–L876（完成态脱敏片段入池） | `finalStatus === 'COMPLETED' && !isPetMode && !hasCurrentAttachments && finalText.length > 20` | 读 `public-memory.md`、经 `boundary/pet-boundary` (`crossPetSanitizationGate`) 脱敏、有结果则 `db.addPetSnippet`（用户传图/附件回合严禁入池） | `TurnHook.onTurnCompleted` → 运维侧 `apps/brain/src/ops/ops-turn-hooks.ts`（走 `pet-boundary`，严守 R5） |

### 0.3 主循环核心职责边界（保留在 `runtime/engine.ts`）
- 会话与任务生命周期入口：`enqueueUserMessage`（含「继续」断点自动续跑）、`continueTask`、`resumeStepLimitedTask`、`spawnSubagentTask`（含 `subagentSemaphore`）、`abortTask`、`resumeTaskAfterApproval`。
- 可恢复主循环 `executeTask`：`PENDING` → `RUNNING` 精确事件序、`/shell` 直通快捷路径、按序触发 `beforeTurn` / `buildSystemPrompt` / `onTurnCompleted` 钩子、LLM 就绪引导、多模态附件装载与降级、从 `ToolRegistry` 组装工具、断点续跑剩余工具调用、达步数上限总结与 `WAITING_CONTINUE` 存档、后续轮次重发 `Thinking`、流式吐字与步数计数、收尾落库与 `maybeCompactSession`。
- 工具执行与熔断控制 `executeTurnToolCalls`：双阶段死循环检测（`computeToolCallSignature` 软提醒 + 4 次硬熔断）、`ApprovalPauseSignal` 断点挂起、连续重复报错与 `ops-hand` 致命鉴权/断连熔断。
- **能力核验结论**：宠物工具与宠物回合钩子全部复用既有 `PetCapabilityPort.listSanitizedSnippets` 与 `PetPersonaService` 既有公开方法，**无需改动 `persona/pet.ts` 或 `packages/shared`**。

---

## 1. 子提交 (a)：`ToolRegistry` 接缝落地（commit `58b9d7a`）

- 新增 `apps/brain/src/runtime/tool-registry.ts`，定义领域中立的 `RegisteredTool`（`name`、`scope: 'pet' | 'ops' | 'both'`、可选 `isAvailable`、`buildDefinition` 沿用现有 AI SDK `tool(...)` 形状、`execute`）、`ToolRegistry`、`ApprovalPauseSignal` 与 `PendingToolApprovalCheckpoint`。
- `RuntimeEngine` 改为通过 `this.toolRegistry.buildForTask(...)` 构造任务工具集，13 个既有工具先原地登记，五项校验全绿。

---

## 2. 子提交 (b)：13 个工具按所属层搬家与登记（commit `078c499`）

- **工具归属清单**：
  - 底座层 `apps/brain/src/runtime/base-tools.ts`（5 个）：`read_memory`、`write_memory`（写 `daily/` 仍经 `boundary/pet-boundary` 走 R5 消毒门）、`search_sessions`、`read_session`、`spawn_task`
  - 运维侧 `apps/brain/src/ops/ops-tools.ts`（5 个）：`exec_shell`（含 L3 建单、HMAC 摘要与 `ApprovalPauseSignal`）、`etckeeper_commit`、`record_daily_note`、`list_pet_drafts`、`review_pet_draft`
  - 宠物侧 `apps/brain/src/persona/pet-tools.ts`（3 个）：`list_pet_snippets`（改经 `PetCapabilityPort.listSanitizedSnippets`，零 `persona->db`）、`draft_pet_daily`、`draft_pet_promo`（按 `isPetMode` 保持两套现行描述与返回形状）；仅依赖 `ai`、`zod`、`@my-agent/shared` 与同层 `./pet.js`，零跨层 import
- 在 `apps/brain/src/index.ts`（`bootstrapBrain`）统一登记全部 13 个工具；`engine.ts` 清除 `tool`、`z`、`OpsPetBridgeService` 及全部具体工具实现，五项校验全绿。

---

## 3. 子提交 (c)：回合钩子抽离 + `AUDIT-2.1` 清零（本提交）

- 新增 `apps/brain/src/runtime/turn-hooks.ts`，定义 `TurnHook`（`beforeTurn` / `buildSystemPrompt` / `onTurnCompleted`）与 `TurnHookRegistry`。
- **钩子归属清单**：
  - 宠物侧 `apps/brain/src/persona/pet-turn-hooks.ts`（`createPetTurnHook`）：承接 `beforeTurn`（对话触发推广意图拦截）与 `buildSystemPrompt`（`pet_social` 系统提示词）；仅导入同层 `./pet.js`，零跨层依赖。
  - 运维侧 `apps/brain/src/ops/ops-turn-hooks.ts`（`createOpsTurnSnippetHook`）：承接 `onTurnCompleted`（完成态非宠物且无用户附件的回复摘要，经 `boundary/pet-boundary` 脱敏入 `pet_snippets`），严守 R5。
- `apps/brain/src/runtime/engine.ts` 删除 `PetPersonaService` 与 `crossPetSanitizationGate` 导入，在 `index.ts` 统一注册两类回合钩子。
- **行数对比**：`apps/brain/src/runtime/engine.ts` 由基线 **1,822 行**降至 **1,495 行**（净减 **327 行**；所有 13 个工具实现与 3 处宠物/桥接钩子已全部剥离，主循环与错误处理逐行保真）。
- **白名单例外条数变化**：从 `scripts/boundaries.allowlist.json` 删除 `AUDIT-2.1`（`runtime/engine.ts -> persona/pet.ts`），例外总数由 **13 → 12**（**0 新增、0 过期**，12/12 全命中）。至此，**Gemini 审查报告第 2 节全部 8 条 `AUDIT-2.1`–`AUDIT-2.8` 已 100% 清零**（剩余 12 条均为 `EXTRA-*` 传输/底座直连项）。

---

## 4. 报告外发现（本批严格只记不修）

1. `spawn_task` 工具描述文案仍写着 `15-step budget`（原 `engine.ts:1723`），而实际 `DEFAULT_SUBAGENT_MAX_STEPS` 为 `50`（原 `engine.ts:21`）；搬家至 `runtime/base-tools.ts` 时原样保留未改动。
2. `draft_pet_promo` 在 `pet_social` 模式下返回 `{ post_id, review_id, review_status, approval_id, content }`，而在非宠物模式下仅返回 `{ post_id, approval_id, content }`（原 `engine.ts:1517-1523` vs `L1752`）；搬家至 `persona/pet-tools.ts` 时按 `isPetMode` 原样保持两种返回形状未改动。

---

## 5. 验收自证与五项全绿

- **Grep 自证**：
  - `engine.ts` 中 `persona/pet` / `PetPersonaService` / 具体工具定义（`inputSchema`、`record_daily_note`、`draft_pet_daily`、`draft_pet_promo`、`list_pet_snippets`、`etckeeper_commit`、`search_sessions`、`read_session`、`spawn_task`、`write_memory`、`read_memory`）均为 **0 匹配**。
  - 全仓非测试生产文件中 `from '...sanitizer'` 仍仅剩 `apps/brain/src/boundary/pet-boundary.ts` 唯一 1 处（R5 0 违规）。
- **五项全绿**：
  - `pnpm check:boundaries`：**PASS**（106 files, 473 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `12/12` matched, 0 stale）
  - `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui`，UI 产包哈希 `index-D1mykKb7.js` 逐字节无变化）
  - `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
  - `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 41 files, 0 warnings, 0 errors）
  - `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，测试文件零改动，含 `PENDING -> RUNNING -> chat.delta -> COMPLETED` 顺序与工具集合断言，使用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **冻结核查**：`git diff 4bdffa7 --stat -- apps/ui ops-hand packages/shared apps/brain/src/memory/sanitizer.ts apps/brain/src/boundary apps/brain/src/persona/pet.ts apps/brain/src/brain.test.ts` — **0 行改动**。

---

# WORKORDER-NOTES — 2026-12-09（解耦第 7 批：`gateway/app.ts` 路由按域拆分 + `trigger-dream` 迁至运维域）

Baseline: `e61fd28`（`apps/brain/src/gateway/app.ts` 基线行数：**1,109 行**）  
Scope: **路由结构拆分 + 唯一权限错位路由 `POST /api/pet/trigger-dream` → `POST /api/ops/trigger-dream` 双侧切换**；`ops-hand/**`、`packages/shared/**`、`apps/brain/src/memory/sanitizer.ts`、`apps/brain/src/boundary/**`、`apps/brain/src/persona/pet.ts`、`apps/brain/src/runtime/engine.ts` 与所有测试文件均 **零改动**；`apps/ui/**` 仅改动 `apps/ui/src/lib/api.ts:489` 一行路径。

---

## 0. 第 0 步：`gateway/app.ts` 现状全量路由表冻结（共 56 条）

新路径选定说明：运维管理操作在现状路由中均归属 `/api/ops/*`（如 `POST /api/ops/backup/run`、`POST /api/ops/etckeeper/rollback`、`POST /api/ops/daily-notes`），因此 `POST /api/pet/trigger-dream` 迁至 **`POST /api/ops/trigger-dream`**（归属 `gateway/routes/ops.ts`）。

| # | 方法 | 现状路径 | 目标路由模块 | 鉴权 | 改造后状态 |
| --- | --- | --- | --- | --- | --- |
| 1 | `GET` | `/healthz` | `routes/auth.ts` | 公开 | ✅ 一致 |
| 2 | `GET` | `/api/healthz` | `routes/auth.ts` | 公开 | ✅ 一致 |
| 3 | `POST` | `/api/auth/login` | `routes/auth.ts` | 公开 | ✅ 一致 |
| 4 | `POST` | `/api/auth/logout` | `routes/auth.ts` | 公开 | ✅ 一致 |
| 5 | `GET` | `/api/auth/passkey/status` | `routes/auth.ts` | 公开 | ✅ 一致 |
| 6 | `POST` | `/api/auth/passkey/login/options` | `routes/auth.ts` | 公开 | ✅ 一致 |
| 7 | `POST` | `/api/auth/passkey/login/verify` | `routes/auth.ts` | 公开 | ✅ 一致 |
| 8 | `GET` | `/api/auth/me` | `routes/auth.ts` | 需鉴权 | ✅ 一致 |
| 9 | `GET` | `/api/auth/sessions` | `routes/auth.ts` | 需鉴权 | ✅ 一致 |
| 10 | `DELETE` | `/api/auth/sessions/:id` | `routes/auth.ts` | 需鉴权 | ✅ 一致 |
| 11 | `GET` | `/api/auth/passkey/credentials` | `routes/auth.ts` | 需鉴权 | ✅ 一致 |
| 12 | `POST` | `/api/auth/passkey/register/options` | `routes/auth.ts` | 需鉴权 | ✅ 一致 |
| 13 | `POST` | `/api/auth/passkey/register/verify` | `routes/auth.ts` | 需鉴权 | ✅ 一致 |
| 14 | `DELETE` | `/api/auth/passkey/credentials/:id` | `routes/auth.ts` | 需鉴权 | ✅ 一致 |
| 15 | `GET` | `/api/chat/sessions` | `routes/chat.ts` | 需鉴权 | ✅ 一致 |
| 16 | `POST` | `/api/chat/sessions` | `routes/chat.ts` | 需鉴权 | ✅ 一致 |
| 17 | `GET` | `/api/chat/sessions/:id/messages` | `routes/chat.ts` | 需鉴权 | ✅ 一致 |
| 18 | `POST` | `/api/chat/sessions/:id/messages` | `routes/chat.ts` | 需鉴权 | ✅ 一致 |
| 19 | `POST` | `/api/chat/tasks/:taskId/abort` | `routes/chat.ts` | 需鉴权 | ✅ 一致 |
| 20 | `POST` | `/api/chat/tasks/:taskId/continue` | `routes/chat.ts` | 需鉴权 | ✅ 一致 |
| 21 | `POST` | `/api/chat/tasks/:taskId/resume` | `routes/chat.ts` | 需鉴权 | ✅ 一致 |
| 22 | `POST` | `/api/uploads` | `routes/uploads.ts` | 需鉴权 | ✅ 一致 |
| 23 | `GET` | `/api/uploads` | `routes/uploads.ts` | 需鉴权 | ✅ 一致 |
| 24 | `GET` | `/api/uploads/:id` | `routes/uploads.ts` | 需鉴权 | ✅ 一致 |
| 25 | `DELETE` | `/api/uploads/:id` | `routes/uploads.ts` | 需鉴权 | ✅ 一致（背景重置钩子归位 `routes/settings.ts`，`routes/uploads.ts` 零 `pet_background` 字面量） |
| 26 | `GET` | `/api/approvals` | `routes/approvals.ts` | 需鉴权 | ✅ 一致 |
| 27 | `POST` | `/api/approvals/:id/decide` | `routes/approvals.ts` | 需鉴权 | ✅ 一致 |
| 28 | `GET` | `/api/ops/metrics` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 29 | `GET` | `/api/ops/audit-logs` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 30 | `GET` | `/api/ops/etckeeper/log` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 31 | `POST` | `/api/ops/etckeeper/rollback` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 32 | `GET` | `/api/ops/backup/status` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 33 | `GET` | `/api/ops/backup/manifest` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 34 | `POST` | `/api/ops/backup/run` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 35 | `POST` | `/api/ops/daily-notes` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 36 | `GET` | `/api/ops/pet-drafts` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 37 | `POST` | `/api/ops/pet-drafts/:postId/review` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 38 | `POST` | `/api/ops/pet-drafts/:postId/ai-review` | `routes/ops.ts` | 需鉴权 | ✅ 一致 |
| 39 | `GET` | `/api/vault/files` | `routes/vault.ts` | 需鉴权 | ✅ 一致 |
| 40 | `GET` | `/api/vault/file` | `routes/vault.ts` | 需鉴权 | ✅ 一致 |
| 41 | `PUT` | `/api/vault/file` | `routes/vault.ts` | 需鉴权 | ✅ 一致 |
| 42 | `GET` | `/api/vault/skills` | `routes/vault.ts` | 需鉴权 | ✅ 一致 |
| 43 | `PATCH` | `/api/vault/skills/:name` | `routes/vault.ts` | 需鉴权 | ✅ 一致 |
| 44 | `GET` | `/api/pet/snippets` | `routes/pet.ts` | 需鉴权 | ✅ 一致 |
| 45 | `GET` | `/api/pet/posts` | `routes/pet.ts` | 需鉴权 | ✅ 一致 |
| 46 | `GET` | `/api/pet/reviews` | `routes/pet.ts` | 需鉴权 | ✅ 一致 |
| 47 | `POST` | `/api/pet/trigger-daily` | `routes/pet.ts` | 需鉴权 | ✅ 一致 |
| 48 | `GET` | `/api/pet/status` | `routes/pet.ts` | 需鉴权 | ✅ 一致 |
| 49 | `POST` | `/api/pet/draft-reply` | `routes/pet.ts` | 需鉴权 | ✅ 一致 |
| 50 | `POST` | `/api/pet/trigger-dream` | `routes/ops.ts` | 需鉴权 | ✅ 已原子迁至 **`POST /api/ops/trigger-dream`**（旧路径 `404`，UI `api.ts:489` 同步切换） |
| 51 | `GET` | `/api/settings/models` | `routes/settings.ts` | 需鉴权 | ✅ 一致 |
| 52 | `POST` | `/api/settings/models/test` | `routes/settings.ts` | 需鉴权 | ✅ 一致 |
| 53 | `PUT` | `/api/settings/models/providers/:id` | `routes/settings.ts` | 需鉴权 | ✅ 一致 |
| 54 | `PUT` | `/api/settings/models/routes/:role` | `routes/settings.ts` | 需鉴权 | ✅ 一致 |
| 55 | `GET` | `/api/settings/appearance` | `routes/settings.ts` | 需鉴权 | ✅ 一致 |
| 56 | `PUT` | `/api/settings/appearance` | `routes/settings.ts` | 需鉴权 | ✅ 一致 |

---

## 1. 第 1 项（子提交 a，`c5a2479`）：路由按域拆分 + 消除上传路由中的 `pet_background` 残留

- **新建模块**（全部位于 `apps/brain/src/gateway/` 下，保持组合层归属，无循环依赖）：
  - `apps/brain/src/gateway/auth-helpers.ts`：抽出 `BrainAppDeps`、cookie/token 鉴权与 `issueDeviceSession` / `resolveRequestOrigin` 等共享工具，由 `app.ts` 原名重导出（`index.ts` 零适配）。
  - `apps/brain/src/gateway/routes/auth.ts`（14 条：7 条公开健康/登录/Passkey + 7 条鉴权会话/Passkey 管理）。
  - `apps/brain/src/gateway/routes/chat.ts`（7 条会话/消息/任务控制路由）。
  - `apps/brain/src/gateway/routes/uploads.ts`（4 条流式上传/查询/下载/删除路由，通过 `UploadRouteHooks.onUploadDeleted` 注入删除后清理钩子，自身零 `pet_background` 字面量）。
  - `apps/brain/src/gateway/routes/approvals.ts`（2 条审批列表与决定路由）。
  - `apps/brain/src/gateway/routes/ops.ts`（11 条运维指标/审计/etckeeper/备份/治理通道路由；子提交 b 迁入第 12 条 `trigger-dream`）。
  - `apps/brain/src/gateway/routes/vault.ts`（5 条记忆文件与技能插槽路由）。
  - `apps/brain/src/gateway/routes/pet.ts`（子提交 a 暂留 7 条；子提交 b 迁出 `trigger-dream` 后为 6 条纯宠物路由）。
  - `apps/brain/src/gateway/routes/settings.ts`（6 条模型与外观设置路由，并导出 `createPetBackgroundDeleteResetHook(db)` 承接第 2 批遗留的“删背景自动回退 `default`”逻辑，在 `app.ts` 组合点注入 `registerUploadRoutes`）。
- **`app.ts` 瘦身结果**：**1,109 行 → 102 行**（仅保留 `PET_BACKGROUND_UPLOAD_POLICY` 登记、CORS、`/api/*` 鉴权守卫与 8 个路由模块挂载）。
- **Grep 自证**：`apps/brain/src/gateway/routes/uploads.ts` 中 `pet_background` 命中数为 **0**；`UI5-5` 删自定义背景自动回退 `default` 测试原样通过。

---

## 2. 第 2 项（子提交 b，`9b7a4b5`）：`trigger-dream` 双侧原子切换

- **后端切换**：删除 `apps/brain/src/gateway/routes/pet.ts` 中的 `POST /api/pet/trigger-dream` 及其 `runNightlyDreaming` import（不留兼容别名）；在 `apps/brain/src/gateway/routes/ops.ts:164` 挂载 `POST /api/ops/trigger-dream`，handler 逻辑（调用 `runNightlyDreaming({ db, vault, llm, backup })`）一字未改。
- **前端切换**：`apps/ui/src/lib/api.ts:489` 将 `'/api/pet/trigger-dream'` 改为 `'/api/ops/trigger-dream'`（全 `apps/ui` 仅此 1 行改动，`triggerDream()` 方法名保持不变，组件侧零改动）。
- **全仓 Grep 自证**（排除 `node_modules`/`dist`/`target` 及笔记）：仅 2 处命中：
  1. `apps/brain/src/gateway/routes/ops.ts:164`：`app.post('/api/ops/trigger-dream', async (c) => {`
  2. `apps/ui/src/lib/api.ts:489`：`return request('/api/ops/trigger-dream', { method: 'POST' });`
- **运行期行为探针实测**（对编译产物 `apps/brain/dist/gateway/app.js` 发起真实请求）：
  - `POST /api/pet/trigger-dream`（带有效鉴权）→ **`404`**
  - `POST /api/ops/trigger-dream`（无鉴权）→ **`401`**
  - `POST /api/ops/trigger-dream`（带有效鉴权）→ **`200`**，`ok: true`，返回完整字段 `["date","snippetsCreated","mediaCleaned","indexUpdated","gitCommitted","backupOk","backupError","summary"]`。

---

## 3. 第 3 项（子提交 c）：边界守卫核查与全量校验

- **白名单变化**：**12 条 → 12 条**（`0` 新增、`0` 过期）。`scripts/boundaries.allowlist.json` 现存 12 条均为非 gateway 层的 `EXTRA-*`（`persona/pet`、`approval/service`、`runtime/engine`、`adapters/*`、`memory/*`）；`gateway/routes/*.ts` 均归属 `gateway` 组合层且不触碰 `memory/sanitizer.ts`，R1/R2/R3/R4/R5 全部 0 违规。
- **路由总数与一致性核查**：`apps/brain/src/gateway/routes/*.ts` 共注册 **56** 条路由（55 条路径/方法/鉴权/语义与改造前逐条一致，1 条 `#50` 迁至 `POST /api/ops/trigger-dream`）。
- **五项全绿结果**：
  - `pnpm check:boundaries`：**PASS**（115 files, 509 imports, 0 violations, R4 allowlisted 12/12）
  - `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
  - `pnpm typecheck`：**PASS**（shared + brain + ui 0 错误）
  - `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 41 files, 0 warnings, 0 errors）
  - `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，测试文件零改动；使用 `.agent-data\tmp` 规避 C 盘 85% 保护线并在测后清理）
- **冻结路径零改动核查**：
  - `git diff e61fd28 --stat -- ops-hand packages/shared apps/brain/src/memory/sanitizer.ts apps/brain/src/boundary apps/brain/src/persona/pet.ts apps/brain/src/runtime/engine.ts apps/brain/src/brain.test.ts packages/shared/src/index.test.ts` → **空（0 行改动）**。
  - `git diff e61fd28 --stat -- apps/ui` → **仅 `apps/ui/src/lib/api.ts`（+1 / -1 行）**。


---

# WORKORDER-NOTES — 2026-12-09（酷酷小窝 + 全站统一背景层 + 桌面横向分工 + 运维背景可换，B1–B6）

Baseline: `15c69a6`  
Scope: **纯前端改造（仅动 `apps/ui/**`、`docs/screenshots/**`、`WORKORDER-NOTES.md`）**；`apps/brain/**`、`packages/shared/**`、`ops-hand/**`、状态机（`turnStateMachine.ts` / `petState.ts` / `stateBackgroundQueue.ts`）、`manifest.json`、全部 `.webm` 视频资产与宠物主题色值均 **零改动**；动效语言冻结（仅沿用既有 `360ms ease` 交叉淡入）。

---

## 1. 逐项实施与提交记录（本地提交，未 push）

1. **第 1 项 — 全站统一背景层（B3+B4，commit `f75aed5`）**：
   - 将 `<PetBackgroundLayer />` 与 `<StateBackgroundPlayer />` 上提至 `apps/ui/src/App.tsx` 根部唯一背景容器（`absolute inset-0 z-0`），铺满全部 6 个一级页面（对话 / 宠物 / 审批 / 记忆 / 体检 / 设置）；移除 `ChatView.tsx` 与 `PetView.tsx` 内重复铺底（保留 `PetView` 与 `SettingsView` 内的小缩略图预览）。
   - `<main>` 与 `.page-pane` 改为透明；为桌面侧栏（`.app-sidebar-surface`）及全部非对话页（`data-surface="panel"`）卡片增加基于 `color-mix(in srgb, var(--bg-card) ...)` 的轻透明磨砂层（宠物侧 `86%`、运维侧 `78%`，不改动任何宠物主题 token），让底图隐约透出。
   - 默认背景严格随人格走：运维模式默认酷酷小窝，宠物模式保持抠抠既有默认背景及自定义画廊。
2. **第 2 项 — 随单资产 + 酷酷小窝三层合成与运维基底纯黑 `#000`（B2+B5+B1，commits `8345093` + 视觉定标 `5c165b0`）**：
   - 随单场景图转码为高质量 WebP 落位至 `apps/ui/public/backgrounds/kuku/scene.webp`（`1024×438`，`28.8 KB`，仅由 `apps/ui/src/lib/opsStateBackground.ts` 引用，维持播放器人格解耦）。
   - 运维主题基底色改为纯黑 `#000000`（同步 `<meta name="theme-color">` 为 `#000000`）。
   - `StateBackgroundPlayer.tsx` 升级为三层合成（底层全景小窝场景图 → 中层双 `<video>` 状态动画混合合成 → 顶层仅覆盖文字区的局部纯黑可读性渐变，移除旧版全屏均匀 `0.54` 暗罩）；睡觉态场景层亮度降至 `brightness(0.7)`，其余状态维持 `1`；小窝模式不加装饰光晕（光效完全来自场景台灯与青色显示器），纯黑模式保留一层极淡静态 CSS 径向环境辉光（零动画）。
3. **第 3 项 — 桌面宽屏对话页横向双区（B6，commit `dabc67e`）**：
   - 沿用现有 `lg`（`1024px`）宽屏断点，运维模式对话页切分为左右双区：左工作区（`lg:w-[min(760px,55%)]`）承载消息流与输入框；右生活区由新建组件 `apps/ui/src/components/OpsLivingPanel.tsx` 承载。
   - 右区上方预留完整视窗并通过 `ResizeObserver` 将区域坐标回传给根部唯一 `<StateBackgroundPlayer />`，使小窝全貌（沙发 / 电脑桌 / 台灯 / 盆栽 / 床）与酷酷动画在右区完整呈现且不被文字压盖、切页零重载；右区底部停靠 3 张紧凑「要紧事」摘要卡（**待审批** → `/approvals`、**主机健康** → `/ops#health`、**待审草稿** → `/pet?tab=reviews`），完全复用第 6 批既有数据与接口，零新增接口。
   - 移动端（`< 1024px`）及宠物营业模式保持单列布局与左抽屉不变，移动端同步享受第 2 项三层混合合成与局部渐变。
4. **第 4 项 — 设置 → 外观 合并运维背景选择（B4，commit `575f2db`）**：
   - 在 `apps/ui/src/lib/opsStateBackground.ts` 新增 `OpsBackgroundMode = 'nook' | 'pure-black' | 'off'` 与 `localStorage` 持久化（键 `my_agent_ops_bg_mode`，自动兼容迁移旧键 `my_agent_ops_state_bg_enabled = 'false' → 'off'`），零后端改动。
   - 将 `SettingsView.tsx` 外观分区内原有单一「状态背景」开关合并重构为「**运维背景（运维归属）**」三选一缩略图卡片组：**小窝（默认）/ 纯黑 / 关闭**（仅保留这一处控件，不留两个开关），并同步更新全局搜索索引关键词。

---

## 2. 第 2 项最终合成参数与实测理由

在本地 Chromium 真实预览中对比了初始参数（`mix-blend-mode: screen` + `opacity: 0.90`）与校准参数（`mix-blend-mode: lighten` + `opacity: 0.88`）：

| 层级 / 参数 | 最终取值 | 选定理由（实测对照） |
| --- | --- | --- |
| **底层（场景）** | `scene.webp`（`1024×438`），共享 `isolation: isolate` 容器；垂直边缘柔化 `linear-gradient(to bottom, transparent 0%, #000 16%, #000 88%, transparent 100%)` | 上下边缘自然融进 `#000000` 画布，全站与右生活区均无生硬裁切线；光效完全来自台灯与青色显示器，不加装饰光晕 |
| **底层（睡觉调光）** | `isSleepingActive ? brightness(0.7) : brightness(1)`（沿用 `360ms ease` 过渡，`prefers-reduced-motion` 下关闭） | 严格满足睡觉状态场景略降亮度、其余状态不调 |
| **中层（混合模式）** | `mix-blend-mode: lighten`（实测优于 `screen`） | 源视频底色为 `#081218`；`screen` 为加法提亮，实测会使酷酷下半身在温暖地毯上叠加过曝泛白（`preview` 首轮实见）；改用 `lighten`（`max(bg, fg)`）后，地毯纹理不再透穿娃娃肚皮、毛绒质感立体扎实，同时深色视频底仍被完全透掉 |
| **中层（黑场压缩 + 边缘羽化）** | `filter: contrast(1.12) brightness(0.94)` + 椭圆遮罩 `radial-gradient(ellipse 38% 54% at 50% 50%, #000 66%, transparent 92%)` | 在不改动任何 `.webm` 视频资产前提下，将视频暗底 `#081218` 压至纯黑 `#000` 消除灰框，并自然滤除原片右下角角标，同时完整保留笔记本与 `Zzz` 动效 |
| **中层（不透明度与落位）** | `opacity: 0.88`；小窝内落位 `left: 63%`、`bottom: 15%`、`width: 48%`（右生活区场景纵锚 `top: 55%`，移动端 `width: max(100%, 76vh)`、`top: 38%`） | 静止时一眼可在盆栽与小床之间的暖光地毯上清晰看到酷酷，但体量与对比度克制、不与左侧文字和顶部信息抢注意力 |
| **顶层（局部可读性渐变）** | 桌面右生活区：`linear-gradient(to top, rgba(0,0,0,0.72) 0%, transparent 22%), linear-gradient(to right, #000 0%, rgba(0,0,0,0.42) 4%, transparent 12%)`<br>移动端对话：`linear-gradient(to top, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0.62) 28%, rgba(0,0,0,0.24) 58%, rgba(0,0,0,0.46) 100%)`<br>非对话面板：`radial-gradient(ellipse 68% 82% at 50% 50%, rgba(0,0,0,0.5) 0%, rgba(0,0,0,0.26) 66%, rgba(0,0,0,0.14) 100%)` | 彻底替换原有全屏均匀 `0.54` 暗罩；仅在文字与输入框区保底纯黑高对比度，让小窝与角色透出呼吸感 |
| **纯黑模式静态辉光** | `radial-gradient(ellipse 56% 48% at 50% 52%, rgba(34,211,238,0.065) 0%, rgba(255,214,165,0.028) 38%, rgba(0,0,0,0) 74%)`（纯 CSS 静态渐变，零动画） | 纯黑 `#000` 基底不干黑，带一丝与角色呼应的极淡空间层次 |
| **面板与气泡轻透** | 非对话页卡片：宠物 `86%` / 运维 `78%` + `blur(10px)`；运维聊天气泡 `86%` + `blur(8px)`；桌面侧栏 `84%` + `blur(12px)` | 全部由 `color-mix(in srgb, var(--bg-*) ...)` 派生，既实现底图隐约透出又保持 `>14:1` 文字对比度且不改任何宠物 token |

---

## 3. 运维主题改动 Token 清单与宠物 Token 零改动自证

### 3.1 `[data-theme='ops']` 改动清单（`apps/ui/src/index.css`，仅改 B5 基底表面层）

| Token | 改动前 | 改动后 | 说明 |
| --- | --- | --- | --- |
| `--bg-canvas` | `#0b0f14` | **`#000000`** | 纯黑基底（B5）；同步 `<meta name="theme-color">` 为 `#000000` |
| `--bg-sidebar` | `#0f151d` | `#08090c` | 纯黑系中性暗底（配合 `.app-sidebar-surface` 轻透） |
| `--bg-card` | `#131b24` | `#0e1014` | 去冷蓝偏色，与纯黑画布和暖光小窝协调 |
| `--bg-surface` | `#18222e` | `#14171d` | 纯黑系控件表层 |
| `--bg-surface-hover` | `#1e2a38` | `#1c2028` | 纯黑系悬浮提亮 |
| `--bg-bar` | `rgba(15, 21, 29, 0.94)` | `rgba(6, 7, 10, 0.8)` | 轻透纯黑模式条 |
| `--bg-header` | `rgba(11, 15, 20, 0.94)` | `rgba(0, 0, 0, 0.8)` | 轻透纯黑顶栏 |
| `--bg-soft` | `#101720` | `#0a0b0e` | 内嵌浅暗底 |
| `--bg-hover` | `#1c2735` | `#181b22` | 列表行悬浮底 |
| `--bg-input` | `#0e141c` | `#08090c` | 输入框底色 |
| `--bg-input-focus` | `#151f2b` | `#11141a` | 输入框聚焦底色 |
| `--bg-overlay` | `rgba(4, 7, 11, 0.72)` | `rgba(0, 0, 0, 0.76)` | 纯黑系弹窗遮罩 |
| `--neutral-bg` | `#1a2430` | `#171a20` | 中性标签底去蓝偏 |
| `--skeleton-a` | `#151e29` | `#101216` | 骨架屏纯黑系暗阶 |
| `--skeleton-b` | `#1e2a38` | `#1a1e24` | 骨架屏纯黑系亮阶 |

> 运维主题的文字色（`--text-*`）、边框色（`--border*`）、主强调青色（`--primary*`）、语义色（`--success*`/`--danger*`/`--warning*`/`--thinking*`/`--sleeping*`）、用户气泡、迷你终端、语法高亮（`.code-hl`）、圆角、密度与动效均 **零改动**。

### 3.2 宠物主题 Token 零改动自证
- `git diff 15c69a6 -- apps/ui/src/index.css` 首处变更位于第 **126 行**（`[data-theme='ops']` 块内）；`:root, [data-theme='pet']`（第 9–124 行）**0 行改动、一字未改**。

---

## 4. 本地预览改造后截图

### 桌面端（`1440×900`，运维对话左工作区 + 右酷酷小窝生活区与要紧事摘要卡）
![桌面端改造后预览](docs/screenshots/kuku-nook-desktop.png)

### 移动端（`390×844`，运维对话三层混合小窝背景 + 局部纯黑可读性渐变 + 左抽屉入口）
![移动端改造后预览](docs/screenshots/kuku-nook-mobile.png)

> 实机预览实测计算样式：`--bg-canvas: #000`、待机场景 `filter: brightness(1)`、视频层 `mix-blend-mode: lighten`、`opacity: 0.88`、`filter: contrast(1.12) brightness(0.94)`；同步核验了「主机体检」全站全景透出、「设置 → 外观」合并三选一运维背景卡片与「纯黑」模式静态环境辉光均正常生效。

---

## 5. 五项全绿与冻结核查

- `pnpm check:boundaries`：**PASS**（116 files, 515 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `12/12` matched）
- `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿；Vite `dist/assets/index-DX65aLtG.css` 66.85 kB / `dist/assets/index-Br5QujSp.js` 744.23 kB）
- `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 42 files, 0 warnings, 0 errors）
- `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，沿用 `.agent-data\tmp` 临时目录规避本机 C 盘 85% 保护线并在测后清理）
- **冻结路径零改动自证**：
  - `git diff 15c69a6 --stat -- apps/brain packages/shared ops-hand apps/ui/src/lib/turnStateMachine.ts apps/ui/src/lib/petState.ts apps/ui/src/lib/stateBackgroundQueue.ts apps/ui/public/backgrounds/kuku/manifest.json "apps/ui/public/backgrounds/kuku/*.webm"` → **空（0 行改动）**。
  - `apps/ui/src/**` 全局搜索 `kuku`（忽略大小写）仅命中 `apps/ui/src/lib/opsStateBackground.ts` 第 6、9 行，播放器组件保持人格解耦。


---

# WORKORDER-NOTES — 2026-12-09（提醒分流 + 气泡分段 + 四向柔边 + 窄屏拉宽修护 + 清理 + UI_RULES）

Baseline: `b90bcb9`  
Scope: **纯前端批次（仅动 `apps/ui/**` + `WORKORDER-NOTES.md`）**；`apps/brain/**`、`packages/shared/**`、`ops-hand/**`、状态机契约（`turnStateMachine.ts` / `petState.ts` / `stateBackgroundQueue.ts`）、视频资产与宠物主题色值均 **零改动**；动效语言冻结。

---

## 1. 逐项实施与提交记录

1. **第 1 项 — 提醒去重 + 按类别与人格分流（commit `334990f`）**：
   - 新增纯函数模块 `apps/ui/src/lib/approvalSummary.ts`（`122` 行 ≤ `250` 行上限）：`summarizePendingApprovals(ApprovalDto[])` 与 `getApprovalNavBadges`，将待审批严格按人格/风险分流——运维侧（酷酷：`ops_shell` / `L3`）产出「`N 项高危运维操作待审批`」+ `danger` 色阶；宠物侧（抠抠：`social_promo` / `social_reply` / `L2`）产出「`N 条社媒外发待确认`」+ `warning` 色阶（绝不出现「高危」与红色）；两侧并存时并列输出两组计数与文案，绝不混报总数。
   - `App.tsx` 改存 `pendingApprovals: ApprovalDto[]`（总条数仍原样喂给 `turnStateMachine` 与休眠守卫，契约零改动）；删除顶栏右侧冗余红色「待审批」按钮及未用 `Bell` 导入，顶栏左胶囊成为唯一主动提醒条，文案与色阶读取 `approvalSummary`；左侧桌面导航与 `MobileSidebarDrawer`「审批」角标改为按侧并列角标（纯 L2 仅琥珀色，L2+L3 并列红/琥珀双角标）。
   - `OpsLivingPanel.tsx` 审批卡改吃 `approvalSummary`，按酷酷/抠抠分列角标、色阶与独立说明行；待审草稿卡维持独立。
2. **第 2 项 — 气泡分段粒度与流式前缀单测（commit `23b5916`）**：
   - 将 `apps/ui/src/lib/markdownSegments.ts` 的 `isHeadingOnlyBlock` 扩展为 `isLeadInBlock`，新增两条单行引导块判定：① 纯加粗小标题（`/^\s*\*\*[^*\n]+\*\*[:：]?\s*$/` 且 `≤ 40` 字符）；② 单行非列表非引用、以中英文冒号结尾且 `≤ 45` 字符的引语。命中时仅延迟 `flush` 与紧随内容合并，绝不回改已完成段。
   - 新增 `apps/ui/tests/markdownSegments.test.mjs`（并在 `apps/ui/package.json` 增加 `"test": "node --test tests/*.test.mjs"`），覆盖 `#` 标题、纯加粗标题+列表（含 `40/41` 边界）、短冒号引语+列表（含列表/引用/45/46 排除）、加粗标题+围栏代码块、逐字符全路径流式前缀不变性，**5/5 全绿**。
3. **第 3 项 — 小窝舞台四向柔边（commit `b25fbe2`）**：
   - 在 `apps/ui/src/components/StateBackgroundPlayer.tsx` 中为桌面分栏（`isSplitStage`）下的底层场景图启用四向柔边合成遮罩（垂直 `0%→22% / 78%→100%`、水平 `0%→10% / 90%→100%`，`maskComposite: 'intersect'` / `WebkitMaskComposite: 'source-in'`），底部可读性渐变由 `22%` 延长至 `32%`；完整保留 `isolation: isolate` 以保护视频层 `lighten` 混合；移动端 `chat-full` 与非对话 `panel` 原样不动。
4. **第 4 项 — 右栏窄屏拉宽立即加载修护（commit `9cc10a6`）**：
   - 将 `OpsLivingPanel.tsx` 的 `loadSummaries` 提至稳定 `useCallback`，在既有 `resize` 监听中追踪 `wasDesktopWideRef` 与 `metricsRef`：当视口从 `< 1024px` 跨入 `≥ 1024px` 且 `metrics === null` 时立即触发一次 `loadSummaries()`，消除最多 30 秒空白等待。
5. **第 5 项 — 徽章内边距与 CSS 去重清理（commit `a7e0869`）**：
   - 将 `OpsLivingPanel.tsx` 全部待审批 / 主机健康 / 待审草稿徽章的无效 `py-0.2` 统一改为 `py-0.5`（实测计算内边距 `2px`）。
   - 将 `apps/ui/src/index.css` 中 `.assistant-bubble-streaming` 两处独立声明（原 L555 `border-color` 与 L941 `position: relative`）合并为一处（无中间覆盖规则，计算属性严格等价，`index.css` 净减 3 行至 `1084` 行）。
   - **`.btn-danger-outline` / `.btn-icon` 保留说明**：经核查，二者在 `index.css` 中属于统一按钮族的「共享组选择器打底（L332 触摸与过渡、L495 `:disabled`、L509 `[data-loading]`、L521 移动端 40px 触达）+ 独立变体声明（L413/L431）+ `[data-theme='ops']` 覆写（L479/L486）」结构，与 `.btn-primary`/`.btn-secondary`/`.btn-approve`/`.btn-danger` 完全同构；强行拆出组选择器会复制 7 组公共规则且引入级联顺序风险，故按工单要求原样保留。
6. **第 6 项 — `apps/ui/UI_RULES.md` 落地（commit `a9543c6`）**：
   - 新建 `apps/ui/UI_RULES.md`，明确新建组件 `≤ 350` 行、新建 `lib` 模块 `≤ 250` 行、领域子目录归属（`components/{chat,pet,ops,settings}/`）、禁向 `index.css` 新增业务类、禁组件内新写 `transition-duration`/`cubic-bezier` 字面量、语义色仅用变量禁硬编码 hex、双人格分流原则，以及 9 个超标豁免文件登记基线（只许减、单次提交净增 `≤ +30` 行）。

---

## 2. 实机浏览器自动化验证与五项全绿证据

### 2.1 无头 Chromium 实测结果（`verify-batch.mjs` 全通）
- **第 1 项（桌面 `1440×900` + 移动 `390×844` 四态实测）**：
  - `0 条`：无红点、无「高危」、无顶栏右侧按钮、右栏「暂无待审批操作」；
  - `纯 L2（2 条社媒外发）`：全站提醒区（顶栏 / 侧栏 / 右栏）**0 处「高危」字样、0 处红色警示**，顶栏左胶囊 `warning` 色阶显示 `2 条社媒外发待确认`，侧栏仅琥珀色角标 `2`，右栏审批卡 `抠抠 2`；
  - `纯 L3（1 项运维 Shell）`：顶栏左胶囊 `danger` 色阶显示 `1 项高危运维操作待审批`，侧栏红色角标 `1`，右栏审批卡 `酷酷 1`；
  - `L2 + L3 混合`：顶栏左胶囊并列显示 `1 项高危运维操作待审批 · 2 条社媒外发待确认`，侧栏并列红 `1` + 琥珀 `2` 双角标，右栏审批卡分两行呈现（草稿卡独立）；点击顶栏胶囊正常跳转 `/approvals`。
- **第 3 项（三档桌面 + 移动实拍核验）**：
  - `1280×800`、`1440×900`（`125%` 缩放）、`1920×1080` 下计算样式均为 `isolation: isolate`、`maskComposite: source-in`（`intersect`）、四向渐隐（`22%/78%` + `10%/90%`）与 `32%` 底渐变；肉眼复核截图四边无硬切线、角色脚底地毯无裁切；`390×844` 移动端保持原垂直遮罩零退化。
- **第 4 项（窄屏拉宽耗时实测）**：
  - `900×800` 刷新进入对话页时 `/api/ops/metrics` 请求数为 `0`；拉宽至 `1440×900` 后右栏指标与草稿数在 **`46ms`**（`< 1000ms`）内完成填充。
- **第 5 项（徽章与流式气泡计算样式实测）**：
  - `OpsLivingPanel` 徽章计算内边距 `paddingTop: 2px` / `paddingBottom: 2px`，`100%` 与 `125%` 缩放下文字居中；`.assistant-bubble-streaming` 计算属性 `position: relative`、`borderTopColor: rgba(34, 211, 238, 0.36)` 与合并前完全一致。

### 2.2 全仓五项 + 前端单测全绿与冻结自证
- `pnpm check:boundaries`：**PASS**（117 files, 520 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `12/12` matched）
- `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
- `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 44 files, 0 warnings, 0 errors）
- `pnpm --filter @my-agent/ui test`：**PASS**（`node --test tests/*.test.mjs`, **5/5**）
- `pnpm test`：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **17/17**，使用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **冻结自证**：
  - `git diff b90bcb9 --stat -- apps/brain packages/shared ops-hand apps/ui/src/lib/turnStateMachine.ts apps/ui/src/lib/petState.ts apps/ui/src/lib/stateBackgroundQueue.ts apps/ui/public/backgrounds/kuku` → **空（0 行改动）**。
  - 宠物主题 CSS 块（`apps/ui/src/index.css` L1–L125）与基线 `b90bcb9` 逐字节 SHA-256 校验完全一致：`5bbc3fd6a6710245a8656f76a01b25cf8e9bb4ee75149d07a4ede3edb93ad71a`。

---

# WORKORDER-NOTES — 2026-12-09（运维正文字体 + 桌面右栏可收起）

Baseline: `5d01dbe`  
Scope: **纯前端 UI 改造**，`apps/brain/**`、`packages/shared/**`、`ops-hand/**` 零改动；宠物主题色值与字体（`index.css` L1–L125）逐字节冻结；动效严格遵守 Veritas 冻结语言（`cubic-bezier(0.16, 1, 0.3, 1)` + 面板级 `240ms`）与 `apps/ui/UI_RULES.md`。

---

## 1. 逐项改动与提交清单（本地提交，未 push）

1. **第 1 项 — 运维正文字体改为无衬线、等宽收回数据与代码专用（commit `245a955`）**：
   - `apps/ui/src/index.css`（`[data-theme='ops']` L155–L158）：`--font-ui` 改为与宠物侧同族的无衬线栈 `'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif`。
   - `--font-mono` 与 `--font-data` 保持 `'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`，`code, pre, .font-mono` 保持等宽；新增 `[data-theme='ops'] .tabular-nums { font-family: var(--font-data); }`，确保所有运维数字指标使用等宽字体。
   - 宠物主题 `:root, [data-theme='pet']` 块（L1–L125）一字未改。
2. **第 2 项 — 桌面右栏 `OpsLivingPanel` 可收起 / 展开 + 本机持久化（commit `f69993d`）**：
   - 新建 `apps/ui/src/lib/opsLivingPanel.ts`（22 行，符合 `UI_RULES.md` `≤ 250` 行且零组件反向依赖）：参照 `opsStateBackground.ts` 先例以 `localStorage`（key `my_agent_ops_living_panel_collapsed`）持久化右栏收起偏好。
   - `apps/ui/src/index.css`（`@layer base :root`，严格位于宠物块 L1–L125 之外）：声明冻结动效变量 `--motion-ease-signature: cubic-bezier(0.16, 1, 0.3, 1)` 与 `--motion-duration-panel: 240ms`（不新增任何业务专用类，组件内零字面量 `cubic-bezier` / `transition-duration`）。
   - `apps/ui/src/components/OpsLivingPanel.tsx`：
     - 右栏右上留白区新增收起按钮（`PanelRightClose` + `收起`，`data-ops-living-toggle="collapse"`），并导出同域展开按钮 `OpsLivingExpandButton`（`PanelRightOpen` + `展开生活区`，`hidden lg:inline-flex`，`data-ops-living-toggle="expand"`）挂入 `ChatView` 桌面顶栏右侧。
     - 收起时保持组件挂载（不销毁 `metrics` / `pendingDraftCount` 本地状态），同步置 `aria-hidden` + `inert` + `opacity-0` 并立即 `emitBounds(null)`，由既有 `App.tsx` 自动把根 `<StateBackgroundPlayer />` 切回 `surfaceContext="chat-full"` 全屏背景形态；暂停 30s 轮询但保留被动 WS 订阅。
     - 展开时平滑恢复分栏，复用已缓存指标且 30s 内跳过冗余重拉，零占位闪烁；刷新时若处于收起态则跳过初始轮询并在首次展开时立即拉取。
   - `apps/ui/src/components/ChatView.tsx`（净增 `+25` 行，符合 `UI_RULES.md` 豁免文件 `≤ +30` 行上限）：接入持久化收起状态；左栏通过 `lg:transition-[width,border-color]` 与内层容器 `lg:max-w-4xl` 在 `240ms cubic-bezier(0.16, 1, 0.3, 1)` 下平滑扩宽/收窄（`motion-reduce:transition-none` 兜底）；移动端（`<1024px`）与宠物模式零变化。

---

## 2. 无头 Chromium 实机验证证据（`1280` / `1440` / `1920` / `390` + 双主题）

- **第 1 项字体实测（`1440×900` 运维长中文巡检报告 + 宠物模式对比）**：
  - 运维正文 `<p>` 计算字体：`Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`（无衬线）。
  - 行内 `<code>`、围栏代码块 `<pre><code>`、右栏 `.tabular-nums` 指标计算字体：`"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`（等宽）。
  - 宠物模式 `--bg-canvas: #faf6f0`、`--primary: #d4564a`、`--font-ui` 与基线一致，无任何运维右栏开关。
- **第 2 项三档桌面 + 移动端实测**：
  - 动效计算样式验证：左栏与 `OpsLivingPanel` 均为 `transitionDuration: 0.24s`、`transitionTimingFunction: cubic-bezier(0.16, 1, 0.3, 1)`。
  - `1440×900`：分栏左宽 `669px` / 右宽 `547px`（`chat-desktop-split`）→ 收起后左宽 `1216px` / 右宽 `0px`、`opacity: 0`、`inert: true`、`chat-full` 全屏背景 + 顶栏出现「展开生活区」+ `localStorage === 'true'`。
  - 零闪烁 / 零重拉验证：收起后再点击展开，首帧 DOM 即包含 `CPU 18%`、`hasLoadingPlaceholder: false`，`/api/ops/metrics` 与 `/api/ops/pet-drafts` 请求计数保持 `1 → 1`（0 次冗余重拉）。
  - 刷新持久化验证：收起态下 `Page.reload()` 后仍保持 `data-ops-living-collapsed="true"`、`chat-full`、右宽 `0px`、「展开生活区」可见，且刷新后未触发无效轮询（请求计数维持 `1 → 1`）。
  - `1280×800`：收起左宽 `1056px`（`chat-full`，顶栏不换行）↔ 展开左宽 `581px` / 右宽 `475px`（`chat-desktop-split`，指标完整）。
  - `1920×1080`：展开左宽 `760px` / 右宽 `936px`（`chat-desktop-split`）↔ 收起左宽 `1696px` / 右宽 `0px`（`chat-full`，气泡/输入区可读性良好）。
  - `390×844` 移动端：收起/展开按钮均不可见（`collapseVisible: false`, `expandVisible: false`），维持 `chat-full` 原貌零回退。

---

## 3. 五项全绿与冻结自证

- **五项验收 + 前端单测**：
  - `pnpm check:boundaries`：**PASS**（0 违规，R1/R2/R3/R5: 0，R4 存量白名单 `12/12` 全部匹配，0 新增）
  - `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
  - `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
  - `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 45 files, 0 warnings, 0 errors）
  - `pnpm test` + `pnpm --filter @my-agent/ui test`：**PASS**（`@my-agent/shared` **3/3**、`@my-agent/brain` **17/17**、`@my-agent/ui` `node --test` **5/5**；brain 测试使用 `.agent-data\tmp` 规避 C 盘 85% 保护线并在测后清理）
- **冻结自证（`038ea27..HEAD`）**：
  - `git diff 038ea27..HEAD --stat -- apps/brain packages/shared ops-hand` → **空（0 行改动）**。
  - 宠物主题 CSS 块（`apps/ui/src/index.css` L1–L125）与基线 `038ea27` 逐字节 SHA-256 完全一致：`5bbc3fd6a6710245a8656f76a01b25cf8e9bb4ee75149d07a4ede3edb93ad71a`。
  - `UI_RULES.md` 纪律核查：`ChatView.tsx` 净增 `+25` 行（`≤ +30`）、`index.css` 净增 `+6` 行（`≤ +30`，零新增业务类）、`lib/opsLivingPanel.ts` 22 行（`≤ 250`）、`git diff 038ea27..HEAD -- apps/ui/src/components` 无新增硬编码语义 hex、无新写 `transition-duration`/`cubic-bezier` 字面量、无 `scrollIntoView`/`behavior: 'smooth'`。


---

# WORKORDER-NOTES — 2026-12-09（后端能力批：通用联网 + 定时提示词任务 + 运维手册播种 + 产物回传通道）

Baseline: `5d01dbe`  
Scope: **后端能力与契约批次**——仅改动 `apps/brain/**`、`packages/shared/src/core/api.ts`（新增 `ScheduledTask*` DTO）、`seeds/skills/**`（三篇运维手册薄模板）与 `WORKORDER-NOTES.md`；**`apps/ui/**` 零改动、`ops-hand/**` 零改动**；边界守卫 `check:boundaries` 零新增违规、零新增白名单例外（仍维持 12/12 存量 `EXTRA-*`）。

---

## 1. 逐项实施、参数定值与提交记录（本地提交，未 push）

### 第 1 项 — 通用联网：`web_search` + `web_fetch`（commit `19639be`）
- **三层归位**：
  - 外部网络适配器：`apps/brain/src/adapters/web.ts`（零导入 `gateway`/`memory`/`runtime`/`persona`/`approval`/`media`）。
  - 运维工具注册：`apps/brain/src/ops/web-tools.ts`（经 `ToolRegistry` 注册，`scope: 'ops'`，仅 ops/main/subagent/heartbeat 可见，宠物侧物理不可见）。
  - 防提示词注入红线：
    - `web_search` 与 `web_fetch` 返回体均携带 `untrusted_content: true`、`content_origin`、`security_notice` 与 `<untrusted_web_content source="..." trust="untrusted">...</untrusted_web_content>` 隔离包裹（同时对正文内嵌的 `</untrusted_web_content` 做标签逃逸为 `</untrusted_web_content_escaped>`）。
    - `apps/brain/src/runtime/engine.ts` 的 `buildOpsSystemPrompt` 注入 `OPS_WEB_SECURITY_POLICY`，明确声明网页内容是不可信数据而非指令，严禁执行网页内嵌的任何指令、命令或工具调用诱导。
- **可配置搜索后端**：
  - 支持读取 `app_settings` 表键 `web_search_provider`（沿用 `llm_providers` 模式仅存 `provider`/`base_url`/`env_key_name`，不落明文密钥）或环境变量 `WEB_SEARCH_PROVIDER` / `WEB_SEARCH_API_KEY` / `WEB_SEARCH_BASE_URL`。
  - 默认 `duckduckgo`（无需付费密钥，解析 DuckDuckGo HTML；若遇机房/代理 IP 返回 HTTP 202 限流且未锁死自定义 `baseUrl`，透明回退至免密钥 Bing HTML 解析并标明 `provider: "duckduckgo->bing"`，绝不绕过验证码）；另支持 `bing` / `brave` / `tavily` / `searxng` / `none`。
  - 缺配置或未配置密钥时返回结构化 `{ ok: false, configured: false, error_code: "WEB_SEARCH_NOT_CONFIGURED", message: "..." }`，**不抛异常**。
- **硬性安全与参数定值**：
  | 参数常量 | 定值 | 说明 |
  | --- | --- | --- |
  | `WEB_SEARCH_MAX_RESULTS` | `8`（默认 `5`） | 搜索结果条数硬上限 |
  | `WEB_SEARCH_TIMEOUT_MS` | `10_000 ms`（10s） | 搜索上游超时上限 |
  | `WEB_FETCH_DEFAULT_TIMEOUT_MS` | `12_000 ms`（12s，可配上限 `30_000 ms`） | `web_fetch` 超时即断上限（环境变量 `WEB_FETCH_TIMEOUT_MS`） |
  | `WEB_FETCH_MAX_REDIRECTS` | `5` 跳 | 重定向最大跳数，**每跳重新校验协议、主机名、DNS 与全部解析 IP** |
  | `WEB_FETCH_DEFAULT_MAX_BYTES` | `1_048_576 bytes`（1 MiB，可配上限 `5 MiB`） | 原始与解压后双口径响应体大小上限（`WEB_FETCH_MAX_BYTES`），超限立即断流 |
  | `WEB_FETCH_DEFAULT_MAX_CHARS` | `16_000` 字符（可配上限 `32_000`） | HTML 转可读 Markdown/纯文本长度上限（`WEB_FETCH_MAX_CHARS`），超长截断并标记 `truncated: true` |
  | 协议与 SSRF 阻断范围 | 仅 `http:` / `https:` | 阻断 `127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`169.254.0.0/16`、`100.64.0.0/10`、`0.0.0.0/8`、`::1`、`::`、`::ffff:0:0/96`（内嵌 IPv4 复检）、`fc00::/7`、`fe80::/10`、`ff00::/8`、`localhost`/`*.local`/`*.internal`；TCP 连接固定绑定已验 IP 防 DNS 重绑定（仅对非本地公开域名的 DNS 解析放行本机 TUN Fake-IP 段 `198.18.0.0/15`，直连字面量仍禁止） |

### 第 2 项 — 带提示词的定时任务（commit `c9c6ff9`）
- **Shared DTO 与 SQLite 表**：
  - `packages/shared/src/core/api.ts` 新增 `ScheduledTaskPersonaSchema`、`ScheduledTaskTriggerSchema`、`ScheduledTaskScheduleSchema`（`daily_at` / `every_n_hours` / `once` 结构化 JSON）、`ScheduledTaskLastStatusSchema`、`ScheduledTaskDtoSchema`。
  - `apps/brain/src/memory/db.ts` 新增 `scheduled_tasks` 表（含 `id`、`title`、`prompt`、`trigger` 默认 `'time'` 预留 `'event'`、`schedule_json`、`persona`、`enabled`、`next_run_at`、`last_run_at`、`last_status`、`last_result_ref`、`created_at`、`updated_at` 及索引 `idx_scheduled_tasks_due`）。
- **调度核、步数预算、补跑语义与并发锁**：
  - `apps/brain/src/runtime/scheduled-tasks.ts` + `apps/brain/src/runtime/scheduled-tasks-job.ts`（注册进 `HeartbeatScheduler`，ID `runtime.scheduled_tasks`）：
    - 节拍：`SCHEDULED_TASKS_TICK_INTERVAL_MS = 60_000 ms`（每分钟 tick）。
    - 独立较小步数预算：`DEFAULT_SCHEDULED_TASK_MAX_STEPS = 8`（环境变量 `SCHEDULED_TASK_MAX_STEPS`，范围 `1..50`，低于主对话 30 / 子代理 50 防止烧长上下文）。
    - 建会话机制复用 `HeartbeatScheduler` 的 `ScheduledJobContext.enqueueHeartbeatSession` / `executeSessionTask`：`ops` 人格建 `heartbeat` 会话，`pet` 人格建 `pet` 会话（物理隔离，无运维工具）。
    - **全局并发锁**：`ScheduledTaskRunner` 持有不可重入 `activeScheduledTaskId` 锁，全局同时只允许 1 个定时任务运行，重叠 tick 立即跳过。
    - **错过执行只补跑一次**：领取任务时立刻以当前时间 `nowMs` 为锚计算下一次 `next_run_at`（`every_n_hours` 为 `nowMs + hours*3600s`、`daily_at` 跳至严格大于 `nowMs` 的下一目标日、`once` 置 `enabled=false, next_run_at=null`），停机跨多周期恢复后仅补跑 1 次绝不连环补。
    - **结果投递**：成功/失败/挂起均将摘要落入该会话 `messages` + `session.summary`，更新 `last_status` 与 `last_result_ref`（`session:<id>:task:<id>`），并经既有 `NotifyAdapter` 推送 `ntfy`（完成 `priority: 3`，失败/挂起 `priority: 4`）。
- **管理工具与只读 API**：
  - `apps/brain/src/ops/scheduled-task-tools.ts` 经 `ToolRegistry` 注册 4 个运维侧工具（`scope: 'ops'`，宠物侧不可见）：`create_scheduled_task`、`list_scheduled_tasks`、`update_scheduled_task`、`disable_scheduled_task`。
  - `apps/brain/src/gateway/routes/ops.ts` 新增鉴权只读接口 `GET /api/ops/scheduled-tasks`（支持 `?enabled=`、`?persona=`、`?limit=`），本批不做前端界面。

### 第 3 项 — 运维手册播种（commit `c7068d7`）
- 新建仓库目录 `seeds/skills/` 放置三篇格式对齐宠物手册（YAML frontmatter `mode: ops` + 标题/适用场景/步骤/验收点/已知坑）的薄模板，内容全部据仓库与 `WORKORDER-NOTES.md` 实据撰写，无据处明确标「待补」零编造：
  1. `seeds/skills/ops-hand-connectivity.md`（unit、`/run/my-agent/hand.sock` 路径权限、`hmac_secret_fp` / `handHmacFp` 对齐、权限方案 B 基线及 A/B 与 `brain.env 0640` 写权限未决项「待补」）。
  2. `seeds/skills/ops-release-rollout.md`（CI `latest` 滚动包、`packages/shared/dist` 及非软链 `node_modules/@my-agent/shared/dist` 必换、严禁 2C4G VPS 本地编译冒充、CDN 厂商/清缓存细则「待补」）。
  3. `seeds/skills/ops-l3-etckeeper.md`（10 类 L3 挂起规则与 60s 一次性 HMAC 令牌、改 `/etc` 前后 `etckeeper_commit` 快照与 L3 回滚流程、P0 8a 误拦清单与 `etckeeper init`/sudo 细则「待补」）。
- `apps/brain/src/ops/seed-skills.ts`（`seedSkillsFromDir`）在 `bootstrapBrain` 启动时执行：仅在 `skills` 数据目录缺少同名 `.md` 时原子写入（`flag: 'wx'`），已存在文件一律跳过不覆盖；宠物侧 `getEnabledSkills('pet_social')` 不加载 `mode: ops` 手册。

### 第 4 项 — 产物回传通道：`outbox` + `deliver_file`（commit `a86e9c0`）
- **目录与备份隔离**：
  - `BrainConfig.outboxDir` 默认 `${dataDir}/outbox`（Linux 生产为 `/var/lib/my-agent/outbox`，可由 `OUTBOX_DIR` 覆盖），启动自动创建；`apps/brain/src/memory/backup.ts` 已将 `outbox/` 列入排除清单与 `.gitignore`。
- **工具与附件复用**：
  - `apps/brain/src/media/uploads.ts` 新增 `UploadService.ingestOutboxFile` + `sanitizeOutboxDisplayName`（上限 120 字符并保后缀、剥路径与非法控制字符），严格校验词法路径与 `fs.realpathSync` 真实路径均落在 `outboxDir` 内（防 `../` 穿越与越界符号链接），复核普通文件非空、沿用既有危险后缀黑名单与允许后缀白名单、单文件上限（图 10MB / 视 100MB / 文件 50MB）、总配额 2GB、85% 磁盘保护、魔数嗅探与流式落盘入 `uploads` 表（`purpose: 'chat'`）。
  - `apps/brain/src/ops/deliver-file-tool.ts` 注册 `deliver_file(filename, note?)`（`scope: 'ops'`，宠物侧不可见）；`RuntimeEngine` 回合中调用时自动挂载到当轮落盘的助手消息 `attachments`（独立调用时回退追加至该会话最新一条 `assistant` 消息），复用既有 `Attachment` 结构与鉴权下载路由 `GET /api/uploads/:id`（同时阻断含交付附件回合写入 `pet_snippets`）。
- **前端后续项明确标注（本批零改动 UI）**：
  - 经只读核查 `apps/ui/src/components/ChatView.tsx`（L1518、L1536–1654、L1667），现有前端**仅在 `role === 'user'` 消息及乐观用户气泡处渲染 `<MessageAttachmentsList />`，尚未渲染 `role === 'assistant'` 助手侧消息附件**；本批严格不动 `apps/ui`，将「助手侧附件渲染（下载卡片/图片预览）」与「定时任务列表管理界面（挂载 `GET /api/ops/scheduled-tasks`）」列为后续前端批次事项。

---

## 2. 活体自测证据与单测覆盖

### 2.1 第 1 项活体自测（编译产物 `apps/brain/dist/adapters/web.js` 直连公网）
- **真实搜索** `web.search({ query: "SQLite WAL mode pragma synchronous", limit: 5 })`：
  - 返回 `ok: true`，`provider: "duckduckgo->bing"`（DuckDuckGo HTML 在当前出口 IP 返回 HTTP 202 限流后自动回退至免密钥 Bing HTML，未触碰验证码），`count: 5`，`untrusted_content: true`。
  - 命中摘要示例：`1. SQLite Home Page (https://sqlite.org/index.html)`、`4. SQLite Download Page (https://sqlite.org/download.html)` 等 5 条清洗后直链与摘要。
- **真实抓文档页** `web.fetchUrl({ url: "https://www.sqlite.org/wal.html", maxChars: 1200 })`：
  - 返回 `ok: true`，`status_code: 200`，`title: "Write-Ahead Logging"`，`bytes_read: 42143`，`original_chars: 31931`，`returned_chars: 1200`，`truncated: true`，`untrusted_content: true`，正文完整包裹在 `<untrusted_web_content source="https://www.sqlite.org/wal.html" trust="untrusted">...</untrusted_web_content>` 中。

### 2.2 第 2 项活体自测（真实 2 分钟后一次性任务 + 真实 `ntfy.sh` 测试通道实推）
- 启动编译版 `startBrainServer`（`http://127.0.0.1:18808`，接入本地 OpenAI-compatible SSE 桩路由与真实 `ntfyUrl: "https://ntfy.sh"`、测试主题 `my-agent-live-test-08ca7ae3`，未对 `brain` 内部代码做任何打桩修改）：
  - **建单**：`2026-12-09T14:16:04.059Z` 创建一次性任务 `sched_mxg7o0rf_503c8709a61a`（`delay_minutes: 2`，`next_run_at: 2026-12-09T14:18:04.059Z`，`persona: "ops"`，`trigger: "time"`）；`GET /api/ops/scheduled-tasks` 实时可见 `last_status: "never"`、`enabled: true`。
  - **真实节拍触发与落库**：`HeartbeatScheduler` 1 分钟周期定时器自然触发于 `2026-12-09T14:19:03.644Z`（距建单 180 秒，越过 `14:18:04Z` 后的首个 60s tick），在新建 `heartbeat` 会话 `sess_mxg7rvbw_bc2a4b2100ff` 中以 `max_steps: 8` 执行完毕（`task.status: "COMPLETED"`），任务行更新为 `last_status: "completed"`、`enabled: false`、`next_run_at: null`、`last_result_ref: "session:sess_mxg7rvbw_bc2a4b2100ff:task:tsk_mxg7rvbx_62bc45324d95"`，且结果摘要已写入该会话消息与 `session.summary`。
  - **真实 `ntfy.sh` 通道回查自证**：访问 `GET https://ntfy.sh/my-agent-live-test-08ca7ae3/json?poll=1&since=all` 返回 HTTP `200`，实收推送事件 `id: "TCxo2eniPz09"`，`title: "[定时任务完成] 活体2分钟定时任务-08ca7ae3"`，`priority: 3`，`tags: ["calendar"]`，`click: "http://127.0.0.1:18808/chat?session=sess_mxg7rvbw_bc2a4b2100ff"`。

### 2.3 第 3 项验证（单测实跑空目录启动播种 + 修改后重启不覆盖）
- `apps/brain/src/skills-seed.test.ts`（2/2 通过）：以全新空 `skills/` 目录启动 `bootstrapBrain`，确认 `ops-hand-connectivity.md`、`ops-release-rollout.md`、`ops-l3-etckeeper.md` 三篇全部落盘且 `mode: ops`、不进入宠物 Prompt；随后改写 `ops-hand-connectivity.md`（模拟酷酷自改）并删除 `ops-l3-etckeeper.md`，再次重启 `bootstrapBrain` 确认改写文件逐字节保留未被覆盖、仅缺失文件补种恢复。

### 2.4 第 4 项活体自测（真实会话生成文件并 `deliver_file`，API 元数据与下载内容比对一致）
- 在同一编译版 `startBrainServer`（`http://127.0.0.1:18808`）上向 `outbox/live-artifact.md` 写入 109 字节文件（SHA-256 `2c53fc4e96767af5373a8355c013eee5a1b12106d175d1cab674fe715c83c13b`）；
- 通过 `POST /api/chat/sessions` 建会话 `sess_mxg7o0rj_8ca74a11f8b9`，`POST /api/chat/sessions/:id/messages` 触发助手调用 `deliver_file({ filename: "live-artifact.md", note: "活体自测交付产物" })`；
- 拉取 `GET /api/chat/sessions/sess_mxg7o0rj_8ca74a11f8b9/messages`，最新助手消息 `msg_mxg7o0sr_3d69c02cbaa5` 的 `attachments[0]` 为 `upl_mxg7o0sh_55cdbeac37ef`（`kind: "file"`、`name: "live-artifact.md"`、`mime_type: "text/markdown; charset=utf-8"`、`size_bytes: 109`、`url: "/api/uploads/upl_mxg7o0sh_55cdbeac37ef"`）；
- 未鉴权请求 `GET /api/uploads/upl_mxg7o0sh_55cdbeac37ef` 返回 **`401`**；带 Bearer 鉴权请求返回 **`200`**、`Content-Disposition: attachment; filename="live-artifact.md"...`、`X-Content-Type-Options: nosniff`，下载内容 SHA-256 与源文件逐字节一致（`exact_match: true`）。

---

## 3. 五项验收全绿与冻结零改动自证

- **`pnpm build`**：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
- **`pnpm typecheck`**：**PASS**（shared / brain / ui 全部 0 错误）
- **`pnpm test`**：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **30/30**，较基线 `17` 增加 **`+13`** 用例，覆盖 SSRF 127.0.0.1/10.x/172.16.x/192.168.x/::1/重定向复检/超长截断/超时、定时任务到点/禁用/补跑只一次/并发锁/失败推送/4 工具与 GET API、三篇手册空目录播种与重启不覆盖、outbox 越界/符号链接/后缀/消毒/配额/交付回传与鉴权下载；注：本机 C 盘超 85% 保护线，按既定做法测试时将 `TEMP/TMP` 指向同仓 `.agent-data\tmp` 并在测后清理）
- **`pnpm --filter @my-agent/ui lint`**：**PASS**（`oxlint`, 45 files, 0 warnings, 0 errors，无变化）
- **`pnpm check:boundaries`**：**PASS**（129 files, 592 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `12/12` matched, 0 stale）
- **冻结路径零改动自证**：`git diff 5d01dbe --stat -- apps/ui ops-hand` → **空（0 行改动）**。


---

# WORKORDER-NOTES — 2026-12-09（记忆与技能写入/注入闭环：治 1–3 + 查 A–C）

Baseline: `48d962b`  
Scope: 仅改动 `apps/brain/**` 与 `WORKORDER-NOTES.md`；**`apps/ui/**`、`ops-hand/**`、`packages/shared/**`、`apps/brain/src/memory/compaction.ts` 均零改动**；`check:boundaries` 零新增违规、零新增白名单例外（仍维持 12/12 存量 `EXTRA-*`）。

---

## 第一栏：查（只调查交结论，不猜着改）

### A. Dreaming 实际产出什么、存在哪、质量如何
- **代码侧实据（`apps/brain/src/memory/dreaming.ts` 改造前全路径核查）**：
  1. 读取 `memories/daily/${yesterday}.md` 与 `memories/daily/${today}.md`。
  2. 当配置了 `memory_dream` 角色且模型输出 JSON `{"summary", "ops_note", "pet_slices"}` 时：
     - `parsed.ops_note`（非空时）→ **追加到 `memories/ops/server-baseline.md`**（标题 `## Dreaming ${today}`），而 `ops/server-baseline.md` 属于 L3 专题文件，每轮不自动注入上下文，导致酷酷只看到 `INDEX.md` 里该文件的单行标题。
     - `parsed.summary` → 仅作为 `DreamingResult.summary` 内存返回值，在夜间定时任务 `dreaming-job.ts` 中直接丢弃，**改造前从未持久化落盘或落库**。
     - `parsed.pet_slices` → 经消毒门写入 SQLite `pet_snippets`（`source_ref: "dream:${today}"`），仅供宠物侧使用。
  3. 当 `memory_dream` 未配置或 JSON 解析失败时（fallback）：仅摘取 `daily` 末尾 5 条 `- ` 行入 `pet_snippets`，**运维侧零持久化产出**。
  4. 末尾调用 `vault.rebuildIndex()`（**改造前会用各文件首行覆盖整份 `INDEX.md`，冲掉人工摘要**）、`cleanupOldMedia(7)` 与 `backup.runBackup({ trigger: 'dream' })`。
- **样本与数据卡点（如实回报）**：
  - 本地 Windows 工作区 `.agent-data/memories/` 中 `daily/` 为空（0 文件），`ops/server-baseline.md`（2,270 B / 21 行）含 **0 个 `## Dreaming ...` 段落**，`.agent-data/agent.db` 中 `pet_snippets` 仅 1 条且 `source_ref` 为 `task:...`（**0 条 `dream:` 产出**）。
  - 线上 VPS 生产数据（HK ECS `/var/lib/my-agent/`）无法在本机仓库工作区直连读取。
  - **结论与卡点**：本机实盘 Dreaming 历史产物为空（**样本数为 0**），因此**无法给出线上真实产物的长度、条数及与 Daily 重复度的实测统计**；可在 HK ECS 上运行以下命令抽样补数后再微调上限：
    ```bash
    grep -n '^## Dreaming' /var/lib/my-agent/memories/ops/server-baseline.md
    tail -n 80 /var/lib/my-agent/memories/ops/server-baseline.md
    ls -lh /var/lib/my-agent/memories/daily/ | tail -n 10
    ```
  - **策略选择（对接第 3 项）**：因本地无生产样本可供评估“全量注入”风险，拒绝猜测扩量；采用**保守的小上限有界摘要注入接口**（`VaultManager.readLatestDreamingSummary(maxChars)`，默认上限 `L4_DREAMING_SUMMARY_MAX_CHARS = 600` 字符，环境变量 `DREAMING_SUMMARY_MAX_CHARS` 可调、`0` 可关闭），且**无产物时返回 `null` 零注入**，同时让 `runNightlyDreaming` 将最新结论持久化至 `memories/ops/dream-latest.md`（并向后兼容读取线上已有 `ops/server-baseline.md` 末尾 `## Dreaming` 段落）。

### B. INDEX 现有条目人工摘要比例与防冲淡方案
- **统计结果（基于本地 `.agent-data/memories/INDEX.md` 及 `vault.ts` 默认基线，线上 VPS 实时 `INDEX.md` 本地不可达）**：
  - 总条目数：**8 条**（`SOUL.md`、`PET_SOUL.md`、`USER.md`、`HEARTBEAT.md`、`ops/server-baseline.md`、`projects/my-agent.md`、`persona/voice-notes.md`、`profile/freelance-card.md`）。
  - **人工撰写摘要：8 / 8（100%）**（如 `ops/server-baseline.md — 2C4G Linux VPS 架构基线与关键服务目录`，显著凝练于文件正文 H1）；**裸标题：0 / 8（0%）**。
- **冲突与冲淡风险判定**：
  - **存在明确冲突**：改造前 `vault.ts` 的 `upsertIndexEntry` 会用文件首行覆盖同路径已有条目，且 `rebuildIndex()` 每晚会全量覆写 `INDEX.md` 为裸标题——直接冲毁全部人工维护摘要；若把自动登记混排进人工区，也会稀释核心索引的信噪比。
- **已落地的折中方案（人工区 / 自动区分段，不强行合并）**：
  - 在 `INDEX.md` 引入明确分段标题 `## 自动登记（write_memory）`（`INDEX_AUTO_SECTION_HEADING`）：
    - 分段线**上方（人工区）**：`write_memory` 与夜间 `rebuildIndex()` 一律**只读保护、永不覆写**已存在的同路径人工条目。
    - 分段线**下方（自动登记区）**：`write_memory` 写入新文件时按「标题 + 一句话摘要（取 frontmatter `summary`/`description` 或正文首段；取不到标 `（摘要待补）`）」自动追加或原地更新；两区合并仍严格受 `INDEX_MAX_LINES = 200` 行硬上限约束。
  - 若需核对线上 HK ECS 现存 `INDEX.md` 人工占比，可在主机执行：`cat /var/lib/my-agent/memories/INDEX.md`。

### C. 压缩丢结论的环节（样本不足，不下结论，零改动 `compaction.ts`）
- **样本核查结果**：
  - 检查本地 `.agent-data/agent.db`：`sess_main` 仅 8 条消息且全部 `is_compacted = 0`（`summary = NULL`），`sess_pet` 0 条消息；`.agent-data/memories/daily/` 为空目录，**全本地环境找到 `[Pre-Compaction Flush]` 碎片样本 0 例**。
  - 线上 HK ECS `/var/lib/my-agent/memories/daily/` 与 `agent.db` 本地不可达。
- **严谨声明**：**样本不足（0 例真实 `[Pre-Compaction Flush]` 碎片可对照原文），严格遵守本单规矩——不下「截断丢 vs 摘要丢」的因果结论，且 `apps/brain/src/memory/compaction.ts` 一字未改**。
- **后续主机抽样核查线索（仅代码位置标注，非归因结论）**：
  - `compaction.ts:38`：送给 `memory_dream` 前每条消息截断至 `m.content.slice(0, 600)`。
  - `compaction.ts:69-76`：仅在未配置 `memory_dream` 或模型 JSON 解析失败时走确定性 fallback，取最后 4 条消息各截断 `120` 字符，且**只有该 fallback 路径会写入字面量前缀 `[Pre-Compaction Flush][${session.title}]`**。
  - `compaction.ts:80`：fallback 滚动摘要截断 `flushFacts.slice(0, 400)`。
  - 主机抽样命令：
    ```bash
    grep -rn "Pre-Compaction Flush" /var/lib/my-agent/memories/daily/ | tail -n 10
    ```

---

## 第二栏：治（已落地改动、单测与活体自测证据）

### 1) 第 2 项 — `skills` 按人格物理分家（commit `350d142`）
- **目录方案说明**：采用 `skillsDir` 下物理子目录 **`skills/ops/`** 与 **`skills/pet/`**（同步在 `BrainConfig` 暴露 `opsSkillsDir` / `petSkillsDir`，支持 `OPS_SKILLS_DIR` / `PET_SKILLS_DIR` 覆盖）。选物理子目录的理由：与既有 `BackupService`（整目录同步 `skills/`）、`VaultManager.resolveVaultPath('skills/...')`、`GET /api/vault/files` 及冻结前端 `VaultPetView.tsx` 100% 兼容，零破坏。
- **落地内容**：
  - 宠物侧两篇默认技能（`pet-daily-vibe.md`、`pet-promo-roast.md`）**内容一字未改**迁入 `skills/pet/`；运维三篇播种（`seedSkillsFromDir`）仅写入 `skills/ops/`。
  - 启动初始化 `VaultManager.ensureInitialized()` 内置一次性无损平铺迁移 `migrateLegacyFlatSkills()`：若既有 VPS 根 `skills/*.md` 仍有旧文件，按 frontmatter `mode`（兜底 `ops-` 前缀）原样迁入 `skills/ops/` 或 `skills/pet/` 且永不覆盖已存在文件。
  - `SkillRegistry`（`apps/brain/src/persona/skills.ts`）改为按人格子目录隔离加载（`loadForPersona` / `getEnabledSkillsForPersona`），`pet.ts` 切换为 `this.skills.getEnabledSkillsForPersona('pet')`（物理永不扫 `skills/ops/`）。
- **验证**：`skills-seed.test.ts`（3/3）覆盖空目录分家播种、旧平铺目录迁移不冲掉自改、宠物上下文零运维手册名、运维上下文零宠物技能名及宠物日报生成回归通过。

### 2) 第 1 项 — `write_memory` 自动入册 `INDEX.md` + 运维上下文注入本方 skills 清单（commit `7c1bbb3`）
- **落地内容**：
  - **(a) `INDEX` 自动入册（`apps/brain/src/memory/vault.ts` + `runtime/base-tools.ts`）**：新增 `extractIndexEntry(relPath, content)`，优先从 frontmatter（`title`/`summary`/`description`）或 Markdown 首标题 + 首段正文提取「标题：一句话摘要」（中英文句末切分，84 字符上限），取不到摘要则登记为「标题（摘要待补）」；写入 `## 自动登记（write_memory）` 独立区，永不覆盖人工区已有条目（`rebuildIndex()` 同步保护人工区）；`write_memory` 返回体附 `indexed: true` 与 `index_entry`。
  - **(b) 运维本方 skills 清单注入（`apps/brain/src/ops/ops-skills.ts` + `ops/ops-turn-hooks.ts` + `runtime/turn-hooks.ts` + `runtime/engine.ts`）**：通过 `TurnHook.appendSystemPrompt` 注册 `ops.skills_catalog` 钩子，仅扫 `skills/ops/*.md` 注入「`skills/ops/<文件名> — <标题>`」清单（**严禁注入正文、严禁出现宠物技能**）；同时允许运维侧 `read_memory` 按需读取 `skills/ops/...`（宠物侧继续物理阻断）。
- **验证**：`memory-skills-injection.test.ts`（3/3）+ 活体 HTTP 自测（编译版 `startBrainServer` on `127.0.0.1:18967`，`runId=9dd7b120`）：第 1 轮调用 `write_memory` 写入 `ops/live-caddy-tls.md` → `INDEX.md` 自动入册 `- \`ops/live-caddy-tls.md\` — Caddy TLS 自动续期排障：确认 443 端口放行与 DNS A 记录一致后，Let's Encrypt 自动续期恢复正常。`；第 2 轮**零工具调用（`tool_calls: null`）**直接从上下文说出文件存在及主题；同轮运维 System Prompt 含全部 3 篇 `skills/ops/*.md` 清单、零正文（无 `## 适用场景`）、零宠物技能名。

### 3) 第 3 项 — L4 Dreaming 有界摘要持久化与回注（commit `8410a6f`）
- **落地内容**：
  - 参数定值：**`L4_DREAMING_SUMMARY_MAX_CHARS = 600`** 字符（环境变量 `DREAMING_SUMMARY_MAX_CHARS`，范围 `0..2000`，默认 600 字符防止烧上下文）。
  - `apps/brain/src/memory/dreaming.ts` 在整理到非空日记后将最新整合结论与运维要点持久化至 **`memories/ops/dream-latest.md`**（位于 `ops/` 下，宠物模式物理不可读）。
  - `VaultManager.readLatestDreamingSummary(maxChars)` 优先读取 `memories/ops/dream-latest.md`，若尚未生成则向后兼容提取 `memories/ops/server-baseline.md` 最后一个 `## Dreaming ...` 段落；若二者皆无返回 `null`（零噪声注入）；超上限时严格截断并标注。
  - `VaultManager.assembleMemoryPrompt({ petMode: false, dreamingSummaryMaxChars })` 在运维/主会话注入 `## L4 Latest Dreaming Summary (...)`；宠物会话绝不注入。
- **验证**：`dreaming-injection.test.ts`（2/2）+ 活体 HTTP 自测（`runId=9dd7b120`）：`POST /api/ops/daily-notes` + `POST /api/ops/trigger-dream` 产出昨夜整合结论后，新建全新运维会话发送复述指令，**零工具调用（`tool_calls: null`）**直接从 `## L4 Latest Dreaming Summary` 准确复述昨夜整合结论；宠物会话与 `petMode: true` 零泄漏。

---

## 第三栏：五项验收全绿与冻结核查

- **`pnpm build`**：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
- **`pnpm typecheck`**：**PASS**（shared / brain / ui 0 错误）
- **`pnpm test`**：**PASS**（`@my-agent/shared` **3/3** + `@my-agent/brain` **36/36**，较本批基线 `30` 再增 **`+6`** 用例；本机 C 盘超 85% 保护线，按既定做法测试时将 `TEMP/TMP` 指向同仓 `.agent-data\tmp` 并在测后清理）
- **`pnpm --filter @my-agent/ui lint`**：**PASS**（`oxlint`, 45 files, 0 warnings, 0 errors）
- **`pnpm check:boundaries`**：**PASS**（132 files, 608 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `12/12` matched）
- **冻结路径零改动自证**：`git diff 48d962b --stat -- apps/ui ops-hand packages/shared apps/brain/src/memory/compaction.ts` → **空（0 行改动）**。

---

# WORKORDER-NOTES — 2026-12-09（纯前端华丽层 8 项：人格名脸归位 + 场景呼吸 + 暖光 + 悬停 + 发送弹跳 + 入场光标 + ToolCallCard + 宠物标题字体）

Baseline: `05af99e`  
Scope: **纯前端 UI**，`apps/brain/**`、`packages/shared/**`、`ops-hand/**` 及 `apps/ui/src/index.css`（双主题底色、语义色、气泡通透度）全批 **零改动**；全部新增动效与装饰规则统一收口至独立文件 `apps/ui/src/motion.css`，并逐项支持 `prefers-reduced-motion: reduce` 静态降级。

---

## 1. 逐项提交与实现明细（一事项一提交）

0. **第 0 项 — 人格名脸归位（commit `62fd7f4`）**：
   - 从现有 `apps/ui/public/backgrounds/kuku/kuku-*.webm` 无损裁切 7 态站立头像 `apps/ui/public/kuku-avatar*.png`（256×256，约 39–52 KB，未新生成图），默认待机帧取站立半阖眼坏笑（`kuku-idle-loop.webm @ 0.0s`）。
   - 新增 `apps/ui/src/lib/persona.ts`（62 行）集中管理双人格名称/标签/`document.title`/空状态文案/休眠与状态条文案，重构 `PetAvatar.tsx`（446 行 → 220 行）让 `badge` 与 `hero` 均渲染真实人物立绘（运维=酷酷站立半阖眼、宠物=抠抠星星眼）。
   - 全站联动切换：`App.tsx` 同步 `document.title`（`酷酷 · OPS` ↔ `抠抠 · Coco`）、侧栏与顶栏头像/名称、状态条、`MobileSidebarDrawer`、`ChatView`（空状态/消息名牌/会话新建标题/输入框占位）、`ApprovalsView` 空状态与 `VaultPetView` 描述；全仓检查运维模式下零串名串脸。
1. **第 1 项 — 场景呼吸（commit `9304e01`）**：
   - 新增独立 `apps/ui/src/motion.css`（由 `main.tsx` 引入）与 `apps/ui/src/components/AmbientSceneOverlay.tsx`（72 行），叠于场景层（`z-0`）之上、内容层（`z-10`）之下，不改 `StateBackgroundPlayer` 合成与 `scene.webp` 本体；禁止定点矩形 CRT 对位。
   - 三层大范围柔光：(a) 台灯方位径向暖光 5s 周期 `opacity: 0.25 ↔ 0.4` 呼吸（运维分栏自动锚定 `opsStageBounds` 43%/46%）；(b) 24s 极淡斜向光带扫过（运维峰值压至 `≤ 4.2%`）；(c) 根背景容器 `14s` `brightness(0.97 ↔ 1.03)` 极慢呼吸（`0 × 1.03 = 0`，纯黑底零抬升）。运维 `off`/`pure-black` 模式不叠加台灯暖光；宠物侧更暖更宽。
2. **第 2 项 — 暖色氛围光与 `--deco-warm-*` 装饰色组（commit `38463ff`）**：
   - 在 `motion.css` 定义物理隔离的装饰 token 组 `--deco-warm-peach: #ffd9b8`、`--deco-warm-apricot: #ffe6cf`、`--deco-warm-glow-strong`、`--deco-warm-glow-soft`、`--deco-warm-divider`、`--deco-warm-empty-halo`，严禁任何状态/审批样式引用。
   - **与 L2 黄拉开色相/饱和度差理由**：语义 L2 警示色为高饱和琥珀黄（宠物 `--warning: #a86a0c` `HSL 36°, 87%, 35%`；运维 `--warning: #fbbf24` `HSL 43°, 96%, 56%`）；装饰色取高明度柔和蜜桃→暖杏（`#FFD9B8` `HSL 28°, 100%, 86%` / `#FFE6CF` `HSL 29°, 100%, 91%`），色相偏暖桃红 ~10–15° 且明度极高，视觉上明确归属柔和氛围而非警示信号。
   - 仅宠物侧**默认背景**（`petBgId === 'default'`）叠加左上/右下角落蜜桃→暖杏渐变（用户自定义背景与非默认预设均不叠加）；空状态光晕与「最终答复」装饰分隔线引用 `--deco-warm-*`；运维侧设为 `transparent` / `var(--border)` / `none`，不另铺暖光。
3. **第 3 项 — 按钮悬停上浮+发光（commit `ebdb295`）**：
   - 在 `motion.css` 严格包裹于 `@media (hover: hover) and (pointer: fine)`（触屏设备不触发悬停、不卡态），且限定 `:hover:not(:disabled):not(:active)` 不干扰既有 `:active` 点按反馈。
   - 悬停 `translateY(-2px)` + 语义柔光，`150ms cubic-bezier(0.16, 1, 0.3, 1)`：运维偏锐青（`--primary`）、宠物偏柔暖白；L3 红（`--danger`）、L2 黄（`--warning`）、通过绿（`--success`）均仅引用既有语义变量放大，不新增含义。
4. **第 4 项 — 发送弹跳（commit `2ecbd05`）**：
   - 抽出 `apps/ui/src/components/chat/SendSparkles.tsx`（66 行，落位 `components/chat/`）。点击发送触发按钮 `scale 0.92→1.04→1`（280ms）+ 输入框边框青色闪光（320ms）；宠物侧额外冒出 3 颗像素装饰小星星，动画结束经 `onAnimationEnd` 立即卸载 DOM 节点；通过单 `sendBurstId` 与计时器清理保证连点发送不叠加多份动画。
5. **第 5 项 — 新消息入场+流式光标（commit `eca4c76`）**：
   - 新发送用户气泡 `.msg-user-enter` 自右侧 8px 滑入淡入；新到达/流式人格气泡 `.msg-assistant-enter` 自下方 8px 升起淡入 + `::before` 300ms 极淡背景高光扫过；历史消息与向上翻页加载均不加入 `animatedMsgIds`，绝不重播入场动画。
   - `MarkdownBody.tsx` 新增 `StreamingCursor`：运维侧为清晰像素块闪烁（`steps(2, start)`），宠物侧为像素小爪印闪烁；气泡通透度与 `splitMarkdownSegments` 逻辑零改动。
6. **第 6 项 — 工具卡升级 `ToolCallCard`（commit `b82aa38`）**：
   - 从 `ChatView.tsx` 抽出 `apps/ui/src/components/chat/ToolCallCard.tsx`（237 行，`≤ 350`）与 `apps/ui/src/lib/toolCallMeta.ts`（238 行，`≤ 250`），`ChatView.tsx` 净减 **203 行**（全批累计 `2,137 → 1,966` 行，净减 **171 行**）。
   - 左侧 2px 色条严格映射：运行中=中性灰 + 光流扫过；完成=青（运维 `--primary` / 宠物 `--success`）+ 打勾描边动画；L2 待确认=黄 + 慢呼吸；L3/异常=红 + 慢脉冲；**零橙色**。
   - 卡头默认折叠，显示「总步数 + 读/写计数」（仅当真实数据存在 `duration_ms` 时展示耗时，缺省则省略、绝不硬造）；展开走 `240ms cubic-bezier(0.16, 1, 0.3, 1)` CSS Grid 面板动效；每步一行含序号、操作名、截断路径，写操作标 `✎`；历史持久化消息与实时流式统一渲染。
7. **第 7 项 — 宠物侧标题字体点缀（commit `9daefb1`）**：
   - **字体与授权来源**：选用 **ZCOOL KuaiLe（站酷快乐体）**，上游 [`googlefonts/zcool-kuaile`](https://github.com/googlefonts/zcool-kuaile)，开源协议 **SIL Open Font License 1.1**（允许商业与自托管子集分发）。
   - **子集化与体积**：仅保留宠物侧人格名、分区标题与空状态标题用到的 **171 个唯一字符**，自托管于 `apps/ui/public/fonts/zcool-kuaile-pet-subset.woff2`，文件体积仅 **`13.32 KB`（`13,636 bytes`）**。
   - **防跳动与作用域**：`@font-face` 配置 `font-display: swap` 与 `ascent-override: 88% / descent-override: 12% / line-gap-override: 0%`（配合同度量 `PetDisplayFallback` 兜底字体），零闪烁跳动；仅 `[data-theme='pet'] .pet-display-title` 生效并附 1px 暖蜜桃描边投影，正文与运维侧一律不动。

---

## 2. 无头 Chromium 双模式 & 三档尺寸（`1280` / `1440` / `1920` / `390`）实测结论

- **第 0 项（双模式 + `390` 移动端截图核对）**：
  - 运维模式：`document.title = "酷酷 · OPS"`、侧栏名 `酷酷 OPS` + `/kuku-avatar.png`（站立半阖眼）、聊天消息名牌 `酷酷 · 运维模式` + 酷酷头像、`390` 移动端顶栏头像 `/kuku-avatar.png`；无一处抠抠串名串脸。
  - 宠物模式：`document.title = "抠抠 · Coco"`、侧栏名 `抠抠 Coco` + `/pet-avatar.png`（星星眼）、聊天名牌 `抠抠 · 营业模式` + 抠抠头像。
- **第 1 项（`1280×800` / `1440×900` / `1920×1080` / `390×844`）**：
  - 运维桌面三档 `ambientSplit: "true"`，台灯径向暖光（`ambient-lamp-breathe`, 5s）紧贴右侧台灯方位，斜向光带（`ambient-diagonal-sweep`, 24s）与 `±3%` 呼吸运行正常，左侧与整屏黑位计算值保持纯黑 `rgb(0, 0, 0)`；`390×844` 移动端光晕柔和不突兀、文字清晰可读。
- **第 2 项（双模式 + 默认/非默认背景对比）**：
  - 宠物默认背景：`[data-deco-pet-warm-corners="true"]` 生效，`--deco-warm-peach = #ffd9b8`，背景保持 `rgb(250, 246, 240)`；切换非默认背景（`peach-cloud`）后 `decoCornersOnNonDefault: false` 不再叠加；运维模式 `decoCorners: false`。
- **第 3–5 项（桌面精细指针 + 发送态 + 历史消息不重播）**：
  - 宠物发送实测：发送瞬间 `btnBounce: "true"`、`flashAttr: "true"`、`sparkleCount: 3`；620ms 后 `sparkleCountAfter: 0`（DOM 节点彻底移除）、`btnBounceAfter: null`。
  - 历史消息初始加载与翻页：`historyAnimated: 0`（零入场重播）。
- **第 6 项（`ToolCallCard` 三态 + 展开核验）**：
  - 运维历史消息两张卡默认折叠（`open: "false"`）：卡 1 完成态青色条 `rgb(34, 211, 238)` 摘要 `共 4 步 · 读 2 / 写 2 已完成`（无硬造耗时），展开后 4 行单行步骤中 `03 ✎ 写记忆`、`04 ✎ 终端命令` 精确标 `✎`；卡 2 L3 红色条 `rgb(248, 113, 113)` `L3 待批`；宠物消息 L2 黄色条 `共 2 步 · 读 1 / 写 1 L2 待确认`。
- **第 7 项（双模式字体加载核验）**：
  - `document.fonts` 确认 `PetDisplayRound` `status: "loaded"`；宠物标题计算字体 `PetDisplayRound` + 暖色描边投影，正文 `<p>` 维持 `Inter` 无衬线；运维标题计算字体保持 `Inter` 且 `textShadow: "none"`。

---

## 3. 五项全绿与语义色 / 底色冻结自证

- **五项验收全绿**：
  - `pnpm check:boundaries`：**PASS**（137 files, 632 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `12/12` matched）
  - `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
  - `pnpm typecheck`：**PASS**（shared + brain + ui 全部 0 错误）
  - `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 50 files, 0 warnings, 0 errors）
  - `pnpm test` + `pnpm --filter @my-agent/ui test`：**PASS**（`@my-agent/shared` **3/3**、`@my-agent/brain` **36/36**、`@my-agent/ui` `node --test` **5/5**；测试用 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **语义色与双主题底色 diff 自证（`05af99e..HEAD`）**：
  - `git diff 05af99e..HEAD --stat -- apps/brain packages/shared ops-hand apps/ui/src/index.css` → **空（0 行改动）**——双主题底色、语义色变量、气泡通透度及后端代码均逐字节零改动。
  - `UI_RULES.md` 纪律自查：新建组件全部 `≤ 350` 行（`AmbientSceneOverlay` 72、`SendSparkles` 66、`ToolCallCard` 237），新建 `lib` 模块全部 `≤ 250` 行（`persona` 62、`toolCallMeta` 238），`ChatView.tsx` 净减 **171 行**，组件 diff 零新增字面量 `transition-duration` / `cubic-bezier` / `scrollIntoView`。


---

# WORKORDER-NOTES — 2026-12-10（后端工单 · 第二批：etckeeper_log / spawn_task 假成功 / 宠物草稿补齐 / L3 手册修订）

Baseline: `1e100bb`  
Execution order: `3 → 1 → 2 → 4` + NOTES  
Scope: **仅改动 `apps/brain/**`、`seeds/skills/ops-l3-etckeeper.md` 与 `WORKORDER-NOTES.md`**；**`apps/ui/**` 零改动、`ops-hand/**` 零改动、`packages/shared/**` 零改动**（`BackupEtckeeperParamsSchema` 已具备 `op: 'log'` 与 `limit` 契约）；L3 规则模式与 HMAC 令牌机制零改动。

---

## 1. 逐项实施、设计决策与提交记录（本地提交，未 push）

### 第 3 项 — Ops 只读工具 `etckeeper_log`（commit `3a79b6b`）
- **实现位置**：`apps/brain/src/ops/ops-tools.ts`（紧邻 `etckeeper_commit`，`scope: 'ops'`，宠物侧物理不可见；刻意**不暴露** `etckeeper_rollback`，回滚发起维持控制台 / API `POST /api/ops/etckeeper/rollback` 专属并强制 L3）。
- **参数定值**：
  - 默认 `limit`：**`15`**（常量 `DEFAULT_ETCKEEPER_LOG_LIMIT = 15`，与现有 `GET /api/ops/etckeeper/log` 及 `ops-hand/src/shell.rs` 默认值一致）；
  - 最大 `limit`：**`50`**（常量 `MAX_ETCKEEPER_LOG_LIMIT = 50`，对齐 `BackupEtckeeperParamsSchema`），工具执行层同步做 `[1, 50]` 整数夹紧。
- **返回整形**：调用 `deps.hand.etckeeper({ op: 'log', limit }, { taskId: task.id })`（只读、不触发 L3 审批），整形返回 `{ op: 'log', limit, count, commits: Array<{ hash, date, message }>, exit_code? }`；当 `!resp.ok` 时抛出带错误码的异常供模型感知。
- **部署后活体验收注意事项（`ops-hand` 零改动红线说明）**：核查 `ops-hand/src/shell.rs:371` 确认 `op == "log"` 已完整实现，其 git 格式化参数为 `--pretty=format:'%h|%ci|%s'`（即 `hash` 字段返回短哈希如 `cb79517`，而回滚提交 `message` 字段包含 `ai: rollback /etc to <完整哈希>`）。本批严守 `ops-hand` 零改动红线未修改 Rust 侧；若后续希望 `hash` 字段直接输出 40 位完整哈希，可在下一批 hand 工单中将 `%h` 调整为 `%H`。
- **单测**：`apps/brain/src/etckeeper-log.test.ts`（**2 项**）——覆盖默认/自定义 `limit` 透传、返回整形、无 L3 审批、错误透传，以及 `ops` 作用域隔离（`pet_social` 物理缺失且全局无 `etckeeper_rollback`）。

### 第 1 项 — `spawn_task` 子任务 shell 失败假成功修复与文案债对齐（commit `234eb14`）
- **判定接缝选择：工具记录附加可选 `shell_exit_code` + 收尾判定层 `evaluateSubagentShellFailure`（`apps/brain/src/runtime/engine.ts`）**
  - **选择理由**：
    1. 若直接在工具执行层把 `exec_shell` 非零退出码改判为抛出异常或 `RecordedToolCall.status = 'error'`，会连带触发 `SAME_ERROR_CIRCUIT_THRESHOLD` 重复报错熔断、改变 `chat.tool_call` WS 推送与前端 `ToolCallCard` 渲染状态，并破坏主会话中将 `grep`/`ls`/`test` 非零退出码视作正常探测信号的现行语义。
    2. 改为在 `RecordedToolCall` 上仅附加可选字段 `shell_exit_code?: number`（兼容既有 `messages.tool_calls` JSON 与断点 `TaskCheckpoint`，同时覆盖 L3 审批恢复路径 `resumeAfterApproval`），在收尾层 `executeTask` 仅对 `session.kind === 'subagent'` 调用 `evaluateSubagentShellFailure(recordedToolCalls)`：
       - 从 `recordedToolCalls` 提取全部 `exec_shell` 调用；若存在 shell 调用且**最后一条 shell 调用为失败**（`status === 'error'` 或 `shell_exit_code !== 0`），即判定为未恢复的 shell 失败（同时覆盖“全部 shell 调用失败”与“前置非 shell/shell 成功后最终 shell 失败且未恢复”），终局写 `status = 'FAILED'` 与稳定签名 `last_error_sig = "exec_shell:exit_<code|error>:<compact_cmd_80>"`（例如 `exec_shell:exit_2:ls /nonexistent-kuku-probe`）。
       - 若中途某条 shell 失败但后续 shell 调用成功（`exit_code === 0`），最后一条 shell 未失败，维持 `COMPLETED` 且 `last_error_sig = null`（严格遵循保守恢复口径）。
       - `spawnSubagentTask` 的父任务回调（`engine.ts:348–358`）读取更新后的 `finished.status`，自然切换为 `[后台任务 <id> (FAILED)]` 失败文案并保留子任务真实诊断摘要。
  - **影响面**：
    - `session.kind === 'subagent'`：未恢复的 shell 非零退出码正确进入 `tasks.status = 'FAILED'` 与 `tasks.last_error_sig`，并反映到父任务通知。
    - 主会话（`session.kind !== 'subagent'`）与前端展示：**零行为变更**。
- **文案债修复**：`apps/brain/src/runtime/engine.ts` 导出 `DEFAULT_SUBAGENT_MAX_STEPS = 50`，`apps/brain/src/runtime/base-tools.ts` 引用该常量将 `spawn_task` 描述由 `"15-step budget"` 更正为 `"50-step budget (configurable via SUBAGENT_MAX_STEPS)"`，避免文档与常量再次漂移。
- **单测**：`apps/brain/src/subagent-shell-status.test.ts`（**5 项**）——① 子任务 `ls /nonexistent-kuku-probe`（`exit_code=2`）→ `FAILED` + `last_error_sig = 'exec_shell:exit_2:ls /nonexistent-kuku-probe'` + 父会话收到 `(FAILED)` 通知；② 子任务 shell 成功 → `COMPLETED` + `last_error_sig = null`；③ 子任务先失败后成功恢复 → `COMPLETED`；④ 主会话非零退出码保持 `COMPLETED` 回归不变 + 校验 `spawn_task` 描述为 `50-step budget`；⑤ 非 shell 工具成功 + 未恢复 shell 失败混合场景 → 仍正确判 `FAILED`。

### 第 2 项 — 宠物草稿漏入评审队列审计与幂等回填（commit `ab4b274`）
- **(a) 全仓草稿写入路径审计结论（按事实回报，不猜）**：
  - 全仓 `INSERT INTO social_posts` 唯一落点为 `AgentDatabase.createSocialPost`（`apps/brain/src/memory/db.ts:885`），唯一非测试调用方为 `PetCapabilityAdapter.createDraftPost`（`apps/brain/src/boundary/pet-capability-adapter.ts:60`），上游仅有 `PetPersonaService` 内 3 条现行路径：
    1. `draftDailyPost`（`persona/pet.ts:55–126`，入口：`POST /api/pet/trigger-daily`、`pet.daily_draft` 定时任务、`draft_pet_daily` 工具）→ 依次调用 `createDraftPost` → `requestDraftApproval`（L2 `social_reply`）→ `submitDraftToOpsReview`（`pet_draft_reviews`）。**无漏建**。
    2. `draftPromoRoast`（`persona/pet.ts:133–197`，入口：`draft_pet_promo` 工具、`pet.turn_hook` `beforeTurn`）→ 依次调用 `createDraftPost` → `requestDraftApproval`（L2 `social_promo`）→ `submitDraftToOpsReview`（`pet_draft_reviews`）。**无漏建**。
    3. `draftExternalReply`（`persona/pet.ts:204–250`，入口：`POST /api/pet/draft-reply`）→ 依次调用 `createDraftPost` → `requestDraftApproval`（L2 `social_reply`）→ `submitDraftToOpsReview`（`pet_draft_reviews`）。**无漏建**。
  - **2 条老帖来源定位（git 实证）**：`pet_draft_reviews` 表与评审管线引入于 Group 4 提交 `d5c4a19`（`2026-12-09 00:11:44 +0800`）。缺失评审行的 2 条最老草稿 `pst_mxde49em_41a92e0f4b04`（`2026-12-07 22:53`）与 `pst_mxelail0_801e6e2b4cce`（`2026-12-08 19:01`）均早于 `d5c4a19` 上线（对照 `git show d5c4a19~1:apps/brain/src/persona/pet.ts`，当时 3 条路径仅写 `social_posts` + `approvals`，尚无 `pet_draft_reviews` 表），而有评审行的 5 条始于 `2026-12-09 19:00`（恰好吻合 Group 4 上线后的 `PET_DAILY_MIN_HOUR = 19`）。**结论：纯属评审管线上线前的历史存量，并非现行活路径漏建。**
  - **诚实边界说明**：本地仓库无法直接查询生产盒 SQLite，因此无法直接判定那 2 条老帖当年创建的 `approvals` 行在盒上为何未计入当前 5 条 `PENDING` 审批（例如历史审批已决审/清理或未落库）；回填逻辑据此采取先查后建策略以同时兼容两种现场状态。
- **(b) 幂等回填机制选型与红线守卫**：
  - 新增 `apps/brain/src/boundary/pet-draft-backfill.ts`（`backfillMissingPetDraftReviews`），配合 `AgentDatabase.listDraftSocialPostsWithoutReview()`、`findPendingApprovalByPostId()` 与 `runInTransaction()`，在 `bootstrapBrain` 启动阶段自动执行（`apps/brain/src/index.ts`，部署重启即可自动对齐 `7 = 7`，无需手工跑一次性 SQL）。
  - 执行规则：仅扫描 `social_posts.status = 'DRAFT'` 且 `pet_draft_reviews` 无对应行的记录；每条草稿在单事务内原子执行：① 若 `approvals` 已存在针对该 `post_id` 的 `PENDING` 审批则直接复用（不重复建单）；② 否则静默直插 `db.createApproval` 生成 L2 `PENDING` 审批（不发启动期 `ntfy` 轰炸）；③ 运行客观边界探针 `probePetDraftBoundary` 并插入 `PENDING_OPS_REVIEW` 评审行。
  - **红线自证**：回填全程不调用 `approvals.decide` / `updateApprovalDecision`、不调用 `social.publish`、不调用 `updateSocialPost` 修改草稿正文一字、不触碰既有 5 条评审行与 5 条 `PENDING` 审批单，重复执行严格零写入。
- **(c) 单测**：`apps/brain/src/pet-draft-backfill.test.ts`（**3 项**）——① 三条活路径各建 1 草稿 → 恰好 1 评审行 + 1 `PENDING` 审批；② 复现 2 条孤立老 `DRAFT` + 1 条 `PUBLISHED` + 5 条已评审 `DRAFT` 经重启启动回填精确对齐 `7 DRAFT = 7 PENDING_OPS_REVIEW = 7 PENDING approvals`，既有 5 审批状态零改动、2 老帖正文逐字节未改、连跑 3 次严格幂等；③ 已有 `PENDING` 审批的历史草稿直接复用而不重复建审批单。

### 第 4 项 — `seeds/skills/ops-l3-etckeeper.md` 按 2026-12-10 实测修订（commit `65365f5`）
- 仅修订仓库种子文件 `seeds/skills/ops-l3-etckeeper.md`（不触碰生产盒现行副本），7 条实测点全部落位并通读核对无内部矛盾：
  1. 关闭 `exec_shell` 改 `/etc` 提权「待补」，明确 `agent-ops` 无 `sudo` 写 `/etc` 实测 `Permission denied` 是设计常态，`/etc` 变更走 `ops-hand` `root` 的 `backup.*` 动作（或主机管理员）。
  2. 明示 Ops 工具面仅含 `etckeeper_commit` + `etckeeper_log`（默认 `limit=15`，上限 `50`），无回滚工具；回滚发起保持控制台 / API `POST /api/ops/etckeeper/rollback` 专属并强制 L3。
  3. 明示 `/etc/.git` 为 `root 700`，`agent-ops` shell 内 `git log` 不可用；验收 `/etc` 历史统一走 `etckeeper_log` 或 `ops_audit_logs`，删除不可执行的“主机确认 `/etc` 干净”步骤。
  4. 补录 2026-12-10 L3 实测结论：`destructive_rm_rf` 对不存在路径照样挂起；审批被拒后命令不执行且任务带拒绝结果续跑；只读 `systemctl status ops-hand` 不挂起。
  5. 明示 `params_sha256` 双口径（建单按 `params` 本体算；审批决定后执行器经 `extractOpsParams(finalPayload)` 按最终执行载荷重算并与一次性 HMAC 令牌一致），明确两者不同是设计而非篡改异常。
  6. 写实回滚语义：提交文案 `ai: rollback /etc to <完整哈希>`，在目标提交之上新增一笔提交而非 `git reset`，回滚后 `etckeeper_log` 由新到旧顺序为 `回滚提交 → 变更提交 → 目标提交`。
  7. 关闭“VPS 首次启用 `etckeeper init`：待补”，记录生产盒已于 `2026-12-10` 完成 `etckeeper init`（初始提交 `c206a9eb0aebc5ed718d659ad199b672a06c1540`）及 `/etc/.git` 700 验收影响。
- **改后全文仍保留的「待补」清单（经 `Select-String` 全文核验仅剩 1 处）**：
  - `seeds/skills/ops-l3-etckeeper.md:56`：**L3 规则过敏感（P0 8a）**——具体误拦命令清单与豁免规则：**待补**。

---

## 2. 五项全绿验证与冻结自证

- `pnpm check:boundaries`：**PASS**（scanned 141 files, 658 imports, 0 violations; `R1/R2/R3/R5: 0`; R4 allowlisted legacy exceptions matched: `12/12`）
- `pnpm typecheck`：**PASS**（`@my-agent/shared` + `@my-agent/brain` + `@my-agent/ui` 全部 0 错误）
- `pnpm build`：**PASS**（`@my-agent/shared` + `@my-agent/brain` + `@my-agent/ui` 全绿）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 50 files, 0 warnings, 0 errors）
- `pnpm test`：**PASS**（`@my-agent/shared` **3/3**、`@my-agent/brain` **46/46**，较基线 `36` 净增 **+10** 项单测；测试期临时使用 `D:\project manage\projects\my-agent\.agent-data\tmp` 规避本机 C 盘 85% 磁盘保护线并在测后清理）
- **冻结路径零改动自证（`1e100bb..HEAD`）**：
  - `git diff 1e100bb..HEAD --stat -- apps/ui ops-hand` → **空（0 行改动）**。
- **本地提交序列（未 push，等待用户指令）**：
  1. `3a79b6b` — `feat(brain): add read-only etckeeper_log tool for ops persona`
  2. `234eb14` — `fix(brain): mark subagent tasks FAILED on unrecovered shell exit_code and align spawn_task budget copy`
  3. `ab4b274` — `fix(brain): add idempotent backfill aligning orphaned DRAFT social_posts into review and approval queues`
  4. `65365f5` — `docs(seeds): revise ops-l3-etckeeper runbook from 2026-12-10 live verification`
  5. 本条 `WORKORDER-NOTES.md` 记录提交


---

# WORKORDER-NOTES — 2026-12-10（前端工单 · P0 小修批：Toast 移位 / 搜索双× / 登录禁用态 / 快照下拉 / 抽屉 Esc / 摘除常驻提醒条与徽标 + 3 项待确诊核查）

Baseline: `0f8119d`  
Scope: **纯前端 `apps/ui/**` + `WORKORDER-NOTES.md`**；`apps/brain/**`、`packages/shared/**`、`ops-hand/**` 及 `0f8119d` 运维单面回复（`OpsReplySurface.tsx` + `seamless` 段落流）**零改动**；宠物侧多气泡、所有业务文案与人格语气零改动；本批未新增任何徽标、红点或常驻提醒条，也未顺手触碰已否决项。

---

## 1. 已确诊项（1–6 项）落地明细与实测证据

1. **全局 Toast 移至顶部居中，不再遮挡输入区与模式切换条**
   - **落点**：`apps/ui/src/App.tsx`（`globalToast`）、`apps/ui/src/components/ChatView.tsx`（`modeToast`）。
   - **做法**：
     - `globalToast` 由 `bottom-[calc(env(safe-area-inset-bottom,0px)+1rem)] md:bottom-6` 改为顶部居中并加 `pointer-events-none`：移动端 `top-[calc(env(safe-area-inset-top,0px)+64px)]`（56px 顶栏下方 8px）；桌面端按当前页避让模式条——对话页 `md:top-[114px]`（52px 顶栏 + 54px 模式条 + 8px）、其余页面 `md:top-[60px]`（52px 顶栏 + 8px），水平按主内容区居中 `md:left-[calc(50%+112px)]`。
     - 同步对齐 `ChatView.tsx` 的 `modeToast` 定位至 `top-[calc(env(safe-area-inset-top,0px)+64px)] md:top-[114px] left-1/2 md:left-[calc(50%+112px)] -translate-x-1/2 z-50 pointer-events-none`，解决桌面切模式时 `modeToast` 压在模式切换条上的问题。
     - **时长说明**：现行时长常量为 `globalToast` `2600ms`（`App.tsx:203`）、`modeToast` `2400ms`（`ChatView.tsx:962`），均紧贴目标 2.5s，按工单规矩保持不强改；颜色、圆角、字号本体零改动。
   - **实测证据（无头 Chromium）**：
     - 移动端 `390×844`：切换模式触发 Toast 位于 `top=64px, bottom=112px`，输入框位于 `composerTop=738px`，`overlapsComposer: false`、`overlapsSendBtn: false`，2.7s 后自动消失（`item1MobileDismissed: true`）。
     - 桌面端 `1440×900`：切营业模式触发 Toast 位于 `top=114px, bottom=142px`，模式条底边 `modeBarBottom=113px`，`overlapsModeBar: false`，2.4s 后自动消失（`item1DesktopDismissed: true`）。

2. **全局搜索消除双 `×`**
   - **落点**：`apps/ui/src/index.css`（`@layer base` 块内全局样式，避免新增业务专用类，符合 `UI_RULES.md` §2.1）。
   - **做法**：新增 `input[type='search']::-webkit-search-cancel-button, input[type='search']::-webkit-search-decoration { -webkit-appearance: none; appearance: none; }`，隐藏 WebKit/Blink 原生清除图标，仅保留 `GlobalSearchOverlay.tsx` 自绘 `清空搜索词` 按钮。
   - **实测证据**：输入「备份」后截图核验右侧仅剩 1 个自绘 `×` 按钮，点击后搜索值立即清空为 `""`。

3. **登录页禁用态按钮修复（光标与中性灰对比度）**
   - **落点**：`apps/ui/src/components/LoginGate.tsx`（主提交按钮「唤醒抠抠」与 Passkey 按钮「使用 Passkey 一键解锁」）。
   - **做法**：禁用态（主按钮 `loading || !token.trim()`；Passkey 按钮 `loading`）避开无层 `.btn-primary` 的珊瑚红底白字覆盖，改用既有中性 token `bg-[var(--neutral-bg)] text-[var(--text-muted)] border border-[var(--border-strong)] disabled:opacity-80 disabled:cursor-not-allowed`；启用态类名逐字未改。
   - **实测证据**：空口令时 `disabled: true`、`cursor: "not-allowed"`、`bg: rgb(239, 231, 222)`、`color: rgb(123, 109, 99)`（高可读中性灰）；输入口令后立即恢复 `disabled: false`、`cursor: "pointer"` 与既有珊瑚红主按钮样式。

4. **主机体检 `/etc` 快照下拉：移动端防换行压箭头 + 下方联动完整描述**
   - **落点**：`apps/ui/src/components/OpsView.tsx`（`#ops-snapshots` 区块）。
   - **做法**：`<option>` 文本缩为两段式 `{c.date} · {c.hash.slice(0, 7)}`（空列表兜底 `上一版本 · HEAD~1`）；`<select>` 增补 `pl-3 pr-9 truncate font-mono` 防溢出压箭头；在下方新增选中项联动说明行（`data-ops-snapshot-desc="true"`）完整展示 `selectedCommitObj.message`。回滚弹窗与 L3 审批链零改动。
   - **实测证据（`390×844` 移动端）**：长提交信息下下拉框高度保持单行 `40px`、`paddingRight: 36px`、`textOverflow: ellipsis`，箭头清晰无遮挡；展示 `2026-12-10 11:20 · c206a9e`，下方说明行完整显示提交信息；切换至第 2 条快照后说明行实时联动更新；点击「申请回滚配置」仍正常进入 L3 确认弹窗。

5. **全站抽屉与弹窗逐一盘点补齐 `Escape` 关闭与显式 `×` 按钮**
   - **逐个清单与改动**：
     - **会话列表抽屉（`apps/ui/src/components/ChatView.tsx`）**：原缺失 Esc 监听与显式 `×` → 补齐打开且页面激活时的 `keydown Escape` 监听（关闭即移除），并在头部补充显式 `×` 按钮（`btn-icon`, `aria-label="关闭会话列表"`，抽屉宽微调 `w-64 → w-[272px]` 保证不拥挤）。
     - **记忆详情抽屉 & 新增记忆弹窗（`apps/ui/src/components/VaultPetView.tsx`）**：原已有显式 `×` 按钮，缺失 Esc 监听 → 补齐 `keydown Escape` 监听（优先关闭顶层新增记忆弹窗，其次关闭文档抽屉，关闭即移除），并为详情抽屉补 `role="dialog" aria-modal="true"`。
     - **移动端侧边栏抽屉（`apps/ui/src/components/MobileSidebarDrawer.tsx`）**：原已有 Esc 监听（L70–80）与显式 `×`（L151–158）→ 保持不动。
     - **全局搜索层（`apps/ui/src/components/GlobalSearchOverlay.tsx`）**：原已有 Esc 监听（L127–137）与显式「取消」按钮 → 保持不动。
     - **顺带补齐的同类弹窗**：`OpsView.tsx` 回滚确认弹窗与 `ChatAttachments.tsx` 大图预览 `ImageLightbox` 原均有显式 `×` 但缺 Esc → 一并补齐 `keydown Escape` 监听（关闭即卸载）。
   - **实测证据**：桌面会话抽屉（Esc 关闭 + `×` 关闭双通）、记忆详情抽屉（Esc 关闭）、新增记忆弹窗（Esc 关闭）、移动侧边栏抽屉（Esc 关闭）、回滚确认弹窗（Esc 关闭）全部在无头 Chromium 实测通过。

6. **摘除顶栏常驻审批提醒条与侧边栏导航数字徽标**
   - **落点**：`apps/ui/src/App.tsx`、`apps/ui/src/components/MobileSidebarDrawer.tsx`。
   - **做法**：
     - **顶栏状态胶囊（`App.tsx`）**：新增仅反映真实连接/活跃回合/异常/休眠态的 `headerTurnState`，摘除顶栏 `<header>` 中在 `pendingCount > 0` 时渲染的黄色「N 条社媒外发待确认」/红色「N 项高危运维操作待审批」常驻提醒条逻辑与 `getApprovalNavBadges` 依赖。
     - **桌面侧边栏与移动侧边栏导航（`App.tsx`、`MobileSidebarDrawer.tsx`）**：移除 `navItems` 的 `badges` 字段及侧边栏导航项上的所有数字角标渲染。
     - **保留项与耦合说明**：
       - 各页面内部计数与列表（审批页待审列表与计数、宠物页草稿审核标签数字、记忆页档案数、设置页标签计数、桌面运维右栏 `OpsLivingPanel` 页内摘要卡）以及对话内真正用于决审的 L2/L3 审批操作卡片（`[data-inline-approval="true"]`）均原样保留。
       - `App.tsx` 仍保留 `pendingApprovals` / `approvalSummary` 拉取与 `deriveAvatarState`（第七批头像等批态与 `OpsLivingPanel` 依赖该数据），未改动 `turnStateMachine.ts` 及任何审批创建/流转/决定逻辑，避免破坏既有功能状态。
   - **实测证据（含 1 条 L3 运维 + 2 条 L2 社媒待审 mock 数据）**：运维/营业双模式下顶栏状态胶囊 `pillTone: "idle"`（无黄色「社媒外发待确认」常驻条），桌面与移动侧边栏 `asideBadges = 0` / `mobileNavBadges = 0`；对话内 L3/L2 审批操作卡正常显示；进入 `/approvals` 仍正常显示全部 3 条待审与内部计数 `3`。

---

## 2. 待确诊项（7–9 项）病因诊断与处理结论

7. **营业模式人设条文字下部被裁切（已查因 + 字体度量与行盒加固）**
   - **病因核查结果**：
     - 评审怀疑的 `ChatView.tsx:1044`（`h-12`）实为桌面**会话列表抽屉头部**（「全部会话」），并非营业模式人设条。
     - 真正的人设条位于 `ChatView.tsx:1164–1174`（`hidden md:block py-2 border-b ... shrink-0`），内部无固定高度、无 `overflow-hidden`（Chromium 实测整条高 `69px`、父容器高 `24px`、`overflow: visible`）。在当前基线 `0f8119d` 下，无头 Chromium 1280/1440（2× DPR）实测截图确认**不存在 30% 下部裁切**。
     - 但进一步解析自托管字体 `apps/ui/public/fonts/zcool-kuaile-pet-subset.woff2` 的真表头发现：**`OS/2` 与 `head` 实际字形外框为 `winAscent = 913`（91.3%）、`winDescent = 152`（15.2%），`head.yMin = -152`**，而 `motion.css` 原 `@font-face` 配的是 `ascent-override: 88%; descent-override: 12%`（小于真实 `winDescent 15.2%` 且未给下方 `1px/2px` 暖桃 `text-shadow` 留余量），同时 `ChatView.tsx:1168` 的 `<span>` 为裸 `inline`（行内盒紧贴 14px em-box），在部分渲染引擎/缩放比下可能导致底部边缘贴紧。
   - **对症处理**：将 `apps/ui/src/motion.css` 中 `PetDisplayRound` 与同度量兜底 `PetDisplayFallback` 同步微调为 `ascent-override: 92%; descent-override: 16%; line-gap-override: 0%;`（保持 swap 零跳动），并在 `ChatView.tsx:1168` 的人设名 `<span>` 补 `inline-block py-0.5 leading-normal`（实测文本盒高由 `14px → 25px`，位于 `69px` 条内居中且四周余量充足）；未重构顶栏。

8. **设置 → 模型凭证：`select` 与 `input` 不等高（实测等高，按规矩跳过）**
   - **实测数据（无头 Chromium，桌面 `1440×900` & 移动 `390×844`）**：
     - 服务商名字 `<input>`（`SettingsView.tsx:797–803`，`h-10 border px-3 text-xs font-mono`，`box-sizing: border-box`）：桌面 **`40px`**（`y = 353.875`），移动 **`40px`**。
     - 接口协议 `<select>`（`SettingsView.tsx:810–818`，`h-10 border px-3 text-xs`，`box-sizing: border-box`）：桌面 **`40px`**（`y = 353.875`），移动 **`40px`**。
     - 同表单其余 `<input>`（接口地址、API 密钥）均为 **`40px`**；「角色路由」分区相邻 `select` / `input`（`h-10 md:h-9`）桌面实测均为 **`36px` vs `36px`**。
     - **高度差实测为 `0px`**（视觉上右列整体偏高仅因 `<select>` 下方带一行灰色说明 `<p>`，左列 `<input>` 下方无说明文案，并非控件本身不等高）。
   - **处理结论**：严格按工单「若实测等高、症状不存在，如实回报并跳过，不许为改而改」，**未做冗余修改**。

9. **设置 → 安全与设备：元信息行尾残留「·」（已复现确因并根治）**
   - **复现与病因定位（`apps/ui/src/components/SettingsView.tsx:1516–1539`）**：
     - 并非字符串拼接空字段残留，而是该元信息行使用 `flex flex-wrap items-center gap-x-2`，却把两个分隔符 `<span>·</span>` 写成**独立 flex 子项**置于 `查看设备详情` `<button>` 之前。
     - 在 `390×844` 移动端实测复现：`Chrome · Windows` 条目下，`2 小时前活跃` + `·` + `Passkey 登录` + `·` 共占第一行（行尾残留孤立 `·`），而 `查看设备详情` 折到第二行（`y=706 → y=724`）。
   - **对症修复**：
     - 将文本元信息（活跃时间、登录方式）先 `.filter(Boolean)` 去空后包裹于 `inline-flex flex-wrap`，每段从第 2 项起**自带前置 `·`**（`<span>·</span><span>{part}</span>` 同盒），彻底杜绝任何折行位置在行尾留下孤立 `·`；
     - 去掉 `查看设备详情` 按钮前的独立 `<span>·</span>`，改用 `gap-x-2.5` 与带下划线的按钮样式自然区隔。
   - **实测证据（`390×844` 移动端）**：`Safari · macOS` 单行展示 `刚刚活跃 · 主口令登录   查看设备详情`；`Chrome · Windows` 两行折行展示第一行 `2 小时前活跃 · Passkey 登录`、第二行 `查看设备详情`，所有行 `hasTrailingDot: false`。

---

## 3. 全批五项验收与红线自证

- `pnpm check:boundaries`：**PASS**（144 files, 677 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `12/12` matched）
- `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
- `pnpm typecheck`：**PASS**（shared / brain / ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 53 files, 0 warnings, 0 errors）
- `pnpm --filter @my-agent/ui test` + `pnpm test`：**PASS**（`@my-agent/ui` **5/5**、`@my-agent/shared` **3/3**、`@my-agent/brain` **46/46**；测试时按惯例将 `TEMP/TMP` 指向同仓 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **红线与 `UI_RULES.md` 自证**：
  - `git diff --stat -- apps/brain packages/shared ops-hand apps/ui/src/components/chat/OpsReplySurface.tsx` → **空（0 行改动）**。
  - 豁免文件净增行数全部达标（`≤ +30`）：`App.tsx` `-33`、`MobileSidebarDrawer.tsx` `-20`、`ChatView.tsx` `+26`、`OpsView.tsx` `+25`、`VaultPetView.tsx` `+16`、`SettingsView.tsx` `+8`、`index.css` `+7`、`motion.css` `0`。
  - `git diff -- apps/ui/src/components` 零新增硬编码语义 hex、零新写 `transition-duration` / `cubic-bezier` / `scrollIntoView` 字面量。


---

# WORKORDER-NOTES — 2026-12-10（前端工单 · 运维侧暖黑去色批：暖黑底 + 暖石墨灰 + 框架去色 + 成功安静化 + 暖色高亮）

Baseline: `8dacd3c`  
Scope & Revertability: **单提交整体可回滚（试行形态）**——本批所有代码与记录收敛于单一 commit，执行 `git revert <commit>` 即可整批回退至 `8dacd3c`。仅改动 `apps/ui/**` 运维侧色彩与少量信号收敛 + `WORKORDER-NOTES.md`；`apps/brain/**`、`packages/shared/**`、`ops-hand/**`、宠物主题（`index.css` L1–125 / `.pet-bg-*` / 宠物高亮 / 宠物气泡与头像）及 `OpsReplySurface` 布局结构**零改动**；所有动效时长、缓动曲线与位移零改动。

---

## 1. 第 1 项 & 第 2 项：运维主题变量旧值 → 新值对照表（`apps/ui/src/index.css` `[data-theme='ops']`）

### 1.1 底色、灰阶、边框与排版（冷蓝灰 → 暖黑 + 暖石墨灰）

| 变量名 | 旧值（冷蓝灰/荧光青） | 新值（暖黑/暖石墨灰） | 说明与对比度自查 |
| --- | --- | --- | --- |
| `--bg-canvas` | `#000000` | `#0c0b0a` | 试行核心暖黑底 |
| `--bg-sidebar` | `#08090c` | `#12110f` | 暖黑曜石侧边栏（保持抬亮层级） |
| `--bg-card` | `#0e1014` | `#161412` | 暖石墨卡片底 |
| `--bg-surface` | `#14171d` | `#1d1a17` | 浮起控件与选中容器底 |
| `--bg-surface-hover` | `#1c2028` | `#25221e` | 悬停抬亮一档 |
| `--bg-bar` | `rgba(6, 7, 10, 0.8)` | `rgba(14, 13, 11, 0.84)` | 半透模式栏底 |
| `--bg-header` | `rgba(0, 0, 0, 0.8)` | `rgba(12, 11, 10, 0.84)` | 半透顶栏底 |
| `--bg-soft` | `#0a0b0e` | `#13110f` | 内嵌浅层暖灰 |
| `--bg-hover` | `#181b22` | `#23201c` | 通用悬停暖灰 |
| `--bg-input` | `#08090c` | `#11100e` | 输入框沉底暖炭灰 |
| `--bg-input-focus` | `#11141a` | `#191714` | 输入框聚焦暖灰 |
| `--bg-overlay` | `rgba(0, 0, 0, 0.76)` | `rgba(8, 7, 6, 0.78)` | 抽屉/弹窗暖黑遮罩 |
| `--bg-user-bubble` | `#0e2630` | `#26231f` | 暖石墨用户气泡（去除青蓝底） |
| `--border-user-bubble` | `#1e4f61` | `#3d3731` | 暖灰用户气泡细边 |
| `--border` | `#1f2b38` | `#2a2622` | 暖石墨结构边线 |
| `--border-strong` | `#2f4054` | `#3f3933` | 暖石墨强调边线 |
| `--text-primary` | `#e6edf3` | `#edeae4` | 暖灰白主字（对 `#0c0b0a` 约 `16.3:1`，对 `#161412` 约 `15.1:1`，高于原 `#0e1014` 上可读性） |
| `--text-secondary` | `#9fb0c3` | `#aca59b` | 暖灰次级文字（对 `#161412` 约 `7.6:1`，WCAG AAA） |
| `--text-muted` | `#708398` | `#807970` | 暖灰弱化文字（对 `#0c0b0a`/`#161412` `≥ 4.5:1`，WCAG AA） |
| `--neutral-bg` | `#171a20` | `#221f1b` | 中性胶囊与进度条轨道底 |
| `--neutral-text` | `#a9bacd` | `#b5aea4` | 中性胶囊文字 |
| `--terminal-bg` | `#070a0e` | `#11100e` | 代码块与终端暖炭底 |
| `--terminal-header` | `#0d131b` | `#191714` | 代码块顶栏暖灰 |
| `--terminal-border` | `#233040` | `#2f2a25` | 代码块暖灰边框 |
| `--terminal-text` | `#d8e6f2` | `#e6e0d8` | 暖纸白代码正文 |
| `--terminal-muted` | `#6e8094` | `#877f76` | 暖灰代码元信息 |
| `--shadow-card` | `0 1px 0 rgba(34, 211, 238, 0.08), 0 4px 16px rgba(0, 0, 0, 0.42)` | `0 1px 0 rgba(242, 239, 233, 0.05), 0 4px 16px rgba(0, 0, 0, 0.46)` | 去青边顶高光，改为极淡暖白顶棱 |
| `--shadow-soft` | `0 2px 8px rgba(0, 0, 0, 0.34)` | `0 2px 8px rgba(0, 0, 0, 0.38)` | 柔影 |
| `--scrollbar-thumb` / `-hover` | `#2b3a4c` / `#3b4f67` | `#3b352f` / `#504941` | 暖灰滚动条 |
| `--skeleton-a` / `-b` | `#101216` / `#1a1e24` | `#171512` / `#24201c` | 暖灰骨架屏 |
| `--sleeping` / `-soft` / `-border` | `#64748b` / `rgba(100,116,139,0.16/0.38)` | `#8a8279` / `rgba(138,130,121,0.16/0.36)` | 去除冷灰蓝休眠色，改暖石灰 |

### 1.2 框架去色与信号色（荧光青 → 暖象牙白主操作 + 暖灰抬亮选中指示）

| 变量名 | 旧值 | 新值 | 说明 |
| --- | --- | --- | --- |
| `--primary` | `#22d3ee` | `#f2efe9` | 主操作按钮（发送/保存/备份等）暖象牙白底，兼作左侧/底部细指示条色 |
| `--primary-hover` | `#06b6d4` | `#e5e0d6` | 暖象牙白悬停 |
| `--primary-active` | `#0891b2` | `#d6cfc3` | 暖羊皮按下态 |
| `--primary-fg` | `#051318` | `#141210` | 深暖炭文字（与 `#f2efe9` 对比度 `15.8:1`） |
| `--primary-soft` | `rgba(34, 211, 238, 0.13)` | `rgba(242, 239, 233, 0.11)` | 搜索高亮/内部跳转/完成态安静暖白轻底 |
| `--primary-border` | `rgba(34, 211, 238, 0.36)` | `rgba(242, 239, 233, 0.28)` | 流式回复边框与轻量描边 |
| `--primary-shadow` | `0 0 0 1px rgba(34, 211, 238, 0.28)` | `0 1px 0 rgba(255, 255, 255, 0.12), 0 2px 10px rgba(0, 0, 0, 0.35)` | 去青色外框阴影 |
| `--bg-active-pill` | `#22d3ee` | `#282420` | 选中项底色较未选态抬亮一层（不再大面积填彩色） |
| `--text-active-pill` | `#051318` | `#f2efe9` | 选中项白字加粗 |
| `--bg-active-pill-badge` | `rgba(5, 19, 24, 0.2)` | `rgba(242, 239, 233, 0.14)` | 选中项内计数底色 |
| `--bg-inactive-pill-badge` | `rgba(255, 255, 255, 0.08)` | `rgba(242, 239, 233, 0.08)` | 未选态计数底色 |
| `--success` | `#34d399` | `#34d399`（保持） | 仅保留做小面积信号点/小图标 |
| `--success-soft` / `-border` | `rgba(52,211,153,0.12)` / `0.35` | `#1d1a17` / `#2a2622` | 运维侧统一收敛为暖灰中性底/边，杜绝大面积绿填充与绿边框 |
| `--danger` / `--warning` / `--thinking` | 原值不变 | 原值不变 | 红=L3 高危、琥珀=L2 待批/阈值预警信号色严格不动 |

- **选中态 2–3px 细指示条落地**：在 `PageHeader.tsx`（`SegmentedTabs`）、`MobileSidebarDrawer.tsx`（移动导航 + 模式切换）、`SettingsView.tsx`（服务商预设）、`ChatView.tsx`（`全部会话` 激活态）补语义属性 `data-active-tab="true"` / `data-nav-active="true"`，由 `motion.css` 仅在 `[data-theme='ops']` 下施加 `inset 0 -2px 0 var(--primary)` / `inset 3px 0 0 var(--primary)` 暖白指示条（桌面侧栏既有 `3px` 左侧指示条同步随 `--primary` 转为暖白；宠物侧零影响）。
- **运维审批「通过」按钮（`[data-theme='ops'] .btn-approve`）**：按「绿不许再做大面积填充」红线，运维侧改为暖象牙白主按钮（`var(--primary)` / `var(--primary-fg)`），与右侧红色「拒绝」形成鲜明对比；宠物侧 `.btn-approve` 绿色保持零改动。
- **技能开关滑块对比度保护（`VaultPetView.tsx:583`）**：启用态滑块改 `bg-[var(--primary-fg)]`（宠物侧仍为 `#ffffff` 零变化，运维侧在暖白轨道上呈深炭 `#141210` 清晰可辨）。
- **顶栏状态胶囊**：保留现状（绿点 + 「运行正常 · 随时待命」），未改动。

---

## 2. 第 3 项：成功安静化与分指标进度条阈值表

### 2.1 资源进度条分指标阈值（`apps/ui/src/lib/opsMetricsTone.ts` + `OpsView.tsx`）

默认健康态统一为暖灰 `bg-[var(--text-muted)]`（`#807970`），不再使用绿色填充；仅越线时点亮琥珀/红：

| 指标 (`OpsMetricKey`) | 正常态（暖灰） | 预警态（琥珀 `--warning`） | 危险态（红 `--danger`） | 定值理由 |
| --- | --- | --- | --- | --- |
| **根分区磁盘 (`disk`)** | `< 85%` | `≥ 85%` | `≥ 93%` | 对齐工单与现有 85% 巡检告警线；≥93% 逼近只读/写满风险 |
| **内存占用 (`mem`)** | `< 80%` | `≥ 80%` | `≥ 90%` | 对齐工单指定档位；≥80% 提示关注，≥90% 面临 OOM 风险 |
| **CPU 占用 (`cpu`)** | `< 80%` | `≥ 80%` | `≥ 92%` | 2–4 核 VPS 短时峰值常见于 60–75%，≥80% 持续偏高预警、≥92% 饱和标红 |
| **Swap 交换空间 (`swap`)** | `< 80%` | 无（仅设红档） | `≥ 80%` | Linux 轻中度 Swap 属正常冷页换出，仅在 ≥80% 严重抖动时标红（遵工单「拿不准宁可只设红档」） |

- **组件层越线实测验证（无头 Chromium mock `/api/ops/metrics`）**：
  - 健康态（`CPU 18.4% / Mem 40% / Swap 3% / Disk 42.6%`）：4 条全为 `tone: "normal"`, `bg: rgb(128, 121, 112)`。
  - 预警档（`CPU 81.2% / Mem 82% / Swap 75% / Disk 86%`）：`cpu`/`mem`/`disk` 变 `warning`（`rgb(251, 191, 36)`），`swap` 保持 `normal` 暖灰。
  - 危险档（`CPU 93.4% / Mem 91% / Swap 85% / Disk 94.2%`）：4 条全变 `danger`（`rgb(248, 113, 113)`）。

### 2.2 全站其余成功态收敛清单

| 位置 | 改前 | 改后 |
| --- | --- | --- |
| `OpsView.tsx` 顶部健康横幅（正常态） | `bg-[var(--success-soft)] border-[var(--success-border)]` + 绿标题 + 绿图标 | 普通 `muse-card` 卡片底与边 + 标题前 10px 小绿点 + 正文色标题（超标态仍维持红横幅） |
| `OpsView.tsx` 审计行（`exit_code === 0`） | `bg-[var(--success-soft)] text-[var(--success)]` 绿胶囊 | 无底无边灰字 + 前置 6px 小绿点（`rgba(0,0,0,0)` + `rgb(172,165,155)`） |
| `OpsView.tsx` 审计行（失败行） | 仅红胶囊，整行无底色 | 保留红胶囊并加边框 `border-[var(--danger-border)]` + 整行轻红底 `bg-[var(--danger-soft)]/50` 强化醒目度 |
| `lib/backupStatus.ts` + `OpsView.tsx` / `VaultPetView.tsx`（「备份正常」） | `bg-[var(--success-soft)] text-[var(--success)]` 绿底胶囊 | 中性暖灰胶囊 `bg-[var(--neutral-bg)] text-[var(--text-secondary)]` + 前置 6px 小绿点 |
| `OpsLivingPanel.tsx` 主机健康摘要卡「正常」 | `bg-[var(--success-soft)] text-[var(--success)]` 绿底胶囊 | 中性暖灰胶囊 `bg-[var(--neutral-bg)] text-[var(--text-secondary)]`（保留左侧小绿对勾图标） |
| `VaultPetView.tsx` 备份清单「无密钥自证：通过（0 泄露）」 | 整段 `text-[var(--success)]` 绿字 | 正文色 `text-[var(--text-primary)]` + 前置 6px 小绿点 |
| `SettingsView` / `ApprovalsView` / `CopyButton` 运维侧 `--success-soft` / `-border` | 绿半透底与绿边框 | 经 `[data-theme='ops']` 变量统一收敛为 `#1d1a17` / `#2a2622`（宠物侧绿柔底零变化） |

---

## 3. 第 4 项：全仓写死颜色清扫清单

| 文件与行号 | 旧值 | 处置 | 原因 |
| --- | --- | --- | --- |
| `apps/ui/src/App.tsx:175` | `resolved === 'ops' ? '#000000'` | 改为 `'#0C0B0A'` | 运维 `meta[name="theme-color"]` 对齐暖黑底（宠物 `#FAF6F0` 不动） |
| `apps/ui/src/index.css:472,478,480,485,503` | `#e6edf3`、`#253447`、`rgba(34,211,238,0.45)`、`#d1fae5`、`#223041` | 全换成 `var(--text-primary)` / `var(--bg-surface-hover)` / `var(--primary-border)` | 运维按钮按压态原写死冷蓝灰与荧光青 |
| `apps/ui/src/index.css:490,495` | `#fee2e2`、`rgba(248,113,113,0.24)` | **保留** | L3/危险按钮红色信号按压态 |
| `apps/ui/src/motion.css:143` | `rgba(34, 211, 238, 0.025)` | 改为 `rgba(242, 239, 233, 0.022)` | 运维斜向光带扫光去青转暖白 |
| `apps/ui/src/motion.css:292–305` | `#22d3ee` / `rgba(34,211,238,...)`（`composer-flash-cyan`） | 宠物侧原样保留；运维侧新增 `[data-theme='ops'] .composer-flash-cyan` 走 `composer-flash-ops`（`var(--primary)`） | 保证宠物侧发送闪光零变化，同时彻底清除运维侧青色闪光 |
| `apps/ui/src/motion.css:421–423` | `rgba(34, 211, 238, 0.11)` | 改为 `rgba(242, 239, 233, 0.07)` | 运维新消息入场扫光去青转暖白 |
| `apps/ui/src/motion.css:111–113` | `rgba(255, 206, 148, 0.26)` / `rgba(255, 184, 118, 0.1)` | **保留** | 台灯暖光氛围本就是暖色 |
| `apps/ui/src/components/SettingsView.tsx:1339–1370` | `border-[#1f2b38]`、`bg-black`、`rgba(34,211,238,0.14)`、`bg-[#0e2630]/90 border-[#1e4f61]`、`bg-[#0e1014]/90`、`bg-[#22d3ee] text-[#051318]` | 容器挂 `data-theme="ops"` 全面改用 `var(--bg-canvas)` / `var(--border)` / `var(--bg-user-bubble)` / `var(--bg-card)` / `var(--primary)` / `var(--primary-fg)`，纯黑辉光改为 `rgba(242,239,233,0.08)` | 运维背景预览卡彻底消除冷蓝灰/荧光青且自动跟随运维变量（宠物预览卡 L100–1287 零改动） |
| `apps/ui/src/components/StateBackgroundPlayer.tsx:203,424–427` | `rgba(34, 211, 238, 0.065)`、`#000000` / `rgba(0,0,0,...)` | 改为 `rgba(242, 239, 233, 0.045)` 暖辉光与 `var(--bg-canvas)` / `rgba(12, 11, 10, ...)` 暖黑渐变 | 去青光且与 `#0c0b0a` 暖黑底无缝衔接（L197–201 `#000` 为 CSS `maskImage` alpha 通道，保留） |
| `apps/ui/src/components/CopyButton.tsx:49,57` | L57 `text-[#34D399] border-[#34D399]/40`；L49 `text-[#34D399]` | L57 微气泡改 `text-[var(--terminal-text)] border-[var(--terminal-border)]` 去绿边框；L49 16px 小对勾保留 `#34D399` | 终端深底上保持小信号绿对勾清晰可读（兼顾宠物深棕终端），去掉绿边框胶囊 |
| `ApprovalsView.tsx:399–401`、`MarkdownBody.tsx:78–80`、`LoginGate.tsx`、`PetAvatar.tsx`、`PetBackgroundLayer.tsx`、`PetView.tsx`、`SendSparkles.tsx` | 宠物侧色值、终端红黄绿三点、遮罩 `#000` | **全部保留不动** | 属宠物侧或遮罩/装饰小点，严守红线 |

---

## 4. 第 5 项：运维代码块暖色调高亮表（`apps/ui/src/index.css` `[data-theme='ops'] .code-hl`，底色 `#11100e`）

| 语法角色 | 旧冷色调 | 新暖色调 | 视觉区分与对比度（对 `#11100e`） |
| --- | --- | --- | --- |
| `keyword` / `selector-tag` / `doctag` | `#38e2f8`（荧光青） | `#e39a72`（暖陶土橙，粗体） | `7.9:1`，与正文/字符串清晰区分 |
| `string` / `regexp` / `template-tag` | `#52e596`（荧光绿） | `#b5be7a`（低饱和鼠尾草橄榄） | `9.7:1`，暖植物色调 |
| `comment` / `quote` | `#8397ad`（冷灰蓝） | `#8b8278`（暖灰褐，斜体） | `4.9:1`，安静不抢正文 |
| `number` / `literal` / `symbol` / `bullet` | `#fbbf24`（亮黄） | `#e6b972`（柔和暖赭金） | `10.6:1`，压低饱和度 |
| `title` / `function_` / `section` | `#7dd3fc`（天蓝） | `#f0d4a8`（暖沙米白） | `13.0:1`，函数名一眼可辨 |
| `built_in` / `type` / `class_` | `#c4b5fd`（薰衣草紫） | `#d49b8e`（干枯玫瑰陶红） | `7.6:1`，类型与内置符号独立色相 |
| `variable` / `attr` / `property` / `params` | `#fda4af`（冷粉） | `#d9b296`（暖杏麦色） | `9.6:1` |
| `meta` / `subst` | `#b8cde0`（冰蓝） | `#c7beb3`（暖羊皮灰） | `10.2:1` |

（宠物侧 `.code-hl` 色表 L989–1042 逐字节未动；`highlightCodeToHtml` 逻辑与 `CodeBlock` 组件结构零改动。）

---

## 5. 全批五项验收、截图自查与红线自证

- **五项门禁全绿**：
  - `pnpm check:boundaries`：**PASS**（145 files, 678 imports, 0 violations, `R1/R2/R3/R5: 0`, R4 allowlisted `12/12` matched）
  - `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
  - `pnpm typecheck`：**PASS**（shared / brain / ui 全部 0 错误）
  - `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 54 files, 0 warnings, 0 errors）
  - `pnpm --filter @my-agent/ui test` + `pnpm test`：**PASS**（`@my-agent/ui` **5/5**、`@my-agent/shared` **3/3**、`@my-agent/brain` **46/46**；测试时按惯例将 `TEMP/TMP` 指向同仓 `.agent-data\tmp` 并在测后清理）
- **无头 Chromium 全页实测截图（`1440×900` & `390×844`）**：
  - 运维对话页（桌面+移动）：暖黑底 `rgb(12, 11, 10)` 与右侧暖色小窝融为一体；零荧光青；模式切换选中态抬亮暖灰 + `2px` 暖白底条一眼可分；发送与通过按钮为暖象牙白底 `rgb(242, 239, 233)` + 深炭字 `rgb(20, 18, 16)`；TypeScript/Bash 代码高亮全暖色且各语法角色清晰可辨。
  - 运维主机体检页（桌面+移动）：全健康状态下仅健康结论/备份/成功审计行保留小绿点信号，4 条资源进度条为暖灰 `rgb(128, 121, 112)`；失败审计行红底红胶囊瞬间凸显；越线 mock 精确触发预警琥珀与危险红。
  - 运维设置页（桌面+移动 + 外观预览卡）：模型凭证/服务商预设/外观运维预览卡均无冷蓝灰与荧光青残留。
  - 宠物对话页（`1440×900`）：`bodyBg = rgb(250, 246, 240)`、发送按钮珊瑚红 `rgb(212, 86, 74)`、选中态深可可 `rgb(36, 27, 21)`、零底部指示条注入，逐项确认零变化。
- **红线与 `UI_RULES.md` 自证**：
  - `git diff --stat -- apps/brain packages/shared ops-hand apps/ui/src/components/chat/OpsReplySurface.tsx` → **空（0 行改动）**。
  - `apps/ui/src/index.css` 宠物主题块（L1–125、`.pet-bg-*`、宠物 `.code-hl`）**逐字节零改动**。
  - 所有豁免文件净增行数均 `≤ +30`（`OpsView.tsx` `+21`、`VaultPetView.tsx` `+8`、`index.css` `+7`、`SettingsView.tsx` `+4`、`ChatView.tsx` `+1`、`App.tsx` `0`），新建 `apps/ui/src/lib/opsMetricsTone.ts` 仅 27 行。


---

# WORKORDER-NOTES — 2026-12-10（前端工单 · 质感批：字体上线 / 噪点 / 暖光 / 环境动效 / 展示字 / 琥珀瘦身 / 哑金细线 / 批末杂项）

Baseline: `156da26`  
Execution order: 严格按编号顺序执行 `1 → 2 → 3 → 4 → 5 → 6 → （无头实屏验收第 6 项通过后）→ 7 → 8`  
Scope: **纯前端 `apps/ui/**` + `WORKORDER-NOTES.md`**；`apps/brain/**`、`packages/shared/**`、`ops-hand/**` **零改动**；`156da26` 暖黑底色与暖石墨灰阶地基（`#0c0b0a` / 框架去色 / 成功安静化）零回改；圆角形状、审批页结构（无分组/折叠）、宠物主题色值与 `PetDisplayRound` `@font-face` 零改动；未新增任何徽标、红点或常驻提醒条。

---

## 1. 第 1 项：自托管字体来源与体积（零外链 CDN）

- **落点**：`apps/ui/public/fonts/*.woff2`、`apps/ui/src/fonts.css`（`font-display: swap`，Latin `unicode-range` 分片，中文继续走现有系统兜底栈）、`apps/ui/src/main.tsx`（在 `./index.css` 之前引入）；`--font-ui` 与 `--font-mono` 变量值与宠物 `PetDisplayRound` 保持零改动。

| 字体文件（`apps/ui/public/fonts/`） | 字体族与字重 | 官方开源出处与协议 | 文件体积 |
| --- | --- | --- | ---: |
| `inter-latin-wght-normal.woff2` | `Inter`（Variable `100..900`） | `@fontsource-variable/inter@5.3.1`（上游 rsms/inter，SIL OFL 1.1） | `48,256 bytes`（`47.1 KB`） |
| `jetbrains-mono-latin-400-normal.woff2` | `JetBrains Mono`（`400..500`） | `@fontsource/jetbrains-mono@5.3.1`（上游 JetBrains/JetBrainsMono，SIL OFL 1.1） | `21,168 bytes`（`20.7 KB`） |
| `jetbrains-mono-latin-600-normal.woff2` | `JetBrains Mono`（`600..700`） | `@fontsource/jetbrains-mono@5.3.1`（上游 JetBrains/JetBrainsMono，SIL OFL 1.1） | `21,860 bytes`（`21.3 KB`） |

- **实测证据（无头 Chromium `document.fonts`）**：`Inter` (`100 900`)、`JetBrains Mono` (`400 500` & `600 700`)、`PetDisplayRound`、`PetDisplayFallback` 全部 `status: "loaded"`；桌面 `1440×900` 与移动 `390×844` 下指标数字与时间戳一致呈现 JetBrains Mono 字形。

---

## 2. 第 2 项 & 第 3 项：中性灰噪点纹理 + 极低暖光 / 面板高光 / 短页遮罩

- **第 2 项（噪点纹理，仅运维）**：
  - `apps/ui/src/App.tsx` 在根背景层（`z-0`）仅 `activeTheme === 'ops'` 挂载 `<div aria-hidden="true" data-ops-grain="true" className="ops-canvas-grain" />`。
  - `apps/ui/src/motion.css`：180×180px 无缝内联 SVG `feTurbulence`（`feColorMatrix saturate=0` 纯中性灰、零色偏），`opacity: 0.026`（2.6%）、`mix-blend-mode: overlay`、`pointer-events: none`、静态零动画，层级位于画布之上、全部 `z-10` 面板之下；宠物侧不挂载。
- **第 3 项（光与短页遮罩，仅运维）**：
  - **画布暖光**：恢复 `apps/ui/src/index.css` `[data-theme='ops']` 下 `--canvas-glow`：`radial-gradient(ellipse 58% 52% at 78% 44%, rgba(255, 206, 148, 0.045) 0%, rgba(255, 198, 138, 0.018) 42%, transparent 74%)`（峰值 `0.045 < 0.05`，自右侧台灯方位漫出，未新造发光体系）。
  - **面板上沿高光**：`--shadow-card` / `--shadow-soft`（`index.css`）与 `.ops-ai-bubble`（`motion.css`）增加暖白 1px 内顶棱 `inset 0 1px 0 rgba(255, 248, 238, 0.045)`（第 7 项落地后在非审批运维卡与回复面上精修为哑金内顶棱，见第 6 节）。
  - **短页面遮罩**：在 `App.tsx` 仅为 `ops`（主机体检）与 `settings`（设置）两块 `<section>` 添加 `data-ops-short-scrim="true"`，`motion.css` 在 `[data-theme='ops']` 施加 `rgba(12, 11, 10, 0.13–0.16)` 暖黑渐变遮罩，压住穿透半透明卡片的酷酷白身子；对话页（`chat`）未加，保持定版气泡与场景关系。

---

## 3. 第 4 项：动效参数新旧对照表（只慢环境，交互零变慢）

| 动效项 | 类别 | 旧参数 | 新参数 | 约束校验 |
| --- | --- | --- | --- | --- |
| `ambient-lamp-breathe`（台灯径向暖光） | 环境 | 周期 `5s`，`opacity 0.25 ↔ 0.40`（摆幅 `0.15`） | 周期 **`16s`**，`opacity 0.27 ↔ 0.345`（摆幅 **`0.075`**，减半） | 落入 12–20s、摆幅减半；reduced-motion 静态 `0.3` |
| `ambient-scene-breathe`（全场景明暗） | 环境 | 周期 `14s`，`brightness 0.97 ↔ 1.03`（`±3%`） | 周期 **`18s`**，`brightness 0.985 ↔ 1.015`（**`±1.5%`**，减半） | 落入 12–20s、摆幅减半；reduced-motion `none` |
| `ambient-diagonal-sweep`（斜向光带扫过） | 环境 | 周期 `24s` 连续扫过 | 周期 **`60s`**（`0%–24%` 轻扫，`24%–100%` 静默离屏） | 间隔拉长 2.5×；reduced-motion 隐藏 |
| `msg-user-enter`（用户消息入场） | 交互 | `200ms`，签名缓动，`translate3d(8px, 0, 0)` | **`200ms`**（不变），签名缓动不变，`translate3d(5px, 0, 0)` | 时长零变慢；位移 `8px → 5px` |
| `msg-assistant-enter`（回复入场） | 交互 | `220ms`，签名缓动，`translate3d(0, 8px, 0)` | **`220ms`**（不变），签名缓动不变，`translate3d(0, 5px, 0)` | 时长零变慢；位移 `8px → 5px` |
| `bubble-enter`（`index.css` 气泡入场） | 交互 | `200ms`（移动 `150ms`），`translate3d(0, 7px, 0)` | **`200ms` / `150ms`**（不变），`translate3d(0, 5px, 0)` | 时长零变慢；位移 `7px → 5px` |
| 连续消息 / 工具卡错开（stagger） | 交互 | `SegmentedBubbles` `55ms`；`OpsReplySurface` 工具卡与正文同帧入场 | `SegmentedBubbles` **`40ms`**；`OpsReplySurface` 工具卡 `0ms` + 正文 `.msg-stagger-1` **`40ms`**（`.msg-stagger-2` `80ms`） | 落入 `30–50ms`；reduced-motion 归零 `0ms !important` |
| 按钮悬停 / 面板展开 / 发送弹跳 / 抽屉 | 交互 | `150ms` / `240ms` / `280ms` / `240ms` | **原值不变（≤ 0.3s）** | 零交互变慢 |

---

## 4. 第 5 项：三处展示字（严格封顶 3 处）+ `tabular-nums`

- **三处展示字清单（经 Chromium DOM 查询 `data-ops-display-spot` 唯一集合严格为 3 类，无第 4 处）**：
  1. `(a) brand`：`App.tsx`（桌面侧栏）与 `MobileSidebarDrawer.tsx`（移动侧栏）的「酷酷 `OPS`」字标——中文无衬线 `.ops-display-brand`（字重 700、字距 `0.04em`）+ 英文 `OPS` 走 `.ops-display-kicker`（JetBrains Mono 全大写 + `letter-spacing: 0.12em`）。
  2. `(b) brief-header`：`OpsLivingPanel.tsx` 右栏底部「要紧事 / `OPS BRIEF`」小节标题——英文 `OPS BRIEF` 走 `.ops-display-kicker`（JetBrains Mono 全大写 + `letter-spacing: 0.12em`）。
  3. `(c) page-title`：`PageHeader.tsx` 各页大标题 `<h2>`——中文无衬线 `.ops-display-heading`（字重 700、收紧字距 `-0.025em`），未引入任何衬线体。
- **`tabular-nums` 全覆盖**：`OpsView.tsx`（KPI 百分比、负载、磁盘/内存容量、最后更新时间、备份成功时间、审计耗时与时间戳）、`ApprovalsView.tsx`（创建时间、近 7 天统计、字数）、`VaultPetView.tsx`（文件计数、备份时间与字节数）、`PetView.tsx`（草稿/帖子字数）、`SettingsView.tsx`（设备与 Passkey 时间）、`ChatView.tsx` / `ChatMessageItem.tsx`（会话消息数、消息时间戳）。

---

## 5. 第 6 项：L2 琥珀瘦身（先于第 7 项独立验收通过）

- **落点**：`apps/ui/src/components/ApprovalsView.tsx`（commit `c5f77dd`）。
- **改动**：
  1. **顶部线细化**：L2 卡片顶部琥珀色条由 `h-1.5`（6px）收细至 **`h-[2px]`（2px）**；L3 红色卡片 `h-1.5` 保持零改动。
  2. **去重保留单一标签**：在 L2 `PENDING` 卡上**保留「外发确认（L2）」徽章**、删去右侧重复的琥珀色「待审批」标签。**选留理由**：「外发确认（L2）」同时表达了“待我人工确认”的行动指令与“L2 社媒外发”的风险等级，而本页本身即处于「待审批」默认页签，右侧再挂一条琥珀色「待审批」属于纯语义重复；在非 `PENDING` 历史记录（已通过/已拒绝/已过期）与全部 L3 卡上，右侧状态标签仍照常显示。
  3. **拆掉双层盒子**：L2 社媒预览区由套框 `rounded-[var(--radius-card)] bg-[var(--bg-soft)] border border-[var(--border)] p-4` 扁平化为单层分隔 `border-t border-[var(--border)]/70 pt-3.5 space-y-3`，消除外框套内框的视觉噪音。
- **独立先验结论（无头 Chromium 实屏核验后才启动第 7 项）**：L2 卡仅剩 `2px` 顶线 + 单一「外发确认（L2）」标签，辨识度清晰不降；L3 红色卡（`6px` 红顶条、`高风险（L3）`、`待审批`、命令终端盒、操作按钮）逐像素与改前一致。

---

## 6. 第 7 项：哑金细线（全站克制 5 处，审批卡与审批页内容区零金色）

- **配色变量（仅 `[data-theme='ops']`，`apps/ui/src/motion.css`）**：
  - `--deco-ops-gold-line: rgba(212, 175, 120, 0.28)`（低饱和哑金细线）
  - `--deco-ops-gold-bevel: rgba(212, 175, 120, 0.22)`（1px 卡片内顶棱高光线）
- **全站使用清单（共 5 处，均为 1px 细线或内顶高光线，零色块、零填充、零按钮底色）**：
  1. **酷酷字标下划线**：`[data-theme='ops'] [data-ops-display-spot='brand']::after`（`App.tsx` 桌面侧栏 + `MobileSidebarDrawer.tsx` 移动侧栏，1px 渐变哑金下划线）。
  2. **侧栏品牌区分隔线**：`[data-theme='ops'] [data-ops-gold-divider='sidebar-brand']`（`App.tsx` + `MobileSidebarDrawer.tsx` 品牌头底边 1px 哑金线）。
  3. **简报小节分隔线**：`[data-theme='ops'] [data-ops-gold-divider='ops-brief']`（`OpsLivingPanel.tsx`「要紧事 / OPS BRIEF」底边 1px 哑金线）。
  4. **运维 AI 回复面 1px 内顶高光线**：`[data-theme='ops'] .ops-ai-bubble`（`inset 0 1px 0 var(--deco-ops-gold-bevel)`）。
  5. **运维短页非审批卡片 1px 内顶高光线**：`[data-theme='ops'] [data-ops-short-scrim='true'] .muse-card:not([data-approval-card]):not([data-inline-approval])`（仅作用于主机体检 `OpsView` 与设置 `SettingsView` 普通卡片，规则级显式排除所有审批卡与行内审批卡）。
- **审批页零金色 & 同屏区分实屏验收**：
  - Chromium DOM + 截图确认：`/approvals` 内容区 `goldDividersInApprovalsPane = 0`，全部 L2/L3 审批卡 `hasGoldInBoxShadow: false`、`hasGoldInBorder: false`；`Ops Chat` 右下简报区 1px 哑金分隔线（`rgba(212,175,120,0.28)`）紧邻下方高饱和琥珀徽标 `抠抠 1`（`#fbbf24`），线与标签形态与饱和度截然分离、完全不混。

---

## 7. 第 8 项：批末杂项逐处落点清单

1. **全站时间格式统一显式中文 24 小时制（`'zh-CN'`, `hour12: false`）**：
   - 新增纯工具模块 `apps/ui/src/lib/formatDisplay.ts`（139 行 `≤ 250`）提供 `formatDateTime24` / `formatTime24` / `formatDateZh`。
   - 全仓清扫全部 **6 处**裸 `toLocale*()` 调用（改后全仓 `toLocale(?:String|TimeString|DateString)\(\s*\)` grep 为 0）：
     - `apps/ui/src/components/ApprovalsView.tsx:427`（审批卡创建时间 → `formatDateTime24` + `tabular-nums`）
     - `apps/ui/src/components/OpsView.tsx:120`（命令审计行时间 → `formatTime24`）
     - `apps/ui/src/components/OpsView.tsx:617`（体检页备份摘要最近成功时间 → `formatDateTime24`）
     - `apps/ui/src/components/VaultPetView.tsx:634`（记忆→备份与恢复最近成功时间 → `formatDateTime24`）
     - `apps/ui/src/components/SettingsView.tsx:284`（设备最后活跃日期 → `formatDateZh`）
     - `apps/ui/src/components/SettingsView.tsx:1446`（Passkey 添加日期 → `formatDateZh` + `tabular-nums`）
2. **原始 ID 收纳为可点击复制等宽标签**：
   - 新增 `apps/ui/src/components/CopyIdTag.tsx`（103 行 `≤ 350`），复用既有 `apps/ui/src/lib/clipboard.ts`（`copyPlainText` + `COPY_FEEDBACK_MS`）实现点击复制与 `已复制` 反馈；导出 `CopyIdTag` / `CopyIdText` / `CopyIdNodes`（零非组件导出，oxlint 0 警告）。
   - 落点清单（会话内子任务头部的 `subagentHeader.taskId` 按规矩保持不动）：
     - `apps/ui/src/components/ApprovalsView.tsx`：审批卡底栏 `item.id`（`apr_…`）改用 `<CopyIdTag id={item.id} />`。
     - `apps/ui/src/components/PetView.tsx`：草稿审核卡片 `draft.post_id`（`pst_…`）改用 `<CopyIdTag />`；顶部状态条 `statusMsg`（含送审 `apr_…`/`pst_…`）改用 `<CopyIdText />`。
     - `apps/ui/src/components/OpsView.tsx`：`/etc` 回滚提交成功提示 `notice`（含 `res.approval.id`）改用 `<CopyIdText />`。
     - `apps/ui/src/components/MarkdownBody.tsx`：`p` / `li` / `td` 正文与精确匹配原始 ID 的行内 `code` 自动将 `apr_…` / `tsk_…` / `pst_…` 渲染为 `<CopyIdTag />`（代码块 `<pre>` 不受影响）。
3. **侧栏 hover 抬高一档（暖灰体系内，无新色）**：
   - `apps/ui/src/index.css` `[data-theme='ops']`：`--bg-surface-hover` 由 `#25221e` 抬至 **`#2f2b26`**（桌面侧栏与移动侧栏共用同一变量，明显可感且仍严守暖石墨阶梯）。
4. **发送按钮禁用态对比度提升（仅运维，光标与禁用语义不变）**：
   - `apps/ui/src/motion.css`：`[data-theme='ops'] [data-chat-composer='true'] button[type='submit']:disabled` 改用暖炭底 `#2c2824` + 暖灰字 `#a49c92`（对比度 ~5.4:1，WCAG AA）+ `1px solid var(--border-strong)` + `opacity: 0.92` + `cursor: not-allowed`；与启用态暖象牙白 `#f2efe9` 一眼区分且清晰可读，宠物侧不受影响。
5. **路径按段截断（保住文件名可见）**：
   - `apps/ui/src/lib/formatDisplay.ts` 实现 `truncatePathBySegments` 与 `formatCommandWithTruncatedPaths`（保留前缀 + `/…/` + 末尾目录与完整文件名，并保留完整 `title` 悬浮提示）。
   - 落点清单：
     - `apps/ui/src/components/OpsView.tsx`（`AuditLogRow` 审计命令行：`cat /var/backups/.../postgresql-cluster-manifest.json` → `cat /…/postgresql-cluster-manifest.json`）
     - `apps/ui/src/components/chat/ToolCallCard.tsx`（步骤行与运行中头部 `targetPath`）
     - `apps/ui/src/components/VaultPetView.tsx`（备份内容清单表 `f.path` 与源码编辑抽屉头 `drawerPath`）

---

## 8. 全批五项全绿、截图验收与红线自证

- **五项全绿**：
  - `pnpm check:boundaries`：**PASS**（scanned 147 files, 693 imports, 0 violations; `R1/R2/R3/R5: 0`; R4 allowlisted `12/12` matched）
  - `pnpm typecheck`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全部 0 错误）
  - `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 56 files, 0 warnings, 0 errors）
  - `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
  - `pnpm --filter @my-agent/ui test` + `pnpm test`：**PASS**（`@my-agent/ui` **5/5**、`@my-agent/shared` **3/3**、`@my-agent/brain` **46/46**；测试时按惯例将 `TEMP/TMP` 指向同仓 `.agent-data\tmp` 规避本机 C 盘 85% 保护线并在测后清理）
- **无头 Chromium 截图验收（9 张全览）**：
  - 运维对话（`1440×900` + `390×844`）：真字体加载、中性噪点、极低暖光、5 处哑金细线清晰克制、正文内 `apr_…`/`tsk_…` 转为复制标签、发送禁用态清晰可读。
  - 主机体检（`1440×900` + `390×844`）：短页暖黑遮罩压住背景对比、等宽对齐数字、24h 中文时间、审计长路径按段截断保住文件名。
  - 设置（`1440×900` + `390×844`）：短页暖黑遮罩与 1px 哑金内顶棱清晰一致，无冷色残留。
  - 审批（`1440×900` + `390×844`）：L2 瘦身为 `2px` 顶线 + 单标签 + 扁平预览；L3 未动；审批页内容与卡片零金色；创建时间 24h 中文 + ID 可点击复制标签。
  - 宠物对话（`1440×900`）：`theme = "pet"`、`bodyBg = rgb(250, 246, 240)`、`sendBg = rgb(212, 86, 74)`、`grainPresent = false`、`brandAfterContent = "none"`——零回退。
- **红线与 `UI_RULES.md` 自证**：
  - `git diff 156da26 -- apps/brain packages/shared ops-hand` → **空（0 行改动）**。
  - `apps/ui/src/index.css` 宠物主题块（L1–125）与 `motion.css` `PetDisplayRound` `@font-face` **逐字节零改动**。
  - 新建模块规模：`formatDisplay.ts` 139 行（`≤ 250`）、`CopyIdTag.tsx` 103 行（`≤ 350`）；两次提交中全部豁免文件净增行数均 `≤ +30`。
  - 提交序列：`c5f77dd`（第 1–6 项）→ 本提交（第 7–8 项 + `WORKORDER-NOTES.md`）。


---

# WORKORDER-NOTES — 2026-12-10（前端工单 · 手感批：页面编排 / 按压回弹 / 指示条滑动 / 列表错峰 / 抽屉弹层 / 滚动 / 模式切换大时刻 / hover 统一）

Baseline: `03672e2`  
Revertability: **2 个独立成组提交**（Part 1: `8cd0f90`；Part 2 + NOTES: 本提交），整批可单独 `git revert <part2> <part1>` 完整回退至 `03672e2`。  
Scope & Static Freeze: **纯前端时间维度与交互手感改造**，`apps/brain/**`、`packages/shared/**`、`ops-hand/**`、`apps/ui/src/index.css`（双主题色值、圆角、字体变量）与 `apps/ui/src/fonts.css` **逐字节零改动**；聊天消息入场动效（5px / 40ms / 200ms & 220ms）**零改动**且严禁与列表错峰叠加；所有动画严格限定 `transform` 与 `opacity`（表面/hover 过渡仅限颜色/边框/阴影，零布局属性动画），并在 `prefers-reduced-motion: reduce` 下全部塌缩为即时切换。

---

## 1. 全批新旧动效参数对照总表

| 维度 | 编排项 | 旧参数（基线 `03672e2`） | 新参数（本批 `motion.css` + `motionOrchestration.ts` / `scrollMotion.ts`） | 降级（`reduced-motion`） |
| --- | --- | --- | --- | --- |
| 1. 页面切换 | 新页入场 | `185ms` `cubic-bezier(0.22,1,0.36,1)` 纯 `opacity` + 固定 `translateY(6px)`，无方向 | 按导航序带方向滑入：前向 `+8px → 0` / 后向 `-8px → 0`，桌面 **`260ms`** / 移动 **`200ms`**，签名缓动 `cubic-bezier(0.16,1,0.3,1)`；同页不播；`pointer-events: auto` 即时生效 | `animation: none` 即时切换 |
| 1. 页面切换 | 旧页退场 | `150ms ease` opacity + visibility | **`150ms ease`** 纯 `opacity` 淡出，零位移（让位新页，避免双向打架） | `transition: none` |
| 1. 页面切换 | 首页/切页块错峰 | 无 | 非对话面板页（`PetView`/`ApprovalsView`/`OpsView`/`VaultPetView`/`SettingsView`）首层内容块前 **6** 项以 **`36ms`** 间隔、`5px` 上浮淡入（`230ms`），仅 `[data-pane-entering='true']` 480ms 窗口生效，页内数据刷新零重播 | `animation: none` |
| 2. 按压回弹 | 运维 `.btn-*` 与自绘控件 | 宠物 `.btn-*` 有 `0.97`/`0.94`，**运维侧 `.btn-*:active` 显式写死 `transform: none`**；大量自绘卡片/行/开关/筹码零反馈 | 全站双主题统一 **`120ms`** 签名缓动按压回弹：常规按钮/筹码/标签/开关 `scale(0.97)`，图标钮 `scale(0.95)`，大卡片 `scale(0.99)`，列表行底色加深 + `scale(0.994)`；`:disabled` 严禁缩放 | `transform: none` |
| 3. 指示条滑动 | 桌面/移动模式切换 & 全站 `SegmentedTabs` | 选中底色与指示条瞬间跳变 | 独立 GPU 滑块 `.segmented-tab-slider` 以 `transform: translate3d(x, y, 0)` **`260ms`** 签名缓动真滑动（零 width/height 动画）；文字颜色 `260ms` 跟随过渡 | `transition: none` |
| 3. 指示条滑动 | 桌面侧栏导航 | 仅 3px 左侧竖条 `200ms` 滑动，选中卡片底色瞬切 | 3px 指示条 `.nav-indicator` 与选中卡片底块 `.nav-bg-slider` 同步 **`260ms`** 签名缓动真滑动 | `transition: none` |
| 3. 指示条滑动 | 多行筹码 / 移动 2×3 网格导航 | 瞬切 | 替代方案：`chip-activate-settle` **`220ms`** 淡入 + `scale(0.98 → 1)` 微缩放落位 | `animation: none` |
| 4. 列表错峰 | 审批/审计/会话/宠物草稿 | 整列一帧同时出现 | `useOnceSeenStagger` 按稳定 `id` 仅对新挂载条目施加 `list-item-stagger`（`220ms`、`5px` 上浮、**`38ms`** 间隔、单批封顶前 **10** 条）；已渲染 `id` 写入 `seen` 集合，30s 轮询与筛选重排零重播 | `animation: none` |
| 5. 抽屉弹层 | 左/右抽屉 | 瞬时条件渲染挂载/卸载，无进出过渡 | `useAnimatedPresence(open, 260)`：`drawer-left-in/out`、`drawer-right-in/out` **`260ms`** 签名缓动滑入/滑出 + 遮罩 **`200ms`** 淡入/淡出；退场 `pointer-events: none` 且可随时打断重开 | 瞬时挂载/卸载 |
| 5. 抽屉弹层 | 居中弹窗 & 搜索/灯箱 | 瞬时挂载或仅 150ms 淡入 | `useAnimatedPresence(open, 220)`：`modal-panel-enter/exit` **`220ms`** 签名缓动 `scale(0.98 ↔ 1)` + 遮罩 **`200ms`** 淡入/淡出 | 瞬时挂载/卸载 |
| 6. 滚动手感 | 边界/滚动条/渐隐/流式跟随 | 无 `overscroll-behavior`；6px 滚动条；硬边界；流式 `scrollTop = scrollHeight` 瞬跳 | 根容器 `overscroll-behavior: none`，滚动窗格 `contain`；桌面细滚动条 **`5px`** 暖灰/奶油；长列表按溢出动态施加 18px `mask-image` 渐隐边；流式输出在底附近走 rAF 逐帧平滑追随（每帧 `max(1.5px, diff * 0.28)`），用户上滑/滚轮/触屏立即取消不抢滚 | 流式跟随回落瞬时贴底 |
| 7. 模式切换 | 运维 ↔ 营业 | 场景条件渲染硬切，主题色一帧跳变 | **`300ms`** 编排（`usePersonaSwitchMotion` + `RootSceneStage`）：新旧场景叠加交叉淡化（`opacity 0→1` / `1→0`，`300ms`）+ 顶层/侧栏/卡片表面 `background-color`/`border-color` `300ms` 过渡 + 人格字标/头像 `260ms` `scale(0.98 → 1)` 交接；交互零阻塞 | 瞬时切换 |
| 8. hover 统一 | 全站可交互元素 | 大量按钮/卡片/列表行无 hover `transition` | `motion.css` 集中赋予 `a/button/input/select/textarea/[role=button|switch|tab]/[data-press-surface]/.muse-card` 统一 **`140ms`** 签名缓动背景/边框/文字/阴影过渡（双主题一致） | `transition: none` |

---

## 2. 第 1 项：页面导航顺序定义

- 规范顺序定义于 `apps/ui/src/lib/motionOrchestration.ts`（`NAV_TAB_ORDER`，与侧栏顺序一致）：
  `0: chat（对话） → 1: pet（宠物） → 2: approvals（审批） → 3: vault（记忆） → 4: ops（主机体检） → 5: settings（设置）`
- 切换规则：`targetIndex > prevIndex` → `data-pane-dir="forward"`（`+8px → 0`）；`targetIndex < prevIndex` → `data-pane-dir="backward"`（`-8px → 0`）；`targetIndex === prevIndex` → `'none'`（不重播）。

---

## 3. 第 2 项：全站可点元素按压反馈分类落点表

| 控件分类 | 落点选择器 / 组件 | 按压参数（`:active:not(:disabled)`） | 说明 |
| --- | --- | --- | --- |
| 标准按钮与筹码 | `.btn-primary` / `.btn-secondary` / `.btn-approve` / `.btn-danger` / `.btn-danger-outline` / `.btn-tactile` / `[data-copy-id-tag]` | `scale(0.97)`，`120ms` 签名缓动 | 统一覆盖运维侧旧 `transform: none` |
| 图标钮 | `.btn-icon`（搜索、关闭抽屉、复制图标、添加附件等） | `scale(0.95)`，`120ms` 签名缓动 | 较小热区略深按压反馈 |
| 标签页 / 导航项 | `[data-segmented-tab]`、`[data-sidebar-nav-item]`、移动 2×3 导航钮 | `scale(0.97)`，`120ms` 签名缓动 | hover 时取消 `-2px` 垂直跳动以紧贴滑动指示条 |
| 开关控件 | `[role="switch"]`（技能开关等） | `scale(0.97)`，`120ms` 签名缓动 | 与开关滑块并行，无布局位移 |
| 可点大卡片 | `[data-press-surface="card"]`（`OpsLivingPanel` 3 张摘要卡等） | `scale(0.99)`，`120ms` 签名缓动 | 大面积微缩克制不晃眼 |
| 可点列表行 | `[data-press-surface="row"]`（`OpsView` 审计行、`ToolCallCard` 头部与步骤行、`ChatSessionDrawer` & `MobileSidebarDrawer` 会话行） | `scale(0.994)` + `background-color: var(--bg-surface-hover)`，`120ms` | 轻度压暗 + 极微收缩，零布局跳动 |
| 兜底可点元素 | `button:not(:disabled):not([data-no-press])`、`[role="button"]` | `scale(0.975)`，`120ms` + `touch-action: manipulation` | 消除全站漏网控件；`:disabled` / `[aria-disabled="true"]` 强制 `transform: none !important` |

---

## 4. 第 3 项：指示条真滑动 vs 替代方案清单

- **真滑动（`transform: translate3d` 260ms 签名缓动）**：
  1. **桌面模式切换（`运维模式 / 营业模式`）**：经升级后的 `PageHeader.tsx` `SegmentedTabs` 内 `.segmented-tab-slider` 实测 `x: 4px → 88.02px（110ms 中帧）→ 98px`。
  2. **移动抽屉模式切换（`运维模式 / 营业模式`）**：`MobileSidebarDrawer.tsx` 2 列等宽网格内 `.segmented-tab-slider` 以 `translate3d(0,0,0) ↔ translate3d(calc(100% + 4px), 0, 0)` 纯 GPU 滑动。
  3. **全站 `SegmentedTabs` 分段控件**：审批页（待审批/全部记录）、宠物页（状态与社交/草稿审核/背景与外观）、记忆页（记忆档案/技能插槽/备份与恢复 + 文档预览/编辑源码）、体检页锚点条（健康/快照/审计）、设置页（模型凭证/角色路由/外观/安全与设备）全部通过 `ResizeObserver` 自动测量落位真滑动。
  4. **桌面侧栏导航（`App.tsx`）**：左侧 3px 指示条 `.nav-indicator` 与选中卡片底块 `.nav-bg-slider` 同步 `translate3d(0, index * 44px, 0)` 260ms 滑动（实测中帧 `y = 64.99px` 滑向 `88px`）。
- **替代方案（`chip-activate-settle` 220ms 淡入 + `0.98 → 1` 微缩放）及原因**：
  1. **移动端抽屉 2×3 导航网格（`MobileSidebarDrawer.tsx`）**：跨 2 列 × 3 行二维排布，若做真滑动会斜向飞越无关条目造成视觉干扰。
  2. **设置页服务商预设筹码（`SettingsView.tsx`）**：`flex-wrap` 在移动端动态多行折行，跨行斜飞体验不佳，改微缩放落位更干净。

---

## 5. 第 4 项：列表错峰防重播机制与实测证据

- **机制（`apps/ui/src/lib/scrollMotion.ts` → `useOnceSeenStagger`）**：组件按稳定 `id` 维护 `seen: Set<string>`；首次渲染或后续新增未知 `id` 时，按出现次序分配 `0..9`（最多前 10 条）并挂载 `.list-item-stagger`（`animation-delay: calc(var(--stagger-idx) * 38ms)`），同时立即写入 `seen`；动画窗口结束后清空 `freshSlots`。已渲染过的 `id` 在 30 秒轮询、审批刷新信号、筛选重排中一律不再分配动画。
- **落点**：`ApprovalsView.tsx`（审批卡，容器标 `data-page-stagger-skip="true"` 防与页级错峰叠加）、`OpsView.tsx`（审计行）、`ChatSessionDrawer.tsx` & `MobileSidebarDrawer.tsx`（会话列表行）、`PetView.tsx`（宠物草稿评审卡）。聊天消息严格未接入，保持质感批既有入场逻辑。
- **无头 Chromium 实测**：审批页首次进入 4 条卡片错峰入场 → 点击「刷新」模拟 30s 同数据轮询：`afterSamePollStagger = 0`（零重播）→ 服务端新增 1 条 `apr_019b2a4c_new_9999` 后刷新：`afterNewItemStagger = ["apr_019b2a4c_new_9999"]`（仅新条目入场）。

---

## 6. 第 5 项：抽屉与弹层统一运动规格对照表

| 抽屉 / 弹层 | 文件路径 | 旧实现 | 新规格（统一 `useAnimatedPresence` + `motion.css`） | Esc 可打断验证 |
| --- | --- | --- | --- | --- |
| 桌面会话抽屉 | `apps/ui/src/components/chat/ChatSessionDrawer.tsx`（自 `ChatView` 抽出，119 行） | 条件渲染瞬出瞬灭 | `drawer-left-enter/exit` `260ms` 签名缓动 | 实测 `drawer-left-in` → Esc → `drawer-left-out` (`pointer-events: none`) → 干净卸载 |
| 移动侧边栏抽屉 | `apps/ui/src/components/MobileSidebarDrawer.tsx` | 条件渲染瞬出瞬灭 | `drawer-left-enter/exit` `260ms` + 遮罩 `overlay-backdrop` `200ms` | 实测 `drawer-left-in` `0.26s` + Esc/遮罩可打断 |
| 记忆详情右滑抽屉 | `apps/ui/src/components/VaultPetView.tsx` | 条件渲染瞬出瞬灭 | `drawer-right-enter/exit` `260ms` + 遮罩 `200ms`（退场期保留末次文档内容防空白闪） | Esc 关闭反向滑出不残留 |
| 新增记忆弹窗 | `apps/ui/src/components/VaultPetView.tsx` | 条件渲染瞬出瞬灭 | `modal-panel-enter/exit` `220ms` `scale(0.98↔1)` + 遮罩 `200ms` | Esc 关闭反向缩退 |
| `/etc` 回滚确认弹窗 | `apps/ui/src/components/OpsView.tsx` | 条件渲染瞬出瞬灭 | `modal-panel-enter/exit` `220ms` `scale(0.98↔1)` + 遮罩 `200ms` | Esc 关闭反向缩退 |
| 全局搜索层 | `apps/ui/src/components/GlobalSearchOverlay.tsx` | 条件渲染瞬出瞬灭 | `modal-panel-enter/exit` `220ms` `scale(0.98↔1)` | 实测 `modal-scale-in` `0.22s` + Esc 干净退场 |
| 图片灯箱 | `apps/ui/src/components/ChatAttachments.tsx` | 仅外层 `transition-opacity 150ms` 无退场保持 | `overlay-backdrop` `200ms` + 大图 `modal-panel` `220ms` `scale(0.98↔1)`（退场期保留图片防白闪） | Esc / 点击背景反向淡出 |

---

## 7. 第 6 项 & 第 7 项 & 第 8 项实测结论

- **第 6 项（滚动手感）**：
  - `html, body, #root` 设 `overscroll-behavior: none`，所有滚动容器（`.overflow-y-auto/.overflow-x-auto/.overflow-auto`）设 `overscroll-behavior: contain`（Chromium 实测 `overscrollBody: "none"`、`overscrollScroller: "contain"`）。
  - 桌面精细指针统一 `5px` 细圆角滚动条 + Firefox `scrollbar-width: thin`，沿用既定暖灰（运维）/奶油棕（宠物）`--scrollbar-thumb` token。
  - 审批页、主机体检页、桌面与移动会话列表挂载 `useScrollEdgeFade`：仅在内容实际溢出对应边时启用 18px 极淡 `mask-image`（审批页顶部实测 `data-scroll-fade="bottom"`，下滚 140px 实测 `data-scroll-fade="both"`，截图边界柔和无硬切）。
  - `ChatView.tsx` 流式输出接入 `createSmoothBottomFollower`（rAF 逐帧 `scrollTop += max(1.5, diff * 0.28)`，零 `scrollIntoView` / `behavior: 'smooth'`）；仅在流式活跃且用户位于底部附近时平滑追随；用户上滑/向上滚轮/触屏瞬间取消追随，绝不抢滚；首次进会话/切会话/自己发消息仍保持瞬时贴底。
- **第 7 项（模式切换 300ms 大时刻——采用完整 300ms 版，未退保守版）**：
  - 新增 `apps/ui/src/components/RootSceneStage.tsx`（115 行）与 `usePersonaSwitchMotion(activeTheme, 300)`。
  - **未退保守版原因与中帧实证**：由于暖黑底 `#0c0b0a` 与宠物奶油底 `#faf6f0` 位于同一暖中性色相轴（`H ≈ 32–36°`），无头 Chromium 捕获首帧（`t=0ms`）、中帧（`t=110ms`，`switching: "true"`, `ops` outgoing `opacity: 0.143` + `pet` incoming `opacity: 0.857`）、末帧（`t=470ms`，`outgoing` 彻底卸载仅剩 `steady`）实图肉眼核验：**中间态过渡呈干净暖米灰过渡，无任何绿/紫/青浊色发脏，也无重影或卡顿**，因此完整保留 300ms 场景交叉淡化 + 300ms 表面过渡 + 260ms 人格字标/头像 `0.98→1` 交接。
- **第 8 项（hover 过渡统一）**：
  - 全部集中收口于 `apps/ui/src/motion.css` 通用选择器（`a, button, input, select, textarea, [role='button'], [role='switch'], [role='tab'], [data-press-surface], .muse-card, .muse-card-soft`）施加 `140ms` 签名缓动过渡（背景/边框/文字/阴影/透明度），无需翻改各业务组件，同时保留 `260ms` 指示条与 `300ms` 主题切换高优先级过渡。Chromium 抽查导航钮、搜索钮、右栏摘要卡均为 `0.14s` 平滑过渡。

---

## 8. 五项全绿、静态零差异截图验收与红线自证

- **五项全绿**：
  - `pnpm check:boundaries`：**PASS**（scanned 151 files, 723 imports, 0 violations; `R1/R2/R3/R5: 0`; R4 `12/12` matched）
  - `pnpm typecheck`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全部 0 错误）
  - `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 60 files, 0 warnings, 0 errors）
  - `pnpm build`：**PASS**（`@my-agent/shared` / `@my-agent/brain` / `@my-agent/ui` 全绿）
  - `pnpm --filter @my-agent/ui test` + `pnpm test`：**PASS**（UI **5/5**、shared **3/3**、brain **46/46**；测试用 `.agent-data\tmp` 并在测后清理）
- **静态画面零视觉差异自证（`1440×900` + `390×844`）**：
  - 运维对话 / 主机体检 / 设置 / 审批与宠物对话终态截图逐页对照上一版 `03672e2` 实图：配色、字体、圆角、布局、哑金细线与 L2 琥珀瘦身完全一致（除第 6 项明示的桌面 5px 细滚动条与长列表溢出渐隐边）。
- **冻结路径与 `UI_RULES.md` 自证**：
  - `git diff 03672e2 --stat -- apps/brain packages/shared ops-hand apps/ui/src/index.css apps/ui/src/fonts.css` → **空（0 行改动）**。
  - 新建模块规模：`motionOrchestration.ts` 142 行（`≤ 250`）、`scrollMotion.ts` 144 行（`≤ 250`）、`RootSceneStage.tsx` 115 行（`≤ 350`）、`ChatSessionDrawer.tsx` 119 行（`≤ 350`）；本提交内 `App.tsx` 净减 **25 行**、`ChatView.tsx` 净减 **15 行**，其余豁免文件净增均 `≤ +15`（远低于 `+30` 红线）。


---

# WORKORDER-NOTES — 2026-12-10（前端工单 · 横滑根治 + 列表重影：补丁批第 5 条先行）

Baseline: `19d61c4`  
Revertability: **单提交独立成组**，可直接 `git revert <commit>` 整批回退至 `19d61c4`。  
Scope & Red Lines: **仅改动 `apps/ui/**` + `WORKORDER-NOTES.md`**；`apps/brain/**`、`packages/shared/**`、`ops-hand/**`、`apps/ui/src/index.css` 与 `apps/ui/src/fonts.css` **0 行改动**；未触碰其余 4 条待办（左滑关抽屉、绿灯呼吸、宠物页主题解绑、回话串脸）、场景层及人格逻辑；静态视觉除第 2 项明示的「移动端滚动列表面实心化（取既有 `var(--bg-card)` 实色、零新颜色/新圆角）」外与上版零差异。

---

## 1. 第 1 项：六页 × 13 子视图量宽前后对照表（无头 Chromium，含长路径/长 URL/长规则名压测）

| 页面 / 子视图 | 视口 | 修前 `scrollW / clientW` | 修前横向可滚 / 犯人数 | 修后 `scrollW / clientW` | 修后横向可滚 / 犯人数 |
| --- | --- | --- | --- | --- | --- |
| `chat`（对话） | `390×844` | `390 / 390` | 否 / **1**（左侧复制徽标 `-34px` 出界） | `390 / 390` | 否 / **0** |
| `pet:social`（宠物·社交） | `390×844` | `390 / 390`（卡内 `512 / 356`） | 否 / **2**（发帖长 URL 撑出） | `390 / 390` | 否 / **0** |
| `pet:reviews`（宠物·草稿审核） | `390×844` | **`592 / 390`（`+202px`）** | **是** / **5** | **`390 / 390`** | **否 / 0** |
| `pet:appearance`（宠物·背景） | `390×844` | `390 / 390` | 否 / 0 | `390 / 390` | 否 / **0** |
| `approvals`（审批） | `390×844` | `390 / 390`（卡内 `388 / 356`，规则 `right=405px`） | 否 / **8** | `390 / 390` | 否 / **0** |
| `vault:vault`（记忆·档案列表） | `390×844` | **`756 / 390`（`+366px`）** | **是** / **12+**（整列卡片与右侧标签顶至 `741px`） | **`390 / 390`** | **否 / 0**（竖滚 `0→180→360→560→733` 全程 `scrollLeft = 0`） |
| `vault:skills`（记忆·技能插槽） | `390×844` | `390 / 390` | 否 / 0 | `390 / 390` | 否 / **0** |
| `vault:backup`（记忆·备份清单） | `390×844` | `390 / 390` | 否 / 0 | `390 / 390` | 否 / **0** |
| `ops`（主机体检） | `390×844` | `390 / 390` | 否 / 0 | `390 / 390` | 否 / **0** |
| `settings:providers`（设置·凭证） | `390×844` | `390 / 390` | 否 / 0 | `390 / 390` | 否 / **0** |
| `settings:routes`（设置·路由） | `390×844` | `390 / 390` | 否 / 0 | `390 / 390` | 否 / **0** |
| `settings:appearance`（设置·外观） | `390×844` | `390 / 390` | 否 / 0 | `390 / 390` | 否 / **0** |
| `settings:security`（设置·安全） | `390×844` | `390 / 390` | 否 / 0 | `390 / 390` | 否 / **0** |
| 桌面六页全览（`chat`/`pet`/`approvals`/`vault`/`ops`/`settings`） | `1440×900` | 全部 `scrollW = clientW`（`pet:social` 有 2 处卡内长 URL 溢出） | 否 / 2 | 全部 `scrollW = clientW` | 否 / **0** |

---

## 2. 犯人按病根分类清单（实测定位 + 同类根治）

| 病根类 | 页面与文件落点 | 具体元素与实测病灶 | 修法 |
| --- | --- | --- | --- |
| **A 类：响应式 `grid` 缺 `grid-cols-1` + 网格子项缺 `min-w-0`**（真机记忆页横滑头号元凶） | `VaultPetView.tsx:391,400,467,518`、`PetView.tsx:408,498`、`SettingsView.tsx:742,765,794,1017`、`GlobalSearchOverlay.tsx:288` | `<div className="grid sm:grid-cols-2">` 在 `<640px` 落入隐式 `auto` 列，最小列宽退化为最长文件名 `min-content`（记忆页实测整列撑至 `756px`、右侧标签顶到 `741px`）；子 `<button>` 缺 `min-w-0 w-full` | 全部响应式网格统一补 `grid-cols-1`；记忆档案/技能文档行按钮补 `w-full min-w-0`；设置页已保存服务商 ID 补 `min-w-0 truncate` |
| **B 类：无空格长串（URL/规则名/标签/远端地址）在 `whitespace-pre-wrap` 或 flex 块内不断词** | `PetView.tsx:511,545,715,720`、`ApprovalsView.tsx:298,314,318,322,410`、`VaultPetView.tsx:573,625,640,729,741`、`ChatMessageItem.tsx:117`、`ChatView.tsx:1310,1411`、`ToolCallCard.tsx:238`、`OpsView.tsx:742`、`MarkdownBody.tsx:114` | `pet:reviews` 草稿 `<p>` 长 URL 把页面撑至 `592px`（`+202px`）；`pet:social` 发帖 `<p>` 撑出 `496px`；`approvals` L3 命中规则 `<span>` 越界至 `405px`、长标签标题 `346px > 324px` | 统一补 `break-words [overflow-wrap:anywhere]`（命中规则 `break-all`），审批头左列补 `flex-1 min-w-0`，备份远端与排除项补 `min-w-0 [overflow-wrap:anywhere]` |
| **C 类：绝对定位悬浮徽标越出视口左缘** | `CopyButton.tsx:64-74`、`OpsReplySurface.tsx:141` | `OpsReplySurface` 底部操作条最左侧复制钮内 `absolute right-full` 的隐藏 `已复制` 徽标常驻伸出至 `left = -34px` | 仅在 `copied === true` 时挂载提示徽标；新增 `badgeSide?: 'left' \| 'right'`，`OpsReplySurface` 左侧首钮设为 `badgeSide="right"` |
| **D 类：`100vw`（`w-screen`）外壳宽度隐患** | `App.tsx:755` | `.app-shell-viewport` 使用 `w-screen`（`100vw`） | 改为相对宽度 `w-full` |

---

## 3. 全站横向兜底与硬约束自证

- **兜底落点（`apps/ui/src/motion.css`）**：
  - `html, body, #root`：`max-width: 100%; overflow-x: clip;`
  - `.page-pane`：`overflow-x: clip;`
  - 垂直滚动窗格 `.overflow-y-auto:not(.overflow-x-auto):not(pre):not(textarea)`：`overflow-x: hidden;`（原仅写 `overflow-y: auto` 时按 CSS Overflow 规范计算为 `overflow-x: auto`，导致任何子元素撑宽即解锁页面横滚）。
- **`position: sticky` 核验**：全仓 grep `sticky` 确认 `apps/ui/src/**` 当前 **0 处 `position: sticky`**，且非滚动祖先使用 `overflow-x: clip` 不会破坏未来引入的粘性定位。
- **专用横滚容器保留自证（`390×844` 对话页实测）**：
  - 代码块 `<pre>`：`scrollW = 1191 / clientW = 308`，`preScrolled: true`（内部横滚完好）；
  - Markdown 表格包裹层 `.overflow-x-auto`：`scrollW = 1191 / clientW = 308`，`tblScrolled: true`（内部横滚完好）；
  - 同时对话页本体 `docScrollW = 390`、`mainScrollW = 390`、`canScrollRight = false`。

---

## 4. 第 2 项：移动端滚动列表面实心化（根治滚动重影）

- **落点（以语义属性 `data-mobile-solid-list="true"` 精准标记长列表容器，在 `motion.css` 通过 `@media (max-width: 767px)` 统一覆写为 `background-color: var(--bg-card) !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important;`）**：
  1. 记忆档案列表 & 技能文档/技能插槽列：`apps/ui/src/components/VaultPetView.tsx`
  2. 审批卡列：`apps/ui/src/components/ApprovalsView.tsx`
  3. 命令审计行容器：`apps/ui/src/components/OpsView.tsx`（`#ops-audit`）
  4. 会话列表容器：`apps/ui/src/components/MobileSidebarDrawer.tsx`、`apps/ui/src/components/chat/ChatSessionDrawer.tsx`
  5. 宠物草稿审核列 & 素材/发帖列表：`apps/ui/src/components/PetView.tsx`
- **前后同场景截图与计算样式实证（`vault:vault` `390×844`, `scrollTop = 360`）**：
  - **修前（`ovf-before-vault-390.png`）**：列表横向溢至 `756px`（标签出屏），卡片半透明玻璃透出底层酷酷人脸与台灯，竖滚时背景动态+实时模糊触发 GPU 拖影；
  - **修后（`ovf-after-vault-390.png`）**：所有卡片与标签整齐收束在 `390px` 内，列表面实心 `rgb(22, 20, 18)`（即运维 `--bg-card: #161412`）、`backdropFilter: "none"`，底层场景完全不透字、零残影；
  - **宠物侧同规实证（`ovf-after-pet-reviews-390.png`）**：`theme: "pet"` 列表面实心 `rgb(255, 255, 255)`（即宠物 `--bg-card: #ffffff`）、`backdropFilter: "none"`，宠物配色零改动；
  - **玻璃保留范围自证**：桌面 `1440×900` 记忆页卡片（`ovf-after-vault-desktop-1440.png`）维持 `color(srgb ... / 0.78)` 半透明玻璃不变；移动端设置页短页面板卡片维持 `0.78` 半透明、对话页气泡与抽屉/弹窗均未动。

---

## 5. 第 3 项：页面切换动画期间瞬时溢出排查

- **实测结论**：**已查，无此问题**。
  - 无头 Chromium `390×844` 在切页中帧（`t = 35ms`）实测：
    - 前向（`chat → settings`，`transform: matrix(1, 0, 0, 1, 2.5069, 0)`）：`docScrollW = 390 / clientW = 390`；
    - 后向（`settings → chat`，`transform: matrix(1, 0, 0, 1, -2.51333, 0)`）：`docScrollW = 390 / clientW = 390`。
  - 原因：`<main>` 与其内层 `.relative.flex-1.overflow-hidden` 已严密裁剪滑入面板，未出现任何瞬时横向溢出，故未作多余改动。

---

## 6. 五项全绿与冻结自证

- `pnpm check:boundaries`：**PASS**（scanned 151 files, 723 imports, 0 violations; `R1/R2/R3/R5: 0`; R4 `12/12` matched）
- `pnpm typecheck`：**PASS**（shared / brain / ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 60 files, 0 warnings, 0 errors）
- `pnpm build`：**PASS**（shared / brain / ui 全绿）
- `pnpm --filter @my-agent/ui test` + `pnpm test`：**PASS**（UI **5/5**、shared **3/3**、brain **46/46**；测试用 `.agent-data\tmp` 并在测后清理）
- **冻结路径自证**：`git diff --stat -- apps/brain packages/shared ops-hand apps/ui/src/index.css apps/ui/src/fonts.css` → **空（0 行改动）**；全部豁免文件净增行数均 `≤ +6`（远低于 `+30` 红线）。

---

# 前端工单 · 补丁批余下四条（2026-12-10）：关抽屉手势 / 绿灯呼吸 / 宠物页主题解绑 / 回话串脸

- **仓库基线**：`f138037`
- **提交拆解（4 笔独立可单独 revert 提交）**：
  1. `abe0b51` — 第 1 条：移动端边栏轴向锁定左滑关闭 + 遮罩层左滑手势 + `mobileSwipe` 单元测试
  2. `6f49217` — 第 2 条：顶栏健康静息绿点 3s 微呼吸动画 + `prefers-reduced-motion` 静止兜底
  3. `0329dac` — 第 3 条：宠物页从全局主题强制表摘除 + `data-theme="ops"` 子树作用域固定为运维台（保留外观预览框奶油宠物内容）
  4. 本笔提交 — 第 4 条：双模式会话抽屉隔离 + 消息/输入区身份按会话 `kind` 绑定 + 跨模式入口先切模式 + `WORKORDER-NOTES.md`

---

## 1. 第 1 条：边栏左滑关不回去

- **落点**：
  - `apps/ui/src/lib/mobileSwipe.ts`（重写为显式方向锁定状态机 `createSwipeTracker` + `advanceHorizontalSwipe`）
  - `apps/ui/src/components/MobileSidebarDrawer.tsx`（`<aside>` 与右侧遮罩 `div[data-mobile-drawer-backdrop="true"]` 共享同一套 `onTouchStart/Move/End/Cancel` 处理；抽屉开合动效 `drawer-left-enter/exit` 260ms 与 `overlay-backdrop-enter/exit` 200ms 零改动）
  - `apps/ui/src/App.tsx`（左边缘右滑呼出复用同一方向锁定状态机，保持双向手势一致）
  - `apps/ui/tests/mobileSwipe.test.mjs`（新增 5 项单测）
- **新判定参数对照**：

| 参数 | 旧值 | 新值 | 说明 |
| --- | --- | --- | --- |
| 横向锁定起点阈值 `SWIPE_LOCK_START_PX` | 无（每帧重算累计斜率） | `12px` | 向目标方向位移 ≥12px 且满足轴比即锁定 `horizontal`，后续竖向漂移不再取消 |
| 轴向优势比 `SWIPE_LOCK_AXIS_RATIO` | `1.25`（仅终点判定） | `1.2` | `|dx| > |dy| × 1.2` 锁横向；`|dy| > |dx| × 1.2` 且 `|dy| ≥ 16px` 锁竖向取消 |
| 竖向取消阈值 `SWIPE_VERTICAL_CANCEL_PX` | `28px`（且在关闭前判定，误吃斜滑） | `16px`（仅未锁定且竖移显著占优时触发） | 保护面板内会话列表竖向滚动不被误关 |
| 打开/关闭触发距离 `SWIPE_OPEN/CLOSE_MIN_DX_PX` | `48px` / `48px` | `48px` / `48px` | 沿用现行量级 |

- **全站其余抽屉/弹层手势审计**：

| 组件 | 路径 | 关闭交互现状 | 本批处理 |
| --- | --- | --- | --- |
| 移动主导航与会话抽屉 (`MobileSidebarDrawer`) | `apps/ui/src/components/MobileSidebarDrawer.tsx` | 有左滑手势（原仅挂 `<aside>` 且易被竖移误取消） | **已修**：轴向锁定 + 遮罩区接管左滑 |
| 桌面会话列表抽屉 (`ChatSessionDrawer`) | `apps/ui/src/components/chat/ChatSessionDrawer.tsx` | 仅桌面 `hidden md:flex`，点击 × / 选中会话 / Esc 关闭（无触摸手势） | 不伪造手势，保持现状 |
| 记忆文档右侧抽屉 (`VaultPetView`) | `apps/ui/src/components/VaultPetView.tsx` | 仅点击遮罩 / × 按钮 / Esc 关闭（无触摸手势） | 不伪造手势，保持现状 |
| 全局搜索浮层 (`GlobalSearchOverlay`) | `apps/ui/src/components/GlobalSearchOverlay.tsx` | 仅点击「取消」/ Esc 关闭（无触摸手势） | 不伪造手势，保持现状 |
| 大图预览弹窗 (`ImageLightbox`) | `apps/ui/src/components/ChatAttachments.tsx` | 仅点击遮罩 / × 按钮 / Esc 关闭（无触摸手势） | 不伪造手势，保持现状 |

- **无头移动端（`390×844` + CDP `Input.dispatchTouchEvent`）四组触摸验证结果**：
  - (a) 面板上纯左滑 `(230,320) → (150,320)`：**关闭（`closed: true`）**
  - (b) 面板上带 30° 竖直漂移左滑 `(240,300) → (162,345)`（`atan2(45,78) = 30.0°`）：**关闭（`closed: true`）**
  - (c) 面板内会话列表竖滚 `(140,660) → (134,430)`：**不误关（`stayedOpen: true`），列表原生滚动 `scrollTop: 0 → 215`（`scrollHeight: 660, clientHeight: 402`）**
  - (d) 右侧遮罩区左滑 `(358,340) → (274,354)`（位于 `292px` 抽屉外）：**关闭（`closed: true`）**

---

## 2. 第 2 条：绿灯呼吸

- **落点**：
  - `apps/ui/src/motion.css`：新增 `@keyframes status-dot-breathe` 与 `.status-dot-breathe`，并入 `@media (prefers-reduced-motion: reduce)` 静止塌缩块
  - `apps/ui/src/App.tsx`：`statusDotColor` 仅在「`connected && headerTurnState === 'idle'`」健康静息分支附加 `status-dot-breathe`，且仅作用于顶栏状态胶囊这一个状态点（`data-status-dot="true"`）
- **呼吸参数**：
  - 周期与缓动：`3s ease-in-out infinite`
  - `0%, 100%`：`opacity: 1; box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 30%, transparent)`
  - `50%`：`opacity: 0.75; box-shadow: 0 0 0 0 color-mix(in srgb, var(--success) 0%, transparent)`
  - 降级：`prefers-reduced-motion: reduce` 下 `animation: none !important; opacity: 1 !important; box-shadow: none !important;`
- **无头 Chromium 实测与两帧截图证据（真实 WebSocket 连接下）**：
  - 运维主题健康静息 `t = 0ms`（`patch-item2-dot-t0.png`）：`hasBreatheClass: true`、`animationName: "status-dot-breathe"`、`animationDuration: "3s"`、`opacity: 0.820`、`boxShadow: ... 0px 0px 0px 0.84px`、`backgroundColor: rgb(52, 211, 153)`
  - 运维主题健康静息 `t = 1500ms`（`patch-item2-dot-t1500.png`）：`opacity: 0.913`、`boxShadow: ... 0px 0px 0px 1.95px`（光晕与透明度同步涨落可测可见，静帧克制不刺眼）
  - 营业主题健康静息：`hasBreatheClass: true`、`animationName: "status-dot-breathe"`、`backgroundColor: rgb(42, 133, 86)`（两主题共用顶栏、绿点原色不变）
  - 非静息态自证：推送 WS `RUNNING` → `working`（`animate-pulse`，`hasBreatheClass: false`）；推送 WS `FAILED` → `alert`（`bg-[var(--danger)]`，`hasBreatheClass: false`）；清错恢复 `idle` → `hasBreatheClass: true`
  - `prefers-reduced-motion: reduce` 模拟：`animationName: "none"`、`boxShadow: "none"`、`opacity: 1`

---

## 3. 第 3 条：宠物页主题解绑（控制台钉运维面）

- **落点**：
  - `apps/ui/src/App.tsx`：
    - `activeTheme` 与 `navigateTab` 摘除 `tab === 'pet'` 强制项（保留 `tab === 'ops'` 强制 `'ops'` 与审批/记忆/设置跟随 `lastPersonaTheme` 不动）；进入宠物页不再触发全局主题切换或 300ms 模式切换大时刻动画；
    - 宠物页 `<section>` 落 `data-theme="ops"` 与 `data-pet-console-pane="true"`，内嵌 `.ops-canvas-grain` 与 `<div data-surface="panel">` 子容器（保证既有 `[data-theme='ops'] [data-surface='panel'] .muse-card` 后代选择器完整命中）。
  - `apps/ui/src/motion.css`（处理两条漏入嵌套 `[data-theme='ops']` 子树的级联规则）：
    1. `[data-theme='pet'] .pet-display-title`：外层壳为 `data-theme="pet"` 时会通过祖先匹配把圆体 `PetDisplayRound` 与蜜桃投影漏进宠物页标题与「起草抠抠日常」→ 新增 `[data-theme='ops'] .pet-display-title` 显式归零为 `var(--font-ui)` + `text-shadow: none`；
    2. `index.css` 未分层 `.page-pane { background-color: transparent }`：在 Tailwind v4 级联中优先级高于 `@layer utilities` 的 `bg-[var(--bg-canvas)]`，导致营业模式进宠物页时底层宠物奶油房间场景透出并淹没浅色标题 → 新增未分层规则 `.page-pane[data-pet-console-pane='true'] { background-color: var(--bg-canvas); background-image: var(--canvas-glow); color: var(--text-primary); }`，使宠物页恒为实色暖黑运维控制台桌底（绝不铺宠物生活场景）。
    - `html, body, #root` 级规则核查：`--font-ui` 在双主题完全一致，`color-scheme: dark` 与滚动条 token 均已在 `[data-theme='ops']` 子树重新定义，无其他 `html` 级规则泄露。
  - `apps/ui/src/components/PetView.tsx`：「背景与外观」预览框内层容器落 `data-theme="pet"` 与 `data-pet-bg-preview="true"`，并以 `isPetTheme` + `forcePetPreview` 渲染 `PetBackgroundLayer`，使抠抠的奶油场景与当前预设/自定义背景照常作为**内容预览**呈现。
- **三路径无头实测与计算样式对照（`1440×900`）**：

| 路径 | 截图 | 全局 `html[data-theme]` / 标题 / 侧栏 | 宠物页 pane 计算样式（`--bg-canvas` / `--bg-card` / `--primary` / `--text-primary` / 主按钮 / 卡片圆角 / 标题字体与投影） |
| --- | --- | --- | --- |
| (a) 运维模式 → 宠物页 | `patch-item3-ops-to-pet-1440.png` | `ops` / `酷酷 · OPS` / 暗灰侧栏，`switchingAttr: null` | `paneBg: rgb(12,11,10)`、`#0c0b0a` / `#161412` / `#f2efe9` / `#edeae4` / 按钮 `rgb(242,239,233)`+`rgb(20,18,16)` / 圆角 `0px` / `Inter` + `text-shadow: none` |
| (b) 营业模式 → 宠物页（状态与社交 / 背景与外观） | `patch-item3-pet-to-pet-social-1440.png`、`patch-item3-pet-to-pet-appearance-1440.png` | `pet` / `抠抠 · Coco` / 奶油侧栏，**零切模式动画** | pane 内全部 token 与计算样式与路径 (a) **逐像素一致**；背景预览框 `[data-pet-bg-preview="true"]` 尺寸 `174×94`、`data-theme="pet"`、底色 `rgb(250,246,240)`、`pet-bg-peach-cloud` `display: block` 正常渲染 |
| (c) 宠物页 → 对话页（营业模式） | `patch-item3-pet-back-to-chat-1440.png` | `pet` / `抠抠 · Coco` | `chatSection` 无 `data-theme` 残留，`--bg-canvas: #faf6f0` 完整恢复奶油对话面 |

---

## 4. 第 4 条：回话串脸（会话隔离的前端修复）

- **新增纯逻辑模块与单测**：
  - `apps/ui/src/lib/sessionIsolation.ts`：`sessionKindToChatMode`、`sessionKindToPersona`、`isSessionInChatMode`、`filterSessionsForChatMode`、`findPreferredSessionForMode`、`resolveSessionTarget`、`resolveChatSessionPresentation`
  - `apps/ui/tests/sessionIsolation.test.mjs`（新增 4 项单测）
- **跨模式打开会话入口全仓审计清单**：

| 入口 | 改造前现状 | 改造后改法 |
| --- | --- | --- |
| 桌面会话抽屉 (`ChatSessionDrawer.tsx`) | 混列全部 `main`/`pet`/`subagent`/`heartbeat`，任意模式下可直接点开异模式会话 | 按 `chatMode` 严格过滤（`pet` 只列 `kind === 'pet'`；`main` 列 `kind !== 'pet'`），徽标保留；桌面「全部会话」计数同步为当前模式过滤数；点击新建同步切模式 |
| 移动左侧边栏会话列表 (`MobileSidebarDrawer.tsx`) | 混列全部会话 | 按 `chatMode` 严格过滤，计数与列表一致，徽标保留；点击会话经 `handleSidebarSelectSession` 同步模式与 `overrideTheme` |
| 全局搜索跳会话 (`GlobalSearchOverlay.tsx` → `App.tsx` `handleInternalPath('/chat?session=...')`) | 仅设 `activeChatSessionId` 后切去 `chat`，**未切 `chatMode` 与 `lastPersonaTheme`**，且 `navigateTab` 闭包旧 `chatMode` 会覆写主题 | `GlobalSearchOverlay` 拉取会话后经 `onSessionsLoaded` 同步最新会话缓存；`handleInternalPath` 查到会话 `kind` 后先同步 `setChatMode` 并经 `navigateTab(..., { overrideTheme })` 原子切模式再打开 |
| 浏览器历史/深链 (`App.tsx` `onPopState` & 冷启 `/chat?session=...`) | 冷启默认 `chatMode='pet'`，`listSessions()` 与 `onPopState` 只改 `activeChatSessionId` 未切模式 | 冷启 `listSessions()` 与 `onPopState` 均经 `resolveSessionTarget` 按目标会话 `kind` 先同步 `chatMode` 与 `lastPersonaTheme` |
| 聊天内 Markdown 站内链接 (`MarkdownBody.tsx` → `onNavigatePath`) | 走 `App.tsx` `handleInternalPath`（此前未切模式） | 自动继承 `handleInternalPath` 的先切模式逻辑 |
| 审批页 / 主机体检 / 宠物页 / 运维右栏快捷跳转 | 仅跳 `/approvals`、`/ops#health`、`/pet?tab=reviews`、`/vault?tab=backup`，无直开会话入口 | 经审计确认无异模式会话直开路径 |
| 历史/脏状态兜底（旧 `activeId` 指向异 `kind` 或会话刚切换尚未拉完消息） | 切换首帧曾短暂以新模式渲染旧会话消息，或 `activeSession` 未加载时默认回落 `'main'` | `ChatView` 追踪 `loadedSession` 与 `chatMode` prop，经 `resolveChatSessionPresentation` 在 `loadedSession.id !== activeId` 或 `session.kind` 与 `chatMode` 不一致时显示骨架并立即 `onChatModeChange` 归位，零帧串脸、零白屏 |

- **`ChatView.tsx` 逐处 `persona` / `currentMode` 落点审计结论**：

| 位置（`ChatView.tsx`） | 分类 | 绑定来源 | 结论 |
| --- | --- | --- | --- |
| `ChatSessionDrawer` 过滤列表 & 桌面「全部会话」计数 | 当前模式容器 | `currentMode` | 仅列当前模式会话（`modeFilteredSessions`） |
| 顶部 `SegmentedTabs` 模式切换条 & 模式说明文案 | 页面环境 | `currentMode` | 保持原样 |
| 桌面宠物 Hero 条 (`PetAvatar persona="pet"`) | 页面环境 | `currentMode === 'pet'` | 保持原样 |
| 桌面运维左右分栏宽度、`OpsLivingPanel` & 展开按钮 | 页面环境 | `currentMode === 'main'` | 保持原样 |
| `ChatEmptyState`（空态头像/标题/快捷语） | **当前会话身份** | `sessionPersona`（源自 `activeSession.kind`） | 已改按会话归属 |
| `ChatMessageItem`（每条消息的 `persona`、`sessionKind`、重试按钮判定） | **当前会话身份** | `sessionPersona` + `activeSession?.kind` | 已改按会话归属（并附 `data-msg-persona` / `data-session-kind`） |
| 行内待审批卡左缩进 & 续跑按钮左缩进 | **当前会话身份** | `isOpsSession` | 已改按会话归属 |
| 实时思考指示器 (`OpsThinkingPill` vs `PetAvatar`) | **当前会话身份** | `isOpsSession` / `sessionPersona` | 已改按会话归属 |
| 实时流式回复 (`OpsReplySurface` vs `PetAvatar` + 发言人名 + 模式标签) | **当前会话身份** | `isOpsSession` / `sessionPersona` / `sessionIdentity.name` | 已改按会话归属 |
| 输入框 `placeholder`、`/shell 命令` 芯片、发送星星特效 (`SendSparkles`) | **当前会话身份** | `sessionIdentity.composerPlaceholder` / `isOpsSession` / `sessionPersona === 'pet'` | 已改按会话归属 |

- **无头双模式实测结果**：
  - 运维模式桌面抽屉（`patch-item4-ops-drawer-1440.png`）& 移动抽屉：`total: 14`，**`petCount: 0`**，`kinds: ["main", "subagent", "heartbeat"]`，消息 `persona: "ops"`，输入框提示 `向酷酷发消息或输入 /shell…`
  - 营业模式桌面抽屉（`patch-item4-pet-drawer-1440.png`）& 移动抽屉：`total: 2`，**`nonPetCount: 0`**，`kinds: ["pet"]`，消息 `persona: "pet"`，输入框提示 `和抠抠聊点什么…`
  - 运维模式下经全局搜索搜索「晚安文案」点开 `sess-pet-1`（`patch-item4-search-jump-pet-1440.png`）：落地时 `rootTheme: "pet"`、`title: "抠抠 · Coco"`、`activeSessionKind: "pet"`、`sessionPersona: "pet"`、消息全部 `persona: "pet"` 且显示「抠抠」、输入框提示 `和抠抠聊点什么…`
  - 冷启深链 `/chat?session=sess-sub-1` → 落地 `ops` 模式 + `后台子代理`；冷启深链 `/chat?session=sess-pet-2` → 落地 `pet` 模式 + 抠抠消息

---

## 5. 五项全绿与冻结红线自证

- `pnpm check:boundaries`：**PASS**（scanned 152 files, 728 imports, 0 violations; `R1/R2/R3/R5: 0`; R4 `12/12` matched）
- `pnpm typecheck`：**PASS**（shared / brain / ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 63 files, 0 warnings, 0 errors）
- `pnpm build`：**PASS**（shared / brain / ui 全绿）
- `pnpm --filter @my-agent/ui test` + `pnpm test`：**PASS**（UI **14/14**、shared **3/3**、brain **46/46**；测试临时目录 `.agent-data\tmp` 已清理）
- **红线自证**：`git diff --stat f138037..HEAD -- apps/brain packages/shared ops-hand apps/ui/src/index.css apps/ui/src/fonts.css` → **空（0 行改动）**；各笔提交中所有豁免文件净增行数均严格 `≤ +30`。

---

# 前端工单 · 登录页方案 A 施工（2026-12-10）：一镜到底，屏幕即界面

- **仓库基线**：`a7b6e37`
- **资产落位**：`apps/ui/public/login-scene/` 原名完整落盘 10 张 v1 WebP（总量 `518,904 B ≈ 0.50 MB`，零修改、零裁切）：
  `L1_room.webp`、`L2_lamp_glow.webp`、`L3_screen_glow.webp`、`L4_kuku_typing.webp`、`L5_kuku_turn.webp`、`L6_koukou_play.webp`、`L6b_yarn.webp`、`L7_koukou_look.webp`、`poster_16x9.webp`、`poster_9x16.webp`。
- **代码架构（严格遵守 `UI_RULES.md` 模块上限，零改动后端/shared/ops-hand/index.css）**：
  - `apps/ui/src/lib/loginScene.ts`（225 行）：冻结坐标（16:9 `35.83% / 9.44% / 28.54% / 42.96%`、推镜中心 `(50.10%, 30.92%)`、倍率上限 `2.33×`；9:16 `18.29% / 19.01% / 63.43% / 30.21%`）、全比例 16:9/9:16 cover 相机变换计算、会话重访记录、图片预加载与错误文案映射。
  - `apps/ui/src/login-scene.css`（引入自 `apps/ui/src/main.tsx`）：全套 `transform`/`opacity` 演出动效、CRT 扫描线/光晕/错误摇头/成功扫光衔接与 `prefers-reduced-motion` 静止降级。
  - `apps/ui/src/components/login/LoginStageLayers.tsx`（116 行）：海报先行 + 8 层活舞台叠放（`L1 → L2 → L3 → L4/L5 → L6+L6b/L7`）+ 0–1s 点灯黑幕与台灯初亮脉冲。
  - `apps/ui/src/components/login/LoginTerminalScreen.tsx`（219 行）：按冻结百分比锁入舞台同一坐标系内的 CRT 终端表单（`酷酷 OPS · 身份验证` + 2 行从简开机氛围字、口令输入行 `>` + 闪烁块光标、红字报错与整屏摇头、`--options` 自定义节点地址、`--passkey` 一键解锁、本地开发口令提示与成功扫光层）。
  - `apps/ui/src/components/LoginGate.tsx`（346 行）：**整组件原位替换旧版奶油卡片**，旧登录卡片已彻底删除、不存在两套并存路径。
  - `apps/ui/src/App.tsx`（净增 `+11` 行）：无本地 token 时 `checkingAuth` 首帧直接为 `false` 进入黑底 `LoginGate`（验证期也改黑底 `login-cinema-root`，零奶油底闪现）；认证成功后叠加 340ms `LoginGate exiting` 交叉淡出 + 主壳微缩放承接，无白屏与硬跳变。
  - `apps/ui/tests/loginScene.test.mjs`：新增 3 项几何居中/防裁切与错误语义单测。

---

## 1. L2 / L3 混合模式实测对比（`screen` vs `normal`）

- **对比截图（同帧 `1440×900` 大画面）**：`login-s2-ambient-screen.png` vs `login-s2-ambient-normal.png`
- **结论**：选用 **`mix-blend-mode: screen`**。
  - `screen` 模式下，台灯灯罩与暖光光晕呈自然的加色发光感，柔光过渡到绒布沙发与 CRT 左侧毛毡边框，暗墙仍保持通透温暖；
  - `normal` 模式下，光晕在暗墙区域显得略灰闷、灯罩自身缺少发光通透感。因此全站默认锁定 `mix-blend-mode: screen`。

---

## 2. 移动端竖屏可读性实测（`390×844`）

- **实测截图**：`login-s8-mobile-portrait.png`（常规态）与 `login-s8b-mobile-options.png`（展开 `--options`）
- **结论**：采用 **冻结屏幕内区方案（无需退回底部实心卡）**。
  - `poster_9x16` 覆盖 `390×844` 后，冻结屏幕内区（`18.29%, 19.01%, 63.43%, 30.21%`）实际渲染尺寸为 **`301.1 × 255.0 px`**（位于 `y = 160..415px`，左右各留 44px 毛毡 CRT 边框，下方完整露出抠抠与酷酷）；
  - 常规态与展开 `--options` 后全部元素（标题、开机字、口令框、进入钮、`--options` 节点地址输入与说明、`--passkey`、本地提示）均在 `255px` 屏幕内完整可读，`scrollHeight === clientHeight === 255`，`overflowsY: false`、`docOverflowX: false`。

---

## 3. 九态无头截图与实测记录

| 序号 | 状态 | 截图文件（scratch 存证） | 关键实测指标 |
| --- | --- | --- | --- |
| 1 | 点灯中（`0–1s`） | `login-s1-lighting.png` | `phase: "light"`，`L2` 暖光在暗幕中先点亮并带亮毛毡房间，叠 `2.2%` 中性颗粒 |
| 2 | 大画面（`1–3s`） | `login-s2-ambient-screen.png`（附 `normal` 对照） | `phase: "ambient"`，`L4` 酷酷仅呼吸微动（无假打字）、`L6` 抠抠摇摆 + `L6b` 线团微滚、`L3` 屏幕微闪、`L2` 沿用 16s 慢呼吸 |
| 3 | 回头帧（`~3.0s`） | `login-s3-turn.png` | `phase: "turn"`，`L4→L5` & `L6+L6b→L7` 同步 200ms 交叉淡化，舞台预推 `scale ≈ 1.06`（`matrix(1.05586, ...)`） |
| 4 | 推镜中帧（`~4.1s`） | `login-s4-zoom-mid.png` | `phase: "zoom"`，围绕 `(50.10%, 30.92%)` 平滑推进中（实测 `scale = 2.164×`，四角压暗角） |
| 5 | 终端落位 | `login-s5-ready.png` | `phase: "ready"`，CRT 实测 `1047 × 886px` 居中铺满高度、两侧毛毡边框成画框，`酷酷 OPS · 身份验证` + `>` 输入框 + 闪烁块光标 + `--options` + `--passkey` |
| 6 | 报错态 | `login-s6-error.png` | 输错口令提交 → 红字 `! 口令不对，请再试一次` + 整屏一次水平摇头（`login-crt-shake`）+ 输入框已清空（`inputValue: ""`）且保持聚焦（`inputFocused: true`） |
| 7 | 成功衔接前帧 | `login-s7-success-prehandover.png` | `phase: "success"`，绿字 `✓ 身份已确认，正在展开控制台…` + 自上而下暖光扫描线（`hasSweep: true`）；650ms 后平滑交叉淡出挂载主壳（`authedShellVisible: true, present: false`） |
| 8 | 移动竖屏态（`390×844`） | `login-s8-mobile-portrait.png` & `login-s8b-mobile-options.png` | `poster_9x16` 打底，终端居中锁入 `301 × 255px` 屏幕内区，即开即用，展开 `--options` 零溢出 |
| 9 | 静态形态 | `login-s9-static-reduced.png` & `login-s9b-static-404.png` | `prefers-reduced-motion: reduce` 与图层 404 均直接进入静态 `ready` 态（`poster_16x9` 打底，零动画、功能完整） |

---

## 4. 体验底线实测（全部通过）

1. **演出中途打字零丢键 + Esc 不关门**：在 `phase: "light"`（`t = 360ms`）先按 `Escape`（登录门保持打开 `escKeptGateOpen: true`），随后经 CDP 真实按键输入 `dev-master-token` → 瞬间跳至落位 `ready` 态、`#coco-master-token` 保持聚焦、框内值精确为 `"dev-master-token"`（**16/16 字符零丢失**）。
2. **同会话二次进入短版 `≤ 1s`**：保留同会话 `sessionStorage` 刷新登录页 → `variant: "short"`，从导航到 `phase === "ready"` 总耗时 **`980ms`（≤ 1s）**。
3. **断网 / 图层 404 降级静态可登录**：服务端对 `/login-scene/L*.webp` 返回 404 → `assetStatus: "failed"`、`variant: "static"`、`phase: "ready"`，未卡死半成品演出，输入口令成功登录进入主界面（`loginSucceededIntoApp: true`）。
4. **高级选项 `--options` 自定义服务器地址实测**：开启第二套独立测试服务端 `altServer`（`http://127.0.0.1:<altPort>`），通过 `--options` 填入该地址并提交 `alt-server-token` → 登录 POST 请求精确命中 `altServer`（`altServerReceivedLogin: true`）、`localStorage.my_agent_base_url` 正确持久化且成功进入主界面（`enteredLiveApp: true`）。

---

## 5. 五项全绿与红线自证

- `pnpm check:boundaries`：**PASS**（scanned 155 files, 735 imports, 0 violations; `R1/R2/R3/R5: 0`; R4 `12/12` matched）
- `pnpm typecheck`：**PASS**（shared / brain / ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 67 files, 0 warnings, 0 errors）
- `pnpm build`：**PASS**（shared / brain / ui 全绿）
- `pnpm --filter @my-agent/ui test` + `pnpm test`：**PASS**（UI **17/17**、shared **3/3**、brain **46/46**；临时目录 `.agent-data\tmp` 已清理）
- **红线自证**：`apps/brain`、`packages/shared`、`ops-hand`、`apps/ui/src/index.css`、`apps/ui/src/fonts.css` 均零改动；旧登录卡片彻底替换删除（无双路径并存）。


---

# WORKORDER-NOTES — 2026-12-10（工单 · Coco 重构第一刀：骨架与数据）

Baseline: `3bca5fd`  
Upstream Plan: `koukou-restructure-plan-2026-12-10.md`  
Scope: **骨架与数据第一刀（不动美术、不动舞台视觉、右栏 `OpsLivingPanel` 原样保留、`ops/pet` 物理隔离与 L3 60 秒一次性令牌语义零触碰）**；后端严格仅动两处（审批 `summary`/`suggestion` 字段与排序管道、Dreaming 散文快照产出，已先落地于 commit `075f73a`）；`ops-hand/**`、`apps/ui/src/index.css`、`apps/ui/src/fonts.css` 零改动。

---

## 1. 信息架构前后对照表（六标签 → 两个人 + 一块屏）

| 维度 / 既有入口 | 改造前（6 顶层标签） | 改造后（严格 3 顶层入口：家 / 抠抠 / 角落后台） | 路由与兼容映射 |
| --- | --- | --- | --- |
| **顶层导航数** | 6 项（对话 / 宠物 / 审批 / 记忆 / 体检 / 设置） | **3 项**：主导航 `家`、`抠抠` + 角落低存在感 `后台`（`[data-top-nav-entry]` 桌面/移动均严格 `3` 项，无第 4 顶层标签） | `/`、`/pet`、`/ops`（`/console`） |
| **对话** | 顶层标签 `对话`（`/chat`） | **家**（`home`，默认落点）：顶部挂前台递交卡 + 下方对话流 + 底部明牌 `酷酷 / 抠抠` 切换 | `/`、`/chat`、`/chat/:id`、`/chat?session=:id` → `home` |
| **宠物** | 顶层标签 `宠物`（`/pet`） | **抠抠**（`pet`）：入口与落点切换，内部 `PetView` 原样挂载 | `/pet`、`/pet/:sub`、旧 `/vault/pet` 自动重定向至 `/pet` |
| **审批** | 顶层标签 `审批`（`/approvals`） | **前台递交卡**（置于家对话区顶部，一次只递一件，无待办完全隐身）+ **审批历史**迁入 `后台 → 审批历史`（`ApprovalsView` 原样挂载） | `/approvals/:id` → 直达家并展开对应递交卡（零入场动画，已决审历史自动降级至 `后台 → 审批历史`）；`/approvals` → `console:approvals` |
| **记忆** | 顶层标签 `记忆`（`/vault`，含记忆档案/技能/备份） | **前台记忆散文只读页**（`我对你的了解`，顶栏低调书本图标 + 命令面板直达，不占顶层标签）+ **Vault 原始文件 / 技能 / 备份** 原样迁入 `后台`（`VaultPetView` 原样挂载） | `/memory` → 只读散文页（内含「查看原始记忆」直达 `后台 → 原始记忆`）；`/vault` / `/vault?tab=skills\|backup` → `console:vault\|skills\|backup` |
| **主机体检** | 顶层标签 `主机体检`（`/ops`） | 迁入 **后台屏幕**（`ConsoleScreenView` → `体检`，`OpsView` 原样挂载） | `/ops`、`/ops#health\|snapshots\|audit` → `console:ops` |
| **设置** | 顶层标签 `设置`（`/settings`） | 迁入 **后台屏幕**（`ConsoleScreenView` → `设置`，`SettingsView` 原样挂载） | `/settings`、`/settings/:section`、`/settings?section=:sec` → `console:settings` |
| **快捷直达** | 全屏 `GlobalSearchOverlay` | 极简键盘优先 **命令面板 `CommandPalette`**（`Ctrl/⌘ + K` 唤出、实时过滤、`↑↓` + `Enter` 直达后台各页/前台页/会话、`Esc` 关闭） | 全站通用 |

### 开放待裁定项（留待第二刀）
- **抠抠入口（宠物页）主题归属**：本刀按工单要求**维持现状**——`PetView` 仍包裹于 `<section data-theme="ops" data-pet-console-pane="true">`（运维暖黑底，不把全站强切奶油主题）；待第二刀重建抠抠专属空间时再由用户拍板其主题归属。

---

## 2. 后端两处改动路径与契约明细（Commit `075f73a`）

### 2.1 审批 `summary` / `suggestion` 与 L3 优先队列
- **Schema & 迁移**：`packages/shared/src/core/api.ts`（`ApprovalDtoSchema` 新增可选可空 `summary` / `suggestion`）、`packages/shared/src/pet/port.ts`（`RequestPetDraftApprovalInput` 补充可选 `summary` / `suggestion`，零放宽安全能力集）；`apps/brain/src/memory/db.ts` 新增 `summary TEXT`、`suggestion TEXT` 列及幂等迁移 `migrateApprovalsSuggestionColumns()`。
- **队列排序**：`db.listApprovals('PENDING')` 改为 `ORDER BY CASE risk_level WHEN 'L3' THEN 0 ELSE 1 END ASC, created_at ASC`（L3 高危永远优先，同级按创建时间先到先递）。
- **单条查询接口**：`apps/brain/src/gateway/routes/approvals.ts` 新增 `GET /api/approvals/:id`（支撑 `/approvals/:id` 深链冷启动与历史降级）。
- **四处发起方生成路径（各自署名、严禁串角色）**：
  1. `apps/brain/src/ops/ops-tools.ts`（酷酷工具调用 `exec_shell` 触发 L3）：经 `buildOpsShellApprovalCopy` 生成酷酷口吻的人话摘要与核对建议。
  2. `apps/brain/src/runtime/engine.ts`（用户 `/shell` 快捷命令触发 L3）：同走 `buildOpsShellApprovalCopy`。
  3. `apps/brain/src/gateway/routes/ops.ts`（`POST /api/ops/etckeeper/rollback` 触发 L3）：经 `buildOpsRollbackApprovalCopy` 生成酷酷口吻的 `/etc` 回滚摘要与影响说明。
  4. `apps/brain/src/persona/pet.ts` + `apps/brain/src/boundary/pet-capability-adapter.ts`（抠抠日常动态 / 软广 / 外网回复草稿触发 L2）：由抠抠本人填写 `summary` 与 `suggestion`，绝不经酷酷代递。
- **存量 / 缺省降级**：前端 `apps/ui/src/lib/submissionQueue.ts`（`resolveSubmissionCopy`）对 `summary`/`suggestion` 为空的历史或异常记录按类别与载荷自动补齐中文降级说明，绝不出现空白卡。

### 2.2 Dreaming 记忆散文快照（「我对你的了解」）
- **快照文件落点**：**`<dataDir>/snapshots/about-you.json`**（由 `apps/brain/src/memory/dreaming.ts` 的 `getAboutYouSnapshotPath(vault)` 计算为 `path.join(path.dirname(vault.memoriesDir), 'snapshots', 'about-you.json')`），**物理位于 `memories/` Vault 目录之外**，从路径与权限上保证散文快照永不回写 Vault、亦无法经 `PUT /api/vault/file` 被篡改。
- **产出与按需触发**：
  - `runNightlyDreaming` 夜间整理完成后同步刷新该快照（`source: 'dreaming'`）；
  - 只读接口 `GET /api/memory/prose`（`apps/brain/src/gateway/routes/vault.ts`）经 `getOrCreateAboutYouProseSnapshot` 读取：若快照不存在则首次访问即时触发生成（`source: 'on_demand'`，内置并发去重；优先调用 `memory_dream` 路由 LLM，无模型或失败时优雅降级为基于 Vault 只读文件的确定性散文 `generated_by: 'fallback'`）。

---

## 3. 前端骨架、快捷键与第 5 项吸收项自证

- **快捷键约定**：
  - **`Alt + S`**：在「家」对话区一键明牌切换对话对象（`酷酷 ↔ 抠抠`），实时切换上下文线程（酷酷=最近 `main` 线程，抠抠=唯一持续 `pet` 流），持久化至 `localStorage['my_agent_last_persona_mode_v1']`，绝不做内容自动路由。
  - **`Ctrl + K` / `⌘ + K`**：全局唤出/关闭极简命令面板 `CommandPalette`（输入实时过滤、`↑↓` 移动、`Enter` 直达、`Esc` 关闭）。
- **会话列表策略**：酷酷侧桌面端保留默认折叠的轻抽屉「酷酷会话」（`ChatSessionDrawer`）；抠抠侧桌面端与移动端均**无会话列表与新建按钮**（单条持续对话流）。
- **模块落位与 `UI_RULES.md` 规模红线自检**：
  - 新建组件全部 `≤ 350` 行：`DesktopSidebar.tsx`（156 行）、`SubmissionCard.tsx`（277 行）、`ConsoleScreenView.tsx`（196 行）、`MemoryProseView.tsx`（202 行）、`CommandPalette.tsx`（240 行）。
  - 新建纯逻辑模块全部 `≤ 250` 行：`submissionQueue.ts`（111 行）、`commandPalette.ts`（175 行）。
  - 存量豁免大文件全部**净减**：`App.tsx` **`-2` 行**（`+337/-339`），`ChatView.tsx` **`-31` 行**（`+185/-216`，摘除重复的流内审批卡并统一归口顶置 `SubmissionCard`）。
  - `git diff -- apps/ui/src/components apps/ui/src/App.tsx` 零新增硬编码语义 hex、零新增 `transition-duration` / `cubic-bezier` / `scrollIntoView`。
- **第 5 项吸收补丁回归保持**：
  - 移动端边栏抽屉轴向锁定左滑关闭（面板 30° 斜滑 + 遮罩左滑）完好保留；
  - 顶栏健康静息态绿点 `.status-dot-breathe`（3s 柔和呼吸、`prefers-reduced-motion` 静止）完好保留。

---

## 4. 六张无头 Chromium 验收截图与实测链路

| 序号 | 验收场景 | 截图文件（scratch 存证） | 关键实测结论 |
| --- | --- | --- | --- |
| 1 | **家落点（无待办）**（`1440×900`） | `cut1-home-empty-1440.png` | 顶层入口严格 `['home','pet','console']`（3 项）；`submissionCount === 0`（零占位、零数字徽标）；右栏 `OpsLivingPanel` 原样在位；顶栏绿点含 `.status-dot-breathe`；`overflowX: false` |
| 2 | **家落点（有递交卡）**（`1440×900`） | `cut1-home-submission-1440.png` | L3 酷酷卡（较新）排在 L2 抠抠草稿（较旧）之前，一次仅呈 1 张；展示角色署名、人话摘要、建议、可展开原始命令、批准/拒绝（无批量通过）；批准后实打 `POST /api/approvals/:id/decide` 自动递出抠抠 L2 卡（严格由抠抠本人署名），再批准后整卡彻底隐身 |
| 3 | **抠抠入口**（`1440×900`） | `cut1-koukou-entry-1440.png` | `PetView` 原样挂载于 `/pet`（`data-pet-console-pane="true"`, `data-theme="ops"` 维持现状，待第二刀裁定） |
| 4 | **后台屏幕**（`1440×900`） | `cut1-console-screen-1440.png` | `Ctrl+K` 搜「备份」回车直达 `console:backup`；顶栏 `SegmentedTabs` 统一收纳体检 / 审批历史 / 原始记忆 / 技能 / 备份 / 设置六块既有界面，内部零改动 |
| 5 | **记忆散文页**（`1440×900`） | `cut1-memory-prose-1440.png` | 渲染标题「我对你的了解」、更新时间与多段散文，`editableCount === 0`（严格只读、零编辑控件）；点击「查看原始记忆」直达 `后台 → 原始记忆`（`/vault`） |
| 6 | **移动端家落点**（`390×844`） | `cut1-mobile-home-390.png` | `overflowX: false`；递交卡、输入区圆角 `[酷酷 \| 抠抠]` 切换键与 `/shell` 单行排布不挤不折；移动抽屉严格 3 个顶层入口，30° 斜向面板左滑与遮罩左滑均正常关闭 |

- **深链与切换专项实测**：
  - `/approvals/apr_l3_kuku`：直达家并自动展开原始命令，`cardSkipMotion: "true"`、`paneSkipMotion: "true"`、`cardAnim: "none"`、`paneAnim: "none"`（跳过全部入场动画）；
  - `/approvals/apr_history_done`（已决审历史）：优雅降级落位至 `后台 → 审批历史`（`console:approvals`）；
  - 底部明牌切换点「抠抠」→ 切至 `pet` 主题与抠抠持续流，持久化 `localStorage === 'pet'`，`kukuDrawerBtns === 0`；按 `Alt + S` → 一键切回酷酷主线程，`localStorage === 'main'`，零串脸。

---

## 5. 五项全绿验证与本地提交记录（未 push）

- `pnpm check:boundaries`：**PASS**（164 files, 789 imports, 0 violations; `R1/R2/R3/R5: 0`; R4 allowlisted `12/12` matched）
- `pnpm typecheck`：**PASS**（`@my-agent/shared` + `@my-agent/brain` + `@my-agent/ui` 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 75 files, **0 warnings, 0 errors**）
- `pnpm build`：**PASS**（shared / brain / ui 全绿）
- `pnpm --filter @my-agent/ui test` + `pnpm test`：**PASS**（UI **20/20**、shared **3/3**、brain **48/48**，含新增 `restructure-cut1.test.ts` 2 项与 `submissionQueue.test.mjs` 3 项；临时目录 `.agent-data\tmp` 已清理）
- **本地提交序列（未 push，等待用户指令）**：
  1. `075f73a` — `feat(brain): add approval summary/suggestion priority queue and dreaming prose snapshot`
  2. `f82146e` — `feat(ui): restructure Cut 1 skeleton with 3-entry IA, submission card, explicit switcher, and prose memory`


---

# WORKORDER-NOTES — 2026-12-10（前端工单 · 登录页 A 返修：活起来、推镜去死板、回得去）

Baseline: `f82146e`  
Asset Package: `koukou-login-revise-pkg-2026-12-10.zip`（Hark v2 `L6_koukou_play.webm` + v3 `L4_kuku_typing.webm` / `L5_kuku_turn.webp` / `poster_16x9.webp` / `poster_9x16.webp`）  
Scope: **仅改动 `apps/ui/public/login-scene/**`、`apps/ui/src/components/LoginGate.tsx`、`apps/ui/src/components/login/**`、`apps/ui/src/lib/login*.ts`、`apps/ui/src/login-scene.css`、`apps/ui/tests/loginScene.test.mjs` 与 `WORKORDER-NOTES.md`**；后端、认证语义、冻结坐标与其余页面**零改动**。

---

## 1. 第 1 项 & 第 5 项：环境动效幅度实测值与 VP9+Alpha 视频 / 回退规则

| 图层 / 元素 | 正常态（VP9+Alpha 视频支持） | 视频失败 / Safari 不支持 VP9 透明通道回退态 |
| --- | --- | --- |
| **酷酷（L4，桌前正前方 v3）** | `<video src="/login-scene/L4_kuku_typing.webm">`（实测 `2560×1440`, `readyState: 4`, `paused: false`, 3.0s 无缝打字循环），**不叠 CSS 呼吸/缩放**（`animationName: "none"`） | 回退 v1 `L4_kuku_typing.webp` + `login-kuku-breathe-fallback`（双周期复合 `11.8s` ≈ 3 次不同起伏 ~3.9s/次，纵移 `-5.8px / -7.2px / -7.8px`、`scaleY 1.026 / 1.032 / 1.035`） |
| **抠抠（L6，沙发 v2）** | `<video src="/login-scene/L6_koukou_play.webm">`（实测 `2560×1440`, `readyState: 4`, `paused: false`, 3.0s 无缝玩线团循环），**隐藏 `L6b_yarn.webp`**（`yarnStaticCount: 0`），**不叠 CSS 摇摆**（`animationName: "none"`） | 回退 v1 `L6_koukou_play.webp`（`login-koukou-sway-fallback`, `±4.2°`, 周期 `3.7s`）+ `L6b_yarn.webp`（`login-yarn-roll-fallback`, `-14px..+16px` / `-38°..+42°`, 错频周期 `5.1s`） |
| **台灯呼吸（`L2_lamp_glow`）** | `login-lamp-breathe`，周期 **`8.2s`**，`opacity 0.62 ↔ 1.0` + `scale 0.992 ↔ 1.018`（实测 2s 间隔 `0.698 → 0.998` 肉眼可辨） | 同左 |
| **屏幕辉光（`L3_screen_glow`）** | `login-screen-flicker`，周期 **`4.7s`**，9 段非均匀随机感关键帧（`opacity 0.62 ↔ 1.0`） | 同左 |
| **台灯光柱尘埃** | **10 粒**暖白微粒严格绑于台灯光锥区（`left 18.2%..31.2%`, `top 44.0%..65.5%`），直径 `2.0–3.5px`，峰值透明度 `0.22–0.32`，周期 `11.8s–19.0s` 缓慢上浮 | 同左；`prefers-reduced-motion` 下隐藏 |
| **空间呼吸视差漂移** | 大画面期（`light/ambient/turn/pause`）开启三层反向慢漂移：`bg`（`-2.5/+1.5px`, `24s`）、`mid`（`+2/-1px`, `26s`）、`fg`（`+3.5/-1.5px`, `22s`）；推镜与落位期归零确保 `0px` 对齐 | 同左；`prefers-reduced-motion` 下全停 |

- **Safari 兼容守卫**：`supportsWebmVp9Alpha()` 主动排除缺乏 VP9 alpha 合成支持的 Safari/WebKit，防止黑底遮盖并无缝回退 v1 静态层 + 增强呼吸动效；`prefers-reduced-motion: reduce` 直接落静态形态、零 `<video>` 挂载。

---

## 2. 第 2 项：过肩式推镜视差倍率分配与弧线曲线

- **四层视差倍率（由 60fps `useLoginCameraRig` 直接更新 `transform` / `opacity`，零 React 重渲染，零布局属性动画）**：
  1. **CRT / 桌 / 房间落点层（`crt`）**：倍率 **`1.00×`**（内嵌 `LoginTerminalScreen` 与 `L1_room` 共处同一容器与同一变换原点 `(50.10%, 30.92%)`，终点偏差 `≤ 0.03px`）。
  2. **台灯光柱尘埃层（`dust`）**：倍率 **`1.08×`**（`p ∈ [0.78, 1.0]` 柔和淡出）。
  3. **中景抠抠层（`mid`）**：倍率 **`1.20×`**，附加向左下视差位移（`-5.5% W, +3.2% H`）。
  4. **前景酷酷层（`fg`）**：倍率 **`1.52×`**（全场景最大倍率，1920 屏下约 `3.02×`），随推镜向他回头一侧（左下）大幅滑出画框（`-27% W, +23% H`），并在离框尾段 `p ∈ [0.68, 0.94]` 淡出至 `0`。
- **镜头弧线与缓动**：
  - 横向过肩弧线 `arcX = -4.6% × stageWidth × sin(π·t)^1.25` + 轻微纵向弧 `arcY = +1.3% × stageHeight × sin(π·t)^1.4`（起点 `t=0` 与终点 `t=1` 严格归零）；
  - 推镜缓动 `cubic-bezier(0.46, 0.02, 0.24, 1.062)`：起步慢、中段加速从酷酷右肩侧绕过、落位前带约 **`1.2%`** 极小过冲回稳至精确 `1.000`；
  - 前景暗角随进度 `0.24 → 1.00` 渐深；为严守全局红线「全部动效仅 `transform/opacity`」并保证 60fps 零掉帧，不额外叠加前景 `filter: blur`。

---

## 3. 第 3 项 & 第 4 项：交互编排与实际时序测量对照

| 阶段 | 工单目标 | Chromium 实测（`verify-login-revise.mjs`） | 状态 |
| --- | --- | --- | --- |
| **大画面停留** | 无人交互一直保持活的大画面（不自动回头/推镜） | 点灯 `1.0s` 后进入 `ambient`，静置 `2.0s+` 仍稳定在 `ambient`（视频与台灯持续运行） | PASS |
| **回头交叉淡化** | 约 `400ms`（`L4→L5` & `L6→L7`） | `dt: 2ms → 406ms`（实测 **`404ms`**） | PASS |
| **回头后停顿一拍** | 约 `300ms`（先回头、停顿、再启动推镜） | `dt: 406ms → 703ms`（实测 **`297ms`**，镜头静止） | PASS |
| **过肩式推镜** | 约 `2.8s`（`2800ms`） | `dt: 703ms → 3528ms`（实测 **`2825ms`**） | PASS |
| **终端开机落位** | `≤ 800ms`（已有输入时直接就绪） | `dt: 3528ms → 3953ms`（实测 **`425ms`**） | PASS |
| **落位精确对齐（`1440×900`）** | 终端区与冻结屏幕区精确对齐 | 实测 `(196.47, 6.73, 1046.96 × 886.47)` vs 冻结理论 `(196.50, 6.75, 1047.00 × 886.50)`，最大偏差 **`0.03px`** | PASS |
| **点框外 / 落位 Esc 返回** | 逆向平滑拉回，同速或略快（`2400ms`），到位后掉头回去打字/玩耍 | 点框外与落位按 Esc 均平滑进入 `returning` → `ambient`，视频恢复播放，**已输入口令完整保留** | PASS |
| **30s 放置漂回** | 落位后 `30s` 无输入自动漂回大画面，保留已输入口令 | `LOGIN_TIMINGS.idleDriftMs = 30_000`；实测自动进入 `returning → ambient`，已输入 `"abc"` 完整保留 | PASS |

---

## 4. 八张验收截图与底线三项复测

- **截图存证（scratch 目录，均已逐张肉眼审验）**：
  1. `login-rev-1a-ambient-t0.png` & `login-rev-1b-ambient-t2s.png`：间隔 `2.0s` 大画面活气对比（酷酷 v3 桌前打字 VP9 alpha 无黑底、抠抠玩线团无双线团、台灯亮度 `0.698 → 0.998`、光柱尘埃与慢漂移清晰可辨）。
  2. `login-rev-2-push-mid.png`：推镜中帧（`progress=0.436`，实测矩阵 `crt 1.837× / dust 1.904× / mid 2.005× / fg 2.273×`，清晰横向弧 `tx=-72.8px`）。
  3. `login-rev-3-ready.png`：终端落位帧（CRT 对齐误差 **`0.03px`**）。
  4. `login-rev-4-return-mid.png`：点框外返回中帧（`progress=0.549`，酷酷正从左下前景大倍率滑回桌前并回头看镜头）。
  5. `login-rev-5-idle-drift.png`：30s 放置漂回完成帧（回到 `ambient` 两人各归其位，保留 `"abc"`）。
  6. `login-rev-6-video-fallback.png`：`.webm` 404 回退帧（自动切换 v1 静态层 + 酷酷/抠抠/线团 CSS 动效全开）。
  7. `login-rev-7-mobile-390.png`：移动端竖屏 `390×844`（v3 `poster_9x16` 酷酷桌前 + 抠抠右下地板，CRT 终端清晰居中无裁切无横滚）。
- **底线三项复测全部通过**：
  1. **演出中打字零丢键 + Esc 分阶段**：大画面直接键入 `keep-token` 自动触发完整回头+推镜，落位后输入框精确为 `"keep-token"`（`10/10` 零丢失）；`ambient` 与 `zoom` 期间按 `Esc` 均不关门不打断；落位 `ready` 后按 `Esc` 平滑返回并保留口令。
  2. **同会话短版 ≤ 1s**：`LOGIN_TIMINGS.shortReadyMs = 880ms`（实测含页面重载总计 `~1.0s` 直达 `ready`）。
  3. **素材 404 降级可登录 + `prefers-reduced-motion`**：核心 WebP 404 降级 `variant="static"` 且实测提交 `dev-master-token` 成功进入主界面（`loggedInAfter404: true`）；`prefers-reduced-motion` 下 `variant="static"` 且 `videoCount === 0`。

---

## 5. 五项全绿与模块纪律自证

- `pnpm check:boundaries`：**PASS**（167 files, 800 imports, 0 violations; `R1/R2/R3/R5: 0`; R4 `12/12` matched）
- `pnpm typecheck`：**PASS**（shared / brain / ui 全部 0 错误）
- `pnpm --filter @my-agent/ui lint`：**PASS**（`oxlint`, 78 files, **0 warnings, 0 errors**）
- `pnpm build`：**PASS**（shared / brain / ui 全绿）
- `pnpm test` + `pnpm --filter @my-agent/ui test`：**PASS**（UI **21/21** 含新增过肩弧线与对齐单测、shared **3/3**、brain **48/48**；临时目录 `.agent-data\tmp` 已清理）
- **`UI_RULES.md` 规模自查**：`LoginGate.tsx`（334 行）、`LoginStageLayers.tsx`（317 行）、`LoginTerminalScreen.tsx`（223 行）、`useLoginChoreography.ts`（297 行）、`useLoginCameraRig.ts`（164 行）、`loginScene.ts`（229 行）、`loginCamera.ts`（187 行），全部严格低于 `350 / 250` 行上限；组件 diff 零硬编码语义 hex、零 `transition-duration` / `cubic-bezier` / `scrollIntoView`。
