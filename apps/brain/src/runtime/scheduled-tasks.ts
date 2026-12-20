import {
  DEFAULT_SCHEDULED_TASK_TARGET,
  type ScheduledTaskDto,
  type ScheduledTaskLastStatus,
  type ScheduledTaskPersona,
  type ScheduledTaskSchedule,
  type SessionKind,
} from '@my-agent/shared';
import type { LlmRouter } from '../adapters/llm.js';
import type { NotifyAdapter } from '../adapters/notify.js';
import type { AgentDatabase } from '../memory/db.js';
import type { TokenQuota } from '../tenants/quota.js';
import type { ScheduledJobContext } from './scheduler.js';

export const DEFAULT_SCHEDULED_TASK_MAX_STEPS = 30;
export const SCHEDULED_TASKS_TICK_INTERVAL_MS = 60_000;

/**
 * Enforces strict persona isolation for scheduled task delivery targets:
 * - `pet` scheduled tasks may only target `pet` sessions.
 * - `ops` scheduled tasks may only target `main` or `heartbeat` sessions (never `pet` or `subagent`).
 */
export function isSessionCompatibleWithPersona(
  sessionKind: SessionKind,
  persona: ScheduledTaskPersona
): boolean {
  if (persona === 'pet') {
    return sessionKind === 'pet';
  }
  return sessionKind === 'main' || sessionKind === 'heartbeat';
}

/**
 * Computes the first `next_run_at` timestamp (epoch ms) for a newly created or re-enabled task.
 */
export function computeInitialNextRunAt(schedule: ScheduledTaskSchedule, nowMs: number): number {
  if (schedule.kind === 'once') {
    return schedule.run_at;
  }
  if (schedule.kind === 'every_n_hours') {
    return nowMs + schedule.hours * 3_600_000;
  }
  // daily_at (local host timezone)
  const next = new Date(nowMs);
  next.setHours(schedule.hour, schedule.minute, 0, 0);
  if (next.getTime() <= nowMs) {
    next.setDate(next.getDate() + 1);
  }
  return next.getTime();
}

/**
 * Computes the subsequent `next_run_at` strictly AFTER `executedAtMs`.
 *
 * Missed-run catch-up guarantee:
 * Because next run is always anchored strictly ahead of `executedAtMs` (never incremented
 * from the stale missed `next_run_at`), recovering from prolonged downtime triggers AT MOST
 * ONE catch-up run and NEVER cascades multiple backfilled executions.
 */
export function computeNextRunAfterExecution(
  schedule: ScheduledTaskSchedule,
  executedAtMs: number
): number | null {
  if (schedule.kind === 'once') {
    return null;
  }
  if (schedule.kind === 'every_n_hours') {
    return executedAtMs + schedule.hours * 3_600_000;
  }
  const next = new Date(executedAtMs);
  next.setHours(schedule.hour, schedule.minute, 0, 0);
  if (next.getTime() <= executedAtMs) {
    next.setDate(next.getDate() + 1);
  }
  return next.getTime();
}

export interface ScheduleInputSpec {
  schedule_kind: 'daily_at' | 'every_n_hours' | 'once';
  hour?: number;
  minute?: number;
  hours?: number;
  run_at?: string | number;
  delay_minutes?: number;
}

export function parseScheduleSpec(
  input: ScheduleInputSpec,
  nowMs: number = Date.now()
): ScheduledTaskSchedule {
  if (input.schedule_kind === 'daily_at') {
    const hour = input.hour;
    const minute = input.minute ?? 0;
    if (
      typeof hour !== 'number' ||
      !Number.isInteger(hour) ||
      hour < 0 ||
      hour > 23 ||
      !Number.isInteger(minute) ||
      minute < 0 ||
      minute > 59
    ) {
      throw new Error('daily_at 计划需要有效的 hour (0-23) 与 minute (0-59)。');
    }
    return { kind: 'daily_at', hour, minute };
  }

  if (input.schedule_kind === 'every_n_hours') {
    const hours = input.hours;
    if (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 168) {
      throw new Error('every_n_hours 计划需要有效的整数 hours (1-168)。');
    }
    return { kind: 'every_n_hours', hours };
  }

  // once
  if (typeof input.delay_minutes === 'number' && Number.isFinite(input.delay_minutes)) {
    if (input.delay_minutes <= 0 || input.delay_minutes > 60 * 24 * 365) {
      throw new Error('delay_minutes 必须在 0 到 525600 分钟之间。');
    }
    return { kind: 'once', run_at: Math.round(nowMs + input.delay_minutes * 60_000) };
  }

  if (typeof input.run_at === 'number' && Number.isFinite(input.run_at) && input.run_at > 0) {
    return { kind: 'once', run_at: Math.floor(input.run_at) };
  }

  if (typeof input.run_at === 'string' && input.run_at.trim().length > 0) {
    const raw = input.run_at.trim();
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 1_000_000_000_000) {
      return { kind: 'once', run_at: Math.floor(asNum) };
    }
    const parsedMs = Date.parse(raw);
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return { kind: 'once', run_at: parsedMs };
    }
  }

  throw new Error('once 一次性计划需要提供有效的 run_at（ISO 时间或毫秒时间戳）或 delay_minutes。');
}

