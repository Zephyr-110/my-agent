import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskDtoSchema, type WsServerEvent } from '@my-agent/shared';
import type { HandClientLike } from './adapters/hand-client.js';
import { extractStepTokenUsage, LlmRouter } from './adapters/llm.js';
import { loadConfig } from './config.js';
import { bootstrapBrain, type BrainRuntimeContext } from './index.js';
import { AgentDatabase } from './memory/db.js';
import { TokenQuota } from './tenants/quota.js';

const MASTER = 'ops-tasks-master-token';

function createMockHand(overrides?: Partial<HandClientLike>): HandClientLike {
  return {
    async execShell() {
      return {
        req_id: 'req_sh',
        ok: true,
        requires_approval: false,
        data: { exit_code: 0, stdout: 'ok\n', stderr: '', duration_ms: 4, truncated: false },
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
    async etckeeper() {
      return { req_id: 'req_etc', ok: true, requires_approval: false, data: { commits: [] } };
    },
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
    ...overrides,
  };
}

describe('Ticket A: Background task observability & spawn_task writeback', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    vi.restoreAllMocks();
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  function createBrain(handOverrides?: Partial<HandClientLike>): BrainRuntimeContext {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-ops-tasks-'));
    const ctx = bootstrapBrain(
      {
        dataDir: dir,
        masterToken: MASTER,
        handHmacSecret: 'ops-tasks-hmac-secret',
        brainEnvPath: path.join(dir, 'brain.env'),
        backupGitRemote: null,
        backupPassphrase: null,
      },
      createMockHand(handOverrides)
    );
    cleanups.push(() => {
      ctx.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    return ctx;
  }

  it('1) idempotently migrates legacy tasks table missing usage/duration columns and clamps listRecentTasks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-legacy-tasks-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const dbPath = path.join(dir, 'legacy.db');

    // Legacy schema WITHOUT prompt_tokens, completion_tokens, duration_ms
    const raw = new Database(dbPath);
    raw.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('main', 'subagent', 'pet', 'heartbeat')),
        title TEXT NOT NULL,
        summary TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        parent_task_id TEXT,
        mode TEXT NOT NULL CHECK (mode IN ('ops', 'assistant', 'pet_social', 'dream')),
        goal TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('PENDING', 'RUNNING', 'WAITING_APPROVAL', 'WAITING_CONTINUE', 'COMPLETED', 'FAILED', 'ABORTED')
        ),
        step_count INTEGER NOT NULL DEFAULT 0,
        max_steps INTEGER NOT NULL DEFAULT 30,
        last_error_sig TEXT,
        same_error_count INTEGER NOT NULL DEFAULT 0,
        checkpoint_json TEXT,
        result_summary TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO sessions VALUES ('ses_old', 'main', 'Legacy Session', NULL, 1000, 1000);
      INSERT INTO tasks VALUES (
        'tsk_old', 'ses_old', NULL, 'ops', 'old goal', 'COMPLETED',
        2, 30, NULL, 0, NULL, 'legacy ok', 1000, 1000
      );
    `);
    raw.close();

    const db1 = new AgentDatabase(dbPath);
    const cols = db1.sqlite.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>;
    const colNames = cols.map((c) => c.name);
    expect(colNames).toContain('prompt_tokens');
    expect(colNames).toContain('completion_tokens');
    expect(colNames).toContain('cache_read_tokens');
    expect(colNames).toContain('cache_write_tokens');
    expect(colNames).toContain('duration_ms');

    const legacyRow = db1.getTask('tsk_old');
    expect(legacyRow).toMatchObject({
      id: 'tsk_old',
      result_summary: 'legacy ok',
      prompt_tokens: null,
      completion_tokens: null,
      cache_read_tokens: null,
      cache_write_tokens: null,
      duration_ms: null,
    });

    const updated = db1.updateTask('tsk_old', {
      prompt_tokens: 150,
      completion_tokens: 45,
      duration_ms: 820,
    });
    expect(updated).toMatchObject({
      prompt_tokens: 150,
      completion_tokens: 45,
      duration_ms: 820,
    });
    db1.close();

    // Re-opening must be idempotent and retain existing data
    const db2 = new AgentDatabase(dbPath);
    try {
      expect(db2.getTask('tsk_old')).toMatchObject({
        prompt_tokens: 150,
        completion_tokens: 45,
        duration_ms: 820,
      });

      // Add extra tasks to verify ordering and clamping
      db2.createTask({ id: 'tsk_new_1', sessionId: 'ses_old', mode: 'ops', goal: 'g1', maxSteps: 10 });
      db2.createTask({ id: 'tsk_new_2', sessionId: 'ses_old', mode: 'ops', goal: 'g2', maxSteps: 10 });

      const recentAll = db2.listRecentTasks();
      expect(recentAll.map((t) => t.id)).toEqual(['tsk_new_2', 'tsk_new_1', 'tsk_old']);
      expect(db2.listRecentTasks(0)).toHaveLength(1);
      expect(db2.listRecentTasks(-10)).toHaveLength(1);
      expect(db2.listRecentTasks(500)).toHaveLength(3);
    } finally {
      db2.close();
    }
  });

  it('2) extractStepTokenUsage and LlmRouter.streamSingleStep return usage for owner (no quota) and still bill tenant quota', async () => {
    expect(extractStepTokenUsage({ inputTokens: 120, outputTokens: 45 })).toEqual({
      promptTokens: 120,
      completionTokens: 45,
    });
    expect(extractStepTokenUsage({ promptTokens: 80, completionTokens: 20 })).toEqual({
      promptTokens: 80,
      completionTokens: 20,
    });
    expect(extractStepTokenUsage({ raw: { prompt_tokens: 30, completion_tokens: 10 } })).toEqual({
      promptTokens: 30,
      completionTokens: 10,
    });
    expect(extractStepTokenUsage(undefined)).toBeUndefined();
    expect(extractStepTokenUsage({})).toBeUndefined();

    const makeMockModel = (inputTotal: number, outputTotal: number) =>
      new MockLanguageModelV3({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start', id: 'txt_1' },
              { type: 'text-delta', id: 'txt_1', delta: 'hello' },
              { type: 'text-end', id: 'txt_1' },
              {
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: {
                  inputTokens: { total: inputTotal, noCache: inputTotal, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: outputTotal, text: outputTotal, reasoning: 0 },
                },
              },
            ],
          }),
        }),
      });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-llm-usage-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const db = new AgentDatabase(path.join(dir, 'agent.db'));
    cleanups.push(() => db.close());
    const config = loadConfig({ dataDir: dir, brainEnvPath: path.join(dir, 'brain.env') });

    // Owner router (no quota): usage MUST still be returned from streamSingleStep
    const ownerLlm = new LlmRouter(db, config);
    ownerLlm.resolveRoleTargets = () => [
      {
        model: makeMockModel(111, 29),
        providerId: 'mock',
        modelId: 'mock-model',
        protocol: 'openai-compatible',
        supportsVision: false,
        visionMode: 'auto',
      },
    ];
    const ownerStep = await ownerLlm.streamSingleStep('main_ops', {
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: {},
    });
    expect(ownerStep.text).toBe('hello');
    expect(ownerStep.usage).toEqual({
      promptTokens: 111,
      completionTokens: 29,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });

    // Tenant router (with quota): returns usage AND bills TokenQuota via withUsage
    const quota = new TokenQuota(db, 'usr_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const tenantLlm = new LlmRouter(db, config, quota);
    tenantLlm.resolveRoleTargets = () => [
      {
        model: makeMockModel(200, 50),
        providerId: 'mock',
        modelId: 'mock-model',
        protocol: 'openai-compatible',
        supportsVision: false,
        visionMode: 'auto',
      },
    ];
    const tenantStep = await tenantLlm.streamSingleStep('pet_social', {
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: {},
    });
    expect(tenantStep.usage).toEqual({
      promptTokens: 200,
      completionTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    expect(quota.status().used_tokens).toBe(250);
  });

  it('3) RuntimeEngine.executeTask accumulates step tokens and writes prompt_tokens, completion_tokens, duration_ms across exit states', async () => {
    const ctx = createBrain({
      async execShell(_params, opts) {
        if (!opts?.approvalToken) {
          return {
            req_id: 'req_l3',
            ok: false,
            requires_approval: true,
            error: { code: 'APPROVAL_REQUIRED', message: 'needs approval', rule: 'systemctl_restart' },
          };
        }
        return {
          req_id: 'req_ok',
          ok: true,
          requires_approval: false,
          data: { exit_code: 0, stdout: 'ok', stderr: '', duration_ms: 2, truncated: false },
        };
      },
    });

    // 3a. Multi-step COMPLETED task (step 1 has usage, step 2 omits usage, step 3 has usage)
    ctx.llm.hasConfiguredRole = () => true;
    let step = 0;
    ctx.llm.streamSingleStep = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [{ toolCallId: 'tc_1', toolName: 'read_memory', input: { path: 'INDEX.md' } }],
          usage: { promptTokens: 120, completionTokens: 40 },
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      if (step === 2) {
        return {
          text: '',
          toolCalls: [{ toolCallId: 'tc_2', toolName: 'get_sys_metrics', input: {} }],
          // Deliberately omit usage — must add 0 and never throw
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: '全部检查完成。',
        toolCalls: [],
        usage: { promptTokens: 85, completionTokens: 35 },
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const sess = ctx.db.createSession({ kind: 'main', title: 'Usage accumulation' });
    const enq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '检查系统状态',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(enq.taskId);

    const completed = ctx.db.getTask(enq.taskId)!;
    expect(completed.status).toBe('COMPLETED');
    expect(completed.prompt_tokens).toBe(205);
    expect(completed.completion_tokens).toBe(75);
    expect(typeof completed.duration_ms).toBe('number');
    expect(completed.duration_ms!).toBeGreaterThanOrEqual(0);

    // 3b. WAITING_APPROVAL exit persists accumulated tokens + duration_ms
    ctx.llm.streamSingleStep = async () => ({
      text: '',
      toolCalls: [{ toolCallId: 'tc_l3', toolName: 'exec_shell', input: { command: 'systemctl restart caddy' } }],
      usage: { promptTokens: 60, completionTokens: 15 },
      providerId: 'mock',
      modelId: 'mock',
    });
    const apprEnq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '重启 caddy',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(apprEnq.taskId);
    const waitingAppr = ctx.db.getTask(apprEnq.taskId)!;
    expect(waitingAppr.status).toBe('WAITING_APPROVAL');
    expect(waitingAppr.prompt_tokens).toBe(60);
    expect(waitingAppr.completion_tokens).toBe(15);
    expect(waitingAppr.duration_ms).toBeGreaterThanOrEqual(0);

    // 3c. WAITING_CONTINUE exit persists accumulated tokens (including summary step) + duration_ms
    let capStep = 0;
    ctx.llm.streamSingleStep = async () => {
      capStep += 1;
      if (capStep === 1) {
        return {
          text: '',
          toolCalls: [{ toolCallId: 'tc_cap', toolName: 'get_sys_metrics', input: {} }],
          usage: { promptTokens: 50, completionTokens: 12 },
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: '已达轮次上限阶段总结。',
        toolCalls: [],
        usage: { promptTokens: 30, completionTokens: 18 },
        providerId: 'mock',
        modelId: 'mock',
      };
    };
    const capEnq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '长任务测试',
      maxStepsOverride: 1,
      deferExecution: true,
    });
    await ctx.runtime.executeTask(capEnq.taskId);
    const waitingCont = ctx.db.getTask(capEnq.taskId)!;
    expect(waitingCont.status).toBe('WAITING_CONTINUE');
    expect(waitingCont.prompt_tokens).toBe(80);
    expect(waitingCont.completion_tokens).toBe(30);
    expect(waitingCont.duration_ms).toBeGreaterThanOrEqual(0);

    // 3d. FAILED exit persists accumulated tokens + duration_ms
    let failStep = 0;
    ctx.llm.streamSingleStep = async () => {
      failStep += 1;
      if (failStep === 1) {
        return {
          text: '',
          toolCalls: [{ toolCallId: 'tc_fail_1', toolName: 'get_sys_metrics', input: {} }],
          usage: { promptTokens: 40, completionTokens: 10 },
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      throw new Error('Upstream 503');
    };
    const failEnq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '触发失败',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(failEnq.taskId);
    const failed = ctx.db.getTask(failEnq.taskId)!;
    expect(failed.status).toBe('FAILED');
    expect(failed.prompt_tokens).toBe(40);
    expect(failed.completion_tokens).toBe(10);
    expect(failed.duration_ms).toBeGreaterThanOrEqual(0);

    // 3e. ABORTED exit via POST /api/ops/tasks/:id/abort while RUNNING persists prior step tokens + duration_ms
    let abortStep = 0;
    let resolveStep2Started!: () => void;
    const step2Started = new Promise<void>((r) => {
      resolveStep2Started = r;
    });
    ctx.llm.streamSingleStep = async (_role, opts) => {
      abortStep += 1;
      if (abortStep === 1) {
        opts.onTextDelta?.('开始检查。');
        return {
          text: '开始检查。',
          toolCalls: [{ toolCallId: 'tc_abt_1', toolName: 'get_sys_metrics', input: {} }],
          usage: { promptTokens: 33, completionTokens: 11 },
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      opts.onTextDelta?.('当前');
      opts.onTextDelta?.('负载为');
      resolveStep2Started();
      return await new Promise((_resolve, reject) => {
        opts.abortSignal?.addEventListener('abort', () => reject(new Error('TASK_ABORTED')), {
          once: true,
        });
      });
    };
    const abtEnq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '触发运行中中止',
      deferExecution: true,
    });
    const execPromise = ctx.runtime.executeTask(abtEnq.taskId);
    await step2Started;
    const abortRes = await ctx.app.request(`/api/ops/tasks/${abtEnq.taskId}/abort`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(abortRes.status).toBe(200);
    await execPromise;
    const aborted = ctx.db.getTask(abtEnq.taskId)!;
    expect(aborted.status).toBe('ABORTED');
    expect(aborted.result_summary).toBe('Task aborted by user');
    expect(aborted.prompt_tokens).toBe(33);
    expect(aborted.completion_tokens).toBe(11);
    expect(aborted.duration_ms).toBeGreaterThanOrEqual(0);
    ctx.runtime.abortTask(abtEnq.taskId);
    const interrupted = ctx.db.listMessages(sess.id).filter((message) => message.content.startsWith('[已中断]'));
    expect(interrupted).toHaveLength(1);
    expect(interrupted[0]).toMatchObject({
      role: 'assistant',
      content: '[已中断] 开始检查。当前负载为',
      tool_calls: [{ tool: 'get_sys_metrics', input: {}, status: 'completed', summary: expect.any(String) }],
    });

    let history: unknown;
    ctx.llm.streamSingleStep = async (_role, opts) => {
      history = opts.messages;
      return { text: '继续检查。', toolCalls: [], providerId: 'mock', modelId: 'mock' };
    };
    const next = ctx.runtime.enqueueUserMessage({ sessionId: sess.id, content: '接着说', deferExecution: true });
    await ctx.runtime.executeTask(next.taskId);
    expect(history).toContainEqual({
      role: 'assistant',
      content: '[已中断] 开始检查。当前负载为\nget_sys_metrics: completed',
    });
  });

  it('keeps only completed tools when a stream returns normally after abort', async () => {
    const ctx = createBrain();
    ctx.llm.hasConfiguredRole = () => true;
    const { taskId } = ctx.runtime.enqueueUserMessage({ sessionId: 'sess_main', content: '检查', deferExecution: true });
    let step = 0;
    ctx.llm.streamSingleStep = async (_role, opts) => {
      if (++step === 1) {
        return {
          text: '', providerId: 'mock', modelId: 'mock',
          toolCalls: [{ toolCallId: 'metrics', toolName: 'get_sys_metrics', input: {} }],
        };
      }
      ctx.runtime.abortTask(taskId);
      opts.onTextDelta?.('late delta');
      return { text: 'late result', toolCalls: [], providerId: 'mock', modelId: 'mock' };
    };
    await ctx.runtime.executeTask(taskId);
    expect(ctx.db.getTask(taskId)?.status).toBe('ABORTED');
    expect(ctx.db.listMessages('sess_main').filter((message) => message.role === 'assistant')).toMatchObject([
      { content: '[已中断]', tool_calls: [{ tool: 'get_sys_metrics', status: 'completed' }] },
    ]);
  });

  it('preserves streamed progress but not unexecuted calls when aborting an approval pause', async () => {
    const ctx = createBrain({
      async execShell() {
        return {
          req_id: 'req_l3', ok: false, requires_approval: true,
          error: { code: 'APPROVAL_REQUIRED', message: 'needs approval', rule: 'systemctl_restart' },
        };
      },
    });
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (_role, opts) => {
      opts.onTextDelta?.('检查中');
      return {
        text: '检查中', providerId: 'mock', modelId: 'mock',
        toolCalls: [
          { toolCallId: 'metrics', toolName: 'get_sys_metrics', input: {} },
          { toolCallId: 'pending', toolName: 'exec_shell', input: { command: 'systemctl restart caddy' } },
        ],
      };
    };
    const { taskId } = ctx.runtime.enqueueUserMessage({ sessionId: 'sess_main', content: '检查', deferExecution: true });
    await ctx.runtime.executeTask(taskId);
    expect(ctx.db.getTask(taskId)?.status).toBe('WAITING_APPROVAL');
    expect(ctx.runtime.abortTask(taskId)?.status).toBe('ABORTED');
    expect(ctx.db.listMessages('sess_main').filter((message) => message.role === 'assistant')).toMatchObject([
      { content: '[已中断] 检查中', tool_calls: [{ tool: 'get_sys_metrics', status: 'completed' }] },
    ]);
  });

  it('4) enforces owner auth on GET /api/ops/tasks and POST /api/ops/tasks/:id/abort (clamping, WAITING_CONTINUE abort, 404, idempotency)', async () => {
    const ctx = createBrain();

    // Unauthenticated requests -> 401
    expect((await ctx.app.request('/api/ops/tasks')).status).toBe(401);
    expect((await ctx.app.request('/api/ops/tasks/tsk_x/abort', { method: 'POST' })).status).toBe(401);

    // Register a non-owner tenant user and verify /api/ops/tasks* is denied
    const inv = await ctx.app.request('/api/admin/invites', {
      method: 'POST',
      headers: { Authorization: `Bearer ${MASTER}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const code = ((await inv.json()) as { data: { code: string } }).data.code;
    const reg = await ctx.app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'tenant_obs', password: 'strong-password-123', invite_code: code }),
    });
    expect(reg.status).toBe(201);
    const tenantToken = ((await reg.json()) as { data: { session_token: string } }).data.session_token;

    const tenantListResp = await ctx.app.request('/api/ops/tasks', {
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    expect(tenantListResp.status).toBe(404);
    const tenantAbortResp = await ctx.app.request('/api/ops/tasks/tsk_any/abort', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    expect(tenantAbortResp.status).toBe(404);

    // Owner populates tasks including WAITING_CONTINUE and COMPLETED
    const sess = ctx.db.createSession({ kind: 'main', title: 'Ops API session' });
    const tDone = ctx.db.createTask({ sessionId: sess.id, mode: 'ops', goal: 'done task', maxSteps: 10 });
    ctx.db.updateTask(tDone.id, {
      status: 'COMPLETED',
      result_summary: 'all good',
      prompt_tokens: 90,
      completion_tokens: 20,
      duration_ms: 350,
    });
    const tWaitCont = ctx.db.createTask({
      sessionId: sess.id,
      mode: 'ops',
      goal: 'waiting continue task',
      maxSteps: 1,
      status: 'WAITING_CONTINUE',
    });
    ctx.db.updateTask(tWaitCont.id, {
      status: 'WAITING_CONTINUE',
      checkpoint_json: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], stepLimitReached: true }),
      result_summary: 'paused at cap',
      prompt_tokens: 45,
      completion_tokens: 15,
      duration_ms: 210,
    });
    const tPending = ctx.db.createTask({
      sessionId: sess.id,
      mode: 'ops',
      goal: 'pending task',
      maxSteps: 10,
      status: 'PENDING',
    });

    // GET /api/ops/tasks with clamping
    const listRes = await ctx.app.request('/api/ops/tasks?limit=2', {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { ok: boolean; data: Array<Record<string, unknown>> };
    expect(listJson.ok).toBe(true);
    expect(listJson.data).toHaveLength(2);
    expect(listJson.data.map((t) => t.id)).toEqual([tPending.id, tWaitCont.id]);
    for (const item of listJson.data) {
      expect(() => TaskDtoSchema.parse(item)).not.toThrow();
      expect(item).not.toHaveProperty('checkpoint_json');
    }

    const clampMin = await ctx.app.request('/api/ops/tasks?limit=0', {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(((await clampMin.json()) as { data: unknown[] }).data).toHaveLength(1);

    const clampMax = await ctx.app.request('/api/ops/tasks?limit=999', {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(((await clampMax.json()) as { data: unknown[] }).data).toHaveLength(3);

    // POST /api/ops/tasks/:id/abort -> 404 for unknown task
    const notFound = await ctx.app.request('/api/ops/tasks/tsk_nonexistent/abort', {
      method: 'POST',
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(notFound.status).toBe(404);

    // Abort WAITING_CONTINUE task -> ABORTED and cannot be continued afterwards
    const abortWait = await ctx.app.request(`/api/ops/tasks/${tWaitCont.id}/abort`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(abortWait.status).toBe(200);
    const abortWaitJson = (await abortWait.json()) as { ok: boolean; data: Record<string, unknown> };
    expect(abortWaitJson.data).toMatchObject({
      id: tWaitCont.id,
      status: 'ABORTED',
      prompt_tokens: 45,
      completion_tokens: 15,
      duration_ms: 210,
    });
    expect(abortWaitJson.data).not.toHaveProperty('checkpoint_json');
    expect(ctx.runtime.continueTask(tWaitCont.id)).toBeNull();

    // Idempotent abort on already COMPLETED task leaves status and summary intact
    const abortDone = await ctx.app.request(`/api/ops/tasks/${tDone.id}/abort`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(abortDone.status).toBe(200);
    expect(((await abortDone.json()) as { data: Record<string, unknown> }).data).toMatchObject({
      id: tDone.id,
      status: 'COMPLETED',
      result_summary: 'all good',
    });

    // Idempotent abort on already ABORTED task returns 200 with ABORTED
    const abortAgain = await ctx.app.request(`/api/ops/tasks/${tWaitCont.id}/abort`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(abortAgain.status).toBe(200);
    expect(((await abortAgain.json()) as { data: Record<string, unknown> }).data).toMatchObject({
      id: tWaitCont.id,
      status: 'ABORTED',
    });
  });

  it('5) spawn_task outer catch preserves existing detailed failure summary and falls back when empty while ensuring child terminal broadcast', async () => {
    const ctx = createBrain();
    const events: WsServerEvent[] = [];
    ctx.wsHub.addClient({
      id: 'ws_catch_probe',
      send(raw) {
        events.push(JSON.parse(raw) as WsServerEvent);
      },
      close() {},
    });

    const parent = ctx.db.createSession({ kind: 'main', title: 'Catch Parent' });
    const parentTask = ctx.db.createTask({ sessionId: parent.id, mode: 'ops', goal: 'spawn', maxSteps: 10 });

    // Case A: executeTask writes a detailed result_summary then throws
    const origExecute = ctx.runtime.executeTask.bind(ctx.runtime);
    vi.spyOn(ctx.runtime, 'executeTask').mockImplementationOnce(async (taskId) => {
      ctx.db.updateTask(taskId, {
        status: 'FAILED',
        result_summary: '具体失败摘要：磁盘已满 ENOSPC',
      });
      throw new Error('post-failure boom');
    });

    const childA = ctx.runtime.spawnSubagentTask({
      parentTaskId: parentTask.id,
      parentSessionId: parent.id,
      goal: 'task with detailed summary',
    });

    await vi.waitFor(() => {
      const parentMsgs = ctx.db.listMessages(parent.id, 20);
      expect(parentMsgs.some((m) => m.content.includes(childA.taskId))).toBe(true);
    });

    const recA = ctx.db.getTask(childA.taskId)!;
    expect(recA.status).toBe('FAILED');
    expect(recA.result_summary).toBe('具体失败摘要：磁盘已满 ENOSPC');
    const parentMsgA = ctx.db.listMessages(parent.id, 20).find((m) => m.content.includes(childA.taskId))!;
    expect(parentMsgA.content).toContain('具体失败摘要：磁盘已满 ENOSPC');
    expect(parentMsgA.content).not.toContain('后台任务异常终止');
    expect(
      events.some(
        (e) =>
          e.type === 'task.status' &&
          e.payload.task_id === childA.taskId &&
          e.payload.session_id === childA.sessionId &&
          e.payload.status === 'FAILED'
      )
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === 'task.status' &&
          e.payload.task_id === childA.taskId &&
          e.payload.session_id === parent.id &&
          e.payload.status === 'FAILED'
      )
    ).toBe(true);

    // Case B: executeTask throws while result_summary is still null
    vi.spyOn(ctx.runtime, 'executeTask').mockImplementationOnce(async () => {
      throw new Error('unexpected crash before summary');
    });
    const childB = ctx.runtime.spawnSubagentTask({
      parentTaskId: parentTask.id,
      parentSessionId: parent.id,
      goal: 'task crashing early',
    });

    await vi.waitFor(() => {
      const parentMsgs = ctx.db.listMessages(parent.id, 20);
      expect(parentMsgs.some((m) => m.content.includes(childB.taskId))).toBe(true);
    });

    const recB = ctx.db.getTask(childB.taskId)!;
    expect(recB.status).toBe('FAILED');
    expect(recB.result_summary).toBe('后台任务异常终止：unexpected crash before summary');
    expect(
      events.some(
        (e) =>
          e.type === 'task.status' &&
          e.payload.task_id === childB.taskId &&
          e.payload.session_id === childB.sessionId &&
          e.payload.status === 'FAILED'
      )
    ).toBe(true);

    // Ensure zero chat.delta was broadcast to parent session in either case
    expect(
      events.filter((e) => e.type === 'chat.delta' && e.payload.session_id === parent.id)
    ).toHaveLength(0);

    // Keep linter happy about origExecute reference if needed
    expect(typeof origExecute).toBe('function');
  });

  it('6) real behavioral check: spawn_task broadcasts terminal task.status to parentSessionId strictly AFTER DB insert, never sends chat.delta to parent, and parent messages API immediately contains writeback', async () => {
    const ctx = createBrain();
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (_role, opts) => {
      opts.onTextDelta?.('子任务巡检结论：所有服务健康。');
      return {
        text: '子任务巡检结论：所有服务健康。',
        toolCalls: [],
        usage: { promptTokens: 70, completionTokens: 25 },
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const parent = ctx.db.createSession({ kind: 'main', title: 'Behavioral Parent' });
    const parentTask = ctx.db.createTask({
      sessionId: parent.id,
      mode: 'ops',
      goal: 'trigger background check',
      maxSteps: 30,
      status: 'RUNNING',
    });

    const receivedEvents: WsServerEvent[] = [];
    let parentMsgCountAtBroadcastInstant = -1;
    let parentHasWritebackAtBroadcastInstant = false;

    ctx.wsHub.addClient({
      id: 'ws_parent_observer',
      send(raw) {
        const ev = JSON.parse(raw) as WsServerEvent;
        receivedEvents.push(ev);
        if (
          ev.type === 'task.status' &&
          ev.payload.session_id === parent.id &&
          ev.payload.status === 'COMPLETED'
        ) {
          // Verify synchronously at the exact instant the WS broadcast arrives that DB already holds the writeback!
          const msgsNow = ctx.db.listMessages(parent.id, 20);
          parentMsgCountAtBroadcastInstant = msgsNow.length;
          parentHasWritebackAtBroadcastInstant = msgsNow.some((m) =>
            m.content.includes(`[后台任务 ${ev.payload.task_id} (COMPLETED)]`)
          );
        }
      },
      close() {},
    });

    const spawned = ctx.runtime.spawnSubagentTask({
      parentTaskId: parentTask.id,
      parentSessionId: parent.id,
      goal: '后台巡检服务健康状态',
    });

    await vi.waitFor(() => {
      expect(parentHasWritebackAtBroadcastInstant).toBe(true);
    });

    // 1. Broadcast happened strictly AFTER DB addMessage
    expect(parentMsgCountAtBroadcastInstant).toBeGreaterThanOrEqual(1);
    expect(parentHasWritebackAtBroadcastInstant).toBe(true);

    // 2. Parent received terminal task.status with exact fields
    const parentStatusEvent = receivedEvents.find(
      (e) =>
        e.type === 'task.status' &&
        e.payload.session_id === parent.id &&
        e.payload.task_id === spawned.taskId
    );
    expect(parentStatusEvent).toBeDefined();
    expect(parentStatusEvent?.type === 'task.status' && parentStatusEvent.payload).toMatchObject({
      task_id: spawned.taskId,
      session_id: parent.id,
      status: 'COMPLETED',
      step: 1,
    });

    // 3. ZERO chat.delta emitted to parent session (only subagent session receives child deltas)
    const parentDeltas = receivedEvents.filter(
      (e) => e.type === 'chat.delta' && e.payload.session_id === parent.id
    );
    expect(parentDeltas).toHaveLength(0);

    // 4. Parent HTTP session messages API immediately returns the [后台任务 ...] writeback
    const httpRes = await ctx.app.request(`/api/chat/sessions/${parent.id}/messages`, {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(httpRes.status).toBe(200);
    const httpJson = (await httpRes.json()) as {
      ok: boolean;
      data: { messages: Array<{ role: string; content: string }> };
    };
    const writeback = httpJson.data.messages.find((m) =>
      m.content.includes(`[后台任务 ${spawned.taskId} (COMPLETED)]`)
    );
    expect(writeback).toBeDefined();
    expect(writeback!.role).toBe('assistant');
    expect(writeback!.content).toContain('子任务巡检结论：所有服务健康。');

    // 5. Child task metrics also persisted and visible via GET /api/ops/tasks
    const opsTasksRes = await ctx.app.request('/api/ops/tasks?limit=10', {
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(opsTasksRes.status).toBe(200);
    const opsTasks = ((await opsTasksRes.json()) as { data: Array<Record<string, unknown>> }).data;
    const childDto = opsTasks.find((t) => t.id === spawned.taskId);
    expect(childDto).toMatchObject({
      id: spawned.taskId,
      status: 'COMPLETED',
      prompt_tokens: 70,
      completion_tokens: 25,
    });
    expect(typeof childDto?.duration_ms).toBe('number');
  });
});
