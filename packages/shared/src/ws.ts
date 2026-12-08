import { z } from 'zod';
import {
  ApprovalCategorySchema,
  RiskLevelSchema,
  TaskStatusSchema,
} from './enums.js';

export const WsChatDeltaEventSchema = z.object({
  type: z.literal('chat.delta'),
  payload: z.object({
    session_id: z.string(),
    task_id: z.string(),
    delta_text: z.string(),
  }),
});

export const WsChatToolCallEventSchema = z.object({
  type: z.literal('chat.tool_call'),
  payload: z.object({
    session_id: z.string(),
    task_id: z.string(),
    tool: z.string(),
    status: z.enum(['started', 'completed', 'error', 'waiting_approval']),
    summary: z.string(),
  }),
});

export const WsTaskStatusEventSchema = z.object({
  type: z.literal('task.status'),
  payload: z.object({
    task_id: z.string(),
    session_id: z.string().optional(),
    status: TaskStatusSchema,
    step: z.number().int(),
    max_steps: z.number().int(),
    summary: z.string(),
  }),
});

export const WsApprovalCreatedEventSchema = z.object({
  type: z.literal('approval.created'),
  payload: z.object({
    approval_id: z.string(),
    risk_level: RiskLevelSchema,
    category: ApprovalCategorySchema,
    title: z.string(),
    preview: z.string(),
  }),
});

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

export const WsPongEventSchema = z.object({
  type: z.literal('pong'),
  payload: z.object({
    ts: z.number(),
  }),
});

export const WsPetDraftSubmittedEventSchema = z.object({
  type: z.literal('pet.draft_submitted'),
  payload: z.object({
    post_id: z.string(),
    review_id: z.string(),
    platform: z.enum(['x', 'douyin']),
    post_type: z.enum(['daily', 'promo', 'reply']),
    preview: z.string(),
    boundary_flags: z.array(z.string()),
  }),
});

export const WsServerEventSchema = z.discriminatedUnion('type', [
  WsChatDeltaEventSchema,
  WsChatToolCallEventSchema,
  WsTaskStatusEventSchema,
  WsApprovalCreatedEventSchema,
  WsOpsShellOutputEventSchema,
  WsOpsMetricsEventSchema,
  WsPetDraftSubmittedEventSchema,
  WsPongEventSchema,
]);
export type WsServerEvent = z.infer<typeof WsServerEventSchema>;

export const WsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('subscribe_ops'), enabled: z.boolean() }),
]);
export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;
