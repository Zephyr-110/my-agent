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

export const WsChatSystemNoticeEventSchema = z.object({
  type: z.literal('chat.system_notice'),
  payload: z.object({ session_id: z.string() }),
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

export const WsPongEventSchema = z.object({
  type: z.literal('pong'),
  payload: z.object({
    ts: z.number(),
  }),
});
