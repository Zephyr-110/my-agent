import type { UploadService } from './uploads.js';

export const UPLOADS_GC_JOB_ID = 'media.uploads_gc';
export const UPLOADS_GC_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Daily garbage collection job for orphaned chat uploads (unreferenced for >24h).
 * Registered independently on owner and each tenant HeartbeatScheduler.
 */
export function createUploadsGcJob(uploads: UploadService) {
  return {
    id: UPLOADS_GC_JOB_ID,
    schedule: { kind: 'interval' as const, intervalMs: UPLOADS_GC_INTERVAL_MS },
    async run(): Promise<boolean> {
      try {
        const res = uploads.cleanupOrphanChatUploads();
        return res.deleted_db > 0 || res.deleted_disk_orphans > 0;
      } catch (err) {
        console.warn(
          '[uploads-gc] periodic cleanup failed:',
          err instanceof Error ? err.message : String(err)
        );
        return false;
      }
    },
  };
}
