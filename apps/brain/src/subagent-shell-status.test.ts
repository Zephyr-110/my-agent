import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandClientLike } from './adapters/hand-client.js';
import { type BrainRuntimeContext, bootstrapBrain } from './index.js';
import { DEFAULT_SUBAGENT_MAX_STEPS } from './runtime/engine.js';

function createTempBrainWithShellMock(
  execShellImpl: HandClientLike['execShell']
): {
  ctx: BrainRuntimeContext;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-subagent-shell-'));
  const hand: HandClientLike = {
    execShell: execShellImpl,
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
  };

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
      masterToken: 'subagent-test-token',
      handHmacSecret: 'subagent-hmac-secret',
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

async function waitForTaskTerminal(
  ctx: BrainRuntimeContext,
  taskId: string,
  timeoutMs = 3000
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const t = ctx.db.getTask(taskId);
    if (t && (t.status === 'COMPLETED' || t.status === 'FAILED' || t.status === 'ABORTED')) {
      return t;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  return ctx.db.getTask(taskId);
}

describe('Batch 2 Item 1: Subagent shell failure status & spawn_task budget copy', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it.each([false, true])('records a failed /shell subagent with approval required = %s', async (requiresApproval) => {
    const { ctx, cleanup } = createTempBrainWithShellMock(async (_params, options) => {
      if (requiresApproval && !options?.approvalToken) {
        return { req_id: 'req_approval', ok: false, requires_approval: true };
      }
      return {
        req_id: 'req_direct', ok: true, requires_approval: false,
        data: { exit_code: 3, stdout: '', stderr: 'direct command failed', duration_ms: 2, truncated: false },
      };
    });
    cleanups.push(cleanup);

    const parent = ctx.db.createSession({ kind: 'main', title: 'Direct shell parent' });
    const parentTask = ctx.db.createTask({ sessionId: parent.id, mode: 'ops', goal: 'Spawn', maxSteps: 8 });
    const child = ctx.runtime.spawnSubagentTask({
      parentTaskId: parentTask.id, parentSessionId: parent.id, goal: '/shell echo probe',
    });

    if (requiresApproval) {
      await vi.waitFor(() => expect(ctx.db.getTask(child.taskId)?.status).toBe('WAITING_APPROVAL'));
      const approval = ctx.db.listApprovals('PENDING').find((item) => item.task_id === child.taskId)!;
      await ctx.runtime.resumeTaskAfterApproval({
        taskId: child.taskId, approvalId: approval.id, approved: true,
        approvalToken: 'mock-approved-token', finalPayload: {},
      });
    }

    expect(await waitForTaskTerminal(ctx, child.taskId)).toMatchObject({
      status: 'FAILED', last_error_sig: 'exec_shell:exit_3:echo probe',
    });
    expect(ctx.db.getLatestAssistantMessage(child.sessionId)?.content).toContain('direct command failed');
  });

  it('marks a spawned task FAILED when its LLM is unavailable', async () => {
    const { ctx, cleanup } = createTempBrainWithShellMock(async () => {
      throw new Error('Unexpected shell execution');
    });
    cleanups.push(cleanup);
    ctx.llm.hasConfiguredRole = () => false;
    const parent = ctx.db.createSession({ kind: 'main', title: 'Unconfigured model parent' });
    const parentTask = ctx.db.createTask({ sessionId: parent.id, mode: 'ops', goal: 'Spawn', maxSteps: 8 });
    const child = ctx.runtime.spawnSubagentTask({
      parentTaskId: parentTask.id, parentSessionId: parent.id, goal: 'Summarize status',
    });

    expect(await waitForTaskTerminal(ctx, child.taskId)).toMatchObject({
      status: 'FAILED', last_error_sig: 'llm:unavailable',
    });
  });

  it('1) marks subagent FAILED with non-null last_error_sig and FAILED parent notification when shell calls fail', async () => {
    const { ctx, cleanup } = createTempBrainWithShellMock(async (params) => ({
      req_id: 'req_fail',
      ok: true,
      requires_approval: false,
      data: {
        exit_code: 2,
        stdout: '',
        stderr: `ls: cannot access '${params.command.replace(/^ls\s+/, '')}': No such file or directory`,
        duration_ms: 8,
        truncated: false,
      },
    }));
    cleanups.push(cleanup);

    let subStep = 0;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async () => {
      subStep += 1;
      if (subStep === 1) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: 'tc_probe_1',
              toolName: 'exec_shell',
              input: { command: 'ls /nonexistent-kuku-probe' },
            },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: '已成功完成探针。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const parentSess = ctx.db.createSession({ kind: 'main', title: '父会话' });
    const parentTask = ctx.db.createTask({
      sessionId: parentSess.id,
      mode: 'ops',
      goal: 'spawn probe',
      maxSteps: 30,
      status: 'RUNNING',
    });

    const spawned = ctx.runtime.spawnSubagentTask({
      parentTaskId: parentTask.id,
      parentSessionId: parentSess.id,
      goal: '运行 ls /nonexistent-kuku-probe 探针',
      mode: 'ops',
    });

    const finished = await waitForTaskTerminal(ctx, spawned.taskId);
    expect(finished).not.toBeNull();
    expect(finished!.status).toBe('FAILED');
    expect(finished!.last_error_sig).toBe('exec_shell:exit_2:ls /nonexistent-kuku-probe');
    expect(finished!.max_steps).toBe(DEFAULT_SUBAGENT_MAX_STEPS);
    expect(ctx.db.getLatestAssistantMessage(spawned.sessionId)?.tool_calls).toEqual([
      expect.objectContaining({
        tool: 'exec_shell',
        shell_exit_code: 2,
        summary: expect.stringContaining('"stderr":"ls: cannot access'),
      }),
    ]);

    // Wait one tick for parent notification after executeTask finishes inside semaphore
    await new Promise((r) => setTimeout(r, 30));
    const parentMsgs = ctx.db.listMessages(parentSess.id, 10);
    const notifyMsg = parentMsgs.find((m) => m.content.includes(spawned.taskId));
    expect(notifyMsg).toBeDefined();
    expect(notifyMsg!.content).toContain(`[后台任务 ${spawned.taskId} (FAILED)]`);
  });

  it('2) marks subagent COMPLETED with null last_error_sig when shell succeeds (exit_code === 0)', async () => {
    const { ctx, cleanup } = createTempBrainWithShellMock(async () => ({
      req_id: 'req_ok',
      ok: true,
      requires_approval: false,
      data: {
        exit_code: 0,
        stdout: 'active (running)\n',
        stderr: '',
        duration_ms: 5,
        truncated: false,
      },
    }));
    cleanups.push(cleanup);

    let step = 0;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: 'tc_ok_1',
              toolName: 'exec_shell',
              input: { command: 'systemctl status ops-hand' },
            },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: 'ops-hand 状态正常：active (running)。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const parentSess = ctx.db.createSession({ kind: 'main', title: '父会话成功' });
    const parentTask = ctx.db.createTask({
      sessionId: parentSess.id,
      mode: 'ops',
      goal: 'check service',
      maxSteps: 30,
      status: 'RUNNING',
    });

    const spawned = ctx.runtime.spawnSubagentTask({
      parentTaskId: parentTask.id,
      parentSessionId: parentSess.id,
      goal: '检查 ops-hand 状态',
    });

    const finished = await waitForTaskTerminal(ctx, spawned.taskId);
    expect(finished!.status).toBe('COMPLETED');
    expect(finished!.last_error_sig).toBeNull();

    await new Promise((r) => setTimeout(r, 30));
    const parentMsgs = ctx.db.listMessages(parentSess.id, 10);
    const notifyMsg = parentMsgs.find((m) => m.content.includes(spawned.taskId));
    expect(notifyMsg!.content).toContain(`[后台任务 ${spawned.taskId} (COMPLETED)]`);
  });

  it('3) keeps subagent COMPLETED when an initial shell call fails but a subsequent shell call recovers', async () => {
    let callIdx = 0;
    const { ctx, cleanup } = createTempBrainWithShellMock(async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return {
          req_id: 'req_first_fail',
          ok: true,
          requires_approval: false,
          data: {
            exit_code: 2,
            stdout: '',
            stderr: 'No such file or directory',
            duration_ms: 4,
            truncated: false,
          },
        };
      }
      return {
        req_id: 'req_second_ok',
        ok: true,
        requires_approval: false,
        data: {
          exit_code: 0,
          stdout: 'recovered ok\n',
          stderr: '',
          duration_ms: 6,
          truncated: false,
        },
      };
    });
    cleanups.push(cleanup);

    let step = 0;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: 'tc_rec_1',
              toolName: 'exec_shell',
              input: { command: 'ls /tmp/first-try-missing' },
            },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      if (step === 2) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: 'tc_rec_2',
              toolName: 'exec_shell',
              input: { command: 'ls /tmp' },
            },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: '首次路径不存在，已改查 /tmp 并恢复成功。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const subSess = ctx.db.createSession({ kind: 'subagent', title: '恢复子任务' });
    ctx.db.addMessage({ sessionId: subSess.id, role: 'user', content: '查目录并兜底恢复' });
    const subTask = ctx.db.createTask({
      sessionId: subSess.id,
      mode: 'ops',
      goal: '查目录并兜底恢复',
      maxSteps: DEFAULT_SUBAGENT_MAX_STEPS,
      status: 'PENDING',
    });

    await ctx.runtime.executeTask(subTask.id);
    const finished = ctx.db.getTask(subTask.id)!;
    expect(finished.status).toBe('COMPLETED');
    expect(finished.last_error_sig).toBeNull();
  });

  it('4) preserves main-session COMPLETED semantics on non-zero shell exit_code and aligns spawn_task description with DEFAULT_SUBAGENT_MAX_STEPS (50)', async () => {
    const { ctx, cleanup } = createTempBrainWithShellMock(async () => ({
      req_id: 'req_main_nz',
      ok: true,
      requires_approval: false,
      data: {
        exit_code: 2,
        stdout: '',
        stderr: 'ls: cannot access /nonexistent: No such file or directory',
        duration_ms: 4,
        truncated: false,
      },
    }));
    cleanups.push(cleanup);

    let step = 0;
    let spawnTaskDescription = '';
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (_role, opts) => {
      step += 1;
      const spawnTool = (opts.tools as Record<string, { description?: string }>)?.spawn_task;
      if (spawnTool?.description) {
        spawnTaskDescription = spawnTool.description;
      }
      if (step === 1) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: 'tc_main_1',
              toolName: 'exec_shell',
              input: { command: 'ls /nonexistent' },
            },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: '目标路径不存在（exit_code=2）。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const mainSess = ctx.db.createSession({ kind: 'main', title: '主会话回归' });
    const enq = ctx.runtime.enqueueUserMessage({
      sessionId: mainSess.id,
      content: '确认 /nonexistent 是否存在',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(enq.taskId);

    const finished = ctx.db.getTask(enq.taskId)!;
    expect(finished.status).toBe('COMPLETED');
    expect(finished.last_error_sig).toBeNull();

    // Verify spawn_task tool copy matches DEFAULT_SUBAGENT_MAX_STEPS (50), no longer "15-step budget"
    expect(DEFAULT_SUBAGENT_MAX_STEPS).toBe(50);
    expect(spawnTaskDescription).toContain('50-step budget');
    expect(spawnTaskDescription).not.toContain('15-step budget');
  });

  it('5) still marks subagent FAILED when non-shell tool succeeds but shell call fails without recovery', async () => {
    const { ctx, cleanup } = createTempBrainWithShellMock(async () => ({
      req_id: 'req_mix_fail',
      ok: true,
      requires_approval: false,
      data: {
        exit_code: 1,
        stdout: '',
        stderr: 'permission denied',
        duration_ms: 4,
        truncated: false,
      },
    }));
    cleanups.push(cleanup);

    let step = 0;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [
            { toolCallId: 'tc_mix_mem', toolName: 'read_memory', input: { path: 'INDEX.md' } },
            {
              toolCallId: 'tc_mix_sh',
              toolName: 'exec_shell',
              input: { command: 'cat /etc/shadow' },
            },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: '读取记忆成功，但 shell 命令执行失败（exit_code=1）。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const subSess = ctx.db.createSession({ kind: 'subagent', title: '混合工具失败子任务' });
    ctx.db.addMessage({ sessionId: subSess.id, role: 'user', content: '查记忆再执行 shell' });
    const subTask = ctx.db.createTask({
      sessionId: subSess.id,
      mode: 'ops',
      goal: '查记忆再执行 shell',
      maxSteps: DEFAULT_SUBAGENT_MAX_STEPS,
      status: 'PENDING',
    });

    await ctx.runtime.executeTask(subTask.id);
    const finished = ctx.db.getTask(subTask.id)!;
    expect(finished.status).toBe('FAILED');
    expect(finished.last_error_sig).toBe('exec_shell:exit_1:cat /etc/shadow');
  });
});
