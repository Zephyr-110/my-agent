import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import type {
  BackupManifest,
  BackupManifestFile,
  BackupManifestTenant,
  BackupSecretAudit,
  BackupStatusDto,
} from '@my-agent/shared';
import type { NotifyAdapter } from '../adapters/notify.js';
import type { BrainConfig } from '../config.js';
import { redactOpsAuditText } from './audit-redact.js';
import type { AgentDatabase } from './db.js';
import type { VaultManager } from './vault.js';

const execFileAsync = promisify(execFile);

const OPENSSL_MAGIC = Buffer.from('Salted__', 'ascii');
const OPENSSL_PBKDF2_ITERS = 100_000;
const STALE_BACKUP_MS = 36 * 60 * 60 * 1000; // 36 hours
const MIN_LIVE_SECRET_LENGTH = 16;
export const TENANT_USER_ID_RE = /^usr_[0-9a-f]{32}$/;
const TENANT_ENC_DB_RE = /^tenants\/(usr_[0-9a-f]{32})\/db\/agent\.db\.enc$/;
const TENANT_PLAIN_DB_RE = /^tenants\/[^/]+\/db\/agent\.db$/;

const FORBIDDEN_PUBLIC_REPO_PATTERNS: RegExp[] = [
  /github\.com[:/]+zephyr-110\/my-agent(?:\.git)?\/?$/i,
];

const EXCLUDED_SENSITIVE_PATHS: string[] = [
  '/etc/my-agent/brain.env',
  '/etc/my-agent/hand.toml',
  'brain.env',
  'hand.toml',
  'douyin-cookie.json',
  'media_tmp/',
  'uploads/',
  'outbox/',
  'agent.db-wal',
  'agent.db-shm',
  'auth_sessions (table scrubbed in snapshot)',
  'tenant_accounts (guest rows scrubbed in snapshot)',
  'tenant_invites (table scrubbed in snapshot)',
  'ops_audit_logs (secret fields redacted in snapshot)',
];

const FORBIDDEN_FILENAME_PATTERNS: RegExp[] = [
  /(^|\/)brain\.env$/i,
  /(^|\/)hand\.toml$/i,
  /(^|\/)\.env(\..+)?$/i,
  /(^|\/)[^/]*cookie[^/]*\.json$/i,
  /\.(pem|key|p12|pfx|jks)$/i,
  /(^|\/)(id_rsa|id_ed25519|id_ecdsa)(\.pub)?$/i,
];

const SECRET_TEXT_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'openai_sk_key', regex: /\bsk-[a-zA-Z0-9_-]{16,}\b/ },
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { name: 'github_token', regex: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
  { name: 'slack_token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'pem_private_key', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  {
    name: 'env_secret_assignment',
    regex:
      /\b(MASTER_TOKEN|HAND_HMAC_SECRET|hmac_secret|BACKUP_PASSPHRASE|NTFY_TOKEN|X_API_SECRET|X_ACCESS_SECRET|LLM_[A-Z0-9_]+_API_KEY)\s*[:=]\s*['"]?[^\s'"#]{6,}/,
  },
];

const BACKUP_REPO_GITIGNORE = `# Strictly block secrets, runtime sockets, and ephemeral media from backup repo
brain.env
hand.toml
.env
.env.*
*cookie*.json
*.key
*.pem
*.p12
*.pfx
id_rsa
id_ed25519
media_tmp/
uploads/
outbox/
*.db-wal
*.db-shm
`;

export function assertSafePrivateRemote(remoteUrl: string): void {
  const trimmed = remoteUrl.trim();
  if (!trimmed) {
    throw new Error('BACKUP_GIT_REMOTE is empty');
  }
  for (const pat of FORBIDDEN_PUBLIC_REPO_PATTERNS) {
    if (pat.test(trimmed)) {
      throw new Error(
        `Refusing backup push to public source repository (${maskRemoteUrl(trimmed)}). Configure a dedicated PRIVATE backup repository in BACKUP_GIT_REMOTE.`
      );
    }
  }
}

export function maskRemoteUrl(remoteUrl: string | null): string | null {
  if (!remoteUrl) return null;
  return remoteUrl.replace(/^(https?:\/\/)([^/@]+)@/i, '$1***@');
}

export function isForbiddenBackupFileName(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return FORBIDDEN_FILENAME_PATTERNS.some((pat) => pat.test(normalized));
}

/**
 * OpenSSL-compatible AES-256-CBC encryption using PBKDF2-HMAC-SHA256 (`Salted__` header).
 * Interoperates with: `openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -md sha256 -pass pass:...`
 */
export function encryptBufferOpenSsl(plaintext: Buffer, passphrase: string): Buffer {
  const salt = crypto.randomBytes(8);
  const keyIv = crypto.pbkdf2Sync(passphrase, salt, OPENSSL_PBKDF2_ITERS, 48, 'sha256');
  const key = keyIv.subarray(0, 32);
  const iv = keyIv.subarray(32, 48);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([OPENSSL_MAGIC, salt, encrypted]);
}

export function decryptBufferOpenSsl(ciphertext: Buffer, passphrase: string): Buffer {
  if (ciphertext.length < 16 || !ciphertext.subarray(0, 8).equals(OPENSSL_MAGIC)) {
    throw new Error('Invalid encrypted archive header (missing OpenSSL Salted__ prefix)');
  }
  const salt = ciphertext.subarray(8, 16);
  const payload = ciphertext.subarray(16);
  const keyIv = crypto.pbkdf2Sync(passphrase, salt, OPENSSL_PBKDF2_ITERS, 48, 'sha256');
  const key = keyIv.subarray(0, 32);
  const iv = keyIv.subarray(32, 48);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([decipher.update(payload), decipher.final()]);
}

function sha256File(absPath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(absPath));
  return hash.digest('hex');
}

