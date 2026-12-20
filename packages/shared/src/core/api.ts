import { z } from 'zod';
import {
  ApprovalCategorySchema,
  ApprovalDecisionSchema,
  ApprovalStatusSchema,
  LlmProtocolSchema,
  LlmRoleSchema,
  MessageRoleSchema,
  MessageSourceSchema,
  RiskLevelSchema,
  SessionKindSchema,
  TaskModeSchema,
  TaskStatusSchema,
  UploadKindSchema,
  UploadPurposeSchema,
  VisionModeSchema,
} from './enums.js';

// Core upload quotas & limits (single source of truth across Brain & UI)
export const UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE = 5;
export const UPLOAD_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const UPLOAD_MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB
export const UPLOAD_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB
export const UPLOAD_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB default total quota
export const UPLOAD_DISK_MAX_USED_PCT = 85;

export const LoginBodySchema = z.object({
  token: z.string().min(1),
});
export type LoginBody = z.infer<typeof LoginBodySchema>;

export const CreateSessionBodySchema = z.object({
  kind: SessionKindSchema.default('main'),
  title: z.string().min(1).max(120).optional(),
});
export type CreateSessionBody = z.infer<typeof CreateSessionBodySchema>;

export const AttachmentSchema = z.object({
  id: z.string().min(1),
  kind: UploadKindSchema,
  name: z.string().min(1),
  mime_type: z.string().min(1),
  size_bytes: z.number().int().nonnegative(),
  path: z.string().min(1),
  url: z.string().min(1),
  created_at: z.number(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const UploadDtoSchema = z.object({
  id: z.string(),
  purpose: UploadPurposeSchema,
  kind: UploadKindSchema,
  session_id: z.string().nullable(),
  name: z.string(),
  mime_type: z.string(),
  size_bytes: z.number().int().nonnegative(),
  path: z.string(),
  url: z.string(),
  sha256: z.string().nullable(),
  is_animated: z.boolean().default(false),
  created_at: z.number(),
});
export type UploadDto = z.infer<typeof UploadDtoSchema>;

export const SendMessageBodySchema = z
  .object({
    content: z.string().max(32_000).default(''),
    attachments: z.array(AttachmentSchema).max(UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE).default([]),
  })
  .refine((d) => d.content.trim().length > 0 || d.attachments.length > 0, {
    message: 'Message content or at least one attachment is required',
  });
export type SendMessageBody = z.infer<typeof SendMessageBodySchema>;

export const DecideApprovalBodySchema = z.object({
  decision: ApprovalDecisionSchema,
  edited_payload: z.record(z.string(), z.unknown()).optional(),
  reason: z.string().max(1000).optional(),
});
export type DecideApprovalBody = z.infer<typeof DecideApprovalBodySchema>;

export const PutVaultFileBodySchema = z.object({
  path: z.string().min(1).max(300),
  content: z.string(),
});
export type PutVaultFileBody = z.infer<typeof PutVaultFileBodySchema>;

export const PatchSkillBodySchema = z.object({
  enabled: z.boolean(),
});
export type PatchSkillBody = z.infer<typeof PatchSkillBodySchema>;

export const UpsertProviderBodySchema = z.object({
  protocol: LlmProtocolSchema,
  baseURL: z.string().url().optional().or(z.literal('')),
  apiKey: z.string().optional(),
  envKeyName: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
});
export type UpsertProviderBody = z.infer<typeof UpsertProviderBodySchema>;

export const TestProviderBodySchema = z.object({
  providerId: z.string().optional(),
  protocol: LlmProtocolSchema,
  baseURL: z.string().url().optional().or(z.literal('')),
  apiKey: z.string().optional(),
});
export type TestProviderBody = z.infer<typeof TestProviderBodySchema>;

export const UpsertRoleRouteBodySchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  fallbackProviderId: z.string().min(1).nullable().optional(),
  fallbackModelId: z.string().min(1).nullable().optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
  maxTokens: z.number().int().positive().max(200_000).nullable().optional(),
  providerOptions: z.record(z.string(), z.unknown()).nullable().optional(),
  visionMode: VisionModeSchema.optional(),
});
export type UpsertRoleRouteBody = z.infer<typeof UpsertRoleRouteBodySchema>;

// Core Response DTOs
export const SessionDtoSchema = z.object({
  id: z.string(),
  kind: SessionKindSchema,
  title: z.string(),
  summary: z.string().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
  is_default: z.boolean().optional(),
});
export type SessionDto = z.infer<typeof SessionDtoSchema>;

export const MessageDtoSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  role: MessageRoleSchema,
  content: z.string(),
  tool_calls: z.unknown().nullable(),
  attachments: z.array(AttachmentSchema).default([]),
  source: MessageSourceSchema.optional(),
  is_compacted: z.boolean(),
  created_at: z.number(),
});
export type MessageDto = z.infer<typeof MessageDtoSchema>;