export interface ScheduledTaskRunnerDeps {
  petOnly?: boolean;
  db: AgentDatabase;
  llm: LlmRouter;
  notify: NotifyAdapter;
  quota?: TokenQuota;
  scheduledTaskMaxSteps?: number;
}

export class ScheduledTaskRunner {
  private activeScheduledTaskId: string | null = null;
  private readonly maxSteps: number;

  constructor(private readonly deps: ScheduledTaskRunnerDeps) {
    this.maxSteps = deps.scheduledTaskMaxSteps ?? DEFAULT_SCHEDULED_TASK_MAX_STEPS;
  }

  isRunning(): boolean {
    return this.activeScheduledTaskId !== null;
  }

  getActiveScheduledTaskId(): string | null {
    return this.activeScheduledTaskId;
  }

  resolveDefaultTargetSessionId(
    sessionId: string | null | undefined,
    persona: ScheduledTaskPersona
  ): string {
    return this.findCompatibleTarget(sessionId, persona) ?? DEFAULT_SCHEDULED_TASK_TARGET;
  }

  private findCompatibleTarget(
    sessionId: string | null | undefined,
    persona: ScheduledTaskPersona
  ): string | null {
    const id = sessionId?.trim();
    const session = id ? this.deps.db.getSession(id) : null;
    return session && isSessionCompatibleWithPersona(session.kind, persona) ? session.id : null;
  }

  private validateTargetSession(
    targetSessionId: string | null | undefined,
    persona: ScheduledTaskPersona
  ): string | null {
    // Existing tasks and callers use an explicit null to request a dedicated session.
    if (targetSessionId === null) return null;
    const id = targetSessionId?.trim() || DEFAULT_SCHEDULED_TASK_TARGET;
    if (id === 'new') return null;
    if (id === DEFAULT_SCHEDULED_TASK_TARGET) return id;
    const sess = this.deps.db.getSession(id);
    if (!sess) {
      throw new Error(`目标会话 "${id}" 不存在。`);
    }
    if (!isSessionCompatibleWithPersona(sess.kind, persona)) {
      throw new Error(
        persona === 'pet'
          ? `跨人格目标会话被拒绝：pet 定时任务只能回 pet 会话，无法指定 ${sess.kind} 会话 "${id}"。`
          : `跨人格目标会话被拒绝：ops 定时任务只能回 ops 会话，无法指定 ${sess.kind} 会话 "${id}"。`
      );
    }
    return sess.id;
  }

  createTask(
    input: {
      title: string;
      prompt: string;
      persona?: ScheduledTaskPersona;
      target_session_id?: string | null;
      enabled?: boolean;
    } & ScheduleInputSpec,
    nowMs: number = Date.now()
  ): ScheduledTaskDto {
    const title = input.title.trim();
    const prompt = input.prompt.trim();
    if (!title) throw new Error('定时任务标题不能为空。');
    if (!prompt) throw new Error('定时任务提示词 prompt 不能为空。');

    const persona: ScheduledTaskPersona = this.deps.petOnly ? 'pet' : input.persona ?? 'ops';
    const targetSessionId = this.validateTargetSession(input.target_session_id, persona);
    const enabled = input.enabled !== false;
    const schedule = parseScheduleSpec(input, nowMs);
    const nextRunAt = enabled ? computeInitialNextRunAt(schedule, nowMs) : null;

    return this.deps.db.createScheduledTask({
      title,
      prompt,
      trigger: 'time',
      schedule,
      persona,
      targetSessionId,
      enabled,
      nextRunAt,
    });
  }

