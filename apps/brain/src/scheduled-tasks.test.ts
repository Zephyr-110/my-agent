import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScheduledTaskDto } from '@my-agent/shared';
import type { NtfyNotification } from './adapters/notify.js';
import { type BrainRuntimeContext, bootstrapBrain } from './index.js';
import {
  DEFAULT_SCHEDULED_TASK_MAX_STEPS,
  computeInitialNextRunAt,
  computeNextRunAfterExecution,
} from './runtime/scheduled-tasks.js';
import { SCHEDULED_TASKS_JOB_ID } from './runtime/scheduled-tasks-job.js';

function createTempBrain(overrides: Record<string, unknown> = {}): {
  ctx: BrainRuntimeContext;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-sched-test-'));
  const ctx = bootstrapBrain({
    dataDir: dir,
    dbPath: path.join(dir, 'agent.db'),
    memoriesDir: path.join(dir, 'memories'),
    skillsDir: path.join(dir, 'skills'),
    mediaTmpDir: path.join(dir, 'media_tmp'),
    uploadsDir: path.join(dir, 'uploads'),
    backupDir: path.join(dir, 'backups'),
    brainEnvPath: path.join(dir, 'brain.env'),
    masterToken: 'sched-master-token',
    handHmacSecret: 'sched-hmac-secret',
    ...overrides,
  });
  return {
    ctx,
    cleanup: () => {
      ctx.heartbeat.stop();
      ctx.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Item 2: Scheduled prompt tasks (table, 1m job, tools, concurrency lock, catch-up, ntfy, GET API)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('triggers due tasks on time in matching persona session with smaller step budget, writes summary, and pushes ntfy', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);

    const notifications: NtfyNotification[] = [];
    ctx.notify.send = async (n) => {
      notifications.push(n);
      return true;
    };
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (role) => ({
      text: `巡检完毕（role=${role}）：CPU 与内存均正常。`,
      toolCalls: [],
      providerId: 'mock',
      modelId: 'mock-model',
    });

    const baseMs = new Date(2026, 11, 10, 8, 0, 0, 0).getTime();
    const runAtMs = baseMs + 2 * 60_000;

    const created = ctx.scheduledTasks.createTask(
      {
        title: '早间主机巡检',
        prompt: '检查 CPU 和内存并汇报摘要',
        schedule_kind: 'once',
        run_at: runAtMs,
        persona: 'ops',
      },
      baseMs
    );
    expect(created.trigger).toBe('time');
    expect(created.enabled).toBe(true);
    expect(created.next_run_at).toBe(runAtMs);
    expect(created.last_status).toBe('never');

    // Before due time -> must NOT trigger
    const earlyRan = await ctx.heartbeat.runJobById(
      SCHEDULED_TASKS_JOB_ID,
      new Date(runAtMs - 1_000)
    );
    expect(earlyRan).toBe(false);
    expect(notifications.length).toBe(0);

    // At due time -> triggers in new ops/heartbeat session with scheduledTaskMaxSteps (default 8)
    const dueRan = await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(runAtMs));
    expect(dueRan).toBe(true);

    const updated = ctx.db.getScheduledTask(created.id)!;
    expect(updated.last_status).toBe('completed');
    expect(updated.last_run_at).toBe(runAtMs);
    expect(updated.enabled).toBe(false); // one-shot auto-disables
    expect(updated.next_run_at).toBeNull();
    expect(updated.last_result_ref).toMatch(/^session:sess_.*:task:tsk_/);

    const sessionId = updated.last_result_ref!.split(':')[1]!;
    const taskId = updated.last_result_ref!.split(':')[3]!;
    const sess = ctx.db.getSession(sessionId)!;
    const task = ctx.db.getTask(taskId)!;
    expect(sess.kind).toBe('heartbeat');
    expect(sess.summary).toContain('巡检完毕');
    expect(task.max_steps).toBe(DEFAULT_SCHEDULED_TASK_MAX_STEPS);
    expect(task.status).toBe('COMPLETED');

    const msgs = ctx.db.listMessages(sessionId, 10);
    expect(msgs.some((m) => m.role === 'assistant' && m.content.includes('巡检完毕'))).toBe(true);

    expect(notifications.length).toBe(1);
    expect(notifications[0]!.title).toContain('[定时任务完成]');
    expect(notifications[0]!.message).toContain('巡检完毕');

    // Pet persona scheduled task must run in a `pet` session (`pet_social` mode)
    const petTask = ctx.scheduledTasks.createTask(
      {
        title: '晚间宠物问候',
        prompt: '写一句晚安问候',
        schedule_kind: 'once',
        run_at: runAtMs + 60_000,
        persona: 'pet',
      },
      runAtMs
    );
    const petRan = await ctx.heartbeat.runJobById(
      SCHEDULED_TASKS_JOB_ID,
      new Date(runAtMs + 60_000)
    );
    expect(petRan).toBe(true);
    const petUpdated = ctx.db.getScheduledTask(petTask.id)!;
    const petSessionId = petUpdated.last_result_ref!.split(':')[1]!;
    expect(ctx.db.getSession(petSessionId)?.kind).toBe('pet');
  });

  it('never runs disabled tasks', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);

    let llmCalls = 0;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async () => {
      llmCalls += 1;
      return { text: 'should not run', toolCalls: [], providerId: 'mock', modelId: 'mock' };
    };

    const nowMs = new Date(2026, 11, 10, 9, 0, 0, 0).getTime();
    const st = ctx.scheduledTasks.createTask(
      {
        title: '将被禁用的巡检',
        prompt: '输出状态',
        schedule_kind: 'once',
        run_at: nowMs + 60_000,
        persona: 'ops',
      },
      nowMs
    );
    const disabled = ctx.scheduledTasks.disableTask(st.id);
    expect(disabled.enabled).toBe(false);
    expect(disabled.next_run_at).toBeNull();

    const ran = await ctx.heartbeat.runJobById(
      SCHEDULED_TASKS_JOB_ID,
      new Date(nowMs + 120_000)
    );
    expect(ran).toBe(false);
    expect(llmCalls).toBe(0);
    expect(ctx.db.getScheduledTask(st.id)?.last_status).toBe('never');
  });

  it('catches up missed runs strictly ONCE after downtime without cascading backfills', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);

    let runs = 0;
    ctx.notify.send = async () => true;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async () => {
      runs += 1;
      return { text: `run #${runs}`, toolCalls: [], providerId: 'mock', modelId: 'mock' };
    };

    const createdAt = new Date(2026, 11, 1, 8, 0, 0, 0).getTime();
    // Every 2 hours -> initial next_run_at is Dec 1 10:00
    const hourly = ctx.scheduledTasks.createTask(
      {
        title: '每 2 小时检查',
        prompt: '检查磁盘',
        schedule_kind: 'every_n_hours',
        hours: 2,
        persona: 'ops',
      },
      createdAt
    );
    expect(hourly.next_run_at).toBe(createdAt + 2 * 3_600_000);

    // Simulate box offline for 11 hours (missed 10:00, 12:00, 14:00, 16:00, 18:00 -> recovers at 19:00)
    const recoveryMs = createdAt + 11 * 3_600_000;
    const firstTick = await ctx.heartbeat.runJobById(
      SCHEDULED_TASKS_JOB_ID,
      new Date(recoveryMs)
    );
    expect(firstTick).toBe(true);
    expect(runs).toBe(1);

    const afterCatchUp = ctx.db.getScheduledTask(hourly.id)!;
    // Next run must be anchored strictly in the future (recovery + 2h), NOT old_next + 2h
    expect(afterCatchUp.next_run_at).toBe(recoveryMs + 2 * 3_600_000);

    // Subsequent minute ticks after recovery must NOT backfill missed periods
    expect(
      await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(recoveryMs + 60_000))
    ).toBe(false);
    expect(
      await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(recoveryMs + 120_000))
    ).toBe(false);
    expect(runs).toBe(1);

    // Pure schedule helper check for daily_at missed 5 days -> next_run_at jumps to tomorrow's slot
    const dailySchedule = { kind: 'daily_at' as const, hour: 9, minute: 30 };
    const day1 = new Date(2026, 11, 1, 8, 0, 0, 0).getTime();
    expect(computeInitialNextRunAt(dailySchedule, day1)).toBe(
      new Date(2026, 11, 1, 9, 30, 0, 0).getTime()
    );
    const day6Afternoon = new Date(2026, 11, 6, 14, 0, 0, 0).getTime();
    expect(computeNextRunAfterExecution(dailySchedule, day6Afternoon)).toBe(
      new Date(2026, 11, 7, 9, 30, 0, 0).getTime()
    );
  });

  it('enforces a strict global concurrency lock (at most 1 scheduled task running at once)', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);

    let inFlight = 0;
    let maxConcurrent = 0;
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      const origStream = async () => {
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        if (maxConcurrent === 1 && inFlight === 1) {
          resolve();
          await new Promise<void>((done) => {
            releaseFirst = done;
          });
        }
        inFlight -= 1;
        return { text: 'done', toolCalls: [], providerId: 'mock', modelId: 'mock' };
      };
      ctx.llm.streamSingleStep = origStream;
    });
    ctx.llm.hasConfiguredRole = () => true;
    ctx.notify.send = async () => true;

    const nowMs = new Date(2026, 11, 10, 12, 0, 0, 0).getTime();
    const taskA = ctx.scheduledTasks.createTask(
      { title: '任务 A', prompt: '慢任务', schedule_kind: 'once', run_at: nowMs, persona: 'ops' },
      nowMs - 60_000
    );
    const taskB = ctx.scheduledTasks.createTask(
      { title: '任务 B', prompt: '快任务', schedule_kind: 'once', run_at: nowMs, persona: 'ops' },
      nowMs - 60_000
    );

    const tick1Promise = ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(nowMs));
    await firstStarted;

    expect(ctx.scheduledTasks.isRunning()).toBe(true);
    expect(ctx.scheduledTasks.getActiveScheduledTaskId()).toBe(taskA.id);

    // Concurrent tick while Task A is running MUST immediately skip and NOT launch Task B
    const tick2Result = await ctx.heartbeat.runJobById(
      SCHEDULED_TASKS_JOB_ID,
      new Date(nowMs + 60_000)
    );
    expect(tick2Result).toBe(false);
    expect(maxConcurrent).toBe(1);
    expect(ctx.db.getScheduledTask(taskB.id)?.last_status).toBe('never');

    // Release Task A; once finished, next tick picks up Task B cleanly
    releaseFirst();
    expect(await tick1Promise).toBe(true);
    expect(ctx.scheduledTasks.isRunning()).toBe(false);
    expect(ctx.db.getScheduledTask(taskA.id)?.last_status).toBe('completed');

    ctx.llm.streamSingleStep = async () => ({
      text: 'task B done',
      toolCalls: [],
      providerId: 'mock',
      modelId: 'mock',
    });
    expect(
      await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(nowMs + 120_000))
    ).toBe(true);
    expect(ctx.db.getScheduledTask(taskB.id)?.last_status).toBe('completed');
    expect(maxConcurrent).toBe(1);
  });

  it('persists failure status, enforces pet-mode tool locking, and supports full ops scheduled-tasks CRUD API', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);

    const alerts: NtfyNotification[] = [];
    ctx.notify.send = async (n) => {
      alerts.push(n);
      return true;
    };
    ctx.llm.hasConfiguredRole = () => false; // Unconfigured role -> must fail loudly

    // Verify tool availability: 4 scheduled tools in both ops and owner pet mode,
    // with pet mode strictly locked to persona='pet' and stripped of persona/ops/ntfy metadata.
    const opsTaskRec = ctx.db.createTask({
      sessionId: 'sess_main',
      mode: 'ops',
      goal: 'manage schedules',
      maxSteps: 10,
      status: 'PENDING',
    });
    const petTaskRec = ctx.db.createTask({
      sessionId: 'sess_pet',
      mode: 'pet_social',
      goal: 'chat',
      maxSteps: 10,
      status: 'PENDING',
    });
    const runtimeAny = ctx.runtime as unknown as {
      buildToolsForTask: (
        task: typeof opsTaskRec,
        isPetMode: boolean
      ) => {
        tools: Record<string, { description?: string; inputSchema?: { shape?: Record<string, unknown> } }>;
        executors: Record<string, (input: Record<string, unknown>, id: string) => Promise<unknown>>;
      };
    };

    const opsBuilt = runtimeAny.buildToolsForTask(opsTaskRec, false);
    const petBuilt = runtimeAny.buildToolsForTask(petTaskRec, true);
    for (const name of [
      'create_scheduled_task',
      'list_scheduled_tasks',
      'update_scheduled_task',
      'disable_scheduled_task',
    ]) {
      expect(opsBuilt.tools).toHaveProperty(name);
      expect(petBuilt.tools).toHaveProperty(name);
    }
    expect(petBuilt.tools.create_scheduled_task?.description).not.toMatch(/ops|ntfy/i);
    expect(petBuilt.tools.create_scheduled_task?.inputSchema?.shape).not.toHaveProperty('persona');
    expect(petBuilt.tools.list_scheduled_tasks?.inputSchema?.shape).not.toHaveProperty('persona');
    expect(petBuilt.tools.update_scheduled_task?.inputSchema?.shape).not.toHaveProperty('persona');
    expect(petBuilt.tools.update_scheduled_task?.description).not.toMatch(/persona|ops|ntfy/i);

    // Exercise all 4 tools through ToolRegistry executors
    const createdRes = (await opsBuilt.executors.create_scheduled_task!(
      {
        title: '失败告警验证任务',
        prompt: '检查未配置模型时的失败落库与推送',
        schedule_kind: 'once',
        delay_minutes: 1,
        persona: 'ops',
      },
      'tc_create'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(createdRes.ok).toBe(true);

    const updatedRes = (await opsBuilt.executors.update_scheduled_task!(
      {
        id: createdRes.task.id,
        title: '失败告警验证任务（已改名）',
      },
      'tc_update'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(updatedRes.task.title).toBe('失败告警验证任务（已改名）');

    const listedRes = (await opsBuilt.executors.list_scheduled_tasks!({}, 'tc_list')) as {
      count: number;
      tasks: ScheduledTaskDto[];
    };
    expect(listedRes.count).toBe(1);

    // Fire the due task with unconfigured LLM -> must record last_status='failed' and send ntfy alert
    const fireAt = new Date((createdRes.task.next_run_at ?? Date.now()) + 1_000);
    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, fireAt)).toBe(true);
    const failedRow = ctx.db.getScheduledTask(createdRes.task.id)!;
    expect(failedRow.last_status).toBe('failed');
    expect(failedRow.last_result_ref).toMatch(/^session:sess_.*:task:tsk_/);
    expect(alerts.length).toBe(1);
    expect(alerts[0]!.title).toContain('[定时任务失败]');
    expect(alerts[0]!.priority).toBe(4);

    // Test disable_scheduled_task tool on a second recurring task
    const recurringRes = (await opsBuilt.executors.create_scheduled_task!(
      {
        title: '每日早报',
        prompt: '总结昨日运行状况',
        schedule_kind: 'daily_at',
        hour: 9,
        minute: 0,
        persona: 'ops',
      },
      'tc_create2'
    )) as { ok: boolean; task: ScheduledTaskDto };
    const disRes = (await opsBuilt.executors.disable_scheduled_task!(
      { id: recurringRes.task.id },
      'tc_disable'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(disRes.task.enabled).toBe(false);

    // Owner pet mode cannot create ops tasks, list ops tasks, or modify/disable ops tasks
    const petCreated = (await petBuilt.executors.create_scheduled_task!(
      {
        title: '宠物模式自建提醒',
        prompt: '提醒伸懒腰',
        schedule_kind: 'once',
        delay_minutes: 5,
        persona: 'ops', // must be ignored and forced to 'pet'
      },
      'tc_pet_create'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(petCreated.ok).toBe(true);
    expect(petCreated.task.persona).toBe('pet');

    const petListed = (await petBuilt.executors.list_scheduled_tasks!(
      { persona: 'ops' },
      'tc_pet_list'
    )) as { count: number; tasks: ScheduledTaskDto[] };
    expect(petListed.count).toBe(1);
    expect(petListed.tasks.every((t) => t.persona === 'pet')).toBe(true);

    // Reject modifying or disabling an ops task from owner pet mode
    await expect(
      petBuilt.executors.update_scheduled_task!(
        { id: recurringRes.task.id, title: '越权篡改' },
        'tc_pet_upd_ops'
      )
    ).rejects.toThrow(/ops|无权/);
    await expect(
      petBuilt.executors.disable_scheduled_task!(
        { id: createdRes.task.id },
        'tc_pet_dis_ops'
      )
    ).rejects.toThrow(/ops|无权/);
    expect(ctx.db.getScheduledTask(recurringRes.task.id)?.title).toBe('每日早报');

    // Updating a pet task from pet mode cannot escalate persona to 'ops'
    const petUpdated = (await petBuilt.executors.update_scheduled_task!(
      { id: petCreated.task.id, title: '宠物模式改名提醒', persona: 'ops' },
      'tc_pet_upd_self'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(petUpdated.task.title).toBe('宠物模式改名提醒');
    expect(petUpdated.task.persona).toBe('pet');

    // Ops REST API: GET / POST / PATCH / DELETE /api/ops/scheduled-tasks (requires auth)
    const authHeaders = {
      Authorization: 'Bearer sched-master-token',
      'Content-Type': 'application/json',
    };
    expect((await ctx.app.request('/api/ops/scheduled-tasks')).status).toBe(401);
    expect(
      (
        await ctx.app.request('/api/ops/scheduled-tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'No auth', prompt: 'x', schedule_kind: 'once', delay_minutes: 1 }),
        })
      ).status
    ).toBe(401);

    const apiRes = await ctx.app.request('/api/ops/scheduled-tasks', {
      headers: { Authorization: 'Bearer sched-master-token' },
    });
    expect(apiRes.status).toBe(200);
    const apiJson = (await apiRes.json()) as { ok: boolean; data: ScheduledTaskDto[] };
    expect(apiJson.ok).toBe(true);
    expect(apiJson.data.length).toBe(3);
    expect(apiJson.data.find((t) => t.id === createdRes.task.id)?.last_status).toBe('failed');

    // POST validation errors -> 400
    expect(
      (
        await ctx.app.request('/api/ops/scheduled-tasks', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ title: '', prompt: 'bad', schedule_kind: 'once', delay_minutes: 1 }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await ctx.app.request('/api/ops/scheduled-tasks', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            title: 'Reject ntfy',
            prompt: 'bad',
            schedule_kind: 'once',
            delay_minutes: 1,
            ntfy: true,
          }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await ctx.app.request('/api/ops/scheduled-tasks', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ title: 'Missing hour', prompt: 'bad', schedule_kind: 'daily_at' }),
        })
      ).status
    ).toBe(400);

    // POST valid ops task -> 201
    const postRes = await ctx.app.request('/api/ops/scheduled-tasks', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'API 创建运维巡检',
        prompt: '检查负载',
        schedule_kind: 'every_n_hours',
        hours: 4,
        persona: 'ops',
      }),
    });
    expect(postRes.status).toBe(201);
    const posted = ((await postRes.json()) as { ok: boolean; data: ScheduledTaskDto }).data;
    expect(posted.title).toBe('API 创建运维巡检');
    expect(posted.persona).toBe('ops');
    expect(posted.enabled).toBe(true);

    // PATCH existing -> 200, invalid -> 400, missing -> 404
    const patchRes = await ctx.app.request(`/api/ops/scheduled-tasks/${posted.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ title: 'API 更新运维巡检', persona: 'pet', hours: 6, schedule_kind: 'every_n_hours' }),
    });
    expect(patchRes.status).toBe(200);
    const patched = ((await patchRes.json()) as { ok: boolean; data: ScheduledTaskDto }).data;
    expect(patched.title).toBe('API 更新运维巡检');
    expect(patched.persona).toBe('pet');
    expect(patched.schedule).toEqual({ kind: 'every_n_hours', hours: 6 });

    expect(
      (
        await ctx.app.request(`/api/ops/scheduled-tasks/${posted.id}`, {
          method: 'PATCH',
          headers: authHeaders,
          body: JSON.stringify({ ntfy: false }),
        })
      ).status
    ).toBe(400);
    expect(
      (
        await ctx.app.request('/api/ops/scheduled-tasks/sched_nonexistent', {
          method: 'PATCH',
          headers: authHeaders,
          body: JSON.stringify({ enabled: false }),
        })
      ).status
    ).toBe(404);

    // DELETE existing -> 200 (disabled), missing -> 404
    const delRes = await ctx.app.request(`/api/ops/scheduled-tasks/${posted.id}`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer sched-master-token' },
    });
    expect(delRes.status).toBe(200);
    const deleted = ((await delRes.json()) as { ok: boolean; data: ScheduledTaskDto }).data;
    expect(deleted.enabled).toBe(false);
    expect(deleted.next_run_at).toBeNull();

    expect(
      (
        await ctx.app.request('/api/ops/scheduled-tasks/sched_nonexistent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer sched-master-token' },
        })
      ).status
    ).toBe(404);
  });
});
