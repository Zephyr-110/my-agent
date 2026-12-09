import { z } from 'zod';

export const WsOpsShellOutputEventSchema = z.object({
  type: z.literal('ops.shell_output'),
  payload: z.object({
    task_id: z.string(),
    command: z.string(),
    chunk: z.string(),
    stream: z.enum(['stdout', 'stderr']),
  }),
});

export const WsOpsMetricsEventSchema = z.object({
  type: z.literal('ops.metrics'),
  payload: z.object({
    cpu_usage_pct: z.number(),
    cpu_cores: z.number().optional(),
    mem_used_mb: z.number(),
    mem_total_mb: z.number().optional(),
    swap_used_mb: z.number().optional(),
    swap_total_mb: z.number().optional(),
    disk_root_used_pct: z.number(),
    disk_root_used_gb: z.number().optional(),
    disk_root_total_gb: z.number().optional(),
    load_avg: z.tuple([z.number(), z.number(), z.number()]).optional(),
    uptime_sec: z.number().optional(),
  }),
});
