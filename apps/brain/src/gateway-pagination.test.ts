import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandClientLike } from './adapters/hand-client.js';
import { parseBoundedInt } from './gateway/routes/pagination.js';
import { bootstrapBrain, type BrainRuntimeContext } from './index.js';

const MASTER = 'pagination-test-master-token';

function createMockHand(etckeeperSpy: ReturnType<typeof vi.fn>): HandClientLike {
  return {
    async execShell() {
      return {
        req_id: 'req_sh',
        ok: true,
        requires_approval: false,
        data: { exit_code: 0, stdout: 'ok\n', stderr: '', duration_ms: 1, truncated: false },
      };
    },
    async sysMetrics() {
      return {
        cpu_percent: 5,
        memory_used_mb: 256,
        memory_total_mb: 2048,
        disk_used_gb: 5,
        disk_total_gb: 40,
        load_avg: [0.1, 0.1, 0.1],
        uptime_sec: 500,
        online: true,
      };
    },
    etckeeper: etckeeperSpy as HandClientLike['etckeeper'],
    async serviceStatus() {
      return { units: [] };
    },
    async serviceLogs(params) {
      return {
        unit: params.unit,
        lines_requested: params.lines ?? 50,
        line_count: 0,
        truncated: false,
        redacted: false,
        logs: '',
      };
    },
    async fileRead() {
      return { req_id: 'req_fr', ok: true, requires_approval: false, data: { content: '' } };
    },
  };
}

