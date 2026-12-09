import crypto from 'node:crypto';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import {
  type ApprovalStatus,
  type Attachment,
  CreateSessionBodySchema,
  DecideApprovalBodySchema,
  EtckeeperRollbackBodySchema,
  LlmRoleSchema,
  LoginBodySchema,
  OpsDailyNoteBodySchema,
  PatchSkillBodySchema,
  type PetDraftReviewStatus,
  PutVaultFileBodySchema,
  ReviewPetDraftBodySchema,
  SendMessageBodySchema,
  type SocialPlatform,
  TestProviderBodySchema,
  TriggerDailyBodySchema,
  UpdateUiAppearanceBodySchema,
  UploadPurposeSchema,
  UpsertProviderBodySchema,
  UpsertRoleRouteBodySchema,
} from '@my-agent/shared';
import type { HandClientLike } from '../adapters/hand-client.js';
import type { LlmRouter } from '../adapters/llm.js';
import type { NotifyAdapter } from '../adapters/notify.js';
import type { SocialAdapter } from '../adapters/social.js';
import { computeParamsSha256 } from '../approval/hmac.js';
import type { ApprovalService } from '../approval/service.js';
import type { BrainConfig } from '../config.js';
import type { BackupService } from '../memory/backup.js';
import type { AgentDatabase } from '../memory/db.js';
import { runNightlyDreaming } from '../memory/dreaming.js';
import type { VaultManager } from '../memory/vault.js';
import { UploadError, type UploadService } from '../media/uploads.js';
import {
  PET_BACKGROUND_UPLOAD_POLICY,
  PET_BACKGROUND_UPLOAD_PURPOSE,
} from '../persona/background-upload-policy.js';
import type { PetPersonaService } from '../persona/pet.js';
import type { SkillRegistry } from '../persona/skills.js';
import type { RuntimeEngine } from '../runtime/engine.js';
import type { OpsPetBridgeService } from '../runtime/ops-pet-bridge.js';
import type { PasskeyService } from './passkey.js';
import type { WsHub } from './ws-hub.js';

export interface BrainAppDeps {
  config: BrainConfig;
  db: AgentDatabase;
  vault: VaultManager;
  skills: SkillRegistry;
  llm: LlmRouter;
  hand: HandClientLike;
  notify: NotifyAdapter;
  social: SocialAdapter;
  approvals: ApprovalService;
  pet: PetPersonaService;
  opsPetBridge: OpsPetBridgeService;
  runtime: RuntimeEngine;
  passkey: PasskeyService;
  wsHub: WsHub;
  backup: BackupService;
  uploads: UploadService;
}

const SESSION_COOKIE_NAME = 'agent_session';
const SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30 days

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isMasterTokenMatch(candidate: string | undefined, masterToken: string): boolean {
  if (!candidate) return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  return timingSafeEqualStr(trimmed, masterToken);
}

export function isAuthorizedToken(
  candidate: string | undefined,
  masterToken: string,
  db?: AgentDatabase
): boolean {
  if (!candidate) return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (timingSafeEqualStr(trimmed, masterToken)) {
    return true;
  }
  if (db) {
    const found = db.findActiveAuthSessionByHash(hashSessionToken(trimmed));
    return found !== null;
  }
  return false;
}

export function buildAllowedOriginSet(config: BrainConfig): Set<string> {
  const set = new Set<string>();
  for (const raw of config.corsAllowedOrigins) {
    try {
      set.add(new URL(raw).origin);
    } catch {
      if (raw.trim()) set.add(raw.trim());
    }
  }
  return set;
}

function shouldUseSecureCookie(
  c: { req: { header: (k: string) => string | undefined; url: string } },
  config: BrainConfig
): boolean {
  if (config.isProduction) return true;
  if (config.publicBaseUrl.startsWith('https://')) return true;
  if (c.req.header('x-forwarded-proto') === 'https') return true;
  return c.req.url.startsWith('https://');
}

function summarizeUserAgent(ua: string | undefined): string {
  if (!ua || !ua.trim()) return 'Unknown Client';
  return ua.trim().slice(0, 80);
}

