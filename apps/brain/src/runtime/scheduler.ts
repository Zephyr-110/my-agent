import type { MessageSource } from '@my-agent/shared';

export interface HeartbeatSessionEnqueueInput {
  title: string;
  content: string;
  kind?: 'heartbeat' | 'pet';
  targetSessionId?: string | null;
  maxSteps?: number;
  deferExecution?: boolean;
  source?: MessageSource;
}

export interface HeartbeatSessionEnqueueResult {
  sessionId: string;
  messageId: string;
  taskId: string;
  createdNewSession: boolean;
}

export interface ScheduledJobContext {
  now: Date;
  today: string;
  enqueueHeartbeatSession(input: HeartbeatSessionEnqueueInput): HeartbeatSessionEnqueueResult;
  executeSessionTask(taskId: string): Promise<void>;
  waitForSessionIdle?(sessionId: string): Promise<void>;
}

export type JobSchedule =
  | { kind: 'interval'; intervalMs: number }
  | { kind: 'periodic' };

/**
 * Domain-neutral contract for scheduled background jobs registered into `HeartbeatScheduler`.
 */
export interface ScheduledJob {
  readonly id: string;
  readonly schedule: JobSchedule;
  readonly resultKey?: string;
  readonly cooldownMs?: number;
  isDue?: (ctx: ScheduledJobContext) => boolean;
  run(ctx: ScheduledJobContext): Promise<boolean | void>;
}

export class JobRegistry {
  private readonly jobs = new Map<string, ScheduledJob>();

  register(job: ScheduledJob): void {
    this.jobs.set(job.id, job);
  }

  get(id: string): ScheduledJob | undefined {
    return this.jobs.get(id);
  }

  listAll(): readonly ScheduledJob[] {
    return [...this.jobs.values()];
  }

  listBySchedule(kind: JobSchedule['kind']): readonly ScheduledJob[] {
    return [...this.jobs.values()].filter((job) => job.schedule.kind === kind);
  }
}
