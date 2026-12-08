# WORKORDER-NOTES — 2026-12-08

Workorder: `C:\Users\30149\koukou-workorder-2026-12-08.md`  
Repository: `Zephyr-110/my-agent` (local commits only; deployment & post-push VPS verification handled separately)  
Execution Order: **9a (Memory Backup & Recovery)** → **Group 4 (Ops ↔ Pet Interop)**

---

## Baseline & Environment Notes

- Checked baseline repo at `baed095` on `main` (clean working tree).
- Local `node_modules` had Windows NTFS junction ownership mismatch (`ERROR_UNTRUSTED_MOUNT_POINT` under elevated token); reinstalled cleanly from offline pnpm store (`D:\.pnpm-store\v11`) with `pnpm install --frozen-lockfile --offline`.
- Baseline verified green: `pnpm build`, `pnpm test` (3 shared + 12 brain tests), `pnpm --filter @my-agent/ui lint` (0 warnings, 0 errors).
- Checked local filesystem for `public-memory.md`: not present in this repo or local Windows folders (exists on the HK ECS VPS `/var/lib/my-agent/memories/`). Design decision: read `memories/public-memory.md` (with fallback `memories/persona/public-memory.md`) dynamically as the single source of truth at runtime, and only seed a non-overwriting default skeleton if the file does not yet exist on a fresh vault.
- Out-of-scope boundaries strictly respected: no changes to `ops-hand/` (8a L3 classifier), no changes to 8b long-task pipeline, no Group 7/5/6/10h scope expansion, no auto-publish, no server deployment, no Tencent Cloud keeper box (`43.132.218.134`) touched.

---

## Running Log

### Phase 1: 9a — Memory & SQLite Backup + Automated Recovery
- **Status**: Completed & verified locally (commit ready).
- **What was done**:
  - Added shared backup DTOs (`BackupManifest`, `BackupSecretAudit`, `BackupStatusDto`) in `packages/shared/src/api.ts`.
  - Added backup configuration (`BACKUP_DIR`, `BACKUP_GIT_REMOTE`, `BACKUP_GIT_BRANCH`, `BACKUP_PASSPHRASE`) in `apps/brain/src/config.ts` and `deploy/brain.env.example`.
  - Implemented `BackupService` + `restoreFromBackup` in `apps/brain/src/memory/backup.ts`:
    - Hard-blocks pushing to public source repo (`Zephyr-110/my-agent`).
    - Allowlists `memories/` and `skills/` only; strictly excludes `brain.env`, `hand.toml`, `douyin-cookie.json`, `media_tmp/`, `*.key`, `*.pem`, WAL/SHM files.
    - Non-disruptive online WAL-safe SQLite snapshot via `better-sqlite3` `.backup()`, runs `PRAGMA integrity_check`, scrubs `auth_sessions`, supports OpenSSL-interoperable AES-256-CBC (PBKDF2 100k) encryption (`db/agent.db.enc`).
    - Self-proving secret audit gate scans all staged text files (and unencrypted DB rows if unencrypted) against secret patterns + live runtime env secrets; blocks commit/push and sends loud `ntfy` + stderr + status-file alerts on ANY leak or failure (zero silent failures).
    - Generates `BACKUP-MANIFEST.json` with SHA-256 checksums, row counts, `INDEX.md` line count, excluded paths, and secret audit result.
    - Persists visible status in `${BACKUP_DIR}/backup-status.json` (`last_success_at`, `last_status`, `last_error`, `consecutive_failures`, `stale_alert`).
  - Wired `BackupService` into `dreaming.ts` (replacing empty-spinning `tryGitCommitVault`), `heartbeat.ts` (36h stale/failed backup watchdog alert), `index.ts`, and Ops REST endpoints (`GET /api/ops/backup/status`, `GET /api/ops/backup/manifest`, `POST /api/ops/backup/run`).
  - Created `apps/brain/src/backup-cli.ts` (`backup`, `restore`, `status`, `manifest`) so systemd timer and bash scripts share exact TS logic without relying on `sqlite3`/`rclone` binaries.
  - Updated `deploy/scripts/backup-cold.sh`, added `deploy/scripts/restore-backup.sh`, `deploy/systemd/agent-backup.service`, `deploy/systemd/agent-backup.timer` (03:45 daily, `Persistent=true`), updated `deploy/scripts/deploy-sync.sh`, and added `deploy/BACKUP-RECOVERY-RUNBOOK.md` (Alibaba Cloud HK ECS only; Tencent Cloud keeper box untouched).
  - Added "记忆与数据库备份" status card + failure banner + "立即备份" + expandable "内容清单与自证" panel in `apps/ui/src/components/OpsView.tsx`.
- **What was verified**:
  - `pnpm build`, `pnpm test` (3 shared + 13 brain tests including full 9a test suite), `pnpm --filter @my-agent/ui lint` (0 warnings, 0 errors).
  - Real end-to-end CLI backup & clean-directory restore drill via `apps/brain/dist/backup-cli.js`:
    - Seeded 10 memory files (including `INDEX.md` 11 lines + `daily/2026-12-08.md` meeting notes), 2 skill files, 9 `pet_snippets`, FTS5 session/messages, plus `brain.env`, `hand.toml`, `douyin-cookie.json`.
    - Backup completed in **651ms**: `db/agent.db.enc` encrypted, `secret_audit.passed = true` (13 files scanned, 6 patterns + 11 live secrets checked, 0 findings), pushed to simulated private bare Git remote.
    - Clean-directory restore completed in **185ms** (< 1h target): 13/13 SHA-256 checksums verified, `db_integrity_ok = true`, `INDEX.md` readable (11 lines), meeting record readable, `pet_snippets = 9`, FTS5 search returned hits, zero secret files (`brain.env` / `hand.toml` / `douyin-cookie.json`) present in backup or restored dir.
    - Negative test confirmed injecting an `sk-...` key into `memories/` blocks backup (`last_status = failed`), logs stderr, and triggers `ntfy` alert (`[备份告警]`).
- **What remains for post-push VPS activation (handled separately)**:
  - Create private GitHub backup repo (e.g. `Zephyr-110/my-agent-memory-backup`) and configure SSH deploy key for `agent-brain` on HK ECS `47.238.179.17`.
  - Add `BACKUP_GIT_REMOTE` and `BACKUP_PASSPHRASE` to `/etc/my-agent/brain.env`, enable `agent-backup.timer`, and run the box-side restore drill with Muse.

### Phase 2: Group 4 — Ops ↔ Pet Bidirectional Interop (Sanitization Gate, Zero Direct Connection)
- Status: Starting next...
