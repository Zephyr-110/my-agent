import { z } from 'zod';

export const EtckeeperRollbackTargetSchema = z.string().min(4).max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9~^_.-]*$/);

export const EtckeeperRollbackBodySchema = z.object({
  commit_hash: EtckeeperRollbackTargetSchema.optional(),
  reason: z.string().max(500).optional(),
});
export type EtckeeperRollbackBody = z.infer<typeof EtckeeperRollbackBodySchema>;

export const OpsAuditLogDtoSchema = z.object({
  id: z.string(),
  task_id: z.string().nullable(),
  approval_id: z.string().nullable(),
  command: z.string(),
  exit_code: z.number().nullable(),
  output_tail: z.string().nullable(),
  duration_ms: z.number().nullable(),
  created_at: z.number(),
});
export type OpsAuditLogDto = z.infer<typeof OpsAuditLogDtoSchema>;

// Backup & Recovery DTOs (9a)
export const BackupManifestFileSchema = z.object({
  path: z.string(),
  size_bytes: z.number().int().nonnegative(),
  sha256: z.string(),
});
export type BackupManifestFile = z.infer<typeof BackupManifestFileSchema>;

export const BackupSecretAuditSchema = z.object({
  passed: z.boolean(),
  files_scanned: z.number().int().nonnegative(),
  db_rows_scanned: z.number().int().nonnegative(),
  patterns_checked: z.number().int().nonnegative(),
  live_secrets_checked: z.number().int().nonnegative(),
  findings: z.array(z.string()),
});
export type BackupSecretAudit = z.infer<typeof BackupSecretAuditSchema>;

export const BackupManifestTenantSchema = z.object({
  user_id: z.string(),
  db_encrypted: z.boolean(),
  db_integrity_ok: z.boolean(),
  counts: z.object({
    memory_files: z.number().int().nonnegative(),
    skill_files: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative(),
    messages: z.number().int().nonnegative(),
    tasks: z.number().int().nonnegative(),
  }),
});
export type BackupManifestTenant = z.infer<typeof BackupManifestTenantSchema>;

export const BackupManifestSchema = z.object({
  version: z.literal(1),
  created_at: z.string(),
  created_at_ms: z.number(),
  host: z.string(),
  data_dir: z.string(),
  remote_configured: z.boolean(),
  git_commit: z.string().nullable(),
  git_pushed: z.boolean(),
  db_encrypted: z.boolean(),
  db_integrity_ok: z.boolean(),
  excluded_paths: z.array(z.string()),
  secret_audit: BackupSecretAuditSchema,
  counts: z.object({
    memory_files: z.number().int().nonnegative(),
    skill_files: z.number().int().nonnegative(),
    index_lines: z.number().int().nonnegative(),
    sessions: z.number().int().nonnegative(),
    messages: z.number().int().nonnegative(),
    pet_snippets: z.number().int().nonnegative(),
    social_posts: z.number().int().nonnegative(),
    tasks: z.number().int().nonnegative(),
    approvals: z.number().int().nonnegative(),
  }),
  tenants: z.array(BackupManifestTenantSchema).optional(),
  files: z.array(BackupManifestFileSchema),
  total_bytes: z.number().int().nonnegative(),
  duration_ms: z.number().int().nonnegative(),
});
export type BackupManifest = z.infer<typeof BackupManifestSchema>;

export const BackupStatusDtoSchema = z.object({
  last_status: z.enum(['never', 'ok', 'failed']),
  last_attempt_at: z.number().nullable(),
  last_success_at: z.number().nullable(),
  last_error: z.string().nullable(),
  consecutive_failures: z.number().int().nonnegative(),
  remote_configured: z.boolean(),
  remote_label: z.string().nullable(),
  backup_repo_dir: z.string(),
  stale_alert: z.boolean(),
  last_manifest: BackupManifestSchema.nullable(),
});
export type BackupStatusDto = z.infer<typeof BackupStatusDtoSchema>;
