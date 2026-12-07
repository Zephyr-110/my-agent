#!/usr/bin/env bash
# Daily cold backup script (run via systemd timer or cron after 03:30 L4 Dreaming)
# - Pushes /var/lib/my-agent/memories to private Git remote
# - Takes safe WAL SQLite snapshot, encrypts with openssl AES-256-GCM/CBC, uploads via rclone
# - Cleans media_tmp files older than 7 days
set -euo pipefail

DATA_DIR="${AGENT_DATA_DIR:-/var/lib/my-agent}"
BACKUP_PASSPHRASE="${BACKUP_PASSPHRASE:-}"
RCLONE_DEST="${RCLONE_DEST:-}"
STAMP="$(date +%Y%m%d-%H%M%S)"
TMP_SNAP="/tmp/agent-${STAMP}.db"

echo "[1/3] Backing up memories/ to private Git remote..."
if [ -d "${DATA_DIR}/memories/.git" ]; then
  git -C "${DATA_DIR}/memories" add -A
  git -C "${DATA_DIR}/memories" diff --cached --quiet || git -C "${DATA_DIR}/memories" commit -m "backup: ${STAMP}"
  git -C "${DATA_DIR}/memories" push origin main || echo "WARN: git push skipped/failed"
fi

echo "[2/3] Creating encrypted SQLite snapshot..."
if command -v sqlite3 >/dev/null 2>&1 && [ -f "${DATA_DIR}/agent.db" ]; then
  sqlite3 "${DATA_DIR}/agent.db" ".backup '${TMP_SNAP}'"
  if [ -n "${BACKUP_PASSPHRASE}" ] && [ -n "${RCLONE_DEST}" ] && command -v rclone >/dev/null 2>&1; then
    openssl enc -aes-256-cbc -pbkdf2 -salt -in "${TMP_SNAP}" -out "${TMP_SNAP}.enc" -pass "pass:${BACKUP_PASSPHRASE}"
    rclone copy "${TMP_SNAP}.enc" "${RCLONE_DEST}/db/"
    rm -f "${TMP_SNAP}.enc"
  fi
  rm -f "${TMP_SNAP}"
fi

echo "[3/3] Cleaning media_tmp files older than 7 days..."
if [ -d "${DATA_DIR}/media_tmp" ]; then
  find "${DATA_DIR}/media_tmp" -type f -mtime +7 -delete
fi

echo "Cold backup finished (${STAMP})."
