import type { Hono } from 'hono';
import { type ApprovalStatus, DecideApprovalBodySchema } from '@my-agent/shared';
import { ZodError } from 'zod';
import { readRequestJson, type BrainAppDeps } from '../auth-helpers.js';
import { parseBoundedInt } from './pagination.js';

export function registerApprovalRoutes(app: Hono, deps: BrainAppDeps): void {
  app.get('/api/approvals', (c) => {
    const status = c.req.query('status') as ApprovalStatus | undefined;
    const limit = parseBoundedInt(c.req.query('limit'), 50, 1, 200);
    const approvals = deps.db.listApprovals(status || undefined, limit);
    return c.json({ ok: true, data: approvals });
  });

  app.get('/api/approvals/:id', (c) => {
    const id = c.req.param('id');
    const approval = deps.db.getApproval(id);
    if (!approval) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Approval not found' } },
        404
      );
    }
    return c.json({ ok: true, data: { ...approval, execution: deps.db.getApprovalExecution(id) } });
  });

  app.post('/api/approvals/:id/decide', async (c) => {
    const id = c.req.param('id');
    const parsed = DecideApprovalBodySchema.safeParse(await readRequestJson(c));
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
      if (err instanceof ZodError) {
        return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: err.message } }, 400);
      }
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
}
