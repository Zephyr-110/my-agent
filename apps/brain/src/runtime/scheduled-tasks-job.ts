import type { ScheduledJob } from './scheduler.js';
import {
  SCHEDULED_TASKS_TICK_INTERVAL_MS,
  type ScheduledTaskRunner,
} from './scheduled-tasks.js';

export const SCHEDULED_TASKS_JOB_ID = 'runtime.scheduled_tasks';

/**
 * Registered 1-minute interval job that ticks `ScheduledTaskRunner` to fire due
 * prompt-based scheduled tasks under the global concurrency lock.
 */
export function createScheduledTasksJob(runner: ScheduledTaskRunner): ScheduledJob {
  return {
    id: SCHEDULED_TASKS_JOB_ID,
    schedule: { kind: 'interval', intervalMs: SCHEDULED_TASKS_TICK_INTERVAL_MS },
    async run(ctx) {
      return runner.tick(ctx, ctx.now);
    },
  };
}