function collectFilesRecursive(baseDir: string, relPrefix = ''): Array<{ rel: string; abs: string }> {
  if (!fs.existsSync(baseDir)) return [];
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const out: Array<{ rel: string; abs: string }> = [];
  for (const entry of entries) {
    if (entry.name === '.git') continue;
    const abs = path.join(baseDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(abs, rel));
    } else if (entry.isFile()) {
      out.push({ rel, abs });
    }
  }
  return out;
}

function syncAllowlistedDir(srcDir: string, dstDir: string): number {
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.mkdirSync(dstDir, { recursive: true });
  if (!fs.existsSync(srcDir)) return 0;

  let copied = 0;
  const files = collectFilesRecursive(srcDir);
  for (const f of files) {
    if (isForbiddenBackupFileName(f.rel)) {
      continue;
    }
    const target = path.join(dstDir, ...f.rel.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(f.abs, target);
    copied += 1;
  }
  return copied;
}

function collectLiveSecrets(config: BrainConfig): string[] {
  const set = new Set<string>();
  const addIfSecret = (val: string | null | undefined) => {
    if (!val) return;
    const trimmed = val.trim();
    if (trimmed.length >= MIN_LIVE_SECRET_LENGTH) {
      set.add(trimmed);
    }
  };
  addIfSecret(config.masterToken);
  addIfSecret(config.handHmacSecret);
  addIfSecret(config.ntfyToken);
  addIfSecret(config.backupPassphrase);

  for (const [k, v] of Object.entries(process.env)) {
    if (/(API_KEY|SECRET|TOKEN|PASSWORD|PASSPHRASE)$/i.test(k)) {
      addIfSecret(v);
    }
  }

  // Also parse secrets declared in brain.env if present on disk
  if (config.brainEnvPath && fs.existsSync(config.brainEnvPath)) {
    try {
      const raw = fs.readFileSync(config.brainEnvPath, 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (/(API_KEY|SECRET|TOKEN|PASSWORD|PASSPHRASE)$/i.test(key)) {
          addIfSecret(val);
        }
      }
    } catch {
      // unreadable brain.env is fine
    }
  }

  return Array.from(set);
}

function liveSecretPattern(secret: string, flags: string): RegExp {
  const wordCharacter = '[\\p{L}\\p{M}\\p{N}\\p{Pc}]';
  const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<!${wordCharacter})${escaped}(?!${wordCharacter})`, flags);
}

function scanTextForSecrets(
  text: string,
  sourceLabel: string,
  liveSecrets: ReadonlyArray<{ length: number; pattern: RegExp }>,
  findings: string[]
): void {
  for (const { name, regex } of SECRET_TEXT_PATTERNS) {
    if (regex.test(text)) {
      findings.push(`${sourceLabel}: matched secret pattern "${name}"`);
    }
  }
  for (const { length, pattern } of liveSecrets) {
    if (pattern.test(text)) {
      findings.push(`${sourceLabel}: contains live runtime secret value (len=${length})`);
    }
  }
}

export function auditStagedBackup(params: {
  repoDir: string;
  liveSecrets: string[];
  dbEncrypted: boolean;
  unencryptedDbPath: string | null;
}): BackupSecretAudit {
  const findings: string[] = [];
  const liveSecrets = params.liveSecrets
    .filter((secret) => secret.length >= MIN_LIVE_SECRET_LENGTH)
    .map((secret) => ({
      length: secret.length,
      pattern: liveSecretPattern(secret, 'u'),
    }));
  const allFiles = collectFilesRecursive(params.repoDir).filter(
    (f) => f.rel !== 'BACKUP-MANIFEST.json' && f.rel !== '.gitignore' && f.rel !== '.gitattributes'
  );

  let filesScanned = 0;
  let dbRowsScanned = 0;

  for (const f of allFiles) {
    if (isForbiddenBackupFileName(f.rel)) {
      findings.push(`${f.rel}: forbidden secret filename staged in backup`);
      continue;
    }

    if (
      f.rel === 'db/agent.db' ||
      f.rel === 'db/agent.db.enc' ||
      TENANT_ENC_DB_RE.test(f.rel) ||
      TENANT_PLAIN_DB_RE.test(f.rel)
    ) {
      filesScanned += 1;
      if (TENANT_PLAIN_DB_RE.test(f.rel)) {
        findings.push(`${f.rel}: unencrypted tenant DB must never be staged in backup`);
        continue;
      }
      if (params.dbEncrypted && f.rel === 'db/agent.db') {
        findings.push('db/agent.db: unencrypted DB present while encryption mode enabled');
      }
      if (f.rel === 'db/agent.db.enc' || TENANT_ENC_DB_RE.test(f.rel)) {
        const head = fs.readFileSync(f.abs).subarray(0, 16);
        if (!head.subarray(0, 8).equals(OPENSSL_MAGIC)) {
          findings.push(`${f.rel}: missing OpenSSL encrypted header`);
        }
        if (head.toString('ascii').startsWith('SQLite format 3')) {
          findings.push(`${f.rel}: file appears to be plaintext SQLite`);
        }
      }
      continue;
    }

    filesScanned += 1;
    const raw = fs.readFileSync(f.abs, 'utf8');
    scanTextForSecrets(raw, f.rel, liveSecrets, findings);
  }

  // If DB is stored unencrypted inside private repo, also scan DB text tables for plaintext secrets
  if (!params.dbEncrypted && params.unencryptedDbPath && fs.existsSync(params.unencryptedDbPath)) {
    const snapDb = new Database(params.unencryptedDbPath, { readonly: true });
    try {
      const queries: Array<{ label: string; sql: string }> = [
        { label: 'db:sessions', sql: 'SELECT id, title, summary FROM sessions' },
        { label: 'db:messages', sql: 'SELECT id, content, tool_calls FROM messages' },
        { label: 'db:tasks', sql: 'SELECT id, goal, result_summary FROM tasks' },
        { label: 'db:approvals', sql: 'SELECT id, title, payload_json, decision_note FROM approvals' },
        { label: 'db:pet_snippets', sql: 'SELECT id, content FROM pet_snippets' },
        { label: 'db:social_posts', sql: 'SELECT id, content FROM social_posts' },
        { label: 'db:ops_audit_logs', sql: 'SELECT id, command, output_tail FROM ops_audit_logs' },
      ];
      for (const q of queries) {
        const tableExists = snapDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
          .get(q.label.slice(3));
        if (!tableExists) continue;
        const rows = snapDb.prepare(q.sql).all() as Array<Record<string, unknown>>;
        for (const row of rows) {
          dbRowsScanned += 1;
          const rowId = String(row.id ?? '?');
          const joined = Object.values(row)
            .filter((v) => typeof v === 'string' && v.length > 0)
            .join('\n');
          if (joined) {
            scanTextForSecrets(joined, `${q.label}#${rowId}`, liveSecrets, findings);
          }
        }
      }
    } finally {
      snapDb.close();
    }
  }

  return {
    passed: findings.length === 0,
    files_scanned: filesScanned,
    db_rows_scanned: dbRowsScanned,
    patterns_checked: SECRET_TEXT_PATTERNS.length,
    live_secrets_checked: liveSecrets.length,
    findings,
  };
}