export const TaskDtoSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  parent_task_id: z.string().nullable(),
  mode: TaskModeSchema,
  goal: z.string(),
  status: TaskStatusSchema,
  step_count: z.number(),
  max_steps: z.number(),
  last_error_sig: z.string().nullable(),
  same_error_count: z.number(),
  result_summary: z.string().nullable(),
  prompt_tokens: z.number().nullable().optional(),
  completion_tokens: z.number().nullable().optional(),
  cache_read_tokens: z.number().nullable().optional(),
  cache_write_tokens: z.number().nullable().optional(),
  duration_ms: z.number().nullable().optional(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type TaskDto = z.infer<typeof TaskDtoSchema>;

export const ApprovalDtoSchema = z.object({
  id: z.string(),
  task_id: z.string().nullable(),
  category: ApprovalCategorySchema,
  risk_level: RiskLevelSchema,
  title: z.string(),
  summary: z.string().nullable().optional(),
  suggestion: z.string().nullable().optional(),
  payload: z.record(z.string(), z.unknown()),
  params_sha256: z.string().nullable(),
  status: ApprovalStatusSchema,
  decision_note: z.string().nullable(),
  created_at: z.number(),
  decided_at: z.number().nullable(),
});
export type ApprovalDto = z.infer<typeof ApprovalDtoSchema>;

export const ApprovalExecutionDtoSchema = z.object({
  exit_code: z.number().nullable(),
  output_tail: z.string().nullable(),
  duration_ms: z.number().nullable(),
  created_at: z.number(),
});
export type ApprovalExecutionDto = z.infer<typeof ApprovalExecutionDtoSchema>;

export const ApprovalDetailDtoSchema = ApprovalDtoSchema.extend({
  execution: ApprovalExecutionDtoSchema.nullable().optional(),
});
export type ApprovalDetailDto = z.infer<typeof ApprovalDetailDtoSchema>;

export const MemoryProseSnapshotDtoSchema = z.object({
  title: z.string(),
  content: z.string(),
  updated_at: z.number(),
  source: z.enum(['dreaming', 'on_demand']),
  generated_by: z.enum(['llm', 'fallback']),
});
export type MemoryProseSnapshotDto = z.infer<typeof MemoryProseSnapshotDtoSchema>;

export const VaultFileEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  kind: z.enum(['file', 'dir']),
  root: z.enum(['memories', 'skills']),
  size_bytes: z.number().optional(),
  updated_at: z.number().optional(),
});
export type VaultFileEntry = z.infer<typeof VaultFileEntrySchema>;

export const SkillMetaSchema = z.object({
  file_name: z.string(),
  path: z.string(),
  name: z.string(),
  description: z.string(),
  mode: z.string(),
  enabled: z.boolean(),
});
export type SkillMeta = z.infer<typeof SkillMetaSchema>;

export const LlmProviderPublicDtoSchema = z.object({
  id: z.string(),
  protocol: LlmProtocolSchema,
  base_url: z.string().nullable(),
  env_key_name: z.string(),
  masked_api_key: z.string().nullable(),
  has_key: z.boolean(),
  updated_at: z.number(),
});
export type LlmProviderPublicDto = z.infer<typeof LlmProviderPublicDtoSchema>;

