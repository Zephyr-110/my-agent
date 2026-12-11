import type { Context, Hono } from 'hono';
import {
  type Attachment,
  CreateSessionBodySchema,
  SendMessageBodySchema,
  SessionKindSchema,
} from '@my-agent/shared';
import { OWNER_ID } from '../../tenants/layout.js';
import { TOKEN_QUOTA_CODE, TokenQuotaError } from '../../tenants/quota.js';
import { readRequestJson, type TenantAppDeps } from '../auth-helpers.js';

const CreatePetSessionBodySchema = CreateSessionBodySchema.extend({
  kind: SessionKindSchema.default('pet'),
});

export function registerChatRoutes(app: Hono, deps: TenantAppDeps): void {
  function quotaFailure(c: Context) {
    try {
      deps.quota.assertAvailable();
    } catch (error) {
      if (!(error instanceof TokenQuotaError)) throw error;
      return c.json({ ok: false, error: { code: TOKEN_QUOTA_CODE, message: error.message } }, 429);
    }
  }

  app.get('/api/chat/sessions', (c) => {
    return c.json({ ok: true, data: deps.db.listSessions() });
  });

  app.post('/api/chat/sessions', async (c) => {
    const schema = deps.userId === OWNER_ID ? CreateSessionBodySchema : CreatePetSessionBodySchema;
    const parsed = schema.safeParse(await readRequestJson(c));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const kind = parsed.data.kind;
    if (deps.userId !== OWNER_ID && kind !== 'pet') {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only pet sessions are available' } }, 403);
    }
    const title =
      parsed.data.title ||
      (parsed.data.kind === 'pet' ? '电子宠物新会话' : '主机管家新对话');
    const session = deps.db.createSession({ kind, title });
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
    const parsed = SendMessageBodySchema.safeParse(await readRequestJson(c));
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

    const quotaError = quotaFailure(c);
    if (quotaError) return quotaError;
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
    const quotaError = deps.db.getTask(taskId) && quotaFailure(c);
    if (quotaError) return quotaError;
    const body = (await readRequestJson(c)) as { extra_turns?: number } | null;
    const extraTurns =
      typeof body?.extra_turns === 'number' && Number.isFinite(body.extra_turns)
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
    const quotaError = deps.db.getTask(taskId) && quotaFailure(c);
    if (quotaError) return quotaError;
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
}
