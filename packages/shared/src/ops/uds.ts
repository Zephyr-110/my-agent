import { z } from 'zod';

export const UdsActionSchema = z.enum([
  'sys.metrics',
  'sys.service_status',
  'sys.service_logs',
  'shell.exec',
  'backup.etckeeper',
]);
export type UdsAction = z.infer<typeof UdsActionSchema>;

export const SysMetricsParamsSchema = z.object({}).strict();
export type SysMetricsParams = z.infer<typeof SysMetricsParamsSchema>;

export const SysMetricsDataSchema = z.object({
  cpu_usage_pct: z.number(),
  cpu_cores: z.number().optional(),
  load_avg: z.tuple([z.number(), z.number(), z.number()]),
  mem_total_mb: z.number(),
  mem_used_mb: z.number(),
  swap_total_mb: z.number(),
  swap_used_mb: z.number(),
  disk_root_used_pct: z.number(),
  disk_root_used_gb: z.number().optional(),
  disk_root_total_gb: z.number().optional(),
  uptime_sec: z.number(),
});
export type SysMetricsData = z.infer<typeof SysMetricsDataSchema>;

export const SysServiceStatusParamsSchema = z
  .object({
    unit: z.string().min(1).optional(),
    units: z.array(z.string().min(1)).max(10).optional(),
  })
  .strict();
export type SysServiceStatusParams = z.infer<typeof SysServiceStatusParamsSchema>;

export const SystemdUnitStatusSchema = z.object({
  unit: z.string(),
  load_state: z.string(),
  active_state: z.string(),
  sub_state: z.string(),
  main_pid: z.number().int().nonnegative().nullable(),
  memory_current_bytes: z.number().int().nonnegative().nullable(),
  active_enter_monotonic_us: z.number().int().nonnegative().nullable(),
  error: z.string().optional(),
});
export type SystemdUnitStatus = z.infer<typeof SystemdUnitStatusSchema>;

export const SysServiceStatusDataSchema = z.object({
  units: z.array(SystemdUnitStatusSchema),
});
export type SysServiceStatusData = z.infer<typeof SysServiceStatusDataSchema>;

export const SysServiceLogsParamsSchema = z
  .object({
    unit: z.string().min(1),
    lines: z.number().int().min(1).max(100).optional(),
    since: z
      .string()
      .min(1)
      .max(32)
      .regex(/^(?!-)[0-9a-zA-Z _:+.-]+$/, 'Invalid since timestamp/window')
      .optional(),
  })
  .strict();
export type SysServiceLogsParams = z.infer<typeof SysServiceLogsParamsSchema>;

export const SysServiceLogsDataSchema = z.object({
  unit: z.string(),
  lines_requested: z.number().int().nonnegative(),
  line_count: z.number().int().nonnegative(),
  truncated: z.boolean(),
  redacted: z.boolean(),
  logs: z.string(),
});
export type SysServiceLogsData = z.infer<typeof SysServiceLogsDataSchema>;

export const ShellExecParamsSchema = z.object({
  command: z.string().min(1),
  cwd: z.string().optional(),
  env_extra: z.record(z.string(), z.string()).optional(),
});
export type ShellExecParams = z.infer<typeof ShellExecParamsSchema>;

export const ShellExecDataSchema = z.object({
  exit_code: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  duration_ms: z.number(),
});
export type ShellExecData = z.infer<typeof ShellExecDataSchema>;

export const BackupEtckeeperParamsSchema = z.object({
  op: z.enum(['commit', 'rollback', 'log']),
  message: z.string().optional(),
  commit_hash: z.string().optional(),
  limit: z.number().int().positive().max(50).optional(),
});
export type BackupEtckeeperParams = z.infer<typeof BackupEtckeeperParamsSchema>;

export const EtckeeperCommitSchema = z.object({
  hash: z.string(),
  date: z.string(),
  message: z.string(),
});
export type EtckeeperCommit = z.infer<typeof EtckeeperCommitSchema>;

export const BackupEtckeeperDataSchema = z.object({
  op: z.enum(['commit', 'rollback', 'log']),
  exit_code: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  commit_hash: z.string().nullable().optional(),
  commits: z.array(EtckeeperCommitSchema).optional(),
});
export type BackupEtckeeperData = z.infer<typeof BackupEtckeeperDataSchema>;

export const UdsRequestSchema = z.object({
  id: z.string().min(1),
  action: UdsActionSchema,
  params: z.record(z.string(), z.unknown()),
  approval_token: z.string().optional(),
  timeout_ms: z.number().int().positive().max(600_000).optional(),
  stream: z.boolean().optional(),
});
export type UdsRequest = z.infer<typeof UdsRequestSchema>;

export const UdsErrorSchema = z.object({
  code: z.string(),
  rule: z.string().optional(),
  message: z.string(),
});
export type UdsError = z.infer<typeof UdsErrorSchema>;

export const UdsResponseSchema = z.object({
  id: z.string(),
  ok: z.boolean(),
  requires_approval: z.boolean(),
  data: z.unknown().nullable(),
  error: UdsErrorSchema.nullable(),
});
export type UdsResponse = z.infer<typeof UdsResponseSchema>;

export const HmacTokenPayloadSchema = z.object({
  req_id: z.string().min(1),
  action: UdsActionSchema,
  params_sha256: z.string().length(64),
  exp: z.number().int(),
  nonce: z.string().min(8),
});
export type HmacTokenPayload = z.infer<typeof HmacTokenPayloadSchema>;

/**
 * Deterministic canonical JSON serialization with recursively sorted object keys.
 * Both TypeScript (`apps/brain`) and Rust (`ops-hand`) compute SHA-256 over this exact representation
 * so HMAC approval tokens are cryptographically bound to the exact request params.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',');
  return `{${body}}`;
}
