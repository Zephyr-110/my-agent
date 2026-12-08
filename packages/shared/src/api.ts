import { z } from 'zod';
import {
  ApprovalCategorySchema,
  ApprovalDecisionSchema,
  ApprovalStatusSchema,
  LlmProtocolSchema,
  LlmRoleSchema,
  MessageRoleSchema,
  PetDraftReviewStatusSchema,
  RiskLevelSchema,
  SessionKindSchema,
  SocialPlatformSchema,
  SocialPostStatusSchema,
  SocialPostTypeSchema,
  TaskModeSchema,
  TaskStatusSchema,
  UploadKindSchema,
  UploadPurposeSchema,
  VisionModeSchema,
} from './enums.js';

// Upload quotas & limits (single source of truth across Brain & UI)
export const UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE = 5;
export const UPLOAD_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const UPLOAD_MAX_VIDEO_BYTES = 100 * 1024 * 1024; // 100 MB
export const UPLOAD_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB
export const UPLOAD_MAX_BACKGROUND_BYTES = 8 * 1024 * 1024; // 8 MB
export const UPLOAD_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB default total quota
export const UPLOAD_DISK_MAX_USED_PCT = 85;
export const UPLOAD_MAX_CUSTOM_BACKGROUNDS = 8;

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

export const EtckeeperRollbackBodySchema = z.object({
  commit_hash: z.string().min(4).max(64).optional(),
  reason: z.string().max(500).optional(),
});
export type EtckeeperRollbackBody = z.infer<typeof EtckeeperRollbackBodySchema>;

export const PutVaultFileBodySchema = z.object({
  path: z.string().min(1).max(300),
  content: z.string(),
});
export type PutVaultFileBody = z.infer<typeof PutVaultFileBodySchema>;

export const PatchSkillBodySchema = z.object({
  enabled: z.boolean(),
});
export type PatchSkillBody = z.infer<typeof PatchSkillBodySchema>;

export const TriggerDailyBodySchema = z.object({
  platform: SocialPlatformSchema.default('x'),
  auto_publish: z.boolean().default(false),
  hint: z.string().max(500).optional(),
});
export type TriggerDailyBody = z.infer<typeof TriggerDailyBodySchema>;

// Group 4: Ops <-> Pet Channel Request & Response Schemas
export const OpsDailyNoteBodySchema = z.object({
  content: z.string().min(1).max(4000),
  sensitivity: z.enum(['auto', 'public_ok', 'private']).default('auto'),
  share_to_pet: z.boolean().default(true),
});
export type OpsDailyNoteBody = z.infer<typeof OpsDailyNoteBodySchema>;

export const ReviewPetDraftBodySchema = z.object({
  status: z.enum(['OPS_APPROVED', 'OPS_NEEDS_REVISION', 'OPS_REJECTED']),
  comment: z.string().min(1).max(2000),
});
export type ReviewPetDraftBody = z.infer<typeof ReviewPetDraftBodySchema>;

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

// Response DTOs
export const SessionDtoSchema = z.object({
  id: z.string(),
  kind: SessionKindSchema,
  title: z.string(),
  summary: z.string().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type SessionDto = z.infer<typeof SessionDtoSchema>;

export const MessageDtoSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  role: MessageRoleSchema,
  content: z.string(),
  tool_calls: z.unknown().nullable(),
  attachments: z.array(AttachmentSchema).default([]),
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
  payload: z.record(z.string(), z.unknown()),
  params_sha256: z.string().nullable(),
  status: ApprovalStatusSchema,
  decision_note: z.string().nullable(),
  created_at: z.number(),
  decided_at: z.number().nullable(),
});
export type ApprovalDto = z.infer<typeof ApprovalDtoSchema>;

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

export const PetSnippetDtoSchema = z.object({
  id: z.string(),
  source_ref: z.string().nullable(),
  content: z.string(),
  is_used: z.boolean(),
  created_at: z.number(),
});
export type PetSnippetDto = z.infer<typeof PetSnippetDtoSchema>;

export const SocialPostDtoSchema = z.object({
  id: z.string(),
  platform: SocialPlatformSchema,
  post_type: SocialPostTypeSchema,
  external_id: z.string().nullable(),
  content: z.string(),
  media_paths: z.array(z.string()),
  status: SocialPostStatusSchema,
  published_at: z.number().nullable(),
  created_at: z.number(),
});
export type SocialPostDto = z.infer<typeof SocialPostDtoSchema>;

export const PetDraftReviewDtoSchema = z.object({
  id: z.string(),
  post_id: z.string(),
  approval_id: z.string().nullable(),
  snippet_id: z.string().nullable(),
  platform: SocialPlatformSchema,
  post_type: SocialPostTypeSchema,
  post_status: SocialPostStatusSchema,
  content: z.string(),
  review_status: PetDraftReviewStatusSchema,
  reviewer: z.string(),
  ops_comment: z.string().nullable(),
  boundary_flags: z.array(z.string()),
  reviewed_at: z.number().nullable(),
  created_at: z.number(),
  updated_at: z.number(),
});
export type PetDraftReviewDto = z.infer<typeof PetDraftReviewDtoSchema>;

export const OpsDailyNoteResultDtoSchema = z.object({
  daily_path: z.string(),
  pet_gate_action: z.enum(['passed', 'abstracted', 'blocked', 'skipped']),
  reason: z.string(),
  boundary_flags: z.array(z.string()),
  snippet: PetSnippetDtoSchema.nullable(),
});
export type OpsDailyNoteResultDto = z.infer<typeof OpsDailyNoteResultDtoSchema>;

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

export const UiAppearanceSettingsDtoSchema = z.object({
  pet_background_id: z.string().min(1).max(128).default('default'),
  updated_at: z.number().nullable(),
});
export type UiAppearanceSettingsDto = z.infer<typeof UiAppearanceSettingsDtoSchema>;

export const UpdateUiAppearanceBodySchema = z.object({
  pet_background_id: z.string().min(1).max(128),
});
export type UpdateUiAppearanceBody = z.infer<typeof UpdateUiAppearanceBodySchema>;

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