describe('parseBoundedInt and gateway pagination routes', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  function createBrain(etckeeperSpy = vi.fn().mockResolvedValue({
    req_id: 'req_etc',
    ok: true,
    requires_approval: false,
    data: { commits: [{ hash: 'abc1234', date: '2026-12-14', message: 'snapshot' }] },
  })): BrainRuntimeContext {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-pagination-'));
    const ctx = bootstrapBrain(
      {
        dataDir: dir,
        masterToken: MASTER,
        handHmacSecret: 'pagination-hmac-secret',
        brainEnvPath: path.join(dir, 'brain.env'),
        backupGitRemote: null,
        backupPassphrase: null,
      },
      createMockHand(etckeeperSpy)
    );
    cleanups.push(() => {
      ctx.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    return ctx;
  }

  it('parseBoundedInt falls back on missing, blank, or non-finite inputs and clamps valid integers', () => {
    expect(parseBoundedInt(undefined, 50, 1, 200)).toBe(50);
    expect(parseBoundedInt('', 50, 1, 200)).toBe(50);
    expect(parseBoundedInt('   ', 50, 1, 200)).toBe(50);
    expect(parseBoundedInt('abc', 50, 1, 200)).toBe(50);
    expect(parseBoundedInt('NaN', 30, 1, 100)).toBe(30);
    expect(parseBoundedInt('Infinity', 30, 1, 100)).toBe(30);
    expect(parseBoundedInt('-Infinity', 0, 0, 100)).toBe(0);
    expect(parseBoundedInt('1e309', 50, 1, 200)).toBe(50);

    expect(parseBoundedInt('0', 50, 1, 200)).toBe(1);
    expect(parseBoundedInt('-10', 50, 1, 200)).toBe(1);
    expect(parseBoundedInt('-10', 0, 0, 100)).toBe(0);
    expect(parseBoundedInt('999', 50, 1, 200)).toBe(200);
    expect(parseBoundedInt(' 25 ', 50, 1, 200)).toBe(25);
    expect(parseBoundedInt('12.9', 50, 1, 200)).toBe(12);
    expect(parseBoundedInt('0', 0, 0, Number.MAX_SAFE_INTEGER)).toBe(0);
  });

  it('handles ?limit=abc (and ?offset=abc) across all paginated routes using defaults without error', async () => {
    const etckeeperSpy = vi.fn().mockResolvedValue({
      req_id: 'req_etc',
      ok: true,
      requires_approval: false,
      data: { commits: [{ hash: 'abc1234', date: '2026-12-14', message: 'snapshot' }] },
    });
    const ctx = createBrain(etckeeperSpy);
    const authHeaders = { Authorization: `Bearer ${MASTER}` };

    const session = ctx.db.createSession({ kind: 'main', title: 'Pagination Session' });
    ctx.db.addMessage({ sessionId: session.id, role: 'user', content: 'hello' });
    ctx.db.addAuditLog({
      command: 'echo pagination-test',
      exitCode: 0,
      outputTail: 'pagination-test',
      durationMs: 5,
    });

    const listApprovalsSpy = vi.spyOn(ctx.db, 'listApprovals');
    const listMessagesSpy = vi.spyOn(ctx.db, 'listMessages');
    const listAuditLogsSpy = vi.spyOn(ctx.db, 'listAuditLogs');
    const listRecentTasksSpy = vi.spyOn(ctx.db, 'listRecentTasks');
    const listPetDraftsSpy = vi.spyOn(ctx.opsPetBridge, 'listPetDraftsForOps');
    const listScheduledSpy = vi.spyOn(ctx.scheduledTasks, 'listTasks');
    const listPetReviewsSpy = vi.spyOn(ctx.db, 'listPetDraftReviews');
    const listUploadsSpy = vi.spyOn(ctx.db, 'listUploads');

    const approvalsRes = await ctx.app.request('/api/approvals?limit=abc', { headers: authHeaders });
    expect(approvalsRes.status).toBe(200);
    expect(((await approvalsRes.json()) as { ok: boolean }).ok).toBe(true);
    expect(listApprovalsSpy).toHaveBeenCalledWith(undefined, 50);

    const messagesRes = await ctx.app.request(`/api/chat/sessions/${session.id}/messages?limit=abc`, {
      headers: authHeaders,
    });
    expect(messagesRes.status).toBe(200);
    const messagesJson = (await messagesRes.json()) as { ok: boolean; data: { messages: unknown[] } };
    expect(messagesJson.ok).toBe(true);
    expect(messagesJson.data.messages).toHaveLength(1);
    expect(listMessagesSpy).toHaveBeenCalledWith(session.id, 30, undefined);

    const auditRes = await ctx.app.request('/api/ops/audit-logs?limit=abc&offset=xyz', {
      headers: authHeaders,
    });
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as { ok: boolean; data: unknown[] };
    expect(auditJson.ok).toBe(true);
    expect(auditJson.data.length).toBeGreaterThanOrEqual(1);
    expect(listAuditLogsSpy).toHaveBeenCalledWith(50, 0);

    const tasksRes = await ctx.app.request('/api/ops/tasks?limit=abc', { headers: authHeaders });
    expect(tasksRes.status).toBe(200);
    expect(((await tasksRes.json()) as { ok: boolean }).ok).toBe(true);
    expect(listRecentTasksSpy).toHaveBeenCalledWith(30);

    const etcRes = await ctx.app.request('/api/ops/etckeeper/log?limit=abc', { headers: authHeaders });
    expect(etcRes.status).toBe(200);
    expect(((await etcRes.json()) as { ok: boolean }).ok).toBe(true);
    expect(etckeeperSpy).toHaveBeenCalledWith({ op: 'log', limit: 15 });

    const draftsRes = await ctx.app.request('/api/ops/pet-drafts?limit=abc', { headers: authHeaders });
    expect(draftsRes.status).toBe(200);
    expect(((await draftsRes.json()) as { ok: boolean }).ok).toBe(true);
    expect(listPetDraftsSpy).toHaveBeenCalledWith(undefined, 50);

    const schedRes = await ctx.app.request('/api/ops/scheduled-tasks?limit=abc', {
      headers: authHeaders,
    });
    expect(schedRes.status).toBe(200);
    expect(((await schedRes.json()) as { ok: boolean }).ok).toBe(true);
    expect(listScheduledSpy).toHaveBeenCalledWith({
      enabled: undefined,
      persona: undefined,
      limit: 100,
    });

    const reviewsRes = await ctx.app.request('/api/pet/reviews?limit=abc', { headers: authHeaders });
    expect(reviewsRes.status).toBe(200);
    expect(((await reviewsRes.json()) as { ok: boolean }).ok).toBe(true);
    expect(listPetReviewsSpy).toHaveBeenCalledWith(undefined, 50);

    const uploadsRes = await ctx.app.request('/api/uploads?limit=abc', { headers: authHeaders });
    expect(uploadsRes.status).toBe(200);
    expect(((await uploadsRes.json()) as { ok: boolean }).ok).toBe(true);
    expect(listUploadsSpy).toHaveBeenCalledWith(undefined, 50);
  });
});
