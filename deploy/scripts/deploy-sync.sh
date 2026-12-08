#!/usr/bin/env bash
# Build locally (NEVER compile on 2C4G VPS) and rsync artifacts to /opt/my-agent
set -euo pipefail

VPS_HOST="${VPS_HOST:?Set VPS_HOST, e.g. root@your-vps-ip}"
RUST_TARGET="${RUST_TARGET:-x86_64-unknown-linux-musl}"

echo "[1/4] Building TypeScript packages (shared, brain, ui)..."
pnpm --filter @my-agent/shared build
pnpm --filter @my-agent/brain build
pnpm --filter @my-agent/ui build

echo "[2/4] Building static Rust ops-hand for ${RUST_TARGET}..."
cargo build --manifest-path ops-hand/Cargo.toml --release --target "${RUST_TARGET}"

echo "[3/4] Syncing prebuilt artifacts to ${VPS_HOST}:/opt/my-agent/..."
ssh "${VPS_HOST}" "mkdir -p /opt/my-agent/{bin,brain,www,scripts,packages/shared/dist} /var/lib/my-agent/{memories,skills,media_tmp,uploads,logs,backups} /etc/my-agent"

rsync -az "ops-hand/target/${RUST_TARGET}/release/ops-hand" "${VPS_HOST}:/opt/my-agent/bin/ops-hand.new"
rsync -az --delete apps/ui/dist/ "${VPS_HOST}:/opt/my-agent/www/"
rsync -az --delete packages/shared/dist/ "${VPS_HOST}:/opt/my-agent/packages/shared/dist/"
rsync -az packages/shared/package.json "${VPS_HOST}:/opt/my-agent/packages/shared/"
rsync -az --delete apps/brain/dist/ "${VPS_HOST}:/opt/my-agent/brain/dist/"
rsync -az apps/brain/package.json "${VPS_HOST}:/opt/my-agent/brain/"
rsync -az deploy/scripts/backup-cold.sh deploy/scripts/restore-backup.sh "${VPS_HOST}:/opt/my-agent/scripts/"
rsync -az deploy/systemd/agent-backup.service deploy/systemd/agent-backup.timer "${VPS_HOST}:/etc/systemd/system/"

echo "[4/4] Atomic swap & restart services..."
ssh "${VPS_HOST}" "if [ -d /opt/my-agent/brain/node_modules/@my-agent/shared ] && [ ! -L /opt/my-agent/brain/node_modules/@my-agent/shared ]; then rm -rf /opt/my-agent/brain/node_modules/@my-agent/shared/dist && cp -r /opt/my-agent/packages/shared/dist /opt/my-agent/brain/node_modules/@my-agent/shared/dist && cp /opt/my-agent/packages/shared/package.json /opt/my-agent/brain/node_modules/@my-agent/shared/package.json; fi && mv /opt/my-agent/bin/ops-hand.new /opt/my-agent/bin/ops-hand && chmod 0755 /opt/my-agent/bin/ops-hand /opt/my-agent/scripts/backup-cold.sh /opt/my-agent/scripts/restore-backup.sh && systemctl daemon-reload && systemctl enable --now agent-backup.timer && systemctl restart ops-hand agent-brain"

echo "Deploy complete."
