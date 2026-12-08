#!/usr/bin/env bash
# 1-hour disaster recovery restore & verification script for /var/lib/my-agent
#
# Usage:
#   ./restore-backup.sh --source <private-git-remote-or-repo> --target <clean-dir> [--passphrase <pass>] [--branch main]
#
# Reconstructs memories/, skills/, and agent.db into a clean directory, verifies
# SHA-256 manifest checksums, INDEX.md line count, SQLite PRAGMA integrity_check,
# pet_snippets/sessions/messages row counts, and FTS5 index readability.
set -euo pipefail

BRAIN_DIR="${AGENT_BRAIN_DIR:-/opt/my-agent/brain}"
NODE_BIN="${NODE_BIN:-/usr/bin/node}"
CLI_JS="${BRAIN_DIR}/dist/backup-cli.js"

if [ ! -f "${CLI_JS}" ]; then
  # Allow running from repository root during local drills
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  REPO_CLI="${SCRIPT_DIR}/../../apps/brain/dist/backup-cli.js"
  if [ -f "${REPO_CLI}" ]; then
    CLI_JS="${REPO_CLI}"
  else
    echo "[restore-backup] ERROR: backup-cli.js not found at ${CLI_JS} or ${REPO_CLI}" >&2
    exit 1
  fi
fi

if ! command -v "${NODE_BIN}" >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi

exec "${NODE_BIN}" "${CLI_JS}" restore "$@"
