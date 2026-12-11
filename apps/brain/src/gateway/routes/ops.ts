import type { Hono } from 'hono';
import {
  EtckeeperRollbackBodySchema,
  OpsDailyNoteBodySchema,
  type PetDraftReviewStatus,
  ReviewPetDraftBodySchema,
  ScheduledTaskPersonaSchema,
} from '@my-agent/shared';
import { buildOpsRollbackApprovalCopy } from '../../approval/copy.js';
import { computeParamsSha256 } from '../../approval/hmac.js';
import { runNightlyDreaming } from '../../memory/dreaming.js';
import { readRequestJson, type BrainAppDeps } from '../auth-helpers.js';

export function registerOpsRoutes(app: Hono, deps: BrainAppDeps): void {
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
      const data = resp.data as
        | { commits?: Array<{ hash: string; date: string; message: string }> }
        | null;
      return c.json({ ok: true, data: data?.commits ?? [] });
    } catch {
      return c.json({ ok: true, data: [] });
    }
  });

  app.post('/api/ops/etckeeper/rollback', async (c) => {
    const parsed = EtckeeperRollbackBodySchema.safeParse(await readRequestJson(c));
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
    const copy = buildOpsRollbackApprovalCopy({
      commitHash: parsed.data.commit_hash,
      reason: parsed.data.reason,
    });
    const approval = await deps.approvals.createPending({
      category: 'ops_shell',
      riskLevel: 'L3',
      title: `/etc 配置回滚 (${parsed.data.commit_hash ?? 'HEAD~1'})`,
      summary: copy.summary,
      suggestion: copy.suggestion,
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
    const parsed = OpsDailyNoteBodySchema.safeParse(await readRequestJson(c));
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
    const { drafts, total, pending_total } = deps.opsPetBridge.listPetDraftsForOps(status || undefined, limit);
    return c.json({ ok: true, data: drafts, total, pending_total });
  });

  app.post('/api/ops/pet-drafts/:postId/review', async (c) => {
    const postId = c.req.param('postId');
    const parsed = ReviewPetDraftBodySchema.safeParse(await readRequestJson(c));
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

  // --- 2.4d Nightly Memory Consolidation & Ops Backup ---
  app.post('/api/ops/trigger-dream', async (c) => {
    const result = await runNightlyDreaming({
      db: deps.db,
      vault: deps.vault,
      llm: deps.llm,
      backup: deps.backup,
    });
    return c.json({ ok: true, data: result });
  });

  // --- 2.4e Scheduled Prompt Tasks (Read-Only List API for future UI mounting) ---
  app.get('/api/ops/scheduled-tasks', (c) => {
    const enabledRaw = c.req.query('enabled');
    const enabled =
      enabledRaw === 'true' || enabledRaw === '1'
        ? true
        : enabledRaw === 'false' || enabledRaw === '0'
          ? false
          : undefined;
    const personaRaw = c.req.query('persona');
    let persona: 'ops' | 'pet' | undefined;
    if (personaRaw) {
      const parsed = ScheduledTaskPersonaSchema.safeParse(personaRaw);
      if (!parsed.success) {
        return c.json(
          { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid persona filter' } },
          400
        );
      }
      persona = parsed.data;
    }
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 100)));
    const tasks = deps.scheduledTasks.listTasks({ enabled, persona, limit });
    return c.json({ ok: true, data: tasks });
  });
}
