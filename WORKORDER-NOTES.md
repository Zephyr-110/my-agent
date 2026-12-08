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
