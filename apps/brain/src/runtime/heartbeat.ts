import type { AgentDatabase } from '../memory/db.js';
import { todayDateString } from '../utils/id.js';
import type { RuntimeEngine } from './engine.js';
import {
  type HeartbeatSessionEnqueueInput,
  JobRegistry,
  type ScheduledJob,
  type ScheduledJobContext,
} from './scheduler.js';

export const PERIODIC_TICK_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Domain-neutral Heartbeat Scheduler core.
 * Owns only cadence timers, due-condition checks, generic cooldown tracking,
 * and the base helper to enqueue tasks into a `heartbeat` session.
 * All concrete scheduled jobs are registered externally via `registerJob`.
 */
export class HeartbeatScheduler {
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly lastRunAt = new Map<string, number>();

  constructor(
    private readonly db: AgentDatabase,
    private readonly runtime: RuntimeEngine,
    private readonly registry: JobRegistry = new JobRegistry()
  ) {}

  registerJob(job: ScheduledJob): void {
    this.registry.register(job);
  }

  start(): void {
    this.stop();

    for (const job of this.registry.listBySchedule('interval')) {
      if (job.schedule.kind !== 'interval') continue;
      const timer = setInterval(() => {
        void this.runJobIfDue(job, new Date());
      }, job.schedule.intervalMs);
      this.timers.push(timer);
    }

    if (this.registry.listBySchedule('periodic').length > 0) {
      const periodicTimer = setInterval(() => {
        void this.runPeriodicBusinessTick(new Date());
      }, PERIODIC_TICK_INTERVAL_MS);
      this.timers.push(periodicTimer);
    }
  }

  stop(): void {
    for (const timer of this.timers) {
      clearInterval(timer);
    }
    this.timers.length = 0;
  }

  async runJobById(id: string, now = new Date()): Promise<boolean> {
    const job = this.registry.get(id);
    if (!job) return false;
    return this.runJobIfDue(job, now);
  }

  async runPeriodicBusinessTick(now = new Date()): Promise<Record<string, boolean>> {
    const summary: Record<string, boolean> = {};
    for (const job of this.registry.listBySchedule('periodic')) {
      const executed = await this.runJobIfDue(job, now);
      if (job.resultKey) {
        summary[job.resultKey] = executed;
      }
    }
    return summary;
  }

  private createContext(now: Date): ScheduledJobContext {
    return {
      now,
      today: todayDateString(now),
      enqueueHeartbeatSession: (input: HeartbeatSessionEnqueueInput) => {
        const requestedKind = input.kind ?? 'heartbeat';
        const expectedPersona: 'ops' | 'pet' = requestedKind === 'pet' ? 'pet' : 'ops';
        const existingTarget = input.targetSessionId
          ? this.db.getSession(input.targetSessionId)
          : null;
        const canReuseTarget =
          existingTarget !== null &&
          (expectedPersona === 'pet'
            ? existingTarget.kind === 'pet'
            : existingTarget.kind === 'main' || existingTarget.kind === 'heartbeat');

        if (input.targetSessionId !== null && !canReuseTarget) {
          throw new Error(`Unavailable scheduled session: ${input.targetSessionId}`);
        }
        const sess = existingTarget ??
          this.db.createSession({
              kind: requestedKind,
              title: input.title,
            });
        const enq = this.runtime.enqueueUserMessage({
          sessionId: sess.id,
          content: input.content,
          maxStepsOverride: input.maxSteps,
          deferExecution: input.deferExecution,
          skipContinueShortcut: true,
          source: input.source ?? 'heartbeat',
        });
        return {
          sessionId: sess.id,
          messageId: enq.messageId,
          taskId: enq.taskId,
          createdNewSession: existingTarget === null,
        };
      },
      executeSessionTask: (taskId: string) => this.runtime.executeTask(taskId),
      waitForSessionIdle: (sessionId: string) => this.runtime.waitForSessionIdle(sessionId),
    };
  }

  private async runJobIfDue(job: ScheduledJob, now: Date): Promise<boolean> {
    if (job.cooldownMs !== undefined) {
      const prev = this.lastRunAt.get(job.id) ?? 0;
      if (now.getTime() - prev < job.cooldownMs) {
        return false;
      }
    }

    const ctx = this.createContext(now);
    if (job.isDue && !job.isDue(ctx)) {
      return false;
    }

    try {
      const executed = (await job.run(ctx)) === true;
      if (executed && job.cooldownMs !== undefined) {
        this.lastRunAt.set(job.id, now.getTime());
      }
      return executed;
    } catch {
      return false;
    }
  }
}
