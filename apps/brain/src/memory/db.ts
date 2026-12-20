import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DEFAULT_SCHEDULED_TASK_TARGET } from '@my-agent/shared';
import type {
  ApprovalCategory,
  ApprovalDto,
  ApprovalExecutionDto,
  ApprovalStatus,
  Attachment,
  LlmProtocol,
  LlmRole,
  LlmRoleRouteDto,
  MessageDto,
  MessageRole,
  MessageSource,
  OpsAuditLogDto,
  PetDraftReviewDto,
  PetDraftReviewStatus,
  PetSnippetDto,
  RiskLevel,
  ScheduledTaskDto,
  ScheduledTaskLastStatus,
  ScheduledTaskPersona,
  ScheduledTaskSchedule,
  ScheduledTaskTrigger,
  SessionDto,
  SessionKind,
  SocialPlatform,
  SocialPostDto,
  SocialPostStatus,
  SocialPostType,
  TaskDto,
  TaskMode,
  TaskStatus,
  UploadDto,
  UploadKind,
  UploadPurpose,
  VisionMode,
} from '@my-agent/shared';
import { makeId, nowMs } from '../utils/id.js';
import { redactOpsAuditText } from './audit-redact.js';

export interface LlmProviderRow {
  id: string;
  protocol: LlmProtocol;
  base_url: string | null;
  env_key_name: string;
  updated_at: number;
}

export type AuthMethod = 'master_token' | 'passkey' | 'password';

interface AuthSessionMetadata {
  id: string;
  label: string;
  auth_method: AuthMethod;
  created_at: number;
  last_used_at: number;
  expires_at: number;
}

const AUTH_SESSION_COLUMNS = `
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  label        TEXT NOT NULL,
  device_fingerprint TEXT,
  auth_method  TEXT NOT NULL CHECK (auth_method IN ('master_token', 'passkey', 'password')),
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
`;

export interface TaskRecord extends TaskDto {
  checkpoint_json: string | null;
}

export interface FtsSearchHit {
  message_id: string;
  session_id: string;
  session_title: string;
  session_kind: SessionKind;
  role: MessageRole;
  snippet: string;
  created_at: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('main', 'subagent', 'pet', 'heartbeat')),
  title       TEXT NOT NULL,
  summary     TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content      TEXT NOT NULL,
  tool_calls   TEXT,
  attachments  TEXT,
  source       TEXT,
  is_compacted INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_session_time ON messages(session_id, created_at);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  message_id UNINDEXED,
  session_id UNINDEXED,
  content,
  tokenize = 'unicode61'
);

CREATE TABLE IF NOT EXISTS tasks (
  id               TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  parent_task_id   TEXT,
  mode             TEXT NOT NULL CHECK (mode IN ('ops', 'assistant', 'pet_social', 'dream')),
  goal             TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (
    status IN ('PENDING', 'RUNNING', 'WAITING_APPROVAL', 'WAITING_CONTINUE', 'COMPLETED', 'FAILED', 'ABORTED')
  ),
  step_count       INTEGER NOT NULL DEFAULT 0,
  max_steps        INTEGER NOT NULL DEFAULT 15,
  last_error_sig   TEXT,
  same_error_count INTEGER NOT NULL DEFAULT 0,
  checkpoint_json  TEXT,
  result_summary   TEXT,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  duration_ms       INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, updated_at);

CREATE TABLE IF NOT EXISTS approvals (
  id              TEXT PRIMARY KEY,
  task_id         TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  category        TEXT NOT NULL CHECK (category IN ('ops_shell', 'social_promo', 'social_reply', 'other')),
  risk_level      TEXT NOT NULL CHECK (risk_level IN ('L2', 'L3')),
  title           TEXT NOT NULL,
  summary         TEXT,
  suggestion      TEXT,
  payload_json    TEXT NOT NULL,
  params_sha256   TEXT,
  status          TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXPIRED')),
  decision_note   TEXT,
  created_at      INTEGER NOT NULL,
  decided_at      INTEGER
);

CREATE INDEX IF NOT EXISTS idx_approvals_pending ON approvals(status, created_at);

