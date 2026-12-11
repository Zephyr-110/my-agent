import fs from 'node:fs';
import path from 'node:path';
import { NotifyAdapter } from './adapters/notify.js';
import { loadConfig } from './config.js';
import { BackupService, restoreFromBackup } from './memory/backup.js';
import { AgentDatabase } from './memory/db.js';
import { VaultManager } from './memory/vault.js';
import { OWNER_ID, tenantConfig } from './tenants/layout.js';

function parseArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  const prefixed = args.find((a) => a.startsWith(`${flag}=`));
  return prefixed ? prefixed.slice(flag.length + 1) : undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

async function main(): Promise<void> {
  const [, , command = 'status', ...rest] = process.argv;

  if (command === 'restore') {
    const source = parseArg(rest, '--source') || process.env.BACKUP_GIT_REMOTE;
    const target = parseArg(rest, '--target');
    const passphrase = parseArg(rest, '--passphrase') ?? process.env.BACKUP_PASSPHRASE ?? null;
    const branch = parseArg(rest, '--branch') ?? process.env.BACKUP_GIT_BRANCH ?? undefined;

    if (!source || !target) {
      console.error(
        'Usage: node dist/backup-cli.js restore --source <git-remote-or-dir> --target <clean-dir> [--passphrase <pass>] [--branch main]'
      );
      process.exit(2);
    }

    const res = await restoreFromBackup({
      source,
      targetDataDir: path.resolve(target),
      passphrase,
      branch,
    });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) {
      console.error(`[backup-cli] Restore verification FAILED: ${res.errors.join('; ')}`);
      process.exit(1);
    }
    return;
  }

  const dataDirArg = parseArg(rest, '--data-dir');
  const rootConfig = loadConfig({
    ...(dataDirArg ? { dataDir: path.resolve(dataDirArg) } : {}),
  });
  const owner = tenantConfig(rootConfig, OWNER_ID);
  const config = fs.existsSync(owner.dataDir) ? owner : rootConfig;

  const db = new AgentDatabase(config.dbPath);
  const vault = new VaultManager(config.memoriesDir, config.skillsDir, config.mediaTmpDir, {
    opsSkillsDir: config.opsSkillsDir,
    petSkillsDir: config.petSkillsDir,
  });
  const notify = new NotifyAdapter(config);
  const backup = new BackupService(config, db, vault, notify);

  try {
    if (command === 'status') {
      console.log(JSON.stringify(backup.getStatus(), null, 2));
      return;
    }

    if (command === 'manifest') {
      const manifest = backup.getLatestManifest();
      if (!manifest) {
        console.error('[backup-cli] No BACKUP-MANIFEST.json found yet.');
        process.exit(1);
      }
      console.log(JSON.stringify(manifest, null, 2));
      return;
    }

    if (command === 'backup') {
      const trigger = parseArg(rest, '--trigger') || 'cli';
      const requireRemote = hasFlag(rest, '--require-remote');
      const remoteOverride = parseArg(rest, '--remote');
      const passphraseOverride = parseArg(rest, '--passphrase');

      // Clean media_tmp files older than 7 days (non-disruptive)
      const mediaCleaned = vault.cleanupOldMedia(7);

      const res = await backup.runBackup({
        trigger,
        requireRemote,
        ...(remoteOverride !== undefined ? { remoteOverride } : {}),
        ...(passphraseOverride !== undefined ? { passphraseOverride } : {}),
      });

      console.log(
        JSON.stringify(
          {
            ok: res.ok,
            media_cleaned: mediaCleaned,
            error: res.error ?? null,
            last_success_at: res.status.last_success_at,
            git_commit: res.manifest?.git_commit ?? null,
            git_pushed: res.manifest?.git_pushed ?? false,
            db_encrypted: res.manifest?.db_encrypted ?? false,
            secret_audit_passed: res.manifest?.secret_audit.passed ?? false,
            counts: res.manifest?.counts ?? null,
            total_bytes: res.manifest?.total_bytes ?? 0,
            duration_ms: res.manifest?.duration_ms ?? 0,
            manifest_path: fs.existsSync(path.join(backup.repoDir, 'BACKUP-MANIFEST.json'))
              ? path.join(backup.repoDir, 'BACKUP-MANIFEST.json')
              : null,
          },
          null,
          2
        )
      );

      if (!res.ok) {
        process.exit(1);
      }
      return;
    }

    console.error(`Unknown command: ${command}. Expected: backup | restore | status | manifest`);
    process.exit(2);
  } finally {
    db.close();
  }
}

void main().catch((err) => {
  console.error('[backup-cli] Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
