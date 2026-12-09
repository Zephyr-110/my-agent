import type { BackupService } from './backup.js';

/**
 * Memory-owned stale/failed backup watchdog scheduled job (runs on every periodic tick).
 * Uses strictly same-layer imports (`memory/*`) and structural typing for `ScheduledJob`.
 */
export function createBackupWatchdogJob(backup: BackupService) {
  return {
    id: 'memory.backup_watchdog',
    schedule: { kind: 'periodic' as const },
    async run(): Promise<boolean> {
      try {
        await backup.checkStaleBackupAndAlert();
        return true;
      } catch {
        // non-fatal check error
        return false;
      }
    },
  };
}
