import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandClientLike } from './adapters/hand-client.js';
import { computeParamsSha256, verifyApprovalToken } from './approval/hmac.js';
import { type BrainRuntimeContext, bootstrapBrain } from './index.js';
import { DEFAULT_ETCKEEPER_LOG_LIMIT } from './ops/ops-tools.js';

function createTempBrainWithMockHand(
  hand: HandClientLike
): {
  ctx: BrainRuntimeContext;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-etckeeper-log-'));
  const ctx = bootstrapBrain(
    {
      dataDir: dir,
      dbPath: path.join(dir, 'agent.db'),
      memoriesDir: path.join(dir, 'memories'),
      skillsDir: path.join(dir, 'skills'),
      mediaTmpDir: path.join(dir, 'media_tmp'),
      uploadsDir: path.join(dir, 'uploads'),
      outboxDir: path.join(dir, 'outbox'),
      backupDir: path.join(dir, 'backups'),
      brainEnvPath: path.join(dir, 'brain.env'),
      masterToken: 'etckeeper-test-token',
      handHmacSecret: 'etckeeper-hmac-secret',
    },
    hand
  );
  return {
    ctx,
    cleanup: () => {
      ctx.heartbeat.stop();
      ctx.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeBaseMockHand(
  etckeeperImpl: HandClientLike['etckeeper']
): HandClientLike {
  return {
    async execShell() {
      return {
        req_id: 'req_sh',
        ok: true,
        requires_approval: false,
        data: { exit_code: 0, stdout: '', stderr: '', duration_ms: 1, truncated: false },
      };
    },
    async sysMetrics() {
      return {
        cpu_percent: 5,
        memory_used_mb: 512,
        memory_total_mb: 4096,
        disk_used_gb: 8,
        disk_total_gb: 40,
        load_avg: [0.1, 0.1, 0.1],
        uptime_sec: 1000,
        online: true,
      };
    },
    etckeeper: etckeeperImpl,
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

describe('Batch 2 Item 3: Read-only etckeeper_log ops tool', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('matches the same params_sha256 vectors as Rust hand', () => {
    const vectors = JSON.parse(fs.readFileSync(
      new URL('../../../packages/shared/test-fixtures/approval-params.json', import.meta.url),
      'utf8'
    )) as Array<{ name: string; params: Record<string, unknown>; sha256: string }>;
    for (const { name, params, sha256 } of vectors) {
      expect(computeParamsSha256(params), name).toBe(sha256);
    }
  });

  it.each(['approve', 'reject'] as const)('waits for owner L3 %s before resuming the rollback task', async (decision) => {
    const etckeeper = vi.fn<HandClientLike['etckeeper']>().mockResolvedValue({
      id: 'rollback', ok: true, requires_approval: false, data: { exit_code: 0 }, error: null,
    });
    const { ctx, cleanup } = createTempBrainWithMockHand(makeBaseMockHand(etckeeper));
    cleanups.push(cleanup);
    const commitHash = '12ab34cd';
    const params = { op: 'rollback', commit_hash: commitHash };
    ctx.llm.hasConfiguredRole = () => true;
    let step = 0;
    ctx.llm.streamSingleStep = async () => ({
      text: step === 0 ? '' : 'Done',
      toolCalls: step++ === 0 ? [{
        toolCallId: 'tc_rollback', toolName: 'etckeeper_rollback', input: { commit_hash: commitHash },
      }] : [],
      providerId: 'mock',
      modelId: 'mock',
    });
    const session = ctx.db.createSession({ kind: 'main', title: 'Rollback' });
    const { taskId } = ctx.runtime.enqueueUserMessage({
      sessionId: session.id, content: 'Request /etc rollback', deferExecution: true,
    });
    await ctx.runtime.executeTask(taskId);

    const [approval] = ctx.db.listApprovals();
    expect(approval).toMatchObject({
      task_id: taskId, risk_level: 'L3', status: 'PENDING', params_sha256: computeParamsSha256(params),
    });
    expect(ctx.db.getTask(taskId)?.status).toBe('WAITING_APPROVAL');
    expect(etckeeper).toHaveBeenCalledTimes(0);

    const decided = await ctx.app.request(`/api/approvals/${approval!.id}/decide`, {
      method: 'POST',
      headers: { Authorization: 'Bearer etckeeper-test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    expect(decided.status).toBe(200);
    await vi.waitFor(() => expect(ctx.db.getTask(taskId)?.status).toBe('COMPLETED'));
    expect(ctx.db.getApproval(approval!.id)?.params_sha256).toBe(approval!.params_sha256);
    if (decision === 'approve') {
      expect(etckeeper).toHaveBeenCalledTimes(1);
      expect(etckeeper).toHaveBeenCalledWith(params, expect.objectContaining({ taskId, approvalId: approval!.id }));
      const token = etckeeper.mock.calls[0]![1]!.approvalToken!;
      expect(verifyApprovalToken({
        secret: 'etckeeper-hmac-secret', token, expectedAction: 'backup.etckeeper', params,
      })).toMatchObject({ ok: true, payload: { params_sha256: approval!.params_sha256 } });
    } else {
      expect(etckeeper).toHaveBeenCalledTimes(0);
    }
  });

  it('uses the same L3 flow for console rollback and binds an approved edit to the executed params', async () => {
    const etckeeper = vi.fn<HandClientLike['etckeeper']>().mockResolvedValue({
      id: 'rollback', ok: true, requires_approval: false, data: { exit_code: 0 }, error: null,
    });
    const { ctx, cleanup } = createTempBrainWithMockHand(makeBaseMockHand(etckeeper));
    cleanups.push(cleanup);
    const post = (url: string, body: unknown) => ctx.app.request(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer etckeeper-test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await post('/api/ops/etckeeper/rollback', { reason: 'Restore the last snapshot' });
    expect(result.status).toBe(202);
    const { data: { approval } } = await result.json();
    expect(approval).toMatchObject({
      risk_level: 'L3', status: 'PENDING', params_sha256: computeParamsSha256({ op: 'rollback' }),
    });
    expect(etckeeper).toHaveBeenCalledTimes(0);

    const url = `/api/approvals/${approval.id}/decide`;
    const invalid = await post(url, { decision: 'edit_and_approve', edited_payload: { text: 'invalid target' } });
    expect(invalid.status).toBe(400);
    expect(ctx.db.getApproval(approval.id)?.status).toBe('PENDING');
    expect(etckeeper).toHaveBeenCalledTimes(0);

    const edited = await post(url, {
      decision: 'edit_and_approve', edited_payload: { text: 'etckeeper rollback 1234abcd' },
    });
    expect(edited.status).toBe(200);
    const params = { op: 'rollback', commit_hash: '1234abcd' };
    const hash = computeParamsSha256(params);
    expect(ctx.db.getApproval(approval.id)).toMatchObject({
      status: 'EDITED', payload: { params }, params_sha256: hash,
    });
    expect(etckeeper).toHaveBeenCalledExactlyOnceWith(params, expect.objectContaining({ approvalId: approval.id }));
    expect(verifyApprovalToken({
      secret: 'etckeeper-hmac-secret', token: etckeeper.mock.calls[0]![1]!.approvalToken!,
      expectedAction: 'backup.etckeeper', params,
    })).toMatchObject({ ok: true, payload: { params_sha256: hash } });
  });

  it('calls hand.etckeeper with op="log" and default/custom limit, shapes commit list, and requires no L3 approval', async () => {
    const receivedCalls: Array<{
      params: Parameters<HandClientLike['etckeeper']>[0];
      opts: Parameters<HandClientLike['etckeeper']>[1];
    }> = [];

    const mockCommits = [
      {
        hash: 'cb79517',
        date: '2026-12-10 12:05:00 +0800',
        message: 'ai: rollback /etc to c206a9eb0aebc5ed718d659ad199b672a06c1540',
      },
      {
        hash: 'c206a9e',
        date: '2026-12-10 11:40:00 +0800',
        message: 'Initial commit',
      },
    ];

    const hand = makeBaseMockHand(async (params, opts) => {
      receivedCalls.push({ params, opts });
      return {
        req_id: 'req_etc_log',
        ok: true,
        requires_approval: false,
        data: {
          op: 'log',
          exit_code: 0,
          commits: mockCommits,
          stdout: 'cb79517|2026-12-10 12:05:00 +0800|ai: rollback /etc to c206a9eb...',
          stderr: '',
        },
      };
    });

    const { ctx, cleanup } = createTempBrainWithMockHand(hand);
    cleanups.push(cleanup);

    let step = 0;
    const seenToolResults: unknown[] = [];
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (_role, opts) => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [
            { toolCallId: 'tc_log_default', toolName: 'etckeeper_log', input: {} },
            { toolCallId: 'tc_log_custom', toolName: 'etckeeper_log', input: { limit: 5 } },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      const toolMsg = opts.messages.find((m) => m.role === 'tool');
      if (toolMsg && Array.isArray(toolMsg.content)) {
        for (const part of toolMsg.content as Array<{ output?: { value?: unknown } }>) {
          seenToolResults.push(part.output?.value);
        }
      }
      return {
        text: '最近一次 /etc 提交为 cb79517（ai: rollback /etc to c206a9eb0aebc5ed718d659ad199b672a06c1540）。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const sess = ctx.db.createSession({ kind: 'main', title: 'etckeeper log 检查' });
    const enq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '查看最近 /etc etckeeper 提交记录',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(enq.taskId);

    const task = ctx.db.getTask(enq.taskId)!;
    expect(task.status).toBe('COMPLETED');
    expect(ctx.db.listApprovals()).toHaveLength(0);

    // Verify parameters passed to ops-hand
    expect(receivedCalls).toHaveLength(2);
    expect(receivedCalls[0]!.params).toEqual({
      op: 'log',
      limit: DEFAULT_ETCKEEPER_LOG_LIMIT,
    });
    expect(receivedCalls[0]!.opts?.taskId).toBe(enq.taskId);
    expect(receivedCalls[1]!.params).toEqual({ op: 'log', limit: 5 });

    // Verify shaped return payload
    expect(seenToolResults).toHaveLength(2);
    expect(seenToolResults[0]).toEqual({
      op: 'log',
      limit: DEFAULT_ETCKEEPER_LOG_LIMIT,
      count: 2,
      commits: mockCommits,
      exit_code: 0,
    });
    expect(seenToolResults[1]).toEqual({
      op: 'log',
      limit: 5,
      count: 2,
      commits: mockCommits,
      exit_code: 0,
    });
  });

  it('scopes all etckeeper tools to ops sessions and surfaces log errors cleanly', async () => {
    const hand = makeBaseMockHand(async () => ({
      req_id: 'req_err',
      ok: false,
      requires_approval: false,
      error: { code: 'EXEC_FAILED', message: 'etckeeper repository not initialized' },
    }));

    const { ctx, cleanup } = createTempBrainWithMockHand(hand);
    cleanups.push(cleanup);

    const seenToolNames: Record<string, string[]> = {};
    let opsStep = 0;
    let capturedErrorResult: unknown = null;

    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (role, opts) => {
      seenToolNames[role] = Object.keys(opts.tools ?? {});
      if (role === 'main_ops') {
        opsStep += 1;
        if (opsStep === 1) {
          return {
            text: '',
            toolCalls: [{ toolCallId: 'tc_log_err', toolName: 'etckeeper_log', input: { limit: 3 } }],
            providerId: 'mock',
            modelId: 'mock',
          };
        }
        const toolMsg = opts.messages.find((m) => m.role === 'tool');
        if (toolMsg && Array.isArray(toolMsg.content)) {
          capturedErrorResult = (toolMsg.content[0] as { output?: { value?: unknown } })?.output
            ?.value;
        }
      }
      return {
        text: 'done',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const opsSess = ctx.db.createSession({ kind: 'main', title: 'ops scope' });
    const opsEnq = ctx.runtime.enqueueUserMessage({
      sessionId: opsSess.id,
      content: '查 etckeeper log',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(opsEnq.taskId);

    const petSess = ctx.db.createSession({ kind: 'pet', title: 'pet scope' });
    const petEnq = ctx.runtime.enqueueUserMessage({
      sessionId: petSess.id,
      content: '你好抠抠',
      mode: 'pet_social',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(petEnq.taskId);

    expect(seenToolNames.main_ops).toContain('etckeeper_log');
    expect(seenToolNames.main_ops).toContain('etckeeper_commit');
    expect(seenToolNames.main_ops).toContain('etckeeper_rollback');
    expect(seenToolNames.pet_social).not.toContain('etckeeper_log');
    expect(seenToolNames.pet_social).not.toContain('etckeeper_commit');
    expect(seenToolNames.pet_social).not.toContain('etckeeper_rollback');

    expect(capturedErrorResult).toEqual({
      error: 'EXEC_FAILED: etckeeper repository not initialized',
    });
  });
});
