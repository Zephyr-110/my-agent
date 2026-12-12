import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { AgentDatabase } from '../memory/db.js';
import { OWNER_ID } from './layout.js';

function deriveKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}
const digestInvite = (code: string) => createHash('sha256').update(code).digest('hex');

export class RegistrationError extends Error {
  constructor(readonly code: 'INVALID_INVITE' | 'USERNAME_TAKEN', message: string) {
    super(message);
  }
}

interface Account {
  id: string;
  username: string;
}

export class AccountStore {
  constructor(private readonly db: AgentDatabase) {
    db.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS tenant_accounts (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_salt TEXT,
        password_hash TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tenant_invites (
        code_hash TEXT PRIMARY KEY,
        expires_at INTEGER,
        used_at INTEGER
      );
    `);
    db.sqlite.prepare(`
      INSERT OR IGNORE INTO tenant_accounts (id, username, created_at) VALUES (?, ?, ?)
    `).run(OWNER_ID, OWNER_ID, Date.now());
  }

  list(): Account[] {
    return this.db.sqlite.prepare('SELECT id, username FROM tenant_accounts ORDER BY username')
      .all() as Account[];
  }

  find(username: string): Account | undefined {
    return this.db.sqlite.prepare('SELECT id, username FROM tenant_accounts WHERE username = ?')
      .get(username.toLowerCase()) as Account | undefined;
  }

  removeMissingAccounts(hasDirectory: (id: string) => boolean): void {
    const removeSessions = this.db.sqlite.prepare('DELETE FROM auth_sessions WHERE user_id = ?');
    const removeAccount = this.db.sqlite.prepare('DELETE FROM tenant_accounts WHERE id = ?');
    this.db.sqlite.transaction(() => {
      for (const { id } of this.list()) {
        if (id === OWNER_ID || hasDirectory(id)) continue;
        removeSessions.run(id);
        removeAccount.run(id);
      }
    }).immediate();
  }

  createInvite(expiresAt: number | null): { code: string; expires_at: number | null } {
    const code = randomBytes(24).toString('base64url');
    this.db.sqlite.prepare('INSERT INTO tenant_invites (code_hash, expires_at) VALUES (?, ?)')
      .run(digestInvite(code), expiresAt);
    return { code, expires_at: expiresAt };
  }

  isInviteValid(inviteCode: string): boolean {
    const codeHash = digestInvite(inviteCode);
    const row = this.db.sqlite.prepare(`
      SELECT 1 FROM tenant_invites
      WHERE code_hash = ? AND used_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
    `).get(codeHash, Date.now());
    return Boolean(row);
  }

  async register(input: {
    inviteCode: string;
    username: string;
    password: string;
    provision: (userId: string) => void;
  }): Promise<Account> {
    const codeHash = digestInvite(input.inviteCode);
    // Reject invalid codes before doing password work, then claim the invite atomically.
    const valid = this.db.sqlite.prepare(`
      SELECT 1 FROM tenant_invites
      WHERE code_hash = ? AND used_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
    `);
    const invalidInvite = () => new RegistrationError(
      'INVALID_INVITE', 'Invite code is invalid, expired or already used'
    );
    if (!valid.get(codeHash, Date.now())) throw invalidInvite();

    const username = input.username.toLowerCase();
    const id = `usr_${randomUUID().replaceAll('-', '')}`;
    const salt = randomBytes(16).toString('hex');
    const hash = (await deriveKey(input.password, salt)).toString('hex');
    return this.db.sqlite.transaction(() => {
      const now = Date.now();
      const claimed = this.db.sqlite.prepare(`
        UPDATE tenant_invites SET used_at = ?
        WHERE code_hash = ? AND used_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
      `).run(now, codeHash, now);
      if (claimed.changes === 0) throw invalidInvite();
      if (this.find(username)) throw new RegistrationError('USERNAME_TAKEN', 'Username is already taken');
      this.db.sqlite.prepare(`
        INSERT INTO tenant_accounts (id, username, password_salt, password_hash, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(id, username, salt, hash, now);
      input.provision(id);
      return { id, username };
    }).immediate();
  }

  async authenticate(username: string, password: string): Promise<Account | null> {
    const row = this.db.sqlite.prepare(`
      SELECT id, username, password_salt, password_hash FROM tenant_accounts WHERE username = ?
    `).get(username.toLowerCase()) as
      | (Account & { password_salt: string | null; password_hash: string | null })
      | undefined;
    const candidate = await deriveKey(password, row?.password_salt ?? '0'.repeat(32));
    const actual = Buffer.from(row?.password_hash ?? '0'.repeat(128), 'hex');
    if (!timingSafeEqual(candidate, actual) || !row?.password_hash) return null;
    return { id: row.id, username: row.username };
  }
}
