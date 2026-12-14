import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { type BrainRuntimeContext, bootstrapBrain } from './index.js';
import {
  DEFAULT_MAIN_MAX_STEPS,
  DEFAULT_SOFT_LIMIT_MAX_AUTO_CONTINUATIONS,
  DEFAULT_SUBAGENT_MAX_STEPS,
  OPS_TOOL_EFFICIENCY_GUIDANCE,
  parseSoftLimitVerdict,
} from './runtime/engine.js';
import { DEFAULT_SCHEDULED_TASK_MAX_STEPS } from './runtime/scheduled-tasks.js';
import { SCHEDULED_TASKS_JOB_ID } from './runtime/scheduled-tasks-job.js';

const cleanups: Array<() => void> = [];
const savedEnv = new Map<string, string | undefined>();

function setTempEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) {
    savedEnv.set(key, process.env[key]);
  }
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
  for (const [key, val] of savedEnv.entries()) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  savedEnv.clear();
});

function createTempBrain(overrides: Record<string, unknown> = {}): BrainRuntimeContext {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-steps-test-'));
  const ctx = bootstrapBrain({
    dataDir: dir,
    dbPath: path.join(dir, 'agent.db'),
    memoriesDir: path.join(dir, 'memories'),
    skillsDir: path.join(dir, 'skills'),
    mediaTmpDir: path.join(dir, 'media_tmp'),
    uploadsDir: path.join(dir, 'uploads'),
    backupDir: path.join(dir, 'backups'),
    brainEnvPath: path.join(dir, 'brain.env'),
    masterToken: 'steps-master-token',
    handHmacSecret: 'steps-hmac-secret',
    ...overrides,
  });
  cleanups.push(() => {
    ctx.heartbeat.stop();
    ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return ctx;
}

describe('Step limits, soft-limit auto-continuation, config overrides, and ops efficiency guidance', () => {
  it('raises default step budgets (main=60, scheduled=30, subagent=50, autoContinuations=2) and honors env overrides', () => {
    for (const k of [
      'MAIN_MAX_TURNS',
      'MAIN_MAX_STEPS',
      'SUBAGENT_MAX_TURNS',
      'SUBAGENT_MAX_STEPS',
      'SCHEDULED_TASK_MAX_TURNS',
      'SCHEDULED_TASK_MAX_STEPS',
      'SOFT_LIMIT_AUTO_CONTINUATIONS',
    ]) {
      setTempEnv(k, undefined);
    }

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-cfg-test-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const defaults = loadConfig({ dataDir: dir, brainEnvPath: path.join(dir, 'brain.env') });
    expect(DEFAULT_MAIN_MAX_STEPS).toBe(60);
    expect(DEFAULT_SCHEDULED_TASK_MAX_STEPS).toBe(30);
    expect(DEFAULT_SUBAGENT_MAX_STEPS).toBe(50);
    expect(DEFAULT_SOFT_LIMIT_MAX_AUTO_CONTINUATIONS).toBe(2);
    expect(defaults.mainMaxSteps).toBe(60);
    expect(defaults.scheduledTaskMaxSteps).toBe(30);
    expect(defaults.subagentMaxSteps).toBe(50);
    expect(defaults.softLimitAutoContinuations).toBe(2);

    // Lowering limits via env immediately takes effect
    setTempEnv('MAIN_MAX_STEPS', '4');
    setTempEnv('SCHEDULED_TASK_MAX_STEPS', '5');
    setTempEnv('SUBAGENT_MAX_STEPS', '6');
    setTempEnv('SOFT_LIMIT_AUTO_CONTINUATIONS', '1');
    const lowered = loadConfig({ dataDir: dir, brainEnvPath: path.join(dir, 'brain.env') });
    expect(lowered.mainMaxSteps).toBe(4);
    expect(lowered.scheduledTaskMaxSteps).toBe(5);
    expect(lowered.subagentMaxSteps).toBe(6);
    expect(lowered.softLimitAutoContinuations).toBe(1);
  });

  it('parses soft-limit verdicts and strips trailing [CONTINUE]/[DONE] markers cleanly', () => {
    expect(parseSoftLimitVerdict('已完成前 30 步，还剩 5 项。\n[CONTINUE]')).toEqual({
      verdict: 'continue',
      cleanText: '已完成前 30 步，还剩 5 项。',
    });
    expect(parseSoftLimitVerdict('全部完成！ [DONE]')).toEqual({
      verdict: 'done',
      cleanText: '全部完成！',
    });
    expect(parseSoftLimitVerdict('常规阶段总结，无控制标记。')).toEqual({
      verdict: 'unknown',
      cleanText: '常规阶段总结，无控制标记。',
    });
  });

  it('completes a >30-step task directly under the raised 60-step main budget and auto-continues a >30-step scheduled task across the 30-step soft limit', async () => {
    const ctx = createTempBrain();
    ctx.notify.send = async () => true;
    ctx.llm.hasConfiguredRole = () => true;

    let mainCalls = 0;
    let sawEfficiencyPrompt = false;
    ctx.llm.streamSingleStep = async (_role, input) => {
      if (input.system.includes(OPS_TOOL_EFFICIENCY_GUIDANCE)) {
        sawEfficiencyPrompt = true;
      }
      mainCalls += 1;
      if (mainCalls <= 35) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: `main_tc_${mainCalls}`,
              toolName: 'memory_search',
              input: { query: `step-${mainCalls}` },
            },
          ],
          providerId: 'mock',
          modelId: 'mock-model',
        };
      }
      return {
        text: '35 步长任务一次跑完！',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock-model',
      };
    };

    const mainEnq = ctx.runtime.enqueueUserMessage({
      sessionId: 'sess_main',
      content: '执行 35 步运维检查',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(mainEnq.taskId);

    const mainTask = ctx.db.getTask(mainEnq.taskId)!;
    expect(sawEfficiencyPrompt).toBe(true);
    expect(mainTask.status).toBe('COMPLETED');
    expect(mainTask.step_count).toBe(36); // 35 tool turns + 1 final reply turn
    expect(mainTask.max_steps).toBe(60);

    // Scheduled task (default 30 steps) needing 34 tool turns auto-continues across the 30-step soft limit
    let schedToolTurns = 0;
    let schedCheckIns = 0;
    ctx.llm.streamSingleStep = async (_role, input) => {
      if (Object.keys(input.tools).length === 0) {
        schedCheckIns += 1;
        return {
          text: `已完成前 ${schedToolTurns} 步，还剩最后几步收尾。\n[CONTINUE]`,
          toolCalls: [],
          providerId: 'mock',
          modelId: 'mock-model',
        };
      }
      schedToolTurns += 1;
      if (schedToolTurns <= 34) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: `sched_tc_${schedToolTurns}`,
              toolName: 'memory_search',
              input: { query: `sched-${schedToolTurns}` },
            },
          ],
          providerId: 'mock',
          modelId: 'mock-model',
        };
      }
      return {
        text: '定时长任务续跑后全部完成！',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock-model',
      };
    };

    const nowMs = new Date(2026, 11, 14, 11, 0, 0, 0).getTime();
    const st = ctx.scheduledTasks.createTask(
      {
        title: '长定时巡检',
        prompt: '跑完 34 步定时检查',
        schedule_kind: 'once',
        run_at: nowMs,
        persona: 'ops',
        target_session_id: 'sess_main',
      },
      nowMs - 60_000
    );
    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(nowMs))).toBe(true);

    const updatedSched = ctx.db.getScheduledTask(st.id)!;
    expect(updatedSched.last_status).toBe('completed');
    const schedTaskId = updatedSched.last_result_ref!.split(':')[3]!;
    const schedTask = ctx.db.getTask(schedTaskId)!;
    expect(schedCheckIns).toBe(1);
    expect(schedTask.status).toBe('COMPLETED');
    expect(schedTask.step_count).toBe(35); // 34 tool turns + 1 final answer turn
    expect(schedTask.max_steps).toBe(60); // 30 initial + 1x30 auto-continuation
  });

  it('caps soft-limit auto-continuations at 2 rounds, stops cleanly without infinite loops, and persists the final progress report', async () => {
    const ctx = createTempBrain({ mainMaxSteps: 3, softLimitAutoContinuations: 2 });
    ctx.llm.hasConfiguredRole = () => true;

    let toolTurns = 0;
    let checkIns = 0;
    ctx.llm.streamSingleStep = async (_role, input) => {
      if (Object.keys(input.tools).length === 0) {
        checkIns += 1;
        return {
          text: `第 ${checkIns} 次进度汇报：已完成 ${toolTurns} 步，仍有剩余项。\n[CONTINUE]`,
          toolCalls: [],
          providerId: 'mock',
          modelId: 'mock-model',
        };
      }
      toolTurns += 1;
      return {
        text: '',
        toolCalls: [
          {
            toolCallId: `inf_tc_${toolTurns}`,
            toolName: 'memory_search',
            input: { query: `item-${toolTurns}` },
          },
        ],
        providerId: 'mock',
        modelId: 'mock-model',
      };
    };

    const enq = ctx.runtime.enqueueUserMessage({
      sessionId: 'sess_main',
      content: '永不停止的长任务',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(enq.taskId);

    const task = ctx.db.getTask(enq.taskId)!;
    // Initial 3 + 2 auto-continuations (+3, +3) = 9 steps hard ceiling
    expect(toolTurns).toBe(9);
    expect(checkIns).toBe(3); // 2 auto-continue check-ins + 1 final stop progress report
    expect(task.step_count).toBe(9);
    expect(task.max_steps).toBe(9);
    expect(task.status).toBe('WAITING_CONTINUE');

    const msgs = ctx.db.listMessages('sess_main', 10);
    const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant');
    expect(lastAssistant?.content).toContain('第 3 次进度汇报：已完成 9 步');
    expect(lastAssistant?.content).not.toContain('[CONTINUE]');

    // Also verify [DONE] verdict finishes immediately without consuming an auto-continuation
    let doneTurns = 0;
    let doneCheckIns = 0;
    ctx.llm.streamSingleStep = async (_role, input) => {
      if (Object.keys(input.tools).length === 0) {
        doneCheckIns += 1;
        return {
          text: '已完成全部 3 步核查，无剩余项。\n[DONE]',
          toolCalls: [],
          providerId: 'mock',
          modelId: 'mock-model',
        };
      }
      doneTurns += 1;
      return {
        text: '',
        toolCalls: [
          {
            toolCallId: `done_tc_${doneTurns}`,
            toolName: 'memory_search',
            input: { query: `done-${doneTurns}` },
          },
        ],
        providerId: 'mock',
        modelId: 'mock-model',
      };
    };

    const doneSess = ctx.db.createSession({ kind: 'main', title: '软上限直接收尾测试' });
    const doneEnq = ctx.runtime.enqueueUserMessage({
      sessionId: doneSess.id,
      content: '刚好 3 步完成',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(doneEnq.taskId);
    const doneTask = ctx.db.getTask(doneEnq.taskId)!;
    expect(doneCheckIns).toBe(1);
    expect(doneTask.status).toBe('COMPLETED');
    expect(doneTask.step_count).toBe(3);
    expect(doneTask.max_steps).toBe(3);
    const doneMsg = ctx.db.getLatestAssistantMessage(doneSess.id);
    expect(doneMsg?.content).toBe('已完成全部 3 步核查，无剩余项。');
  });

  it('applies soft-limit auto-continuation to subagents using subagentMaxSteps', async () => {
    const ctx = createTempBrain({ subagentMaxSteps: 2, softLimitAutoContinuations: 2 });
    ctx.llm.hasConfiguredRole = () => true;

    let subTurns = 0;
    let subCheckIns = 0;
    ctx.llm.streamSingleStep = async (_role, input) => {
      if (Object.keys(input.tools).length === 0) {
        subCheckIns += 1;
        return {
          text: '子代理已完成前 2 步，还剩 1 步收尾。\n[CONTINUE]',
          toolCalls: [],
          providerId: 'mock',
          modelId: 'mock-model',
        };
      }
      subTurns += 1;
      if (subTurns <= 3) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: `sub_soft_${subTurns}`,
              toolName: 'memory_search',
              input: { query: `sub-${subTurns}` },
            },
          ],
          providerId: 'mock',
          modelId: 'mock-model',
        };
      }
      return {
        text: '子代理软上限续跑后完成！',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock-model',
      };
    };

    const parentTask = ctx.db.createTask({
      sessionId: 'sess_main',
      mode: 'ops',
      goal: 'spawn child',
      maxSteps: 10,
      status: 'RUNNING',
    });
    const sub = ctx.runtime.spawnSubagentTask({
      parentTaskId: parentTask.id,
      parentSessionId: 'sess_main',
      goal: '执行 3 步后台排查',
    });

    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const snap = ctx.db.getTask(sub.taskId);
      if (snap?.status === 'COMPLETED' || snap?.status === 'FAILED') break;
      await new Promise((r) => setTimeout(r, 20));
    }

    const finished = ctx.db.getTask(sub.taskId)!;
    expect(subCheckIns).toBe(1);
    expect(finished.status).toBe('COMPLETED');
    expect(finished.step_count).toBe(4); // 3 tool turns + 1 final answer turn
    expect(finished.max_steps).toBe(4); // 2 initial + 1x2 auto-continuation
  });
});