  updateTask(
    id: string,
    patch: {
      title?: string;
      prompt?: string;
      persona?: ScheduledTaskPersona;
      target_session_id?: string | null;
      enabled?: boolean;
    } & Partial<ScheduleInputSpec>,
    nowMs: number = Date.now()
  ): ScheduledTaskDto {
    const existing = this.deps.db.getScheduledTask(id);
    if (!existing || (this.deps.petOnly && existing.persona !== 'pet')) {
      throw new Error(`定时任务 "${id}" 不存在。`);
    }

    const nextPersona: ScheduledTaskPersona =
      !this.deps.petOnly && patch.persona !== undefined ? patch.persona : existing.persona;

    let validatedTarget: string | null | undefined;
    if (patch.target_session_id !== undefined) {
      validatedTarget = this.validateTargetSession(patch.target_session_id, nextPersona);
    } else if (
      nextPersona !== existing.persona &&
      existing.target_session_id &&
      existing.target_session_id !== DEFAULT_SCHEDULED_TASK_TARGET
    ) {
      // Prevent changing persona while leaving an incompatible target_session_id attached
      const existingSess = this.deps.db.getSession(existing.target_session_id);
      if (existingSess && !isSessionCompatibleWithPersona(existingSess.kind, nextPersona)) {
        throw new Error(
          nextPersona === 'pet'
            ? `跨人格目标会话被拒绝：切换为 pet 人格时，请同步更换或清空原 ${existingSess.kind} 目标会话 "${existingSess.id}"。`
            : `跨人格目标会话被拒绝：切换为 ops 人格时，请同步更换或清空原 ${existingSess.kind} 目标会话 "${existingSess.id}"。`
        );
      }
    }

    let nextSchedule = existing.schedule;
    let scheduleChanged = false;
    if (patch.schedule_kind) {
      nextSchedule = parseScheduleSpec(patch as ScheduleInputSpec, nowMs);
      scheduleChanged = true;
    }

    const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
    let nextRunAt = existing.next_run_at;
    if (!nextEnabled) {
      nextRunAt = null;
    } else if (scheduleChanged || !existing.enabled || nextRunAt === null) {
      nextRunAt = computeInitialNextRunAt(nextSchedule, nowMs);
    }

    return this.deps.db.updateScheduledTask(id, {
      ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
      ...(patch.prompt !== undefined ? { prompt: patch.prompt.trim() } : {}),
      ...(!this.deps.petOnly && patch.persona !== undefined ? { persona: patch.persona } : {}),
      ...(validatedTarget !== undefined ? { target_session_id: validatedTarget } : {}),
      ...(scheduleChanged ? { schedule: nextSchedule } : {}),
      enabled: nextEnabled,
      next_run_at: nextRunAt,
    })!;
  }

  disableTask(id: string): ScheduledTaskDto {
    if (this.deps.petOnly && this.deps.db.getScheduledTask(id)?.persona !== 'pet') {
      throw new Error(`定时任务 "${id}" 不存在。`);
    }
    const disabled = this.deps.db.disableScheduledTask(id);
    if (!disabled) {
      throw new Error(`定时任务 "${id}" 不存在。`);
    }
    return disabled;
  }

  deleteTask(id: string): void {
    if (!this.getTask(id) || !this.deps.db.deleteScheduledTask(id)) {
      throw new Error(`定时任务 "${id}" 不存在。`);
    }
  }

  getTask(id: string): ScheduledTaskDto | null {
    const existing = this.deps.db.getScheduledTask(id);
    if (!existing || (this.deps.petOnly && existing.persona !== 'pet')) {
      return null;
    }
    return existing;
  }

  listTasks(opts?: { enabled?: boolean; persona?: ScheduledTaskPersona; limit?: number }): ScheduledTaskDto[] {
    return this.deps.db.listScheduledTasks(this.deps.petOnly ? { ...opts, persona: 'pet' } : opts);
  }

  /**
   * Executes at most ONE due scheduled task under a strict global concurrency lock.
   * Returns `true` if a due task was picked up and executed, `false` if locked or none due.
   */
  async tick(ctx: ScheduledJobContext, now: Date = ctx.now): Promise<boolean> {
    if (this.activeScheduledTaskId !== null) {
      return false;
    }

    const nowMs = now.getTime();
    const dueList = this.deps.db.listDueScheduledTasks(nowMs, 1, this.deps.petOnly ? 'pet' : undefined);
    const scheduled = dueList[0];
    if (!scheduled) {
      return false;
    }

    // Acquire global non-reentrant lock immediately before any async work
    this.activeScheduledTaskId = scheduled.id;

    try {
      await this.executeScheduledTask(scheduled, ctx, nowMs);
      return true;
    } finally {
      this.activeScheduledTaskId = null;
    }
  }