export const LlmRoleRouteDtoSchema = z.object({
  role: LlmRoleSchema,
  provider_id: z.string(),
  model_id: z.string(),
  fallback_prov_id: z.string().nullable(),
  fallback_model: z.string().nullable(),
  temperature: z.number().nullable(),
  max_tokens: z.number().nullable(),
  provider_opts: z.record(z.string(), z.unknown()).nullable(),
  vision_mode: VisionModeSchema.default('auto'),
  updated_at: z.number(),
});
export type LlmRoleRouteDto = z.infer<typeof LlmRoleRouteDtoSchema>;

// Scheduled Prompt Tasks DTOs (platform core / ops domain)
export const ScheduledTaskPersonaSchema = z.enum(['ops', 'pet']);
export type ScheduledTaskPersona = z.infer<typeof ScheduledTaskPersonaSchema>;

export const ScheduledTaskTriggerSchema = z.enum(['time', 'event']);
export type ScheduledTaskTrigger = z.infer<typeof ScheduledTaskTriggerSchema>;

export const ScheduledTaskScheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('daily_at'),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
  }),
  z.object({
    kind: z.literal('every_n_hours'),
    hours: z.number().int().min(1).max(168),
  }),
  z.object({
    kind: z.literal('once'),
    run_at: z.number().int().positive(),
  }),
]);
export type ScheduledTaskSchedule = z.infer<typeof ScheduledTaskScheduleSchema>;

export const ScheduledTaskLastStatusSchema = z.enum([
  'never',
  'running',
  'completed',
  'failed',
  'aborted',
  'waiting_approval',
  'waiting_continue',
  'skipped',
]);
export type ScheduledTaskLastStatus = z.infer<typeof ScheduledTaskLastStatusSchema>;

export const DEFAULT_SCHEDULED_TASK_TARGET = 'default';

export const PetScheduledTaskCreateSchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(4000),
  schedule_kind: z.enum(['daily_at', 'every_n_hours', 'once']),
  hour: z.number().int().min(0).max(23).optional(),
  minute: z.number().int().min(0).max(59).optional(),
  hours: z.number().int().min(1).max(168).optional(),
  run_at: z.union([z.string().max(64), z.number().int()]).optional(),
  delay_minutes: z.number().positive().max(525_600).optional(),
  enabled: z.boolean().optional(),
  target_session_id: z.string().trim().min(1).max(120).nullable().optional(),
});
export type PetScheduledTaskCreate = z.infer<typeof PetScheduledTaskCreateSchema>;

export const PetScheduledTaskUpdateSchema = PetScheduledTaskCreateSchema.partial();
export type PetScheduledTaskUpdate = z.infer<typeof PetScheduledTaskUpdateSchema>;

export const OpsScheduledTaskCreateSchema = PetScheduledTaskCreateSchema.extend({
  persona: ScheduledTaskPersonaSchema.optional(),
});
export type OpsScheduledTaskCreate = z.infer<typeof OpsScheduledTaskCreateSchema>;

export const OpsScheduledTaskUpdateSchema = OpsScheduledTaskCreateSchema.partial();
export type OpsScheduledTaskUpdate = z.infer<typeof OpsScheduledTaskUpdateSchema>;

export const ScheduledTaskDtoSchema = z.object({
  id: z.string(),
  title: z.string(),
  prompt: z.string(),
  trigger: ScheduledTaskTriggerSchema.default('time'),
  schedule: ScheduledTaskScheduleSchema,
  persona: ScheduledTaskPersonaSchema,
  target_session_id: z.string().nullable().default(null),
  target_session_title: z.string().nullable().optional(),
  enabled: z.boolean(),
  next_run_at: z.number().nullable(),
  last_run_at: z.number().nullable(),
  last_status: ScheduledTaskLastStatusSchema,
  last_result_ref: z.string().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type ScheduledTaskDto = z.infer<typeof ScheduledTaskDtoSchema>;

export interface ApiSuccess<T> {
  ok: true;
  data: T;
}

export interface ApiFailure {
  ok: false;
  error: {
    code: string;
    message: string;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;