export function createBrainApp(deps: BrainAppDeps): Hono {
  deps.uploads.registerPolicy(PET_BACKGROUND_UPLOAD_PURPOSE, PET_BACKGROUND_UPLOAD_POLICY);
  const app = new Hono();
  const startedAt = Date.now();
  const allowedOrigins = buildAllowedOriginSet(deps.config);

  app.use(
    '/api/*',
    cors({
      origin: (origin) => {
        if (!origin) return null;
        return allowedOrigins.has(origin) ? origin : null;
      },
      credentials: true,
      allowHeaders: ['Content-Type', 'Authorization', 'Range', 'X-File-Name'],
      exposeHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length', 'Content-Disposition'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    })
  );

  const issueDeviceSession = (
    c: Parameters<typeof setCookie>[0],
    authMethod: 'master_token' | 'passkey',
    labelSuffix?: string
  ) => {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const uaLabel = summarizeUserAgent(c.req.header('user-agent'));
    const label = labelSuffix ? `${labelSuffix} · ${uaLabel}` : uaLabel;
    const session = deps.db.createAuthSession({
      tokenHash: hashSessionToken(rawToken),
      label,
      authMethod,
      ttlMs: SESSION_TTL_SEC * 1000,
    });
    setCookie(c, SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      secure: shouldUseSecureCookie(c, deps.config),
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_TTL_SEC,
    });
    return { sessionToken: rawToken, sessionId: session.id };
  };

  // Unified health check (both /healthz for Rust Watchdog & /api/healthz per API doc)
  const healthHandler = (c: { json: (data: unknown, status?: number) => Response }) => {
    const sqliteOk = deps.db.healthCheck();
    return c.json(
      {
        ok: sqliteOk,
        uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
        sqlite: sqliteOk ? 'ok' : 'error',
      },
      sqliteOk ? 200 : 503
    );
  };
  app.get('/healthz', (c) => healthHandler(c));
  app.get('/api/healthz', (c) => healthHandler(c));

  // --- Auth endpoints ---
  app.post('/api/auth/login', async (c) => {
    const parsed = LoginBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing master token' } },
        400
      );
    }
    if (!isMasterTokenMatch(parsed.data.token, deps.config.masterToken)) {
      return c.json(
        { ok: false, error: { code: 'UNAUTHORIZED', message: 'Invalid Master Token' } },
        401
      );
    }
    const { sessionToken, sessionId } = issueDeviceSession(c, 'master_token');
    return c.json({ ok: true, data: { session_token: sessionToken, session_id: sessionId } });
  });

  app.post('/api/auth/logout', (c) => {
    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    if (bearer) deps.db.revokeAuthSessionByHash(hashSessionToken(bearer));
    if (cookieToken) deps.db.revokeAuthSessionByHash(hashSessionToken(cookieToken));
    deleteCookie(c, SESSION_COOKIE_NAME, {
      path: '/',
      secure: shouldUseSecureCookie(c, deps.config),
    });
    return c.json({ ok: true, data: { logged_out: true } });
  });

  // --- Public Passkey (WebAuthn) login endpoints ---
  const resolveOrigin = (c: { req: { header: (k: string) => string | undefined; url: string } }) =>
    c.req.header('origin') || new URL(c.req.url).origin;

  app.get('/api/auth/passkey/status', (c) => {
    const creds = deps.db.listPasskeys();
    return c.json({ ok: true, data: { enabled: creds.length > 0, count: creds.length } });
  });

  app.post('/api/auth/passkey/login/options', (c) => {
    try {
      const options = deps.passkey.createLoginOptions(resolveOrigin(c));
      return c.json({ ok: true, data: options });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: msg } }, 400);
    }
  });

  app.post('/api/auth/passkey/login/verify', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      credentialId?: string;
      clientDataJSON?: string;
      authenticatorData?: string;
      signature?: string;
    };
    if (
      !body.credentialId ||
      !body.clientDataJSON ||
      !body.authenticatorData ||
      !body.signature
    ) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing WebAuthn assertion fields' } },
        400
      );
    }
    try {
      const verified = deps.passkey.verifyLogin({
        credentialId: body.credentialId,
        clientDataJSON: body.clientDataJSON,
        authenticatorData: body.authenticatorData,
        signature: body.signature,
      });
      const { sessionToken, sessionId } = issueDeviceSession(c, 'passkey', verified.label);
      return c.json({
        ok: true,
        data: {
          session_token: sessionToken,
          session_id: sessionId,
          credential_id: verified.credential_id,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: msg } }, 401);
    }
  });

  // --- Auth guard for all remaining /api/* routes ---
  app.use('/api/*', async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    if (
      pathname === '/api/healthz' ||
      pathname === '/api/auth/login' ||
      pathname === '/api/auth/logout' ||
      pathname === '/api/auth/passkey/status' ||
      pathname === '/api/auth/passkey/login/options' ||
      pathname === '/api/auth/passkey/login/verify'
    ) {
      return next();
    }

    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);

    if (
      !isAuthorizedToken(bearer, deps.config.masterToken, deps.db) &&
      !isAuthorizedToken(cookieToken, deps.config.masterToken, deps.db)
    ) {
      return c.json(
        { ok: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
        401
      );
    }
    return next();
  });

  app.get('/api/auth/me', (c) => {
    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    const activeToken = bearer || cookieToken;
    const session = activeToken
      ? deps.db.findActiveAuthSessionByHash(hashSessionToken(activeToken))
      : null;
    return c.json({
      ok: true,
      data: {
        authenticated: true,
        session_id: session?.id ?? null,
      },
    });
  });

  // --- Per-Device Auth Session Management (Single-Device Revocation) ---
  app.get('/api/auth/sessions', (c) => {
    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    const activeToken = bearer || cookieToken;
    const current = activeToken
      ? deps.db.findActiveAuthSessionByHash(hashSessionToken(activeToken))
      : null;
    const sessions = deps.db.listAuthSessions().map((s) => ({
      ...s,
      is_current: current ? s.id === current.id : false,
    }));
    return c.json({ ok: true, data: sessions });
  });

  app.delete('/api/auth/sessions/:id', (c) => {
    const revoked = deps.db.revokeAuthSession(c.req.param('id'));
    if (!revoked) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Auth session not found' } },
        404
      );
    }
    return c.json({ ok: true, data: { revoked: true } });
  });

  // --- Authenticated Passkey Management ---
  app.get('/api/auth/passkey/credentials', (c) => {
    const creds = deps.db.listPasskeys().map(({ public_key_spki_b64: _pk, ...pub }) => pub);
    return c.json({ ok: true, data: creds });
  });

  app.post('/api/auth/passkey/register/options', (c) => {
    const options = deps.passkey.createRegistrationOptions(resolveOrigin(c));
    return c.json({ ok: true, data: options });
  });

  app.post('/api/auth/passkey/register/verify', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      credentialId?: string;
      label?: string;
      clientDataJSON?: string;
      publicKeySpki?: string;
      transports?: string[];
    };
    if (!body.credentialId || !body.clientDataJSON || !body.publicKeySpki) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing WebAuthn registration fields' } },
        400
      );
    }
    try {
      const saved = deps.passkey.verifyRegistration({
        credentialId: body.credentialId,
        label: body.label,
        clientDataJSON: body.clientDataJSON,
        publicKeySpki: body.publicKeySpki,
        transports: body.transports,
      });
      return c.json({ ok: true, data: saved }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: msg } }, 400);
    }
  });

  app.delete('/api/auth/passkey/credentials/:id', (c) => {
    const deleted = deps.db.deletePasskey(c.req.param('id'));
    if (!deleted) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Passkey not found' } },
        404
      );
    }
    return c.json({ ok: true, data: { deleted: true } });
  });

  // --- 2.2 Chat & Tasks ---
  app.get('/api/chat/sessions', (c) => {
    return c.json({ ok: true, data: deps.db.listSessions() });
  });

  app.post('/api/chat/sessions', async (c) => {
    const parsed = CreateSessionBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const title =
      parsed.data.title ||
      (parsed.data.kind === 'pet' ? '电子宠物新会话' : '主机管家新对话');
    const session = deps.db.createSession({ kind: parsed.data.kind, title });
    return c.json({ ok: true, data: session }, 201);
  });

  app.get('/api/chat/sessions/:id/messages', (c) => {
    const id = c.req.param('id');
    const session = deps.db.getSession(id);
    if (!session) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Session not found' } },
        404
      );
    }
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || 30)));
    const beforeId = c.req.query('before_id');
    const messages = deps.db.listMessages(id, limit, beforeId);
    const tasks = deps.db.listTasksBySession(id, 20);
    const approvals = deps.db.listApprovalsBySession(id, 20);
    return c.json({ ok: true, data: { session, messages, tasks, approvals } });
  });

  app.post('/api/chat/sessions/:id/messages', async (c) => {
    const id = c.req.param('id');
    const session = deps.db.getSession(id);
    if (!session) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Session not found' } },
        404
      );
    }
    const parsed = SendMessageBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }

    // Rehydrate authoritative attachment metadata from SQLite uploads table (prevents forged paths)
    const verifiedAttachments: Attachment[] = [];
    for (const att of parsed.data.attachments) {
      const stored = deps.db.getUpload(att.id);
      if (!stored) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'BAD_REQUEST',
              message: `附件 ${att.name} (${att.id}) 不存在或已删除，请重新上传。`,
            },
          },
          400
        );
      }
      verifiedAttachments.push({
        id: stored.id,
        kind: stored.kind,
        name: stored.name,
        mime_type: stored.mime_type,
        size_bytes: stored.size_bytes,
        path: stored.path,
        url: stored.url,
        created_at: stored.created_at,
      });
    }

    const result = deps.runtime.enqueueUserMessage({
      sessionId: id,
      content: parsed.data.content,
      attachments: verifiedAttachments,
    });
    return c.json(
      { ok: true, data: { message_id: result.messageId, task_id: result.taskId } },
      202
    );
  });

  // --- 2.2b Unified Authenticated Streaming Uploads (Chat Attachments & Pet Backgrounds) ---
  app.post('/api/uploads', async (c) => {
    const purposeRaw = c.req.query('purpose') || 'chat';
    const purposeParsed = UploadPurposeSchema.safeParse(purposeRaw);
    if (!purposeParsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid upload purpose' } },
        400
      );
    }
    const sessionId = c.req.query('session_id') || null;
    try {
      const uploaded = await deps.uploads.handleStreamingUpload({
        body: c.req.raw.body,
        contentType: c.req.header('content-type') || 'application/octet-stream',
        contentLengthHeader: c.req.header('content-length'),
        queryFilename: c.req.query('filename') || undefined,
        headerFilename: c.req.header('x-file-name') || undefined,
        purpose: purposeParsed.data,
        sessionId,
      });
      return c.json({ ok: true, data: uploaded }, 201);
    } catch (err) {
      if (err instanceof UploadError) {
        return c.json(
          { ok: false, error: { code: err.code, message: err.message } },
          err.status
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'INTERNAL_ERROR', message: msg } }, 500);
    }
  });

  app.get('/api/uploads', (c) => {
    const purposeRaw = c.req.query('purpose');
    let purpose: 'chat' | 'pet_background' | undefined;
    if (purposeRaw) {
      const parsed = UploadPurposeSchema.safeParse(purposeRaw);
      if (!parsed.success) {
        return c.json(
          { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid upload purpose' } },
          400
        );
      }
      purpose = parsed.data;
    }
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)));
    return c.json({ ok: true, data: deps.db.listUploads(purpose, limit) });
  });

  app.get('/api/uploads/:id', (c) => {
    const id = c.req.param('id');
    const forceDownload = c.req.query('download') === '1' || c.req.query('download') === 'true';
    return deps.uploads.serveUploadResponse(id, c.req.header('range'), forceDownload);
  });

  app.delete('/api/uploads/:id', (c) => {
    const id = c.req.param('id');
    const deleted = deps.uploads.deleteUpload(id);
    if (!deleted) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Upload not found' } },
        404
      );
    }
    // If deleted upload was the active custom pet background, auto-reset server selection to 'default'
    const currentBg = deps.db.getAppSetting<string>('pet_background_id');
    if (currentBg?.value === `custom:${id}`) {
      deps.db.setAppSetting('pet_background_id', 'default');
    }
    return c.json({ ok: true, data: { deleted: true } });
  });

  app.post('/api/chat/tasks/:taskId/abort', (c) => {
    const taskId = c.req.param('taskId');
    const task = deps.runtime.abortTask(taskId);
    if (!task) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Task not found' } },
        404
      );
    }
    return c.json({ ok: true, data: task });
  });

  app.post('/api/chat/tasks/:taskId/continue', async (c) => {
    const taskId = c.req.param('taskId');
    const body = (await c.req.json().catch(() => ({}))) as { extra_turns?: number };
    const extraTurns =
      typeof body.extra_turns === 'number' && Number.isFinite(body.extra_turns)
        ? body.extra_turns
        : 30;
    const task = deps.runtime.continueTask(taskId, extraTurns);
    if (!task) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Task not found or not waiting to continue',
          },
        },
        404
      );
    }
    return c.json({ ok: true, data: task }, 202);
  });

  app.post('/api/chat/tasks/:taskId/resume', (c) => {
    const taskId = c.req.param('taskId');
    const task = deps.runtime.continueTask(taskId, 30);
    if (!task) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Task not found or has no resumable checkpoint',
          },
        },
        404
      );
    }
    return c.json({ ok: true, data: task }, 202);
  });

  // --- 2.3 Approvals ---
  app.get('/api/approvals', (c) => {
    const status = c.req.query('status') as ApprovalStatus | undefined;
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)));
    const approvals = deps.db.listApprovals(status || undefined, limit);
    return c.json({ ok: true, data: approvals });
  });

  app.post('/api/approvals/:id/decide', async (c) => {
    const id = c.req.param('id');
    const parsed = DecideApprovalBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    try {
      const result = await deps.approvals.decide({
        id,
        decision: parsed.data.decision,
        editedPayload: parsed.data.edited_payload,
        reason: parsed.data.reason,
      });
      return c.json({ ok: true, data: result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'APPROVAL_NOT_FOUND') {
        return c.json(
          { ok: false, error: { code: 'NOT_FOUND', message: 'Approval not found' } },
          404
        );
      }
      if (msg.startsWith('APPROVAL_ALREADY_DECIDED')) {
        return c.json({ ok: false, error: { code: 'CONFLICT', message: msg } }, 409);
      }
      return c.json({ ok: false, error: { code: 'INTERNAL_ERROR', message: msg } }, 500);
    }
  });

  // --- 2.4 Ops Metrics & Audit ---
  app.get('/api/ops/metrics', async (c) => {
    const metrics = await deps.hand.sysMetrics();
    return c.json({ ok: true, data: metrics });
  });

  app.get('/api/ops/audit-logs', (c) => {
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)));
    const offset = Math.max(0, Number(c.req.query('offset') || 0));
    return c.json({ ok: true, data: deps.db.listAuditLogs(limit, offset) });
  });

  app.get('/api/ops/etckeeper/log', async (c) => {
    const limit = Math.min(50, Math.max(1, Number(c.req.query('limit') || 15)));
    try {
      const resp = await deps.hand.etckeeper({ op: 'log', limit });
      const data = resp.data as { commits?: Array<{ hash: string; date: string; message: string }> } | null;
      return c.json({ ok: true, data: data?.commits ?? [] });
    } catch {
      return c.json({ ok: true, data: [] });
    }
  });

  app.post('/api/ops/etckeeper/rollback', async (c) => {
    const parsed = EtckeeperRollbackBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const params: Record<string, unknown> = {
      op: 'rollback',
      ...(parsed.data.commit_hash ? { commit_hash: parsed.data.commit_hash } : {}),
    };
    const approval = await deps.approvals.createPending({
      category: 'ops_shell',
      riskLevel: 'L3',
      title: `/etc 配置回滚 (${parsed.data.commit_hash ?? 'HEAD~1'})`,
      payload: {
        action: 'backup.etckeeper',
        params,
        command: `etckeeper rollback ${parsed.data.commit_hash ?? 'HEAD~1'}`,
        reason: parsed.data.reason ?? 'User requested /etc rollback from Ops console',
      },
      paramsSha256: computeParamsSha256(params),
    });
    return c.json({ ok: true, data: { approval } }, 202);
  });

  // --- 2.4b Ops Backup & Recovery Status (9a) ---
  app.get('/api/ops/backup/status', (c) => {
    return c.json({ ok: true, data: deps.backup.getStatus() });
  });

  app.get('/api/ops/backup/manifest', (c) => {
    const manifest = deps.backup.getLatestManifest();
    if (!manifest) {
      return c.json(
        {
          ok: false,
          error: { code: 'NOT_FOUND', message: '尚未生成备份清单，请先执行一次备份' },
        },
        404
      );
    }
    return c.json({ ok: true, data: manifest });
  });

  app.post('/api/ops/backup/run', async (c) => {
    const res = await deps.backup.runBackup({ trigger: 'manual_api' });
    if (!res.ok) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: res.error || 'Backup failed',
          },
          data: res.status,
        },
        500
      );
    }
    return c.json({ ok: true, data: res.status });
  });

  // --- 2.4c Ops <-> Pet Governance Channel (Group 4 — Sanitization Gate & Draft Review) ---
  app.post('/api/ops/daily-notes', async (c) => {
    const parsed = OpsDailyNoteBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const result = await deps.opsPetBridge.recordOpsDailyNote({
      content: parsed.data.content,
      sensitivity: parsed.data.sensitivity,
      shareToPet: parsed.data.share_to_pet,
      sourceTag: 'ops_api',
    });
    return c.json({ ok: true, data: result }, 201);
  });

  app.get('/api/ops/pet-drafts', (c) => {
    const status = c.req.query('status') as PetDraftReviewStatus | undefined;
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || 50)));
    const drafts = deps.opsPetBridge.listPetDraftsForOps(status || undefined, limit);
    return c.json({ ok: true, data: drafts });
  });

  app.post('/api/ops/pet-drafts/:postId/review', async (c) => {
    const postId = c.req.param('postId');
    const parsed = ReviewPetDraftBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const updated = deps.opsPetBridge.reviewPetDraft({
      postId,
      status: parsed.data.status,
      comment: parsed.data.comment,
      reviewer: 'ops_console',
    });
    if (!updated) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Pet draft review not found' } },
        404
      );
    }
    return c.json({ ok: true, data: updated });
  });

  app.post('/api/ops/pet-drafts/:postId/ai-review', async (c) => {
    const postId = c.req.param('postId');
    const updated = await deps.opsPetBridge.aiReviewPetDraft(postId);
    if (!updated) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Pet draft review not found' } },
        404
      );
    }
    return c.json({ ok: true, data: updated });
  });

  // --- 2.5 Vault & Skills ---
  app.get('/api/vault/files', (c) => {
    return c.json({
      ok: true,
      data: {
        files: deps.vault.listVaultFiles(),
        skills: deps.skills.listSkills(),
      },
    });
  });

  app.get('/api/vault/file', (c) => {
    const filePath = c.req.query('path');
    if (!filePath) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing query parameter: path' } },
        400
      );
    }
    try {
      const content = deps.vault.readVaultFile(filePath);
      return c.json({ ok: true, data: { path: filePath, content } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('not found') ? 404 : 400;
      return c.json(
        { ok: false, error: { code: status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', message: msg } },
        status
      );
    }
  });

  app.put('/api/vault/file', async (c) => {
    const parsed = PutVaultFileBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    try {
      deps.vault.writeVaultFile(parsed.data.path, parsed.data.content);
      return c.json({ ok: true, data: { path: parsed.data.path, saved: true } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: msg } }, 400);
    }
  });

  app.get('/api/vault/skills', (c) => {
    return c.json({ ok: true, data: deps.skills.listSkills() });
  });

  app.patch('/api/vault/skills/:name', async (c) => {
    const name = c.req.param('name');
    const parsed = PatchSkillBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    try {
      const skill = deps.skills.setSkillEnabled(name, parsed.data.enabled);
      return c.json({ ok: true, data: skill });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: msg } }, 404);
    }
  });

  // --- 2.6 Pet & Social ---
  app.get('/api/pet/snippets', (c) => {
    const usedQuery = c.req.query('used');
    const used =
      usedQuery === undefined ? undefined : usedQuery === 'true' || usedQuery === '1';
    return c.json({ ok: true, data: deps.db.listPetSnippets(used, 50) });
  });

  app.get('/api/pet/posts', (c) => {
    const platform = c.req.query('platform') as SocialPlatform | undefined;
    return c.json({ ok: true, data: deps.db.listSocialPosts(platform || undefined, 50) });
  });

  app.get('/api/pet/reviews', (c) => {
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || 50)));
    return c.json({ ok: true, data: deps.db.listPetDraftReviews(undefined, limit) });
  });

  app.post('/api/pet/trigger-daily', async (c) => {
    const parsed = TriggerDailyBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    // Group 4 Boundary: Channel only — NO auto-publish in this batch.
    const result = await deps.pet.draftDailyPost({
      platform: parsed.data.platform,
      autoPublish: false,
      hint: parsed.data.hint,
    });
    return c.json({ ok: true, data: result }, 201);
  });

  app.get('/api/pet/status', (c) => {
    return c.json({ ok: true, data: deps.social.getStatus() });
  });

  app.post('/api/pet/draft-reply', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      platform?: SocialPlatform;
      author?: string;
      text?: string;
      reply_to_id?: string;
    };
    if (!body.text || !body.text.trim()) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing external text' } },
        400
      );
    }
    const result = await deps.pet.draftExternalReply({
      platform: body.platform === 'douyin' ? 'douyin' : 'x',
      author: (body.author || 'guest').slice(0, 64),
      externalText: body.text,
      replyToId: body.reply_to_id,
    });
    return c.json({ ok: true, data: result }, 201);
  });

  app.post('/api/pet/trigger-dream', async (c) => {
    const result = await runNightlyDreaming({
      db: deps.db,
      vault: deps.vault,
      llm: deps.llm,
      backup: deps.backup,
    });
    return c.json({ ok: true, data: result });
  });

  // --- 2.7 Settings (Model Providers & Role Routing) ---
  app.get('/api/settings/models', (c) => {
    return c.json({
      ok: true,
      data: {
        providers: deps.llm.listPublicProviders(),
        routes: deps.llm.listRoleRoutes(),
      },
    });
  });

  app.post('/api/settings/models/test', async (c) => {
    const parsed = TestProviderBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: '请检查接口地址与协议格式' } },
        400
      );
    }
    const result = await deps.llm.testProviderConnection({
      providerId: parsed.data.providerId,
      protocol: parsed.data.protocol,
      baseURL: parsed.data.baseURL || undefined,
      apiKey: parsed.data.apiKey,
    });
    return c.json({ ok: true, data: result });
  });

  app.put('/api/settings/models/providers/:id', async (c) => {
    const id = c.req.param('id').trim();
    if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid provider id' } },
        400
      );
    }
    const parsed = UpsertProviderBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const provider = deps.llm.upsertProvider({
      id,
      protocol: parsed.data.protocol,
      baseURL: parsed.data.baseURL || undefined,
      apiKey: parsed.data.apiKey,
      envKeyName: parsed.data.envKeyName,
    });
    return c.json({ ok: true, data: provider });
  });

  app.put('/api/settings/models/routes/:role', async (c) => {
    const roleParsed = LlmRoleSchema.safeParse(c.req.param('role'));
    if (!roleParsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid model role' } },
        400
      );
    }
    const parsed = UpsertRoleRouteBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    try {
      const route = deps.llm.upsertRoleRoute({
        role: roleParsed.data,
        providerId: parsed.data.providerId,
        modelId: parsed.data.modelId,
        fallbackProviderId: parsed.data.fallbackProviderId,
        fallbackModelId: parsed.data.fallbackModelId,
        temperature: parsed.data.temperature,
        maxTokens: parsed.data.maxTokens,
        providerOptions: parsed.data.providerOptions,
        visionMode: parsed.data.visionMode,
      });
      return c.json({ ok: true, data: route });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: msg } }, 400);
    }
  });

  // --- 2.7b Cross-device Appearance Settings (Pet Background selection) ---
  const BUILTIN_PET_BG_IDS = new Set([
    'default',
    'peach-cloud',
    'warm-dots',
    'linen-grid',
    'honey-sunset',
  ]);

  app.get('/api/settings/appearance', (c) => {
    const stored = deps.db.getAppSetting<string>('pet_background_id');
    let bgId = stored?.value || 'default';
    let updatedAt = stored?.updated_at ?? null;
    if (bgId.startsWith('custom:')) {
      const uploadId = bgId.slice('custom:'.length);
      const exists = deps.db.getUpload(uploadId);
      if (!exists || exists.purpose !== 'pet_background') {
        const reset = deps.db.setAppSetting('pet_background_id', 'default');
        bgId = reset.value;
        updatedAt = reset.updated_at;
      }
    } else if (!BUILTIN_PET_BG_IDS.has(bgId)) {
      bgId = 'default';
    }
    return c.json({
      ok: true,
      data: { pet_background_id: bgId, updated_at: updatedAt },
    });
  });

  app.put('/api/settings/appearance', async (c) => {
    const parsed = UpdateUiAppearanceBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const nextId = parsed.data.pet_background_id.trim();
    if (nextId.startsWith('custom:')) {
      const uploadId = nextId.slice('custom:'.length);
      const record = deps.db.getUpload(uploadId);
      if (!record || record.purpose !== 'pet_background') {
        return c.json(
          { ok: false, error: { code: 'NOT_FOUND', message: 'Custom background upload not found' } },
          404
        );
      }
    } else if (!BUILTIN_PET_BG_IDS.has(nextId)) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid pet background id' } },
        400
      );
    }
    const saved = deps.db.setAppSetting('pet_background_id', nextId);
    return c.json({
      ok: true,
      data: { pet_background_id: saved.value, updated_at: saved.updated_at },
    });
  });

  return app;
}