function readDbCounts(
  dbPath: string,
  opts: {
    scrubTenantInvites?: boolean;
    scrubGuestAccounts?: boolean;
    auditSecrets?: readonly RegExp[];
  } = {}
): {
  integrityOk: boolean;
  counts: {
    sessions: number;
    messages: number;
    pet_snippets: number;
    social_posts: number;
    tasks: number;
    approvals: number;
  };
} {
  const snapDb = new Database(dbPath);
  try {
    const ic = snapDb.pragma('integrity_check', { simple: true });
    const integrityOk = String(ic).toLowerCase() === 'ok';

    const hasTable = snapDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?");
    if (integrityOk) {
      let scrubbedAuditRows = false;
      snapDb.pragma('secure_delete = ON');
      snapDb.transaction(() => {
        if (hasTable.get('auth_sessions')) snapDb.exec('DELETE FROM auth_sessions');
        if (opts.scrubTenantInvites && hasTable.get('tenant_invites')) {
          snapDb.exec('DELETE FROM tenant_invites');
        }
        if (opts.scrubGuestAccounts && hasTable.get('tenant_accounts')) {
          snapDb.exec("DELETE FROM tenant_accounts WHERE id <> 'owner'");
        }
        if (opts.auditSecrets && hasTable.get('ops_audit_logs')) {
          const rows = snapDb
            .prepare('SELECT id, command, output_tail FROM ops_audit_logs')
            .all() as Array<{ id: string; command: string; output_tail: string | null }>;
          const updateStmt = snapDb.prepare(
            'UPDATE ops_audit_logs SET command = ?, output_tail = ? WHERE id = ?'
          );
          for (const row of rows) {
            const nextCmd = redactOpsAuditText(row.command, opts.auditSecrets);
            const nextOut =
              row.output_tail != null
                ? redactOpsAuditText(row.output_tail, opts.auditSecrets)
                : null;
            if (nextCmd !== row.command || nextOut !== row.output_tail) {
              updateStmt.run(nextCmd, nextOut, row.id);
              scrubbedAuditRows = true;
            }
          }
        }
      })();
      if (opts.scrubTenantInvites || opts.scrubGuestAccounts || scrubbedAuditRows) {
        snapDb.exec('VACUUM');
      }
    }

    const countTable = (table: string): number => {
      if (!hasTable.get(table)) return 0;
      const row = snapDb.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
      return Number(row?.cnt ?? 0);
    };

    return {
      integrityOk,
      counts: {
        sessions: countTable('sessions'),
        messages: countTable('messages'),
        pet_snippets: countTable('pet_snippets'),
        social_posts: countTable('social_posts'),
        tasks: countTable('tasks'),
        approvals: countTable('approvals'),
      },
    };
  } finally {
    snapDb.close();
  }
}

export interface BackupRunResult {
  ok: boolean;
  status: BackupStatusDto;
  manifest: BackupManifest | null;
  error?: string;
}

export interface RestoreDrillResult {
  ok: boolean;
  target_data_dir: string;
  elapsed_ms: number;
  manifest_verified: boolean;
  checksums_checked: number;
  db_integrity_ok: boolean;
  index_readable: boolean;
  index_lines: number;
  fts_query_ok: boolean;
  counts: {
    memory_files: number;
    skill_files: number;
    sessions: number;
    messages: number;
    pet_snippets: number;
    social_posts: number;
  };
  manifest_counts: BackupManifest['counts'];
  tenants_restored: number;
  errors: string[];
}

