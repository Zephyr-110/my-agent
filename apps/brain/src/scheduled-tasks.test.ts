import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScheduledTaskDto } from '@my-agent/shared';
import type { NtfyNotification } from './adapters/notify.js';
import { type BrainRuntimeContext, bootstrapBrain } from './index.js';
import { AgentDatabase } from './memory/db.js';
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
        target_session_id: null,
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

    // The explicitly independent run uses a new session and the scheduled step budget.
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
    expect(petSessionId).toBe('sess_pet');
  });

  it('uses the scheduled persona default for an incompatible target and records failure if it is missing', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);
    const notifications: NtfyNotification[] = [];
    ctx.notify.send = async (notice) => {
      notifications.push(notice);
      return true;
    };
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async () => ({
      text: 'done', toolCalls: [], providerId: 'mock', modelId: 'mock',
    });

    const now = Date.UTC(2026, 11, 19, 0);
    const target = ctx.db.createSession({ kind: 'pet', title: 'Pet target' });
    const makeTask = (runAt: number) => ctx.scheduledTasks.createTask({
      title: 'Pet reminder',
      prompt: 'Remind me to take a break',
      persona: 'pet',
      target_session_id: target.id,
      schedule_kind: 'once',
      run_at: runAt,
    }, now);
    const first = makeTask(now + 60_000);
    const second = makeTask(now + 120_000);
    ctx.db.sqlite.prepare("UPDATE sessions SET kind = 'main' WHERE id = ?").run(target.id);
    const sessions = ctx.db.listSessions().length;

    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(now + 60_000))).toBe(true);
    expect(ctx.db.getScheduledTask(first.id)).toMatchObject({
      last_status: 'completed', last_result_ref: expect.stringMatching(/^session:sess_pet:task:/),
    });
    expect(ctx.db.listSessions()).toHaveLength(sessions);
    expect(ctx.db.listMessages(target.id)).toHaveLength(0);

    ctx.db.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run('sess_pet');
    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(now + 120_000))).toBe(true);
    expect(ctx.db.getScheduledTask(second.id)).toMatchObject({
      last_status: 'failed', last_result_ref: null, enabled: false,
    });
    expect(ctx.db.listSessions()).toHaveLength(sessions - 1);
    expect(ctx.db.listMessages('sess_main')).toHaveLength(0);
    expect(notifications.at(-1)?.message).toContain('未找到可用的同人格默认会话');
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

    // Verify tool availability in both ops and owner pet mode,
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
      'delete_scheduled_task',
    ]) {
      expect(opsBuilt.tools).toHaveProperty(name);
      expect(petBuilt.tools).toHaveProperty(name);
    }
    expect(petBuilt.tools.create_scheduled_task?.description).not.toMatch(/ops|ntfy/i);
    expect(petBuilt.tools.create_scheduled_task?.inputSchema?.shape).not.toHaveProperty('persona');
    expect(petBuilt.tools.list_scheduled_tasks?.inputSchema?.shape).not.toHaveProperty('persona');
    expect(petBuilt.tools.update_scheduled_task?.inputSchema?.shape).not.toHaveProperty('persona');
    expect(petBuilt.tools.update_scheduled_task?.description).not.toMatch(/persona|ops|ntfy/i);

    // Exercise scheduled tools through ToolRegistry executors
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

    const target = { id: recurringRes.task.id };
    await expect(petBuilt.executors.delete_scheduled_task!(target, 'tc_pet_delete_ops'))
      .rejects.toThrow(/无权/);
    await expect(opsBuilt.executors.delete_scheduled_task!(target, 'tc_delete'))
      .resolves.toEqual({ ok: true, id: target.id, deleted: true });
    expect(ctx.db.getScheduledTask(target.id)).toBeNull();
    await expect(opsBuilt.executors.delete_scheduled_task!(target, 'tc_delete_again'))
      .rejects.toThrow(`定时任务 "${target.id}" 不存在`);
    await petBuilt.executors.delete_scheduled_task!({ id: petCreated.task.id }, 'tc_pet_delete');
    expect(ctx.db.getScheduledTask(petCreated.task.id)).toBeNull();

    expect(
      (
        await ctx.app.request('/api/ops/scheduled-tasks/sched_nonexistent', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer sched-master-token' },
        })
      ).status
    ).toBe(404);
  });

  it('delivers scheduled tasks to target session by default or explicit override, falls back if deleted, enforces persona isolation, migrates legacy DBs, and serializes same-session execution', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);

    ctx.notify.send = async () => true;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (_role, input) => {
      const lastMsg = input.messages[input.messages.length - 1];
      const text = typeof lastMsg?.content === 'string' ? lastMsg.content : '';
      return {
        text: `已执行：${text}`,
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock-model',
      };
    };

    // Preserve pre-existing L2 session summary on sess_main to ensure target delivery never overwrites it
    ctx.db.updateSessionSummary('sess_main', '主会话既有 L2 摘要');

    const opsTaskRec = ctx.db.createTask({
      sessionId: 'sess_main',
      mode: 'ops',
      goal: 'create schedule from main',
      maxSteps: 10,
      status: 'PENDING',
    });
    const petTaskRec = ctx.db.createTask({
      sessionId: 'sess_pet',
      mode: 'pet_social',
      goal: 'create schedule from pet',
      maxSteps: 10,
      status: 'PENDING',
    });
    const runtimeAny = ctx.runtime as unknown as {
      buildToolsForTask: (
        task: typeof opsTaskRec,
        isPetMode: boolean
      ) => {
        executors: Record<string, (input: Record<string, unknown>, id: string) => Promise<unknown>>;
      };
    };
    const opsTools = runtimeAny.buildToolsForTask(opsTaskRec, false).executors;
    const petTools = runtimeAny.buildToolsForTask(petTaskRec, true).executors;

    const baseMs = new Date(2026, 11, 14, 10, 0, 0, 0).getTime();

    // 1. Default target = dispatching session (ops -> sess_main, pet -> sess_pet)
    const defaultOpsRes = (await opsTools.create_scheduled_task!(
      {
        title: '默认回派活会话',
        prompt: '汇报主会话巡检',
        schedule_kind: 'once',
        run_at: baseMs + 10_000,
      },
      'tc_def_ops'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(defaultOpsRes.task.target_session_id).toBe('sess_main');
    expect(defaultOpsRes.task.target_session_title).toBe(ctx.db.getSession('sess_main')?.title);

    const sessionsBefore = ctx.db.listSessions().length;
    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(baseMs + 10_000))).toBe(true);
    expect(ctx.db.listSessions().length).toBe(sessionsBefore); // No new session created
    const afterDefaultOps = ctx.db.getScheduledTask(defaultOpsRes.task.id)!;
    expect(afterDefaultOps.last_status).toBe('completed');
    expect(afterDefaultOps.last_result_ref).toMatch(/^session:sess_main:task:tsk_/);
    const mainMsgs = ctx.db.listMessages('sess_main', 10);
    expect(mainMsgs.some((m) => m.role === 'user' && m.content === '汇报主会话巡检')).toBe(true);
    expect(mainMsgs.some((m) => m.role === 'assistant' && m.content.includes('已执行：汇报主会话巡检'))).toBe(true);
    expect(ctx.db.getSession('sess_main')?.summary).toBe('主会话既有 L2 摘要');

    const defaultPetRes = (await petTools.create_scheduled_task!(
      {
        title: '宠物默认回派活会话',
        prompt: '提醒喝温水',
        schedule_kind: 'once',
        run_at: baseMs + 20_000,
      },
      'tc_def_pet'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(defaultPetRes.task.target_session_id).toBe('sess_pet');
    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(baseMs + 20_000))).toBe(true);
    expect(ctx.db.getScheduledTask(defaultPetRes.task.id)?.last_result_ref).toMatch(/^session:sess_pet:task:tsk_/);

    // 2. Explicit target = another same-persona session, and explicit "new" creates a fresh session
    const secondOpsSession = ctx.db.createSession({ kind: 'main', title: '巡检专用会话' });
    const targetedRes = (await opsTools.create_scheduled_task!(
      {
        title: '指定专用会话',
        prompt: '投递到巡检专用会话',
        schedule_kind: 'once',
        run_at: baseMs + 30_000,
        target_session_id: secondOpsSession.id,
      },
      'tc_target_other'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(targetedRes.task.target_session_id).toBe(secondOpsSession.id);
    expect(targetedRes.task.target_session_title).toBe('巡检专用会话');
    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(baseMs + 30_000))).toBe(true);
    expect(ctx.db.getScheduledTask(targetedRes.task.id)?.last_result_ref).toMatch(
      new RegExp(`^session:${secondOpsSession.id}:task:tsk_`)
    );
    expect(
      ctx.db
        .listMessages(secondOpsSession.id, 10)
        .some((m) => m.role === 'assistant' && m.content.includes('投递到巡检专用会话'))
    ).toBe(true);

    const explicitNewRes = (await opsTools.create_scheduled_task!(
      {
        title: '显式新建会话',
        prompt: '每次开新窗口',
        schedule_kind: 'once',
        run_at: baseMs + 40_000,
        target_session_id: 'new',
      },
      'tc_explicit_new'
    )) as { ok: boolean; task: ScheduledTaskDto };
    expect(explicitNewRes.task.target_session_id).toBeNull();
    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(baseMs + 40_000))).toBe(true);
    const newSessId = ctx.db.getScheduledTask(explicitNewRes.task.id)!.last_result_ref!.split(':')[1]!;
    expect(newSessId).not.toBe('sess_main');
    expect(ctx.db.getSession(newSessId)?.title).toContain('[定时任务] 显式新建会话');

    // 3. A deleted target falls back to the existing same-persona default.
    const disposableSess = ctx.db.createSession({ kind: 'main', title: '即将被删除的会话' });
    const fallbackTask = ctx.scheduledTasks.createTask(
      {
        title: '目标被删自动兜底',
        prompt: '目标删了也要稳稳执行',
        schedule_kind: 'once',
        run_at: baseMs + 50_000,
        persona: 'ops',
        target_session_id: disposableSess.id,
      },
      baseMs
    );
    ctx.db.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(disposableSess.id);
    expect(ctx.db.getSession(disposableSess.id)).toBeNull();
    expect(ctx.db.getScheduledTask(fallbackTask.id)?.target_session_title).toBeNull();

    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(baseMs + 50_000))).toBe(true);
    const afterFallback = ctx.db.getScheduledTask(fallbackTask.id)!;
    expect(afterFallback.last_status).toBe('completed');
    const fallbackSessId = afterFallback.last_result_ref!.split(':')[1]!;
    expect(fallbackSessId).toBe('sess_main');
    expect(ctx.db.listSessions()).toHaveLength(sessionsBefore + 2);

    // 4. Cross-persona target session is strictly rejected across service, tools, and REST API
    await expect(
      opsTools.create_scheduled_task!(
        {
          title: 'ops 越权指 pet',
          prompt: 'bad',
          schedule_kind: 'once',
          delay_minutes: 5,
          persona: 'ops',
          target_session_id: 'sess_pet',
        },
        'tc_cross_1'
      )
    ).rejects.toThrow(/跨人格|ops/);

    await expect(
      petTools.create_scheduled_task!(
        {
          title: 'pet 越权指 ops',
          prompt: 'bad',
          schedule_kind: 'once',
          delay_minutes: 5,
          target_session_id: 'sess_main',
        },
        'tc_cross_2'
      )
    ).rejects.toThrow(/跨人格|pet/);

    expect(() =>
      ctx.scheduledTasks.updateTask(defaultOpsRes.task.id, { persona: 'pet' })
    ).toThrow(/跨人格/);

    const authHeaders = {
      Authorization: 'Bearer sched-master-token',
      'Content-Type': 'application/json',
    };
    const crossApiRes = await ctx.app.request('/api/ops/scheduled-tasks', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'API 跨人格',
        prompt: 'x',
        schedule_kind: 'once',
        delay_minutes: 5,
        persona: 'ops',
        target_session_id: 'sess_pet',
      }),
    });
    expect(crossApiRes.status).toBe(400);

    // 5. Same-session queueing: scheduled task waits behind an active task in the same session
    let activeInSession = 0;
    let maxConcurrentInSession = 0;
    let releaseFirst!: () => void;
    const firstTurnEntered = new Promise<void>((resolve) => {
      ctx.llm.streamSingleStep = async (_role, input) => {
        activeInSession += 1;
        maxConcurrentInSession = Math.max(maxConcurrentInSession, activeInSession);
        const lastMsg = input.messages[input.messages.length - 1];
        const text = typeof lastMsg?.content === 'string' ? lastMsg.content : '';
        if (text === '用户正在跑的长请求') {
          resolve();
          await new Promise<void>((done) => {
            releaseFirst = done;
          });
        }
        activeInSession -= 1;
        return {
          text: `回复：${text}`,
          toolCalls: [],
          providerId: 'mock',
          modelId: 'mock-model',
        };
      };
    });

    const queueSess = ctx.db.createSession({ kind: 'main', title: '串行排队验证会话' });
    const userEnq = ctx.runtime.enqueueUserMessage({
      sessionId: queueSess.id,
      content: '用户正在跑的长请求',
      deferExecution: true,
    });
    const userExecPromise = ctx.runtime.executeTask(userEnq.taskId);
    await firstTurnEntered;

    const queuedSched = ctx.scheduledTasks.createTask(
      {
        title: '同会话排队任务',
        prompt: '排在用户请求后面的定时任务',
        schedule_kind: 'once',
        run_at: baseMs + 60_000,
        persona: 'ops',
        target_session_id: queueSess.id,
      },
      baseMs
    );
    const schedPromise = ctx.heartbeat.runJobById(
      SCHEDULED_TASKS_JOB_ID,
      new Date(baseMs + 60_000)
    );

    // Yield microtasks/macrotask while user task is still blocked -> scheduled task must still be waiting
    await new Promise((r) => setTimeout(r, 40));
    expect(maxConcurrentInSession).toBe(1);
    expect(ctx.db.listMessages(queueSess.id, 10).map((m) => m.content)).toEqual(['用户正在跑的长请求']);

    releaseFirst();
    await Promise.all([userExecPromise, schedPromise]);

    expect(maxConcurrentInSession).toBe(1);
    expect(ctx.db.getScheduledTask(queuedSched.id)?.last_status).toBe('completed');
    expect(ctx.db.listMessages(queueSess.id, 10).map((m) => `${m.role}:${m.content}`)).toEqual([
      'user:用户正在跑的长请求',
      'assistant:回复：用户正在跑的长请求',
      'user:排在用户请求后面的定时任务',
      'assistant:回复：排在用户请求后面的定时任务',
    ]);

    // 6. Legacy SQLite DB lacking `target_session_id` migrates idempotently and preserves NULL behavior
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-legacy-sched-'));
    cleanups.push(() => fs.rmSync(legacyDir, { recursive: true, force: true }));
    const legacyDbPath = path.join(legacyDir, 'agent.db');
    const raw = new Database(legacyDbPath);
    raw.exec(`
      CREATE TABLE scheduled_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        trigger TEXT NOT NULL DEFAULT 'time',
        schedule_json TEXT NOT NULL,
        persona TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT NOT NULL DEFAULT 'never',
        last_result_ref TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO scheduled_tasks (
        id, title, prompt, trigger, schedule_json, persona, enabled, next_run_at, created_at, updated_at
      ) VALUES (
        'sched_legacy_1', '旧库定时任务', '检查旧库兼容', 'time', '{"kind":"once","run_at":1700000000000}', 'ops', 1, 1700000000000, 1700000000000, 1700000000000
      );
    `);
    raw.close();

    const migratedDb = new AgentDatabase(legacyDbPath);
    const legacyTask = migratedDb.getScheduledTask('sched_legacy_1');
    expect(legacyTask?.target_session_id).toBeNull();
    expect(legacyTask?.target_session_title).toBeNull();
    migratedDb.close();

    // Opening a second time is idempotent
    const reopenedDb = new AgentDatabase(legacyDbPath);
    expect(reopenedDb.getScheduledTask('sched_legacy_1')?.target_session_id).toBeNull();
    reopenedDb.close();
  });

  it('tags scheduled wake-ups without stripping LLM context and backfills legacy wake-up rows', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);

    ctx.notify.send = async () => true;
    ctx.llm.hasConfiguredRole = () => true;

    const seenPrompts: string[] = [];
    ctx.llm.streamSingleStep = async (_role, input) => {
      const lastMsg = input.messages[input.messages.length - 1];
      const text = typeof lastMsg?.content === 'string' ? lastMsg.content : '';
      seenPrompts.push(text);
      return {
        text: `已收到并处理：${text}`,
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock-model',
      };
    };

    // 1. Human message posted via chat HTTP route gets source='user'
    const authHeaders = {
      Authorization: 'Bearer sched-master-token',
      'Content-Type': 'application/json',
    };
    const humanPost = await ctx.app.request('/api/chat/sessions/sess_main/messages', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ content: '早上好酷酷' }),
    });
    expect(humanPost.status).toBe(202);
    const humanPostJson = (await humanPost.json()) as {
      ok: boolean;
      data: { message_id: string; task_id: string };
    };
    await new Promise<void>((r) => setImmediate(r));
    await ctx.runtime.waitForSessionIdle('sess_main');
    expect(ctx.db.getMessage(humanPostJson.data.message_id)?.source).toBe('user');

    // 2. Scheduled task delivered into sess_main writes source='scheduled_task' and stays in LLM context
    const baseMs = new Date(2026, 11, 15, 9, 0, 0, 0).getTime();
    ctx.scheduledTasks.createTask(
      {
        title: '晨间提醒',
        prompt: '提醒主人喝一杯温水',
        schedule_kind: 'once',
        run_at: baseMs + 60_000,
        persona: 'ops',
        target_session_id: 'sess_main',
      },
      baseMs
    );
    expect(await ctx.heartbeat.runJobById(SCHEDULED_TASKS_JOB_ID, new Date(baseMs + 60_000))).toBe(
      true
    );
    expect(seenPrompts).toContain('提醒主人喝一杯温水');

    const getRes = await ctx.app.request('/api/chat/sessions/sess_main/messages?limit=20', {
      headers: { Authorization: 'Bearer sched-master-token' },
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      ok: boolean;
      data: { messages: Array<{ role: string; content: string; source?: string }> };
    };
    const humanMsg = getBody.data.messages.find(
      (m) => m.role === 'user' && m.content === '早上好酷酷'
    );
    const wakeupMsg = getBody.data.messages.find(
      (m) => m.role === 'user' && m.content === '提醒主人喝一杯温水'
    );
    const assistantMsg = getBody.data.messages.find(
      (m) => m.role === 'assistant' && m.content.includes('已收到并处理：提醒主人喝一杯温水')
    );
    expect(humanMsg?.source).toBe('user');
    expect(wakeupMsg?.source).toBe('scheduled_task');
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg?.source).toBeUndefined();

    // Legacy SQLite DB (pre-source column) idempotently backfills historical wake-up messages.
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-legacy-wakeup-'));
    cleanups.push(() => fs.rmSync(legacyDir, { recursive: true, force: true }));
    const legacyDbPath = path.join(legacyDir, 'agent.db');
    const raw = new Database(legacyDbPath);
    raw.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        tool_calls TEXT,
        attachments TEXT,
        is_compacted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        parent_task_id TEXT,
        mode TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        step_count INTEGER NOT NULL DEFAULT 0,
        max_steps INTEGER NOT NULL DEFAULT 30,
        last_error_sig TEXT,
        same_error_count INTEGER NOT NULL DEFAULT 0,
        checkpoint_json TEXT,
        result_summary TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE scheduled_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        trigger TEXT NOT NULL DEFAULT 'time',
        schedule_json TEXT NOT NULL,
        persona TEXT NOT NULL,
        target_session_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT NOT NULL DEFAULT 'never',
        last_result_ref TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      -- Main session with: human message BEFORE task, recurring wake-up run #1, edited-prompt wake-up run #2 (linked by last_result_ref)
      INSERT INTO sessions VALUES ('sess_main', 'main', '主对话', NULL, 1000, 50000);
      INSERT INTO scheduled_tasks VALUES (
        'sched_hist_1', '每日巡检', '旧版巡检提示词', 'time',
        '{"kind":"daily_at","hour":9,"minute":0}', 'ops', 'sess_main', 1, 90000, 40000,
        'completed', 'session:sess_main:task:tsk_run2', 10000, 40000
      );
      INSERT INTO messages VALUES ('msg_human_before', 'sess_main', 'user', '旧版巡检提示词', NULL, NULL, 0, 5000);
      INSERT INTO messages VALUES ('msg_sched_run1', 'sess_main', 'user', '旧版巡检提示词', NULL, NULL, 0, 20000);
      INSERT INTO messages VALUES ('msg_asst_run1', 'sess_main', 'assistant', '巡检一切正常', NULL, NULL, 0, 21000);
      INSERT INTO messages VALUES ('msg_sched_run2', 'sess_main', 'user', '改过名字的巡检提示词', NULL, NULL, 0, 40000);
      INSERT INTO tasks VALUES ('tsk_run2', 'sess_main', NULL, 'ops', '改过名字的巡检提示词', 'COMPLETED', 1, 30, NULL, 0, NULL, 'ok', 40005, 41000);
      INSERT INTO messages VALUES ('msg_human_after', 'sess_main', 'user', '谢谢，辛苦了', NULL, NULL, 0, 45000);

      -- Dedicated [定时任务] pet session with initial wake-up + later human follow-up
      INSERT INTO sessions VALUES ('sess_pet_sched', 'pet', '[定时任务] 喝水提醒 (2026-12-14)', NULL, 60000, 80000);
      INSERT INTO messages VALUES ('msg_pet_wakeup', 'sess_pet_sched', 'user', '提醒主人喝水', NULL, NULL, 0, 60010);
      INSERT INTO messages VALUES ('msg_pet_reply', 'sess_pet_sched', 'assistant', '快去喝水呀', NULL, NULL, 0, 61000);
      INSERT INTO messages VALUES ('msg_pet_followup', 'sess_pet_sched', 'user', '好哒我喝完啦', NULL, NULL, 0, 80000);

      -- Legacy heartbeat prompt in an arbitrary session
      INSERT INTO messages VALUES ('msg_hb_legacy', 'sess_main', 'user', '请按 HEARTBEAT.md 推进以下未完成的跨天事项并汇报进展：\n- [ ] 任务A', NULL, NULL, 0, 46000);
    `);
    raw.close();

    const migrated = new AgentDatabase(legacyDbPath);
    // All rows preserved (zero deletions)
    expect(migrated.listMessages('sess_main', 20)).toHaveLength(6);
    expect(migrated.listMessages('sess_pet_sched', 20)).toHaveLength(3);

    // Historical wake-ups accurately tagged
    expect(migrated.getMessage('msg_sched_run1')?.source).toBe('scheduled_task');
    expect(migrated.getMessage('msg_sched_run2')?.source).toBe('scheduled_task');
    expect(migrated.getMessage('msg_pet_wakeup')?.source).toBe('scheduled_task');
    expect(migrated.getMessage('msg_hb_legacy')?.source).toBe('heartbeat');

    // Human messages (including pre-task matching text & later follow-up) and assistant replies untouched
    expect(migrated.getMessage('msg_human_before')?.source).toBeUndefined();
    expect(migrated.getMessage('msg_human_after')?.source).toBeUndefined();
    expect(migrated.getMessage('msg_asst_run1')?.source).toBeUndefined();
    expect(migrated.getMessage('msg_pet_reply')?.source).toBeUndefined();
    expect(migrated.getMessage('msg_pet_followup')?.source).toBeUndefined();
    migrated.close();

    // Reopening is idempotent
    const reopened = new AgentDatabase(legacyDbPath);
    expect(reopened.getMessage('msg_sched_run1')?.source).toBe('scheduled_task');
    expect(reopened.getMessage('msg_human_before')?.source).toBeUndefined();
    reopened.close();
  });
});