CREATE TABLE IF NOT EXISTS pet_snippets (
  id          TEXT PRIMARY KEY,
  source_ref  TEXT,
  content     TEXT NOT NULL,
  is_used     INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS social_posts (
  id           TEXT PRIMARY KEY,
  platform     TEXT NOT NULL CHECK (platform IN ('x', 'douyin')),
  post_type    TEXT NOT NULL CHECK (post_type IN ('daily', 'promo', 'reply')),
  external_id  TEXT,
  content      TEXT NOT NULL,
  media_paths  TEXT,
  status       TEXT NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED', 'FAILED')),
  published_at INTEGER,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS pet_draft_reviews (
  id              TEXT PRIMARY KEY,
  post_id         TEXT NOT NULL UNIQUE REFERENCES social_posts(id) ON DELETE CASCADE,
  approval_id     TEXT REFERENCES approvals(id) ON DELETE SET NULL,
  snippet_id      TEXT REFERENCES pet_snippets(id) ON DELETE SET NULL,
  review_status   TEXT NOT NULL CHECK (
    review_status IN ('PENDING_OPS_REVIEW', 'OPS_APPROVED', 'OPS_NEEDS_REVISION', 'OPS_REJECTED')
  ),
  reviewer        TEXT NOT NULL DEFAULT 'ops',
  ops_comment     TEXT,
  boundary_flags  TEXT NOT NULL DEFAULT '[]',
  reviewed_at     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pet_draft_reviews_status ON pet_draft_reviews(review_status, created_at);

CREATE TABLE IF NOT EXISTS ops_audit_logs (
  id           TEXT PRIMARY KEY,
  task_id      TEXT,
  approval_id  TEXT,
  command      TEXT NOT NULL,
  exit_code    INTEGER,
  output_tail  TEXT,
  duration_ms  INTEGER,
  created_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_providers (
  id           TEXT PRIMARY KEY,
  protocol     TEXT NOT NULL CHECK (protocol IN ('anthropic', 'google', 'openai', 'openai-compatible')),
  base_url     TEXT,
  env_key_name TEXT NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS llm_role_routes (
  role             TEXT PRIMARY KEY CHECK (role IN ('main_ops', 'fast_worker', 'memory_dream', 'pet_social')),
  provider_id      TEXT NOT NULL REFERENCES llm_providers(id),
  model_id         TEXT NOT NULL,
  fallback_prov_id TEXT REFERENCES llm_providers(id),
  fallback_model   TEXT,
  temperature      REAL,
  max_tokens       INTEGER,
  provider_opts    TEXT,
  vision_mode      TEXT NOT NULL DEFAULT 'auto',
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS uploads (
  id          TEXT PRIMARY KEY,
  purpose     TEXT NOT NULL CHECK (purpose IN ('chat', 'pet_background')),
  kind        TEXT NOT NULL CHECK (kind IN ('image', 'video', 'file')),
  session_id  TEXT,
  name        TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  rel_path    TEXT NOT NULL,
  sha256      TEXT,
  is_animated INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_uploads_purpose_time ON uploads(purpose, created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  credential_id       TEXT PRIMARY KEY,
  label               TEXT NOT NULL,
  public_key_spki_b64 TEXT NOT NULL,
  sign_count          INTEGER NOT NULL DEFAULT 0,
  transports          TEXT,
  created_at          INTEGER NOT NULL,
  last_used_at        INTEGER
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  ${AUTH_SESSION_COLUMNS}
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  prompt            TEXT NOT NULL,
  trigger           TEXT NOT NULL DEFAULT 'time' CHECK (trigger IN ('time', 'event')),
  schedule_json     TEXT NOT NULL,
  persona           TEXT NOT NULL CHECK (persona IN ('ops', 'pet')),
  target_session_id TEXT,
  enabled           INTEGER NOT NULL DEFAULT 1,
  next_run_at       INTEGER,
  last_run_at       INTEGER,
  last_status       TEXT NOT NULL DEFAULT 'never',
  last_result_ref   TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_due
  ON scheduled_tasks(enabled, trigger, next_run_at);
`;

export class AgentDatabase {
  public readonly sqlite: Database.Database;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.sqlite = new Database(dbPath);
    this.sqlite.pragma('journal_mode = WAL');
    this.sqlite.pragma('synchronous = NORMAL');
    this.sqlite.pragma('busy_timeout = 5000');
    this.sqlite.pragma('foreign_keys = ON');
    this.sqlite.exec(SCHEMA_SQL);
    this.migrateTasksStatusConstraint();
    this.migrateTasksUsageColumns();
    this.migrateScheduledTasksTargetSessionColumn();
    this.migrateMessagesAttachmentsColumn();
    this.migrateMessagesSourceColumn();
    this.migrateRoleRoutesVisionColumn();
    this.migrateApprovalsSuggestionColumns();
    this.migrateAuthSessionsUserBinding();
    const authColumns = this.sqlite.pragma('table_info(auth_sessions)') as Array<{ name: string }>;
    if (!authColumns.some(({ name }) => name === 'device_fingerprint')) {
      this.sqlite.exec('ALTER TABLE auth_sessions ADD COLUMN device_fingerprint TEXT');
    }
    this.deleteExpiredAuthSessions();
  }

  private migrateAuthSessionsUserBinding(): void {
    const columns = this.sqlite.pragma('table_info(auth_sessions)') as Array<{ name: string }>;
    if (columns.some(({ name }) => name === 'user_id')) return;
    this.sqlite.transaction(() => {
      this.sqlite.exec(`
        CREATE TABLE auth_sessions_new (${AUTH_SESSION_COLUMNS});
        INSERT INTO auth_sessions_new (id, user_id, token_hash, label, auth_method, created_at, last_used_at, expires_at)
        SELECT id, 'owner', token_hash, label, auth_method, created_at, last_used_at, expires_at
        FROM auth_sessions;
        DROP TABLE auth_sessions;
        ALTER TABLE auth_sessions_new RENAME TO auth_sessions;
        CREATE INDEX idx_auth_sessions_expires ON auth_sessions(expires_at);
      `);
    })();
  }

  private migrateTasksUsageColumns(): void {
    const cols = this.sqlite.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'prompt_tokens')) {
      this.sqlite.exec('ALTER TABLE tasks ADD COLUMN prompt_tokens INTEGER;');
    }
    if (!cols.some((c) => c.name === 'completion_tokens')) {
      this.sqlite.exec('ALTER TABLE tasks ADD COLUMN completion_tokens INTEGER;');
    }
    if (!cols.some((c) => c.name === 'cache_read_tokens')) {
      this.sqlite.exec('ALTER TABLE tasks ADD COLUMN cache_read_tokens INTEGER;');
    }
    if (!cols.some((c) => c.name === 'cache_write_tokens')) {
      this.sqlite.exec('ALTER TABLE tasks ADD COLUMN cache_write_tokens INTEGER;');
    }
    if (!cols.some((c) => c.name === 'duration_ms')) {
      this.sqlite.exec('ALTER TABLE tasks ADD COLUMN duration_ms INTEGER;');
    }
  }

  private migrateScheduledTasksTargetSessionColumn(): void {
    const cols = this.sqlite
      .prepare('PRAGMA table_info(scheduled_tasks)')
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'target_session_id')) {
      this.sqlite.exec('ALTER TABLE scheduled_tasks ADD COLUMN target_session_id TEXT;');
    }
  }

  private migrateApprovalsSuggestionColumns(): void {
    const cols = this.sqlite.prepare('PRAGMA table_info(approvals)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'summary')) {
      this.sqlite.exec('ALTER TABLE approvals ADD COLUMN summary TEXT;');
    }
    if (!cols.some((c) => c.name === 'suggestion')) {
      this.sqlite.exec('ALTER TABLE approvals ADD COLUMN suggestion TEXT;');
    }
  }

  private migrateMessagesAttachmentsColumn(): void {
    const cols = this.sqlite.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'attachments')) {
      this.sqlite.exec('ALTER TABLE messages ADD COLUMN attachments TEXT;');
    }
  }

  private migrateMessagesSourceColumn(): void {
    const cols = this.sqlite.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'source')) {
      this.sqlite.exec('ALTER TABLE messages ADD COLUMN source TEXT;');
    }
    this.backfillLegacyWakeupMessageSources();
  }

  /**
   * Idempotently tags pre-existing system-injected wake-up messages (`source IS NULL`)
   * without deleting rows or mutating `content`, so legacy scheduled/heartbeat wake-ups
   * stay intact in LLM context while the UI can filter them out cleanly.
   */
  private backfillLegacyWakeupMessageSources(): void {
    const tx = this.sqlite.transaction(() => {
      // 1. Exact task-linked scheduled task runs (`last_result_ref = session:<sid>:task:<tid>`)
      const linkedRefs = this.sqlite
        .prepare(
          "SELECT last_result_ref FROM scheduled_tasks WHERE last_result_ref LIKE 'session:%:task:%'"
        )
        .all() as Array<{ last_result_ref: string }>;
      const findTaskStmt = this.sqlite.prepare(
        'SELECT session_id, goal, created_at FROM tasks WHERE id = ?'
      );
      const findLinkedMsgStmt = this.sqlite.prepare(
        `SELECT id FROM messages
         WHERE session_id = ?
           AND role = 'user'
           AND source IS NULL
           AND attachments IS NULL
           AND substr(content, 1, 500) = ?
           AND created_at <= ?
           AND created_at >= ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`
      );
      const markSourceStmt = this.sqlite.prepare(
        'UPDATE messages SET source = ? WHERE id = ? AND source IS NULL'
      );

      for (const row of linkedRefs) {
        const match = row.last_result_ref.match(/^session:([^:]+):task:([^:]+)$/);
        if (!match) continue;
        const [, sessionId, taskId] = match;
        const task = findTaskStmt.get(taskId) as
          | { session_id: string; goal: string; created_at: number }
          | undefined;
        if (!task || task.session_id !== sessionId) continue;
        const msg = findLinkedMsgStmt.get(
          sessionId,
          task.goal,
          task.created_at,
          task.created_at - 5000
        ) as { id: string } | undefined;
        if (msg) {
          markSourceStmt.run('scheduled_task', msg.id);
        }
      }

      // 2. Repeated historical runs of scheduled_tasks in their target or dedicated sessions
      this.sqlite.exec(`
        UPDATE messages
        SET source = 'scheduled_task'
        WHERE role = 'user'
          AND source IS NULL
          AND attachments IS NULL
          AND EXISTS (
            SELECT 1 FROM scheduled_tasks st
            JOIN sessions s ON s.id = messages.session_id
            WHERE messages.content = st.prompt
              AND messages.created_at >= st.created_at
              AND (
                st.target_session_id = messages.session_id
                OR s.kind = 'heartbeat'
                OR s.title LIKE '[定时任务] %'
              )
          );
      `);

      // 3. Initial wake-up message created synchronously with dedicated heartbeat / [定时任务] sessions
      this.sqlite.exec(`
        UPDATE messages
        SET source = CASE
          WHEN EXISTS (
            SELECT 1 FROM sessions s
            WHERE s.id = messages.session_id AND s.title LIKE '[定时任务] %'
          )
          THEN 'scheduled_task'
          ELSE 'heartbeat'
        END
        WHERE role = 'user'
          AND source IS NULL
          AND attachments IS NULL
          AND id IN (
            SELECT m.id
            FROM messages m
            JOIN sessions s ON s.id = m.session_id
            WHERE (s.kind = 'heartbeat' OR s.title LIKE '[定时任务] %')
              AND m.role = 'user'
              AND m.attachments IS NULL
              AND m.created_at >= s.created_at
              AND m.created_at <= s.created_at + 5000
              AND NOT EXISTS (
                SELECT 1 FROM messages prev
                WHERE prev.session_id = m.session_id
                  AND prev.role = 'user'
                  AND (
                    prev.created_at < m.created_at
                    OR (prev.created_at = m.created_at AND prev.rowid < m.rowid)
                  )
              )
          );
      `);

      // 4. Built-in heartbeat checklist / host health-check wake-up prompts
      this.sqlite.exec(`
        UPDATE messages
        SET source = 'heartbeat'
        WHERE role IN ('user', 'system')
          AND source IS NULL
          AND (
            content LIKE '请按 HEARTBEAT.md 推进以下未完成的跨天事项并汇报进展：%'
            OR content LIKE '2C4G 宿主机指标越界：%请只读排查当前高占用进程并给出处置建议%'
          );
      `);
    });
    tx();
  }

  private migrateRoleRoutesVisionColumn(): void {
    const cols = this.sqlite
      .prepare('PRAGMA table_info(llm_role_routes)')
      .all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'vision_mode')) {
      this.sqlite.exec(
        "ALTER TABLE llm_role_routes ADD COLUMN vision_mode TEXT NOT NULL DEFAULT 'auto';"
      );
    }
  }

  /**
   * Smoothly migrates pre-existing SQLite databases whose `tasks.status` CHECK
   * constraint predates `WAITING_CONTINUE`, preserving all rows and foreign-key links.
   */
  private migrateTasksStatusConstraint(): void {
    const row = this.sqlite
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'")
      .get() as { sql?: string } | undefined;
    if (!row?.sql || row.sql.includes('WAITING_CONTINUE')) {
      return;
    }

    this.sqlite.pragma('foreign_keys = OFF');
    try {
      const migrateTx = this.sqlite.transaction(() => {
        this.sqlite.exec(`
          CREATE TABLE tasks_new (
            id               TEXT PRIMARY KEY,
            session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            parent_task_id   TEXT,
            mode             TEXT NOT NULL CHECK (mode IN ('ops', 'assistant', 'pet_social', 'dream')),
            goal             TEXT NOT NULL,
            status           TEXT NOT NULL CHECK (
              status IN ('PENDING', 'RUNNING', 'WAITING_APPROVAL', 'WAITING_CONTINUE', 'COMPLETED', 'FAILED', 'ABORTED')
            ),
            step_count       INTEGER NOT NULL DEFAULT 0,
            max_steps        INTEGER NOT NULL DEFAULT 30,
            last_error_sig   TEXT,
            same_error_count INTEGER NOT NULL DEFAULT 0,
            checkpoint_json  TEXT,
            result_summary   TEXT,
            created_at       INTEGER NOT NULL,
            updated_at       INTEGER NOT NULL
          );
          INSERT INTO tasks_new (
            id, session_id, parent_task_id, mode, goal, status,
            step_count, max_steps, last_error_sig, same_error_count,
            checkpoint_json, result_summary, created_at, updated_at
          )
          SELECT
            id, session_id, parent_task_id, mode, goal, status,
            step_count, max_steps, last_error_sig, same_error_count,
            checkpoint_json, result_summary, created_at, updated_at
          FROM tasks;
          DROP TABLE tasks;
          ALTER TABLE tasks_new RENAME TO tasks;
          CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, updated_at);
        `);
      });
      migrateTx();
    } finally {
      this.sqlite.pragma('foreign_keys = ON');
    }
  }

  close(): void {
    this.sqlite.close();
  }

  healthCheck(): boolean {
    const row = this.sqlite.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    return row?.ok === 1;
  }

  // --- Sessions ---

  ensureDefaultSessions(): { main: SessionDto; pet: SessionDto } {
    const main = this.getDefaultSession('main')
      ?? this.createSession({ id: 'sess_main', kind: 'main', title: '抠抠 · 主对话' });
    const pet = this.getDefaultSession('pet')
      ?? this.createSession({ id: 'sess_pet', kind: 'pet', title: '抠抠 · 营业台' });
    return { main, pet };
  }

  getDefaultSession(kind: 'main' | 'pet'): SessionDto | null {
    const canonical = this.getSession(kind === 'main' ? 'sess_main' : 'sess_pet');
    if (canonical?.kind === kind) return canonical;
    // Older databases may have a default thread with a generated ID.
    const first = this.sqlite
      .prepare('SELECT * FROM sessions WHERE kind = ? ORDER BY created_at, rowid LIMIT 1')
      .get(kind) as SessionDto | undefined;
    return first ?? null;
  }

  listSessions(): SessionDto[] {
    return this.sqlite
      .prepare('SELECT * FROM sessions ORDER BY updated_at DESC')
      .all() as SessionDto[];
  }

  getSession(id: string): SessionDto | null {
    const row = this.sqlite
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(id) as SessionDto | undefined;
    return row ?? null;
  }

  createSession(input: { id?: string; kind: SessionKind; title: string }): SessionDto {
    const now = nowMs();
    const id = input.id ?? makeId('sess');
    this.sqlite
      .prepare(
        'INSERT INTO sessions (id, kind, title, summary, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)'
      )
      .run(id, input.kind, input.title, now, now);
    return this.getSession(id)!;
  }

  getSessionDeletionBlock(id: string): 'not_found' | 'protected' | 'busy' | null {
    const session = this.getSession(id);
    if (!session) return 'not_found';
    if ((session.kind === 'main' || session.kind === 'pet') &&
        id === this.getDefaultSession(session.kind)?.id) return 'protected';

    const active = this.sqlite.prepare(`
      SELECT 1 FROM tasks
      WHERE status IN ('PENDING', 'RUNNING', 'WAITING_APPROVAL', 'WAITING_CONTINUE')
        AND (session_id = @id OR parent_task_id IN (SELECT id FROM tasks WHERE session_id = @id))
      LIMIT 1
    `).get({ id });
    return active ? 'busy' : null;
  }

  listChildTaskSessionIds(id: string): string[] {
    return this.sqlite.prepare(`
      SELECT DISTINCT child.session_id FROM tasks child
      JOIN tasks parent ON parent.id = child.parent_task_id
      WHERE parent.session_id = ? AND child.session_id <> parent.session_id
    `).pluck().all(id) as string[];
  }

  deleteSession(id: string): 'deleted' | 'not_found' | 'protected' | 'busy' {
    return this.sqlite.transaction(() => {
      const blocked = this.getSessionDeletionBlock(id);
      if (blocked) return blocked;

      const now = nowMs();
      this.sqlite.prepare(`
        UPDATE approvals SET status = 'EXPIRED', decided_at = ?, decision_note = '会话已删除'
        WHERE status = 'PENDING' AND task_id IN (SELECT id FROM tasks WHERE session_id = ?)
      `).run(now, id);
      this.sqlite.prepare(`
        UPDATE scheduled_tasks SET target_session_id = ?, updated_at = ? WHERE target_session_id = ?
      `).run(DEFAULT_SCHEDULED_TASK_TARGET, now, id);
      const resultPrefix = `session:${id}:task:`;
      this.sqlite.prepare(`
        UPDATE scheduled_tasks SET last_result_ref = NULL WHERE instr(last_result_ref, ?) = 1
      `).run(resultPrefix);

      this.sqlite.prepare('DELETE FROM messages_fts WHERE session_id = ?').run(id);
      // The foreign keys cascade this deletion to messages and tasks.
      this.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(id);
      return 'deleted' as const;
    }).immediate();
  }

  updateSessionSummary(id: string, summary: string): void {
    this.sqlite
      .prepare('UPDATE sessions SET summary = ?, updated_at = ? WHERE id = ?')
      .run(summary, nowMs(), id);
  }

  touchSession(id: string): void {
    this.sqlite
      .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
      .run(nowMs(), id);
  }

  // --- Messages & FTS5 ---

  addMessage(input: {
    id?: string;
    sessionId: string;
    role: MessageRole;
    content: string;
    toolCalls?: unknown;
    attachments?: Attachment[];
    source?: MessageSource;
  }): MessageDto {
    const id = input.id ?? makeId('msg');
    const now = nowMs();
    const toolCallsJson =
      input.toolCalls !== undefined && input.toolCalls !== null
        ? JSON.stringify(input.toolCalls)
        : null;
    const attachments = input.attachments ?? [];
    const attachmentsJson = attachments.length > 0 ? JSON.stringify(attachments) : null;
    const sourceValue = input.source ?? null;
    const ftsText =
      input.content.trim().length > 0
        ? input.content
        : attachments.map((a) => a.name).join(' ');

    const tx = this.sqlite.transaction(() => {
      this.sqlite
        .prepare(
          'INSERT INTO messages (id, session_id, role, content, tool_calls, attachments, source, is_compacted, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)'
        )
        .run(
          id,
          input.sessionId,
          input.role,
          input.content,
          toolCallsJson,
          attachmentsJson,
          sourceValue,
          now
        );
      this.sqlite
        .prepare('INSERT INTO messages_fts (message_id, session_id, content) VALUES (?, ?, ?)')
        .run(id, input.sessionId, ftsText);
      this.sqlite
        .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
        .run(now, input.sessionId);
    });
    tx();

    return {
      id,
      session_id: input.sessionId,
      role: input.role,
      content: input.content,
      tool_calls: input.toolCalls ?? null,
      attachments,
      ...(input.source ? { source: input.source } : {}),
      is_compacted: false,
      created_at: now,
    };
  }

  listMessages(sessionId: string, limit = 30, beforeId?: string): MessageDto[] {
    let rows: Array<Record<string, unknown>>;
    if (beforeId) {
      const anchor = this.sqlite
        .prepare('SELECT created_at FROM messages WHERE id = ?')
        .get(beforeId) as { created_at: number } | undefined;
      if (anchor) {
        rows = this.sqlite
          .prepare(
            'SELECT * FROM messages WHERE session_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?'
          )
          .all(sessionId, anchor.created_at, limit) as Array<Record<string, unknown>>;
      } else {
        rows = [];
      }
    } else {
      rows = this.sqlite
        .prepare(
          'SELECT * FROM messages WHERE session_id = ? ORDER BY created_at DESC LIMIT ?'
        )
        .all(sessionId, limit) as Array<Record<string, unknown>>;
    }
    return rows.reverse().map(this.mapMessageRow);
  }

  getUncompactedMessages(sessionId: string): MessageDto[] {
    const rows = this.sqlite
      .prepare(
        'SELECT * FROM messages WHERE session_id = ? AND is_compacted = 0 ORDER BY created_at ASC'
      )
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map(this.mapMessageRow);
  }

  markMessagesCompacted(messageIds: string[]): void {
    if (messageIds.length === 0) return;
    const placeholders = messageIds.map(() => '?').join(',');
    this.sqlite
      .prepare(`UPDATE messages SET is_compacted = 1 WHERE id IN (${placeholders})`)
      .run(...messageIds);
  }

  getMessage(id: string): MessageDto | null {
    const row = this.sqlite
      .prepare('SELECT * FROM messages WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapMessageRow(row) : null;
  }

  getLatestAssistantMessage(sessionId: string): MessageDto | null {
    const row = this.sqlite
      .prepare(
        "SELECT * FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 1"
      )
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? this.mapMessageRow(row) : null;
  }

  appendMessageAttachments(messageId: string, additions: Attachment[]): MessageDto | null {
    const existing = this.getMessage(messageId);
    if (!existing) return null;
    const merged: Attachment[] = [...existing.attachments];
    const seen = new Set(merged.map((a) => a.id));
    for (const att of additions) {
      if (!seen.has(att.id)) {
        seen.add(att.id);
        merged.push(att);
      }
    }
    const now = nowMs();
    const tx = this.sqlite.transaction(() => {
      this.sqlite
        .prepare('UPDATE messages SET attachments = ? WHERE id = ?')
        .run(merged.length > 0 ? JSON.stringify(merged) : null, messageId);
      this.sqlite
        .prepare('UPDATE sessions SET updated_at = ? WHERE id = ?')
        .run(now, existing.session_id);
    });
    tx();
    return this.getMessage(messageId);
  }

  searchSessionsFts(query: string, limit = 10): FtsSearchHit[] {
    const sanitized = query
      .replace(/["'*^():-]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => `"${term}"`)
      .join(' OR ');

    if (!sanitized) return [];

    try {
      const rows = this.sqlite
        .prepare(
          `SELECT
             f.message_id,
             f.session_id,
             s.title AS session_title,
             s.kind AS session_kind,
             m.role,
             snippet(messages_fts, 2, '[', ']', '...', 18) AS snippet,
             m.created_at
           FROM messages_fts f
           JOIN messages m ON m.id = f.message_id
           JOIN sessions s ON s.id = f.session_id
           WHERE messages_fts MATCH ?
           ORDER BY bm25(messages_fts)
           LIMIT ?`
        )
        .all(sanitized, limit) as FtsSearchHit[];
      return rows;
    } catch {
      // Fallback LIKE search if FTS syntax cannot parse unusual Unicode punctuation
      const like = `%${query.trim()}%`;
      const rows = this.sqlite
        .prepare(
          `SELECT
             m.id AS message_id,
             m.session_id,
             s.title AS session_title,
             s.kind AS session_kind,
             m.role,
             substr(m.content, 1, 200) AS snippet,
             m.created_at
           FROM messages m
           JOIN sessions s ON s.id = m.session_id
           WHERE m.content LIKE ?
           ORDER BY m.created_at DESC
           LIMIT ?`
        )
        .all(like, limit) as FtsSearchHit[];
      return rows;
    }
  }

  private mapMessageRow(row: Record<string, unknown>): MessageDto {
    let toolCalls: unknown = null;
    if (typeof row.tool_calls === 'string' && row.tool_calls.length > 0) {
      try {
        toolCalls = JSON.parse(row.tool_calls);
      } catch {
        toolCalls = null;
      }
    }
    let attachments: Attachment[] = [];
    if (typeof row.attachments === 'string' && row.attachments.length > 0) {
      try {
        const parsed = JSON.parse(row.attachments);
        if (Array.isArray(parsed)) attachments = parsed as Attachment[];
      } catch {
        attachments = [];
      }
    }
    const rawSource = row.source;
    const source: MessageSource | undefined =
      rawSource === 'user' || rawSource === 'scheduled_task' || rawSource === 'heartbeat'
        ? rawSource
        : undefined;
    return {
      id: String(row.id),
      session_id: String(row.session_id),
      role: row.role as MessageRole,
      content: String(row.content),
      tool_calls: toolCalls,
      attachments,
      ...(source ? { source } : {}),
      is_compacted: Number(row.is_compacted) === 1,
      created_at: Number(row.created_at),
    };
  }

  // --- Tasks ---

  createTask(input: {
    id?: string;
    sessionId: string;
    parentTaskId?: string | null;
    mode: TaskMode;
    goal: string;
    maxSteps: number;
    status?: TaskStatus;
  }): TaskRecord {
    const id = input.id ?? makeId('tsk');
    const now = nowMs();
    this.sqlite
      .prepare(
        `INSERT INTO tasks (
          id, session_id, parent_task_id, mode, goal, status,
          step_count, max_steps, last_error_sig, same_error_count,
          checkpoint_json, result_summary, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, 0, NULL, NULL, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.parentTaskId ?? null,
        input.mode,
        input.goal,
        input.status ?? 'PENDING',
        input.maxSteps,
        now,
        now
      );
    return this.getTask(id)!;
  }

  getTask(id: string): TaskRecord | null {
    const row = this.sqlite
      .prepare('SELECT * FROM tasks WHERE id = ?')
      .get(id) as TaskRecord | undefined;
    return row ?? null;
  }

  updateTask(
    id: string,
    patch: Partial<{
      status: TaskStatus;
      step_count: number;
      max_steps: number;
      last_error_sig: string | null;
      same_error_count: number;
      checkpoint_json: string | null;
      result_summary: string | null;
      prompt_tokens: number | null;
      completion_tokens: number | null;
      cache_read_tokens: number | null;
      cache_write_tokens: number | null;
      duration_ms: number | null;
    }>
  ): TaskRecord | null {
    const current = this.getTask(id);
    if (!current) return null;
    const now = nowMs();
    this.sqlite
      .prepare(
        `UPDATE tasks SET
          status = ?,
          step_count = ?,
          max_steps = ?,
          last_error_sig = ?,
          same_error_count = ?,
          checkpoint_json = ?,
          result_summary = ?,
          prompt_tokens = ?,
          completion_tokens = ?,
          cache_read_tokens = ?,
          cache_write_tokens = ?,
          duration_ms = ?,
          updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.status ?? current.status,
        patch.step_count ?? current.step_count,
        patch.max_steps ?? current.max_steps,
        patch.last_error_sig !== undefined ? patch.last_error_sig : current.last_error_sig,
        patch.same_error_count ?? current.same_error_count,
        patch.checkpoint_json !== undefined ? patch.checkpoint_json : current.checkpoint_json,
        patch.result_summary !== undefined ? patch.result_summary : current.result_summary,
        patch.prompt_tokens !== undefined ? patch.prompt_tokens : (current.prompt_tokens ?? null),
        patch.completion_tokens !== undefined
          ? patch.completion_tokens
          : (current.completion_tokens ?? null),
        patch.cache_read_tokens !== undefined
          ? patch.cache_read_tokens
          : (current.cache_read_tokens ?? null),
        patch.cache_write_tokens !== undefined
          ? patch.cache_write_tokens
          : (current.cache_write_tokens ?? null),
        patch.duration_ms !== undefined ? patch.duration_ms : (current.duration_ms ?? null),
        now,
        id
      );
    return this.getTask(id);
  }

  getLatestTaskRecord(sessionId: string): TaskRecord | null {
    const row = this.sqlite
      .prepare('SELECT * FROM tasks WHERE session_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(sessionId) as TaskRecord | undefined;
    return row ?? null;
  }

  listTasksBySession(sessionId: string, limit = 20): TaskDto[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM tasks WHERE session_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(sessionId, limit) as TaskRecord[];
    return rows.map(({ checkpoint_json: _cp, ...dto }) => dto);
  }

  listRecentTasks(limit = 30): TaskDto[] {
    const clamped = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.trunc(limit))) : 30;
    const rows = this.sqlite
      .prepare('SELECT * FROM tasks ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(clamped) as TaskRecord[];
    return rows.map(({ checkpoint_json: _cp, ...dto }) => dto);
  }

  runInTransaction<T>(fn: () => T): T {
    const tx = this.sqlite.transaction(fn);
    return tx();
  }

  // --- Approvals ---

  createApproval(input: {
    id?: string;
    taskId?: string | null;
    category: ApprovalCategory;
    riskLevel: RiskLevel;
    title: string;
    summary?: string | null;
    suggestion?: string | null;
    payload: Record<string, unknown>;
    paramsSha256?: string | null;
  }): ApprovalDto {
    const id = input.id ?? makeId('apr');
    const now = nowMs();
    this.sqlite
      .prepare(
        `INSERT INTO approvals (
          id, task_id, category, risk_level, title, summary, suggestion, payload_json,
          params_sha256, status, decision_note, created_at, decided_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL, ?, NULL)`
      )
      .run(
        id,
        input.taskId ?? null,
        input.category,
        input.riskLevel,
        input.title,
        input.summary ?? null,
        input.suggestion ?? null,
        JSON.stringify(input.payload),
        input.paramsSha256 ?? null,
        now
      );
    return this.getApproval(id)!;
  }

  getApproval(id: string): ApprovalDto | null {
    const row = this.sqlite
      .prepare('SELECT * FROM approvals WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapApprovalRow(row) : null;
  }

  listApprovals(status?: ApprovalStatus, limit = 50): ApprovalDto[] {
    const rows =
      status === 'PENDING'
        ? (this.sqlite
            .prepare(
              `SELECT * FROM approvals
               WHERE status = ?
               ORDER BY CASE risk_level WHEN 'L3' THEN 0 ELSE 1 END ASC, created_at ASC
               LIMIT ?`
            )
            .all(status, limit) as Array<Record<string, unknown>>)
        : status
          ? (this.sqlite
              .prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?')
              .all(status, limit) as Array<Record<string, unknown>>)
          : (this.sqlite
              .prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?')
              .all(limit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapApprovalRow(r));
  }

  listApprovalsBySession(sessionId: string, limit = 20): ApprovalDto[] {
    const rows = this.sqlite
      .prepare(
        `SELECT a.* FROM approvals a
         JOIN tasks t ON t.id = a.task_id
         WHERE t.session_id = ?
         ORDER BY a.created_at DESC
         LIMIT ?`
      )
      .all(sessionId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapApprovalRow(r));
  }

  findPendingApprovalByPostId(postId: string): ApprovalDto | null {
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM approvals
         WHERE status = 'PENDING'
           AND category IN ('social_reply', 'social_promo', 'other')
         ORDER BY created_at DESC`
      )
      .all() as Array<Record<string, unknown>>;
    for (const row of rows) {
      const approval = this.mapApprovalRow(row);
      if (approval.payload.post_id === postId) {
        return approval;
      }
    }
    return null;
  }

  updateApprovalDecision(input: {
    id: string;
    status: ApprovalStatus;
    payload?: Record<string, unknown>;
    paramsSha256?: string | null;
    decisionNote?: string | null;
  }): ApprovalDto | null {
    const existing = this.getApproval(input.id);
    if (!existing) return null;
    const now = nowMs();
    this.sqlite
      .prepare(
        `UPDATE approvals
         SET status = ?, payload_json = ?, params_sha256 = ?, decision_note = ?, decided_at = ?
         WHERE id = ?`
      )
      .run(
        input.status,
        JSON.stringify(input.payload ?? existing.payload),
        input.paramsSha256 !== undefined ? input.paramsSha256 : existing.params_sha256,
        input.decisionNote ?? existing.decision_note,
        now,
        input.id
      );
    return this.getApproval(input.id);
  }

  private mapApprovalRow(row: Record<string, unknown>): ApprovalDto {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(String(row.payload_json || '{}')) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return {
      id: String(row.id),
      task_id: row.task_id ? String(row.task_id) : null,
      category: row.category as ApprovalCategory,
      risk_level: row.risk_level as RiskLevel,
      title: String(row.title),
      summary: row.summary ? String(row.summary) : null,
      suggestion: row.suggestion ? String(row.suggestion) : null,
      payload,
      params_sha256: row.params_sha256 ? String(row.params_sha256) : null,
      status: row.status as ApprovalStatus,
      decision_note: row.decision_note ? String(row.decision_note) : null,
      created_at: Number(row.created_at),
      decided_at: row.decided_at !== null && row.decided_at !== undefined ? Number(row.decided_at) : null,
    };
  }

  // --- Pet Snippets & Social Posts ---

  addPetSnippet(input: { sourceRef?: string | null; content: string }): PetSnippetDto {
    const id = makeId('snp');
    const now = nowMs();
    this.sqlite
      .prepare(
        'INSERT INTO pet_snippets (id, source_ref, content, is_used, created_at) VALUES (?, ?, ?, 0, ?)'
      )
      .run(id, input.sourceRef ?? null, input.content, now);
    return {
      id,
      source_ref: input.sourceRef ?? null,
      content: input.content,
      is_used: false,
      created_at: now,
    };
  }

  listPetSnippets(used?: boolean, limit = 50): PetSnippetDto[] {
    const rows =
      used === undefined
        ? (this.sqlite
            .prepare('SELECT * FROM pet_snippets ORDER BY created_at DESC LIMIT ?')
            .all(limit) as Array<Record<string, unknown>>)
        : (this.sqlite
            .prepare(
              'SELECT * FROM pet_snippets WHERE is_used = ? ORDER BY created_at DESC LIMIT ?'
            )
            .all(used ? 1 : 0, limit) as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      id: String(r.id),
      source_ref: r.source_ref ? String(r.source_ref) : null,
      content: String(r.content),
      is_used: Number(r.is_used) === 1,
      created_at: Number(r.created_at),
    }));
  }

  markPetSnippetUsed(id: string): void {
    this.sqlite.prepare('UPDATE pet_snippets SET is_used = 1 WHERE id = ?').run(id);
  }

  createSocialPost(input: {
    platform: SocialPlatform;
    postType: SocialPostType;
    content: string;
    mediaPaths?: string[];
    status?: SocialPostStatus;
    externalId?: string | null;
    publishedAt?: number | null;
  }): SocialPostDto {
    const id = makeId('pst');
    const now = nowMs();
    this.sqlite
      .prepare(
        `INSERT INTO social_posts (
          id, platform, post_type, external_id, content, media_paths, status, published_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.platform,
        input.postType,
        input.externalId ?? null,
        input.content,
        JSON.stringify(input.mediaPaths ?? []),
        input.status ?? 'DRAFT',
        input.publishedAt ?? null,
        now
      );
    return this.getSocialPost(id)!;
  }

  getSocialPost(id: string): SocialPostDto | null {
    const row = this.sqlite
      .prepare('SELECT * FROM social_posts WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapSocialPostRow(row) : null;
  }

  updateSocialPost(
    id: string,
    patch: Partial<{
      content: string;
      status: SocialPostStatus;
      external_id: string | null;
      published_at: number | null;
    }>
  ): SocialPostDto | null {
    const current = this.getSocialPost(id);
    if (!current) return null;
    this.sqlite
      .prepare(
        `UPDATE social_posts SET content = ?, status = ?, external_id = ?, published_at = ? WHERE id = ?`
      )
      .run(
        patch.content ?? current.content,
        patch.status ?? current.status,
        patch.external_id !== undefined ? patch.external_id : current.external_id,
        patch.published_at !== undefined ? patch.published_at : current.published_at,
        id
      );
    return this.getSocialPost(id);
  }

  listSocialPosts(platform?: SocialPlatform, limit = 50): SocialPostDto[] {
    const rows = platform
      ? (this.sqlite
          .prepare('SELECT * FROM social_posts WHERE platform = ? ORDER BY created_at DESC LIMIT ?')
          .all(platform, limit) as Array<Record<string, unknown>>)
      : (this.sqlite
          .prepare('SELECT * FROM social_posts ORDER BY created_at DESC LIMIT ?')
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapSocialPostRow(r));
  }

  listDraftSocialPostsWithoutReview(): SocialPostDto[] {
    const rows = this.sqlite
      .prepare(
        `SELECT p.*
         FROM social_posts p
         LEFT JOIN pet_draft_reviews r ON r.post_id = p.id
         WHERE p.status = 'DRAFT' AND r.id IS NULL
         ORDER BY p.created_at ASC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSocialPostRow(r));
  }

  private mapSocialPostRow(row: Record<string, unknown>): SocialPostDto {
    let mediaPaths: string[] = [];
    try {
      const parsed = JSON.parse(String(row.media_paths || '[]'));
      if (Array.isArray(parsed)) mediaPaths = parsed.map(String);
    } catch {
      mediaPaths = [];
    }
    return {
      id: String(row.id),
      platform: row.platform as SocialPlatform,
      post_type: row.post_type as SocialPostType,
      external_id: row.external_id ? String(row.external_id) : null,
      content: String(row.content),
      media_paths: mediaPaths,
      status: row.status as SocialPostStatus,
      published_at:
        row.published_at !== null && row.published_at !== undefined
          ? Number(row.published_at)
          : null,
      created_at: Number(row.created_at),
    };
  }

  // --- Pet Draft Ops Reviews (Group 4: Pet -> Ops Review Channel) ---

  createPetDraftReview(input: {
    postId: string;
    approvalId?: string | null;
    snippetId?: string | null;
    boundaryFlags?: string[];
  }): PetDraftReviewDto {
    const id = makeId('rev');
    const now = nowMs();
    this.sqlite
      .prepare(
        `INSERT INTO pet_draft_reviews (
          id, post_id, approval_id, snippet_id, review_status, reviewer,
          ops_comment, boundary_flags, reviewed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'PENDING_OPS_REVIEW', 'ops', NULL, ?, NULL, ?, ?)`
      )
      .run(
        id,
        input.postId,
        input.approvalId ?? null,
        input.snippetId ?? null,
        JSON.stringify(input.boundaryFlags ?? []),
        now,
        now
      );
    return this.getPetDraftReviewByPostId(input.postId)!;
  }

  getPetDraftReviewByPostId(postId: string): PetDraftReviewDto | null {
    const row = this.sqlite
      .prepare(
        `SELECT r.*, p.platform, p.post_type, p.status AS post_status, p.content
         FROM pet_draft_reviews r
         JOIN social_posts p ON p.id = r.post_id
         WHERE r.post_id = ?`
      )
      .get(postId) as Record<string, unknown> | undefined;
    return row ? this.mapPetDraftReviewRow(row) : null;
  }

  listPetDraftReviews(status?: PetDraftReviewStatus, limit = 50): PetDraftReviewDto[] {
    return this.getPetDraftReviewPage(status, limit).drafts;
  }

  getPetDraftReviewPage(status?: PetDraftReviewStatus, limit = 50): {
    drafts: PetDraftReviewDto[];
    total: number;
    pending_total: number;
  } {
    const pendingDraft = "r.review_status = 'PENDING_OPS_REVIEW' AND p.status = 'DRAFT'";
    const rows = this.sqlite.prepare(
      `SELECT r.*, p.platform, p.post_type, p.status AS post_status, p.content,
              COUNT(*) OVER () AS total,
              COUNT(CASE WHEN ${pendingDraft} THEN 1 END) OVER () AS pending_total
       FROM pet_draft_reviews r
       JOIN social_posts p ON p.id = r.post_id
       WHERE (@status IS NULL OR r.review_status = @status)
         AND (@status IS NOT 'PENDING_OPS_REVIEW' OR (${pendingDraft}))
       ORDER BY CASE WHEN ${pendingDraft} THEN 0 ELSE 1 END, r.created_at DESC, r.id DESC
       LIMIT @limit`
    ).all({ status: status ?? null, limit }) as Array<Record<string, unknown>>;
    return {
      drafts: rows.map((r) => this.mapPetDraftReviewRow(r)),
      total: Number(rows[0]?.total ?? 0),
      pending_total: Number(rows[0]?.pending_total ?? 0),
    };
  }

  submitPetDraftReview(input: {
    postId: string;
    status: Exclude<PetDraftReviewStatus, 'PENDING_OPS_REVIEW'>;
    comment: string;
    reviewer?: string;
  }): PetDraftReviewDto | null {
    const existing = this.getPetDraftReviewByPostId(input.postId);
    if (!existing) return null;
    const now = nowMs();
    const reviewer = input.reviewer?.trim() || 'ops';
    this.sqlite
      .prepare(
        `UPDATE pet_draft_reviews
         SET review_status = ?, ops_comment = ?, reviewer = ?, reviewed_at = ?, updated_at = ?
         WHERE post_id = ?`
      )
      .run(input.status, input.comment.trim(), reviewer, now, now, input.postId);

    // Annotate linked owner approval payload with Ops review critique (NEVER auto-approves or auto-publishes!)
    if (existing.approval_id) {
      const apr = this.getApproval(existing.approval_id);
      if (apr) {
        const nextPayload = {
          ...apr.payload,
          ops_review: {
            review_id: existing.id,
            status: input.status,
            reviewer,
            comment: input.comment.trim(),
            reviewed_at: now,
          },
        };
        this.sqlite
          .prepare('UPDATE approvals SET payload_json = ? WHERE id = ?')
          .run(JSON.stringify(nextPayload), apr.id);
      }
    }

    return this.getPetDraftReviewByPostId(input.postId);
  }

  private mapPetDraftReviewRow(row: Record<string, unknown>): PetDraftReviewDto {
    let flags: string[] = [];
    try {
      const parsed = JSON.parse(String(row.boundary_flags || '[]'));
      if (Array.isArray(parsed)) flags = parsed.map(String);
    } catch {
      flags = [];
    }
    return {
      id: String(row.id),
      post_id: String(row.post_id),
      approval_id: row.approval_id ? String(row.approval_id) : null,
      snippet_id: row.snippet_id ? String(row.snippet_id) : null,
      platform: row.platform as SocialPlatform,
      post_type: row.post_type as SocialPostType,
      post_status: row.post_status as SocialPostStatus,
      content: String(row.content),
      review_status: row.review_status as PetDraftReviewStatus,
      reviewer: String(row.reviewer || 'ops'),
      ops_comment: row.ops_comment ? String(row.ops_comment) : null,
      boundary_flags: flags,
      reviewed_at:
        row.reviewed_at !== null && row.reviewed_at !== undefined ? Number(row.reviewed_at) : null,
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
    };
  }

  // --- Ops Audit Logs ---

  addAuditLog(input: {
    taskId?: string | null;
    approvalId?: string | null;
    command: string;
    exitCode?: number | null;
    outputTail?: string | null;
    durationMs?: number | null;
  }): OpsAuditLogDto {
    const id = makeId('aud');
    const now = nowMs();
    const safeCommand = redactOpsAuditText(input.command);
    const safeOutputTail = input.outputTail != null ? redactOpsAuditText(input.outputTail) : null;
    this.sqlite
      .prepare(
        `INSERT INTO ops_audit_logs (
          id, task_id, approval_id, command, exit_code, output_tail, duration_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.taskId ?? null,
        input.approvalId ?? null,
        safeCommand,
        input.exitCode ?? null,
        safeOutputTail,
        input.durationMs ?? null,
        now
      );
    return {
      id,
      task_id: input.taskId ?? null,
      approval_id: input.approvalId ?? null,
      command: safeCommand,
      exit_code: input.exitCode ?? null,
      output_tail: safeOutputTail,
      duration_ms: input.durationMs ?? null,
      created_at: now,
    };
  }

  listAuditLogs(limit = 50, offset = 0): OpsAuditLogDto[] {
    return this.sqlite
      .prepare('SELECT * FROM ops_audit_logs ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(limit, offset) as OpsAuditLogDto[];
  }

  getApprovalExecution(approvalId: string): ApprovalExecutionDto | null {
    const execution = this.sqlite.prepare(`
      SELECT exit_code, output_tail, duration_ms, created_at
      FROM ops_audit_logs
      WHERE approval_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT 1
    `).get(approvalId) as ApprovalExecutionDto | undefined;
    if (!execution) return null;
    return {
      ...execution,
      output_tail: execution.output_tail === null ? null : redactOpsAuditText(execution.output_tail),
    };
  }

  // --- LLM Providers & Role Routes ---

  listProviders(): LlmProviderRow[] {
    return this.sqlite
      .prepare('SELECT * FROM llm_providers ORDER BY id ASC')
      .all() as LlmProviderRow[];
  }

  getProvider(id: string): LlmProviderRow | null {
    const row = this.sqlite
      .prepare('SELECT * FROM llm_providers WHERE id = ?')
      .get(id) as LlmProviderRow | undefined;
    return row ?? null;
  }

  upsertProvider(input: {
    id: string;
    protocol: LlmProtocol;
    baseUrl?: string | null;
    envKeyName: string;
  }): LlmProviderRow {
    const now = nowMs();
    this.sqlite
      .prepare(
        `INSERT INTO llm_providers (id, protocol, base_url, env_key_name, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           protocol = excluded.protocol,
           base_url = excluded.base_url,
           env_key_name = excluded.env_key_name,
           updated_at = excluded.updated_at`
      )
      .run(input.id, input.protocol, input.baseUrl || null, input.envKeyName, now);
    return this.getProvider(input.id)!;
  }

  listRoleRoutes(): LlmRoleRouteDto[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM llm_role_routes ORDER BY role ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRoleRouteRow(r));
  }

  getRoleRoute(role: LlmRole): LlmRoleRouteDto | null {
    const row = this.sqlite
      .prepare('SELECT * FROM llm_role_routes WHERE role = ?')
      .get(role) as Record<string, unknown> | undefined;
    return row ? this.mapRoleRouteRow(row) : null;
  }

  upsertRoleRoute(input: {
    role: LlmRole;
    providerId: string;
    modelId: string;
    fallbackProvId?: string | null;
    fallbackModel?: string | null;
    temperature?: number | null;
    maxTokens?: number | null;
    providerOpts?: Record<string, unknown> | null;
    visionMode?: VisionMode;
  }): LlmRoleRouteDto {
    const now = nowMs();
    const existing = this.getRoleRoute(input.role);
    const visionMode: VisionMode = input.visionMode ?? existing?.vision_mode ?? 'auto';
    this.sqlite
      .prepare(
        `INSERT INTO llm_role_routes (
          role, provider_id, model_id, fallback_prov_id, fallback_model,
          temperature, max_tokens, provider_opts, vision_mode, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(role) DO UPDATE SET
          provider_id = excluded.provider_id,
          model_id = excluded.model_id,
          fallback_prov_id = excluded.fallback_prov_id,
          fallback_model = excluded.fallback_model,
          temperature = excluded.temperature,
          max_tokens = excluded.max_tokens,
          provider_opts = excluded.provider_opts,
          vision_mode = excluded.vision_mode,
          updated_at = excluded.updated_at`
      )
      .run(
        input.role,
        input.providerId,
        input.modelId,
        input.fallbackProvId ?? null,
        input.fallbackModel ?? null,
        input.temperature ?? null,
        input.maxTokens ?? null,
        input.providerOpts ? JSON.stringify(input.providerOpts) : null,
        visionMode,
        now
      );
    return this.getRoleRoute(input.role)!;
  }

  private mapRoleRouteRow(row: Record<string, unknown>): LlmRoleRouteDto {
    let providerOpts: Record<string, unknown> | null = null;
    if (typeof row.provider_opts === 'string' && row.provider_opts.length > 0) {
      try {
        providerOpts = JSON.parse(row.provider_opts) as Record<string, unknown>;
      } catch {
        providerOpts = null;
      }
    }
    const rawVision = String(row.vision_mode || 'auto');
    const visionMode: VisionMode =
      rawVision === 'supported' || rawVision === 'unsupported' ? rawVision : 'auto';
    return {
      role: row.role as LlmRole,
      provider_id: String(row.provider_id),
      model_id: String(row.model_id),
      fallback_prov_id: row.fallback_prov_id ? String(row.fallback_prov_id) : null,
      fallback_model: row.fallback_model ? String(row.fallback_model) : null,
      temperature:
        row.temperature !== null && row.temperature !== undefined
          ? Number(row.temperature)
          : null,
      max_tokens:
        row.max_tokens !== null && row.max_tokens !== undefined
          ? Number(row.max_tokens)
          : null,
      provider_opts: providerOpts,
      vision_mode: visionMode,
      updated_at: Number(row.updated_at),
    };
  }

  // --- Persistent Uploads (chat attachments & pet backgrounds) ---

  createUpload(input: {
    id?: string;
    purpose: UploadPurpose;
    kind: UploadKind;
    sessionId?: string | null;
    name: string;
    mimeType: string;
    sizeBytes: number;
    relPath: string;
    sha256?: string | null;
    isAnimated?: boolean;
  }): UploadDto {
    const id = input.id ?? makeId('upl');
    const now = nowMs();
    this.sqlite
      .prepare(
        `INSERT INTO uploads (
          id, purpose, kind, session_id, name, mime_type, size_bytes, rel_path, sha256, is_animated, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.purpose,
        input.kind,
        input.sessionId ?? null,
        input.name,
        input.mimeType,
        input.sizeBytes,
        input.relPath,
        input.sha256 ?? null,
        input.isAnimated ? 1 : 0,
        now
      );
    return this.getUpload(id)!;
  }

  getUpload(id: string): UploadDto | null {
    const row = this.sqlite
      .prepare('SELECT * FROM uploads WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapUploadRow(row) : null;
  }

  listUploads(purpose?: UploadPurpose, limit = 100): UploadDto[] {
    const rows = purpose
      ? (this.sqlite
          .prepare('SELECT * FROM uploads WHERE purpose = ? ORDER BY created_at DESC LIMIT ?')
          .all(purpose, limit) as Array<Record<string, unknown>>)
      : (this.sqlite
          .prepare('SELECT * FROM uploads ORDER BY created_at DESC LIMIT ?')
          .all(limit) as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapUploadRow(r));
  }

  countUploads(purpose?: UploadPurpose): number {
    const row = purpose
      ? (this.sqlite
          .prepare('SELECT COUNT(*) AS cnt FROM uploads WHERE purpose = ?')
          .get(purpose) as { cnt: number })
      : (this.sqlite.prepare('SELECT COUNT(*) AS cnt FROM uploads').get() as { cnt: number });
    return Number(row?.cnt ?? 0);
  }

  getTotalUploadBytes(): number {
    const row = this.sqlite
      .prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM uploads')
      .get() as { total: number };
    return Number(row?.total ?? 0);
  }

  deleteUpload(id: string): boolean {
    const res = this.sqlite.prepare('DELETE FROM uploads WHERE id = ?').run(id);
    return res.changes > 0;
  }

  private mapUploadRow(row: Record<string, unknown>): UploadDto {
    const id = String(row.id);
    return {
      id,
      purpose: row.purpose as UploadPurpose,
      kind: row.kind as UploadKind,
      session_id: row.session_id ? String(row.session_id) : null,
      name: String(row.name),
      mime_type: String(row.mime_type),
      size_bytes: Number(row.size_bytes),
      path: String(row.rel_path),
      url: `/api/uploads/${encodeURIComponent(id)}`,
      sha256: row.sha256 ? String(row.sha256) : null,
      is_animated: Number(row.is_animated) === 1,
      created_at: Number(row.created_at),
    };
  }

  // --- App Settings (cross-device UI preferences such as selected pet background) ---

  getAppSetting<T>(key: string): { value: T; updated_at: number } | null {
    const row = this.sqlite
      .prepare('SELECT value_json, updated_at FROM app_settings WHERE key = ?')
      .get(key) as { value_json: string; updated_at: number } | undefined;
    if (!row) return null;
    try {
      return { value: JSON.parse(row.value_json) as T, updated_at: Number(row.updated_at) };
    } catch {
      return null;
    }
  }

  setAppSetting<T>(key: string, value: T): { value: T; updated_at: number } {
    const now = nowMs();
    this.sqlite
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), now);
    return { value, updated_at: now };
  }

  // --- WebAuthn / Passkey Credentials ---

  listPasskeys(): Array<{
    credential_id: string;
    label: string;
    public_key_spki_b64: string;
    sign_count: number;
    transports: string[];
    created_at: number;
    last_used_at: number | null;
  }> {
    const rows = this.sqlite
      .prepare('SELECT * FROM webauthn_credentials ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      credential_id: String(r.credential_id),
      label: String(r.label),
      public_key_spki_b64: String(r.public_key_spki_b64),
      sign_count: Number(r.sign_count),
      transports: r.transports ? (JSON.parse(String(r.transports)) as string[]) : [],
      created_at: Number(r.created_at),
      last_used_at:
        r.last_used_at !== null && r.last_used_at !== undefined
          ? Number(r.last_used_at)
          : null,
    }));
  }

  getPasskey(credentialId: string) {
    return this.listPasskeys().find((c) => c.credential_id === credentialId) ?? null;
  }

  addPasskey(input: {
    credentialId: string;
    label: string;
    publicKeySpkiB64: string;
    transports?: string[];
  }): void {
    this.sqlite
      .prepare(
        `INSERT OR REPLACE INTO webauthn_credentials (
          credential_id, label, public_key_spki_b64, sign_count, transports, created_at, last_used_at
        ) VALUES (?, ?, ?, 0, ?, ?, NULL)`
      )
      .run(
        input.credentialId,
        input.label,
        input.publicKeySpkiB64,
        JSON.stringify(input.transports ?? []),
        nowMs()
      );
  }

  touchPasskeySignCount(credentialId: string, signCount: number): void {
    this.sqlite
      .prepare(
        'UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ? WHERE credential_id = ?'
      )
      .run(signCount, nowMs(), credentialId);
  }

  deletePasskey(credentialId: string): boolean {
    const res = this.sqlite
      .prepare('DELETE FROM webauthn_credentials WHERE credential_id = ?')
      .run(credentialId);
    return res.changes > 0;
  }

  // --- Per-Device Revocable Auth Sessions ---

  createAuthSession(input: {
    userId: string;
    tokenHash: string;
    label: string;
    authMethod: AuthMethod;
    ttlMs: number;
    deviceFingerprint?: string;
  }): AuthSessionMetadata {
    const id = makeId('auth');
    const now = nowMs();
    const expiresAt = now + input.ttlMs;
    this.sqlite
      .prepare(
        `INSERT INTO auth_sessions (id, user_id, token_hash, label, auth_method, created_at, last_used_at, expires_at, device_fingerprint)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.userId, input.tokenHash, input.label, input.authMethod, now, now, expiresAt,
        input.deviceFingerprint ?? null);
    return {
      id,
      label: input.label,
      auth_method: input.authMethod,
      created_at: now,
      last_used_at: now,
      expires_at: expiresAt,
    };
  }

  findActiveAuthSessionByHash(tokenHash: string): (AuthSessionMetadata & { user_id: string }) | null {
    const now = nowMs();
    const row = this.sqlite
      .prepare(`SELECT id, user_id, label, auth_method, created_at, last_used_at, expires_at
        FROM auth_sessions WHERE token_hash = ? AND expires_at > ?`)
      .get(tokenHash, now) as (AuthSessionMetadata & { user_id: string }) | undefined;
    if (!row) return null;
    if (now - row.last_used_at > 60_000) {
      this.sqlite.prepare('UPDATE auth_sessions SET last_used_at = ? WHERE id = ?').run(now, row.id);
    }
    return row;
  }

  isAuthSessionActive(sessionId: string, userId: string): boolean {
    const row = this.sqlite
      .prepare('SELECT 1 FROM auth_sessions WHERE id = ? AND user_id = ? AND expires_at > ?')
      .get(sessionId, userId, nowMs());
    return Boolean(row);
  }

  private deleteExpiredAuthSessions(): void {
    this.sqlite.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(nowMs());
  }

  // Rows predating first-party device IDs have only a browser label and login method.
  private authDeviceGroupsSql = `
    SELECT *, rowid AS session_rowid, CASE
      WHEN device_fingerprint IS NOT NULL THEN 'device:' || device_fingerprint
      WHEN label = 'Unknown Client' THEN 'session:' || id
      ELSE 'legacy:' || auth_method || ':' || label
    END AS device_key
    FROM auth_sessions WHERE user_id = ?
  `;

  listAuthSessions(userId: string, currentId: string | null): Array<AuthSessionMetadata & { is_current: boolean }> {
    this.deleteExpiredAuthSessions();
    const rows = this.sqlite.prepare(
      `WITH devices AS (${this.authDeviceGroupsSql}),
        ranked AS (
          SELECT *, row_number() OVER (PARTITION BY device_key ORDER BY last_used_at DESC, created_at DESC, session_rowid DESC) AS position,
            max(CASE WHEN id = ? THEN 1 ELSE 0 END) OVER (PARTITION BY device_key) AS is_current
          FROM devices
        )
        SELECT id, label, auth_method, created_at, last_used_at, expires_at, is_current
        FROM ranked WHERE position = 1 ORDER BY last_used_at DESC, created_at DESC, session_rowid DESC`
    ).all(userId, currentId) as Array<AuthSessionMetadata & { is_current: number }>;
    return rows.map(({ is_current, ...row }) => ({ ...row, is_current: Boolean(is_current) }));
  }

  revokeAuthSession(id: string, userId: string): boolean {
    const res = this.sqlite.prepare(
      `WITH devices AS (${this.authDeviceGroupsSql})
       DELETE FROM auth_sessions WHERE id IN (
         SELECT id FROM devices WHERE device_key = (SELECT device_key FROM devices WHERE id = ?)
       )`
    ).run(userId, id);
    return res.changes > 0;
  }

  revokeAuthSessionByHash(tokenHash: string): boolean {
    const res = this.sqlite.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
    return res.changes > 0;
  }

  // --- Scheduled Prompt Tasks ---

  createScheduledTask(input: {
    id?: string;
    title: string;
    prompt: string;
    trigger?: ScheduledTaskTrigger;
    schedule: ScheduledTaskSchedule;
    persona: ScheduledTaskPersona;
    targetSessionId?: string | null;
    enabled?: boolean;
    nextRunAt: number | null;
  }): ScheduledTaskDto {
    const id = input.id ?? makeId('sched');
    const now = nowMs();
    const trigger: ScheduledTaskTrigger = input.trigger ?? 'time';
    const enabled = input.enabled !== false;
    const targetSessionId = input.targetSessionId?.trim() || null;
    this.sqlite
      .prepare(
        `INSERT INTO scheduled_tasks (
          id, title, prompt, trigger, schedule_json, persona, target_session_id, enabled,
          next_run_at, last_run_at, last_status, last_result_ref, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'never', NULL, ?, ?)`
      )
      .run(
        id,
        input.title,
        input.prompt,
        trigger,
        JSON.stringify(input.schedule),
        input.persona,
        targetSessionId,
        enabled ? 1 : 0,
        enabled ? input.nextRunAt : null,
        now,
        now
      );
    return this.getScheduledTask(id)!;
  }

  getScheduledTask(id: string): ScheduledTaskDto | null {
    const row = this.sqlite
      .prepare(
        `SELECT st.*, s.title AS target_session_title
         FROM scheduled_tasks st
         LEFT JOIN sessions s ON s.id = st.target_session_id
         WHERE st.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.mapScheduledTaskRow(row) : null;
  }

  listScheduledTasks(
    opts: { enabledOnly?: boolean; enabled?: boolean; persona?: ScheduledTaskPersona; limit?: number } = {}
  ): ScheduledTaskDto[] {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (opts.enabled !== undefined) {
      clauses.push('st.enabled = ?');
      params.push(opts.enabled ? 1 : 0);
    } else if (opts.enabledOnly) {
      clauses.push('st.enabled = 1');
    }

    if (opts.persona) {
      clauses.push('st.persona = ?');
      params.push(opts.persona);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 100)));
    const rows = this.sqlite
      .prepare(
        `SELECT st.*, s.title AS target_session_title
         FROM scheduled_tasks st
         LEFT JOIN sessions s ON s.id = st.target_session_id
         ${where}
         ORDER BY st.enabled DESC, COALESCE(st.next_run_at, 9223372036854775807) ASC, st.created_at DESC
         LIMIT ?`
      )
      .all(...params, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapScheduledTaskRow(r));
  }

  listDueScheduledTasks(atMs: number, limit = 50, persona?: ScheduledTaskPersona): ScheduledTaskDto[] {
    const rows = this.sqlite
      .prepare(
        `SELECT st.*, s.title AS target_session_title
         FROM scheduled_tasks st
         LEFT JOIN sessions s ON s.id = st.target_session_id
         WHERE st.enabled = 1 AND st.trigger = 'time' AND st.next_run_at IS NOT NULL AND st.next_run_at <= ?
         ${persona ? 'AND st.persona = ?' : ''}
         ORDER BY st.next_run_at ASC, st.created_at ASC
         LIMIT ?`
      )
      .all(atMs, ...(persona ? [persona] : []), limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapScheduledTaskRow(r));
  }

  updateScheduledTask(
    id: string,
    patch: {
      title?: string;
      prompt?: string;
      schedule?: ScheduledTaskSchedule;
      persona?: ScheduledTaskPersona;
      target_session_id?: string | null;
      enabled?: boolean;
      next_run_at?: number | null;
      last_run_at?: number | null;
      last_status?: ScheduledTaskLastStatus;
      last_result_ref?: string | null;
    }
  ): ScheduledTaskDto | null {
    const existing = this.getScheduledTask(id);
    if (!existing) return null;

    const fields: string[] = [];
    const values: unknown[] = [];
    if (patch.title !== undefined) {
      fields.push('title = ?');
      values.push(patch.title);
    }
    if (patch.prompt !== undefined) {
      fields.push('prompt = ?');
      values.push(patch.prompt);
    }
    if (patch.schedule !== undefined) {
      fields.push('schedule_json = ?');
      values.push(JSON.stringify(patch.schedule));
    }
    if (patch.persona !== undefined) {
      fields.push('persona = ?');
      values.push(patch.persona);
    }
    if (patch.target_session_id !== undefined) {
      fields.push('target_session_id = ?');
      values.push(patch.target_session_id?.trim() || null);
    }
    if (patch.enabled !== undefined) {
      fields.push('enabled = ?');
      values.push(patch.enabled ? 1 : 0);
    }
    if (patch.next_run_at !== undefined) {
      fields.push('next_run_at = ?');
      values.push(patch.next_run_at);
    }
    if (patch.last_run_at !== undefined) {
      fields.push('last_run_at = ?');
      values.push(patch.last_run_at);
    }
    if (patch.last_status !== undefined) {
      fields.push('last_status = ?');
      values.push(patch.last_status);
    }
    if (patch.last_result_ref !== undefined) {
      fields.push('last_result_ref = ?');
      values.push(patch.last_result_ref);
    }

    if (fields.length === 0) return existing;
    fields.push('updated_at = ?');
    values.push(nowMs());
    values.push(id);

    this.sqlite
      .prepare(`UPDATE scheduled_tasks SET ${fields.join(', ')} WHERE id = ?`)
      .run(...values);
    return this.getScheduledTask(id);
  }

  disableScheduledTask(id: string): ScheduledTaskDto | null {
    return this.updateScheduledTask(id, {
      enabled: false,
      next_run_at: null,
    });
  }

  deleteScheduledTask(id: string): boolean {
    return this.sqlite.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id).changes > 0;
  }

  private mapScheduledTaskRow(row: Record<string, unknown>): ScheduledTaskDto {
    let schedule: ScheduledTaskSchedule;
    try {
      schedule = JSON.parse(String(row.schedule_json)) as ScheduledTaskSchedule;
    } catch {
      schedule = { kind: 'once', run_at: Number(row.created_at) || Date.now() };
    }
    return {
      id: String(row.id),
      title: String(row.title),
      prompt: String(row.prompt),
      trigger: (row.trigger === 'event' ? 'event' : 'time') as ScheduledTaskTrigger,
      schedule,
      persona: (row.persona === 'pet' ? 'pet' : 'ops') as ScheduledTaskPersona,
      target_session_id: row.target_session_id ? String(row.target_session_id) : null,
      target_session_title: row.target_session_title ? String(row.target_session_title) : null,
      enabled: Number(row.enabled) === 1,
      next_run_at:
        row.next_run_at !== null && row.next_run_at !== undefined
          ? Number(row.next_run_at)
          : null,
      last_run_at:
        row.last_run_at !== null && row.last_run_at !== undefined
          ? Number(row.last_run_at)
          : null,
      last_status: String(row.last_status || 'never') as ScheduledTaskLastStatus,
      last_result_ref: row.last_result_ref ? String(row.last_result_ref) : null,
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
    };
  }
}