function resolveUsersRootDir(dataDir: string): string {
  const resolved = path.resolve(dataDir);
  if (
    path.basename(resolved) === 'owner' &&
    path.basename(path.dirname(resolved)) === 'users'
  ) {
    return path.dirname(resolved);
  }
  return path.join(resolved, 'users');
}

function discoverTenantUserIds(usersDir: string): string[] {
  if (!fs.existsSync(usersDir)) return [];
  return fs
    .readdirSync(usersDir, { withFileTypes: true })
    .filter(
      (entry) =>
        !entry.isSymbolicLink() &&
        entry.isDirectory() &&
        TENANT_USER_ID_RE.test(entry.name) &&
        fs.statSync(path.join(usersDir, entry.name, 'agent.db'), { throwIfNoEntry: false })?.isFile()
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

export class BackupService {
  public readonly repoDir: string;
  public readonly statusPath: string;
  private lastStaleAlertAt = 0;

  constructor(
    private readonly config: BrainConfig,
    private readonly db: AgentDatabase,
    private readonly vault: VaultManager,
    private readonly notify?: NotifyAdapter
  ) {
    this.repoDir = path.join(config.backupDir, 'repo');
    this.statusPath = path.join(config.backupDir, 'backup-status.json');
  }

  getStatus(): BackupStatusDto {
    const remoteConfigured = Boolean(this.config.backupGitRemote);
    const base: BackupStatusDto = {
      last_status: 'never',
      last_attempt_at: null,
      last_success_at: null,
      last_error: null,
      consecutive_failures: 0,
      remote_configured: remoteConfigured,
      remote_label: maskRemoteUrl(this.config.backupGitRemote),
      backup_repo_dir: this.repoDir,
      stale_alert: false,
      last_manifest: null,
    };

    let stored: Partial<BackupStatusDto> = {};
    if (fs.existsSync(this.statusPath)) {
      try {
        stored = JSON.parse(fs.readFileSync(this.statusPath, 'utf8')) as Partial<BackupStatusDto>;
      } catch {
        stored = {};
      }
    }

    const merged: BackupStatusDto = {
      ...base,
      ...stored,
      remote_configured: stored.remote_configured ?? remoteConfigured,
      remote_label: stored.remote_label ?? maskRemoteUrl(this.config.backupGitRemote),
      backup_repo_dir: this.repoDir,
    };

    const now = Date.now();
    const isStale =
      merged.last_status === 'failed' ||
      (merged.last_success_at !== null && now - merged.last_success_at > STALE_BACKUP_MS) ||
      (merged.remote_configured && merged.last_success_at === null);
    merged.stale_alert = isStale;

    return merged;
  }

  getLatestManifest(): BackupManifest | null {
    const manifestPath = path.join(this.repoDir, 'BACKUP-MANIFEST.json');
    if (fs.existsSync(manifestPath)) {
      try {
        return JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;
      } catch {
        // fallback to status
      }
    }
    return this.getStatus().last_manifest;
  }

  private persistStatus(status: BackupStatusDto): void {
    fs.mkdirSync(path.dirname(this.statusPath), { recursive: true });
    const tmp = `${this.statusPath}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.statusPath);
  }

  private async alertFailure(reason: string, trigger: string): Promise<void> {
    console.error(`[agent-brain][backup] FAILED (trigger=${trigger}): ${reason}`);
    if (this.notify) {
      await this.notify.send({
        title: '[备份告警] 记忆与数据库备份失败',
        message: `触发方式：${trigger}\n失败原因：${reason}\n请检查私有备份仓库配置与主机日志。`,
        priority: 4,
        tags: ['warning', 'floppy_disk'],
        clickPath: '/ops',
      });
    }
  }

  async checkStaleBackupAndAlert(): Promise<{ alerted: boolean; reason?: string }> {
    const status = this.getStatus();
    if (!status.stale_alert) return { alerted: false };
    const now = Date.now();
    if (now - this.lastStaleAlertAt < 6 * 60 * 60 * 1000) {
      return { alerted: false };
    }
    this.lastStaleAlertAt = now;
    const reason =
      status.last_status === 'failed'
        ? `最近一次备份失败（连续 ${status.consecutive_failures} 次）：${status.last_error ?? 'unknown error'}`
        : status.last_success_at === null
          ? '已配置私有备份仓库但尚未有成功备份记录'
          : `距离上次成功备份已超过 36 小时（上次成功：${new Date(status.last_success_at).toISOString()}）`;
    await this.alertFailure(reason, 'heartbeat_stale_check');
    return { alerted: true, reason };
  }

  /**
   * Executes a non-disruptive online backup:
   * 1. Mirrors allowlisted memories/ and skills/ into backup repo
   * 2. Takes WAL-safe online SQLite snapshot via better-sqlite3 `.backup()`
   * 3. Verifies SQLite integrity & scrubs auth_sessions
   * 4. Optionally encrypts snapshot if BACKUP_PASSPHRASE is configured
   * 5. Runs self-proving secret audit gate (aborts & alerts on any leak!)
   * 6. Writes BACKUP-MANIFEST.json, commits to backup git repo, pushes to private remote
   */
  async runBackup(opts: {
    trigger?: string;
    requireRemote?: boolean;
    remoteOverride?: string | null;
    passphraseOverride?: string | null;
  } = {}): Promise<BackupRunResult> {
    const trigger = opts.trigger ?? 'manual';
    const startedAt = Date.now();
    const prev = this.getStatus();
    const remoteUrl =
      opts.remoteOverride !== undefined ? opts.remoteOverride : this.config.backupGitRemote;
    const passphrase =
      opts.passphraseOverride !== undefined ? opts.passphraseOverride : this.config.backupPassphrase;

    const tmpSnapPath = path.join(
      this.config.backupDir,
      `tmp-snap-${startedAt}-${crypto.randomBytes(4).toString('hex')}.db`
    );

    try {
      fs.mkdirSync(this.config.backupDir, { recursive: true });
      fs.mkdirSync(this.repoDir, { recursive: true });

      if (remoteUrl) {
        assertSafePrivateRemote(remoteUrl);
      } else if (opts.requireRemote) {
        throw new Error(
          'BACKUP_GIT_REMOTE is not configured. Set a PRIVATE git repository URL before pushing backups.'
        );
      }

      // 1. Initialize backup git repository if needed
      await this.ensureBackupGitRepo(remoteUrl);

      // 2. Sync allowlisted memories/ and skills/ (never copies brain.env, hand.toml, cookies, media_tmp)
      const memoryFileCount = syncAllowlistedDir(
        this.vault.memoriesDir,
        path.join(this.repoDir, 'memories')
      );
      const skillFileCount = syncAllowlistedDir(
        this.vault.skillsDir,
        path.join(this.repoDir, 'skills')
      );

      // 3. WAL-safe online SQLite backup (zero downtime for live brain)
      const dbEncrypted = Boolean(passphrase);
      const liveSecrets = collectLiveSecrets(this.config);
      const auditSecrets = liveSecrets.map((secret) => liveSecretPattern(secret, 'gu'));
      await this.db.sqlite.backup(tmpSnapPath);
      const { integrityOk, counts: dbCounts } = readDbCounts(tmpSnapPath, {
        scrubTenantInvites: true,
        scrubGuestAccounts: !dbEncrypted,
        auditSecrets,
      });
      if (!integrityOk) {
        throw new Error('SQLite snapshot failed PRAGMA integrity_check');
      }

      // 4. Stage DB snapshot (encrypted if passphrase is set, otherwise clean snapshot in private repo)
      const dbOutDir = path.join(this.repoDir, 'db');
      fs.mkdirSync(dbOutDir, { recursive: true });
      const plainDbDest = path.join(dbOutDir, 'agent.db');
      const encDbDest = path.join(dbOutDir, 'agent.db.enc');
      fs.rmSync(`${plainDbDest}-wal`, { force: true });
      fs.rmSync(`${plainDbDest}-shm`, { force: true });

      if (dbEncrypted && passphrase) {
        const plainBuf = fs.readFileSync(tmpSnapPath);
        const encBuf = encryptBufferOpenSsl(plainBuf, passphrase);
        fs.writeFileSync(encDbDest, encBuf);
        fs.rmSync(plainDbDest, { force: true });
      } else {
        fs.copyFileSync(tmpSnapPath, plainDbDest);
        fs.rmSync(encDbDest, { force: true });
      }

      // 4b. Multi-tenant encrypted backup (ONLY when BACKUP_PASSPHRASE is set; never plaintext in Git)
      const tenantsOutDir = path.join(this.repoDir, 'tenants');
      fs.rmSync(tenantsOutDir, { recursive: true, force: true });
      const tenantSummaries: BackupManifestTenant[] = [];

      if (dbEncrypted && passphrase) {
        const usersDir = resolveUsersRootDir(this.config.dataDir);
        const tenantIds = discoverTenantUserIds(usersDir);
        for (const userId of tenantIds) {
          const tenantDir = path.join(usersDir, userId);
          const tenantDbPath = path.join(tenantDir, 'agent.db');
          const tenantStageRoot = path.join(tenantsOutDir, userId);
          const tenantTmpSnap = path.join(
            this.config.backupDir,
            `tmp-tenant-${userId}-${startedAt}-${crypto.randomBytes(4).toString('hex')}.db`
          );
          try {
            const tenantMemCount = syncAllowlistedDir(
              path.join(tenantDir, 'memories'),
              path.join(tenantStageRoot, 'memories')
            );
            const tenantSkillCount = syncAllowlistedDir(
              path.join(tenantDir, 'skills'),
              path.join(tenantStageRoot, 'skills')
            );

            const srcTenantDb = new Database(tenantDbPath, { readonly: true, fileMustExist: true });
            try {
              await srcTenantDb.backup(tenantTmpSnap);
            } finally {
              srcTenantDb.close();
            }

            const { integrityOk: tenantIntegrityOk, counts: tenantDbCounts } = readDbCounts(
              tenantTmpSnap,
              { scrubTenantInvites: true, scrubGuestAccounts: false, auditSecrets }
            );
            if (!tenantIntegrityOk) {
              throw new Error(`Tenant SQLite snapshot (${userId}) failed PRAGMA integrity_check`);
            }

            const tenantDbOutDir = path.join(tenantStageRoot, 'db');
            fs.mkdirSync(tenantDbOutDir, { recursive: true });
            const encTenantBuf = encryptBufferOpenSsl(fs.readFileSync(tenantTmpSnap), passphrase);
            fs.writeFileSync(path.join(tenantDbOutDir, 'agent.db.enc'), encTenantBuf);

            tenantSummaries.push({
              user_id: userId,
              db_encrypted: true,
              db_integrity_ok: tenantIntegrityOk,
              counts: {
                memory_files: tenantMemCount,
                skill_files: tenantSkillCount,
                sessions: tenantDbCounts.sessions,
                messages: tenantDbCounts.messages,
                tasks: tenantDbCounts.tasks,
              },
            });
          } finally {
            fs.rmSync(tenantTmpSnap, { force: true });
          }
        }
      }

      // 5. Self-proving secret audit gate (BEFORE commit & push!)
      const secretAudit = auditStagedBackup({
        repoDir: this.repoDir,
        liveSecrets,
        dbEncrypted,
        unencryptedDbPath: dbEncrypted ? null : plainDbDest,
      });
      if (!secretAudit.passed) {
        // Remove staged DB copies so secrets never linger in backup repo
        fs.rmSync(plainDbDest, { force: true });
        fs.rmSync(encDbDest, { force: true });
        fs.rmSync(tenantsOutDir, { recursive: true, force: true });
        throw new Error(
          `Secret audit blocked backup (${secretAudit.findings.length} finding(s)): ${secretAudit.findings.slice(0, 5).join('; ')}`
        );
      }

      // 6. Compute complete content manifest
      const stagedFiles = collectFilesRecursive(this.repoDir).filter(
        (f) =>
          f.rel !== 'BACKUP-MANIFEST.json' &&
          f.rel !== '.gitignore' &&
          f.rel !== '.gitattributes' &&
          !f.rel.endsWith('.db-wal') &&
          !f.rel.endsWith('.db-shm')
      );
      const manifestFiles: BackupManifestFile[] = stagedFiles.map((f) => ({
        path: f.rel,
        size_bytes: fs.statSync(f.abs).size,
        sha256: sha256File(f.abs),
      }));
      const totalBytes = manifestFiles.reduce((sum, f) => sum + f.size_bytes, 0);

      let indexLines = 0;
      const stagedIndex = path.join(this.repoDir, 'memories', 'INDEX.md');
      if (fs.existsSync(stagedIndex)) {
        const rawIdx = fs.readFileSync(stagedIndex, 'utf8').trimEnd();
        indexLines = rawIdx ? rawIdx.split(/\r?\n/).length : 0;
      }

      const nowMs = Date.now();
      const manifest: BackupManifest = {
        version: 1,
        created_at: new Date(nowMs).toISOString(),
        created_at_ms: nowMs,
        host: os.hostname(),
        data_dir: this.config.dataDir,
        remote_configured: Boolean(remoteUrl),
        git_commit: null,
        git_pushed: false,
        db_encrypted: dbEncrypted,
        db_integrity_ok: integrityOk,
        excluded_paths: [...EXCLUDED_SENSITIVE_PATHS],
        secret_audit: secretAudit,
        counts: {
          memory_files: memoryFileCount,
          skill_files: skillFileCount,
          index_lines: indexLines,
          ...dbCounts,
        },
        tenants: tenantSummaries,
        files: manifestFiles,
        total_bytes: totalBytes,
        duration_ms: Math.max(1, Date.now() - startedAt),
      };

      const manifestPath = path.join(this.repoDir, 'BACKUP-MANIFEST.json');
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      // 7. Git commit & push (NEVER silent on push error!)
      await execFileAsync('git', ['-C', this.repoDir, 'add', '-A']);
      const { stdout: porcelain } = await execFileAsync('git', [
        '-C',
        this.repoDir,
        'status',
        '--porcelain',
      ]);
      if (porcelain.trim()) {
        await execFileAsync('git', [
          '-C',
          this.repoDir,
          'commit',
          '-m',
          `backup(${trigger}): ${manifest.created_at}`,
        ]);
      }

      const { stdout: headSha } = await execFileAsync('git', [
        '-C',
        this.repoDir,
        'rev-parse',
        '--short',
        'HEAD',
      ]);
      manifest.git_commit = headSha.trim() || null;

      if (remoteUrl) {
        await execFileAsync('git', [
          '-C',
          this.repoDir,
          'push',
          '-u',
          'origin',
          this.config.backupGitBranch,
        ]);
        manifest.git_pushed = true;
      }

      manifest.duration_ms = Math.max(1, Date.now() - startedAt);
      fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      const nextStatus: BackupStatusDto = {
        last_status: 'ok',
        last_attempt_at: nowMs,
        last_success_at: nowMs,
        last_error: null,
        consecutive_failures: 0,
        remote_configured: Boolean(remoteUrl),
        remote_label: maskRemoteUrl(remoteUrl),
        backup_repo_dir: this.repoDir,
        stale_alert: false,
        last_manifest: manifest,
      };
      this.persistStatus(nextStatus);

      return { ok: true, status: nextStatus, manifest };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const nowMs = Date.now();
      const failedStatus: BackupStatusDto = {
        ...prev,
        last_status: 'failed',
        last_attempt_at: nowMs,
        last_error: errMsg,
        consecutive_failures: prev.consecutive_failures + 1,
        remote_configured: Boolean(remoteUrl),
        remote_label: maskRemoteUrl(remoteUrl),
        backup_repo_dir: this.repoDir,
        stale_alert: true,
      };
      this.persistStatus(failedStatus);
      await this.alertFailure(errMsg, trigger);
      return { ok: false, status: failedStatus, manifest: prev.last_manifest, error: errMsg };
    } finally {
      fs.rmSync(tmpSnapPath, { force: true });
    }
  }

  private async ensureBackupGitRepo(remoteUrl: string | null): Promise<void> {
    const gitDir = path.join(this.repoDir, '.git');
    if (!fs.existsSync(gitDir)) {
      await execFileAsync('git', ['init', '-b', this.config.backupGitBranch, this.repoDir]);
    }
    await execFileAsync('git', ['-C', this.repoDir, 'config', 'user.name', 'my-agent-backup']);
    await execFileAsync('git', [
      '-C',
      this.repoDir,
      'config',
      'user.email',
      'backup@my-agent.local',
    ]);
    await execFileAsync('git', ['-C', this.repoDir, 'config', 'core.autocrlf', 'false']);
    fs.writeFileSync(path.join(this.repoDir, '.gitattributes'), '* -text\n', 'utf8');
    fs.writeFileSync(path.join(this.repoDir, '.gitignore'), BACKUP_REPO_GITIGNORE, 'utf8');

    if (remoteUrl) {
      try {
        const { stdout } = await execFileAsync('git', [
          '-C',
          this.repoDir,
          'remote',
          'get-url',
          'origin',
        ]);
        if (stdout.trim() !== remoteUrl) {
          await execFileAsync('git', ['-C', this.repoDir, 'remote', 'set-url', 'origin', remoteUrl]);
        }
      } catch {
        await execFileAsync('git', ['-C', this.repoDir, 'remote', 'add', 'origin', remoteUrl]);
      }
    }
  }
}

/**
 * Full disaster-recovery restore & automated verification into a clean target directory.
 */
export async function restoreFromBackup(params: {
  source: string;
  targetDataDir: string;
  passphrase?: string | null;
  branch?: string;
}): Promise<RestoreDrillResult> {
  const startedAt = Date.now();
  const errors: string[] = [];
  const cloneTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-restore-stage-'));

  try {
    // Clone from git remote / bare repo / local git repo preserving exact bytes
    const cloneArgs = ['-c', 'core.autocrlf=false', 'clone', '--depth', '1'];
    if (params.branch) {
      cloneArgs.push('--branch', params.branch);
    }
    cloneArgs.push(params.source, cloneTmp);
    await execFileAsync('git', cloneArgs);

    const manifestPath = path.join(cloneTmp, 'BACKUP-MANIFEST.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error('BACKUP-MANIFEST.json missing from backup source');
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest;

    // 1. Verify SHA-256 checksums for every file listed in manifest
    let checksumsChecked = 0;
    for (const entry of manifest.files) {
      const abs = path.join(cloneTmp, ...entry.path.split('/'));
      if (!fs.existsSync(abs)) {
        errors.push(`Missing file from backup: ${entry.path}`);
        continue;
      }
      const actualHash = sha256File(abs);
      if (actualHash !== entry.sha256) {
        errors.push(`Checksum mismatch for ${entry.path}`);
      }
      checksumsChecked += 1;
    }

    // 2. Restore owner into <targetDataDir>/users/owner/
    const ownerTargetDir = path.join(params.targetDataDir, 'users', 'owner');
    fs.mkdirSync(ownerTargetDir, { recursive: true });
    const targetMemories = path.join(ownerTargetDir, 'memories');
    const targetSkills = path.join(ownerTargetDir, 'skills');
    const targetMediaTmp = path.join(ownerTargetDir, 'media_tmp');
    const targetDb = path.join(ownerTargetDir, 'agent.db');

    const restoredMemories = syncAllowlistedDir(path.join(cloneTmp, 'memories'), targetMemories);
    const restoredSkills = syncAllowlistedDir(path.join(cloneTmp, 'skills'), targetSkills);
    fs.mkdirSync(targetMediaTmp, { recursive: true });

    const encDbSrc = path.join(cloneTmp, 'db', 'agent.db.enc');
    const plainDbSrc = path.join(cloneTmp, 'db', 'agent.db');
    if (manifest.db_encrypted || fs.existsSync(encDbSrc)) {
      if (!params.passphrase) {
        throw new Error('Backup database is encrypted; passphrase required to restore');
      }
      const decrypted = decryptBufferOpenSsl(fs.readFileSync(encDbSrc), params.passphrase);
      fs.writeFileSync(targetDb, decrypted);
    } else if (fs.existsSync(plainDbSrc)) {
      fs.copyFileSync(plainDbSrc, targetDb);
    } else {
      throw new Error('No database snapshot found in backup (db/agent.db or db/agent.db.enc)');
    }

    // 2b. Restore multi-tenant directories into <targetDataDir>/users/<userId>/
    let tenantsRestored = 0;
    const manifestTenants = Array.isArray(manifest.tenants) ? manifest.tenants : [];
    for (const tenant of manifestTenants) {
      if (!TENANT_USER_ID_RE.test(tenant.user_id)) {
        errors.push(`Rejected invalid tenant user_id in manifest: ${tenant.user_id}`);
        continue;
      }
      const tenantSrcRoot = path.join(cloneTmp, 'tenants', tenant.user_id);
      const tenantEncDb = path.join(tenantSrcRoot, 'db', 'agent.db.enc');
      if (!fs.existsSync(tenantEncDb)) {
        errors.push(`Missing encrypted tenant DB for ${tenant.user_id}`);
        continue;
      }
      if (!params.passphrase) {
        throw new Error(`Tenant database (${tenant.user_id}) is encrypted; passphrase required to restore`);
      }

      const tenantTargetDir = path.join(params.targetDataDir, 'users', tenant.user_id);
      fs.mkdirSync(tenantTargetDir, { recursive: true });
      const tenantTargetMem = path.join(tenantTargetDir, 'memories');
      const tenantTargetSkills = path.join(tenantTargetDir, 'skills');
      const tenantTargetDb = path.join(tenantTargetDir, 'agent.db');

      const restoredTenantMems = syncAllowlistedDir(
        path.join(tenantSrcRoot, 'memories'),
        tenantTargetMem
      );
      const restoredTenantSkills = syncAllowlistedDir(
        path.join(tenantSrcRoot, 'skills'),
        tenantTargetSkills
      );
      fs.mkdirSync(path.join(tenantTargetDir, 'media_tmp'), { recursive: true });

      const decryptedTenant = decryptBufferOpenSsl(
        fs.readFileSync(tenantEncDb),
        params.passphrase
      );
      fs.writeFileSync(tenantTargetDb, decryptedTenant);

      const tenantCheck = readDbCounts(tenantTargetDb);
      if (!tenantCheck.integrityOk) {
        errors.push(`Restored tenant SQLite (${tenant.user_id}) failed PRAGMA integrity_check`);
      }
      if (restoredTenantMems !== tenant.counts.memory_files) {
        errors.push(
          `Tenant ${tenant.user_id} memory_files mismatch: restored=${restoredTenantMems}, manifest=${tenant.counts.memory_files}`
        );
      }
      if (restoredTenantSkills !== tenant.counts.skill_files) {
        errors.push(
          `Tenant ${tenant.user_id} skill_files mismatch: restored=${restoredTenantSkills}, manifest=${tenant.counts.skill_files}`
        );
      }
      if (tenantCheck.counts.sessions !== tenant.counts.sessions) {
        errors.push(
          `Tenant ${tenant.user_id} sessions mismatch: restored=${tenantCheck.counts.sessions}, manifest=${tenant.counts.sessions}`
        );
      }
      if (tenantCheck.counts.messages !== tenant.counts.messages) {
        errors.push(
          `Tenant ${tenant.user_id} messages mismatch: restored=${tenantCheck.counts.messages}, manifest=${tenant.counts.messages}`
        );
      }
      tenantsRestored += 1;
    }

    // 3. Verify INDEX.md readability & line count
    const indexPath = path.join(targetMemories, 'INDEX.md');
    let indexReadable = false;
    let indexLines = 0;
    if (fs.existsSync(indexPath)) {
      const idxRaw = fs.readFileSync(indexPath, 'utf8').trimEnd();
      indexReadable = idxRaw.length > 0;
      indexLines = idxRaw ? idxRaw.split(/\r?\n/).length : 0;
      if (indexLines !== manifest.counts.index_lines) {
        errors.push(
          `INDEX.md line count mismatch: restored=${indexLines}, manifest=${manifest.counts.index_lines}`
        );
      }
    } else {
      errors.push('Restored INDEX.md is missing');
    }

    // 4. Verify SQLite integrity, row counts & FTS5 query
    const dbCheck = readDbCounts(targetDb);
    if (!dbCheck.integrityOk) {
      errors.push('Restored SQLite failed PRAGMA integrity_check');
    }
    if (dbCheck.counts.pet_snippets !== manifest.counts.pet_snippets) {
      errors.push(
        `pet_snippets count mismatch: restored=${dbCheck.counts.pet_snippets}, manifest=${manifest.counts.pet_snippets}`
      );
    }
    if (dbCheck.counts.sessions !== manifest.counts.sessions) {
      errors.push(
        `sessions count mismatch: restored=${dbCheck.counts.sessions}, manifest=${manifest.counts.sessions}`
      );
    }
    if (dbCheck.counts.messages !== manifest.counts.messages) {
      errors.push(
        `messages count mismatch: restored=${dbCheck.counts.messages}, manifest=${manifest.counts.messages}`
      );
    }

    let ftsQueryOk = false;
    const restoredDbHandle = new Database(targetDb, { readonly: true });
    try {
      const ftsRow = restoredDbHandle
        .prepare('SELECT COUNT(*) AS cnt FROM messages_fts')
        .get() as { cnt: number };
      ftsQueryOk = Number(ftsRow?.cnt ?? -1) === dbCheck.counts.messages;
      if (!ftsQueryOk) {
        errors.push(
          `messages_fts row count mismatch: fts=${ftsRow?.cnt}, messages=${dbCheck.counts.messages}`
        );
      }
    } catch (err) {
      errors.push(`FTS5 probe failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      restoredDbHandle.close();
    }

    return {
      ok: errors.length === 0,
      target_data_dir: params.targetDataDir,
      elapsed_ms: Math.max(1, Date.now() - startedAt),
      manifest_verified: errors.filter((e) => e.includes('Checksum') || e.includes('Missing file')).length === 0,
      checksums_checked: checksumsChecked,
      db_integrity_ok: dbCheck.integrityOk,
      index_readable: indexReadable,
      index_lines: indexLines,
      fts_query_ok: ftsQueryOk,
      counts: {
        memory_files: restoredMemories,
        skill_files: restoredSkills,
        sessions: dbCheck.counts.sessions,
        messages: dbCheck.counts.messages,
        pet_snippets: dbCheck.counts.pet_snippets,
        social_posts: dbCheck.counts.social_posts,
      },
      manifest_counts: manifest.counts,
      tenants_restored: tenantsRestored,
      errors,
    };
  } finally {
    fs.rmSync(cloneTmp, { recursive: true, force: true });
  }
}
