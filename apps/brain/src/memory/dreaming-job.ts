import type { BackupService } from './backup.js';
import type { AgentDatabase } from './db.js';
import { runNightlyDreaming } from './dreaming.js';
import type { VaultManager } from './vault.js';

type DreamingLlm = Parameters<typeof runNightlyDreaming>[0]['llm'];

/**
 * Memory-owned nightly L4 Dreaming + automated backup scheduled job.
 * Uses strictly same-layer imports (`memory/*`) and structural typing for `ScheduledJob`
 * so zero cross-layer imports are introduced.
 */
export function createNightlyDreamingJob(deps: {
  dreamHourLocal: number;
  db: AgentDatabase;
  vault: VaultManager;
  llm?: DreamingLlm;
  backup?: BackupService;
  onErrorAlert?: (errMsg: string) => void;
}) {
  let lastDreamDate = '';

  return {
    id: 'memory.nightly_dreaming',
    schedule: { kind: 'periodic' as const },
    resultKey: 'dreamed' as const,
    isDue: (ctx: { now: Date; today: string }) =>
      ctx.now.getHours() === deps.dreamHourLocal && lastDreamDate !== ctx.today,
    async run(ctx: { now: Date; today: string }): Promise<boolean> {
      lastDreamDate = ctx.today;
      try {
        await runNightlyDreaming({
          db: deps.db,
          vault: deps.vault,
          llm: deps.llm,
          backup: deps.backup,
        });
        return true;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        console.error(`[agent-brain][heartbeat] Nightly dreaming failed: ${errMsg}`);
        deps.onErrorAlert?.(errMsg);
        return false;
      }
    },
  };
}
