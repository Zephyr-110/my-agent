import type { LlmRouter } from '../adapters/llm.js';
import type { VaultManager } from '../memory/vault.js';
import type { ScheduledJob } from './scheduler.js';

export const HEARTBEAT_TASK_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/**
 * Base runtime job scanning `memories/HEARTBEAT.md` for unchecked `- [ ]` cross-day tasks
 * and enqueuing them into a `heartbeat` session under a 6-hour cooldown.
 */
export function createHeartbeatChecklistJob(deps: {
  llm: LlmRouter;
  vault: VaultManager;
}): ScheduledJob {
  return {
    id: 'runtime.heartbeat_checklist',
    schedule: { kind: 'periodic' },
    resultKey: 'heartbeatTasksQueued',
    cooldownMs: HEARTBEAT_TASK_COOLDOWN_MS,
    isDue: () => deps.llm.hasConfiguredRole('fast_worker'),
    async run(ctx) {
      try {
        const hbMd = deps.vault.readMemory('HEARTBEAT.md');
        const openItems = hbMd
          .split(/\r?\n/)
          .filter((l) => /^\s*-\s*\[\s\]\s+\S+/.test(l))
          .map((l) => l.trim());
        if (openItems.length === 0) {
          return false;
        }
        ctx.enqueueHeartbeatSession({
          title: `HEARTBEAT 周期任务 ${ctx.today}`,
          content: `请按 HEARTBEAT.md 推进以下未完成的跨天事项并汇报进展：\n${openItems.join('\n')}`,
          source: 'heartbeat',
        });
        return true;
      } catch {
        // ignore missing HEARTBEAT.md
        return false;
      }
    },
  };
}