  private isPersonaRoleReady(
    persona: ScheduledTaskPersona,
    prompt: string,
    sessionKind?: SessionKind
  ): boolean {
    if (persona === 'ops' && prompt.trim().startsWith('/shell ')) {
      return true;
    }
    if (persona === 'pet') {
      return this.deps.llm.hasConfiguredRole('pet_social');
    }
    if (sessionKind === 'main') {
      return this.deps.llm.hasConfiguredRole('main_ops');
    }
    return (
      this.deps.llm.hasConfiguredRole('fast_worker') ||
      this.deps.llm.hasConfiguredRole('main_ops')
    );
  }

  private async executeScheduledTask(
    scheduled: ScheduledTaskDto,
    ctx: ScheduledJobContext,
    nowMs: number
  ): Promise<void> {
    // Advance next_run_at strictly past `nowMs` immediately upon claim so:
    // (1) one-shot tasks auto-disable and never re-fire;
    // (2) missed recurring intervals only catch up ONCE, never cascading;
    // (3) a slow run (>60s) or crash will not cause duplicate triggering.
    const nextRunAt = computeNextRunAfterExecution(scheduled.schedule, nowMs);
    const nextEnabled = scheduled.schedule.kind === 'once' ? false : scheduled.enabled;

    if (this.deps.quota?.isPaused()) {
      this.deps.db.updateScheduledTask(scheduled.id, {
        last_run_at: nowMs,
        last_status: 'skipped',
        next_run_at: nextRunAt,
        enabled: nextEnabled,
      });
      return;
    }

    this.deps.db.updateScheduledTask(scheduled.id, {
      last_run_at: nowMs,
      last_status: 'running',
      next_run_at: nextRunAt,
      enabled: nextEnabled,
    });

    const { persona, target_session_id: requestedTarget } = scheduled;
    let targetSessionId: string | null = null;
    if (requestedTarget !== null) {
      targetSessionId = requestedTarget === DEFAULT_SCHEDULED_TASK_TARGET
        ? null
        : this.findCompatibleTarget(requestedTarget, persona);
      if (targetSessionId) {
        await ctx.waitForSessionIdle?.(targetSessionId);
        // A target can disappear while its current turn is finishing.
        targetSessionId = this.findCompatibleTarget(targetSessionId, persona);
      }
      if (!targetSessionId) {
        const defaultId = this.deps.db.getDefaultSession(persona === 'pet' ? 'pet' : 'main')?.id;
        targetSessionId = this.findCompatibleTarget(defaultId, persona);
        if (targetSessionId) await ctx.waitForSessionIdle?.(targetSessionId);
        targetSessionId = this.findCompatibleTarget(targetSessionId, persona);
      }
      if (!targetSessionId) {
        this.deps.db.updateScheduledTask(scheduled.id, {
          last_status: 'failed',
          last_result_ref: null,
        });
        await this.deps.notify.send({
          title: `[定时任务失败] ${scheduled.title}`,
          message: '目标会话不可用，未找到可用的同人格默认会话。请在定时任务设置中重新选择目标。',
          priority: 4,
          tags: ['warning'],
        });
        return;
      }
    }

    const sessionKind = scheduled.persona === 'pet' ? 'pet' : 'heartbeat';
    const sessionTitle = `[定时任务] ${scheduled.title} (${ctx.today})`;
    const enq = ctx.enqueueHeartbeatSession({
      title: sessionTitle,
      content: scheduled.prompt,
      kind: sessionKind,
      targetSessionId,
      maxSteps: this.maxSteps,
      deferExecution: true,
      source: 'scheduled_task',
    });
    const resolvedSessionKind = this.deps.db.getSession(enq.sessionId)?.kind ?? sessionKind;

    const resultRef = `session:${enq.sessionId}:task:${enq.taskId}`;

    // Verify target LLM role readiness so unconfigured models fail loudly instead of returning setup guidance as "completed"
    if (!this.isPersonaRoleReady(scheduled.persona, scheduled.prompt, resolvedSessionKind)) {
      const targetRole =
        scheduled.persona === 'pet'
          ? 'pet_social'
          : resolvedSessionKind === 'main'
            ? 'main_ops'
            : 'fast_worker / main_ops';
      const errMsg = `定时任务「${scheduled.title}」执行失败：未配置人格「${scheduled.persona}」所需的模型路由（${targetRole}）。`;
      this.deps.db.updateTask(enq.taskId, {
        status: 'FAILED',
        result_summary: errMsg,
      });
      this.deps.db.addMessage({
        sessionId: enq.sessionId,
        role: 'assistant',
        content: errMsg,
      });
      if (enq.createdNewSession) {
        this.deps.db.updateSessionSummary(enq.sessionId, errMsg);
      }
      this.deps.db.updateScheduledTask(scheduled.id, {
        last_status: 'failed',
        last_result_ref: resultRef,
      });
      await this.deps.notify.send({
        title: `[定时任务失败] ${scheduled.title}`,
        message: errMsg,
        priority: 4,
        tags: ['warning'],
        clickPath: `/chat?session=${enq.sessionId}`,
      });
      return;
    }

    let uncaughtError: string | null = null;
    try {
      await ctx.executeSessionTask(enq.taskId);
    } catch (err) {
      uncaughtError = err instanceof Error ? err.message : String(err);
    }

    const finishedTask = this.deps.db.getTask(enq.taskId);
    const sessionExists = this.deps.db.getSession(enq.sessionId) !== null;
    const messages = this.deps.db.listMessages(enq.sessionId, 30);
    const enqIdx = messages.findIndex((m) => m.id === enq.messageId);
    const turnMessages = enqIdx >= 0 ? messages.slice(enqIdx + 1) : messages;
    const lastAssistantMsg = [...turnMessages].reverse().find((m) => m.role === 'assistant');

    let finalStatus: ScheduledTaskLastStatus;
    if (uncaughtError) {
      finalStatus = 'failed';
    } else if (finishedTask?.status === 'COMPLETED') {
      finalStatus = 'completed';
    } else if (finishedTask?.status === 'WAITING_APPROVAL') {
      finalStatus = 'waiting_approval';
    } else if (finishedTask?.status === 'WAITING_CONTINUE') {
      finalStatus = 'waiting_continue';
    } else if (finishedTask?.status === 'ABORTED') {
      finalStatus = 'aborted';
    } else {
      finalStatus = 'failed';
    }

    const rawSummary =
      uncaughtError ??
      lastAssistantMsg?.content?.trim() ??
      finishedTask?.result_summary?.trim() ??
      (finalStatus === 'completed' ? '定时任务已完成。' : '定时任务执行失败。');
    const summary = rawSummary.slice(0, 500);

    // Ensure a visible result/failure summary exists in the session messages.
    // Only overwrite session.summary for newly created `[定时任务]` sessions (preserve existing L2 summaries).
    if (sessionExists && !lastAssistantMsg) {
      this.deps.db.addMessage({
        sessionId: enq.sessionId,
        role: 'assistant',
        content: finalStatus === 'failed' ? `定时任务执行失败：${summary}` : summary,
      });
    }
    if (enq.createdNewSession) {
      this.deps.db.updateSessionSummary(
        enq.sessionId,
        `[定时任务:${scheduled.id} status=${finalStatus}] ${summary}`
      );
    }

    this.deps.db.updateScheduledTask(scheduled.id, {
      last_status: finalStatus,
      last_result_ref: sessionExists ? resultRef : null,
    });

    if (finalStatus === 'completed') {
      await this.deps.notify.send({
        title: `[定时任务完成] ${scheduled.title}`,
        message: summary,
        priority: 3,
        tags: ['calendar'],
        clickPath: `/chat?session=${enq.sessionId}`,
      });
    } else if (finalStatus === 'waiting_approval' || finalStatus === 'waiting_continue') {
      await this.deps.notify.send({
        title: `[定时任务挂起] ${scheduled.title}`,
        message: summary,
        priority: 4,
        tags: ['hourglass'],
        clickPath: `/chat?session=${enq.sessionId}`,
      });
    } else {
      await this.deps.notify.send({
        title: `[定时任务失败] ${scheduled.title}`,
        message: summary,
        priority: 4,
        tags: ['warning'],
        clickPath: `/chat?session=${enq.sessionId}`,
      });
    }
  }
}
