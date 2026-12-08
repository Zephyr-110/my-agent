#!/usr/bin/env bash
# Daily automated cold backup for Alibaba Cloud HK ECS (/var/lib/my-agent)
# Runs via agent-backup.timer (systemd) or manually without stopping agent-brain.
#
# Guarantees:
# 1. Online WAL-safe SQLite snapshot + PRAGMA integrity_check + auth_sessions scrub
# 2. Allowlisted memories/ and skills/ only (NEVER copies brain.env, hand.toml, cookies, media_tmp)
# 3. Self-proving secret audit gate (aborts & alerts on any detected key/token/secret)
# 4. Private Git remote enforcement (refuses public Zephyr-110/my-agent repo)
# 5. Visible status (/var/lib/my-agent/backups/backup-status.json) + ntfy alert on ANY failure
set -euo pipefail

BRAIN_DIR="${AGENT_BRAIN_DIR:-/opt/my-agent/brain}"
DATA_DIR="${AGENT_DATA_DIR:-/var/lib/my-agent}"
BRAIN_ENV="${BRAIN_ENV_PATH:-/etc/my-agent/brain.env}"
NODE_BIN="${NODE_BIN:-/usr/bin/node}"
TRIGGER="${BACKUP_TRIGGER:-systemd_timer}"

if [ -f "${BRAIN_ENV}" ]; then
  set -a
  # shellcheck disable=SC1090
  source "${BRAIN_ENV}"
  set +a
fi

CLI_JS="${BRAIN_DIR}/dist/backup-cli.js"
if [ ! -f "${CLI_JS}" ]; then
  echo "[backup-cold] ERROR: missing ${CLI_JS}; ensure brain bundle is deployed." >&2
  if [ -n "${NTFY_URL:-}" ] && [ -n "${NTFY_TOPIC:-}" ] && command -v curl >/dev/null 2>&1; then
    curl -fsS -H "Title: [备份告警] backup-cli.js 缺失" -H "Priority: 4" \
      ${NTFY_TOKEN:+-H "Authorization: Bearer ${NTFY_TOKEN}"} \
      -d "Missing ${CLI_JS} on $(hostname)" \
      "${NTFY_URL%/}/${NTFY_TOPIC}" >/dev/null 2>&1 || true
  fi
  exit 1
fi

EXTRA_ARGS=(--data-dir "${DATA_DIR}" --trigger "${TRIGGER}")
if [ "${BACKUP_REQUIRE_REMOTE:-1}" = "1" ] && [ -n "${BACKUP_GIT_REMOTE:-}" ]; then
  EXTRA_ARGS+=(--require-remote)
fi

exec "${NODE_BIN}" "${CLI_JS}" backup "${EXTRA_ARGS[@]}"
