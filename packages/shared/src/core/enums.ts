import { z } from 'zod';

export const SessionKindSchema = z.enum(['main', 'subagent', 'pet', 'heartbeat']);
export type SessionKind = z.infer<typeof SessionKindSchema>;

export const MessageRoleSchema = z.enum(['user', 'assistant', 'system', 'tool']);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MessageSourceSchema = z.enum(['user', 'scheduled_task', 'heartbeat']);
export type MessageSource = z.infer<typeof MessageSourceSchema>;

export const TaskModeSchema = z.enum(['ops', 'assistant', 'pet_social', 'dream']);
export type TaskMode = z.infer<typeof TaskModeSchema>;

export const TaskStatusSchema = z.enum([
  'PENDING',
  'RUNNING',
  'WAITING_APPROVAL',
  'WAITING_CONTINUE',
  'COMPLETED',
  'FAILED',
  'ABORTED',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const ApprovalCategorySchema = z.enum([
  'ops_shell',
  'social_promo',
  'social_reply',
  'other',
]);
export type ApprovalCategory = z.infer<typeof ApprovalCategorySchema>;

export const RiskLevelSchema = z.enum(['L2', 'L3']);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const ApprovalStatusSchema = z.enum([
  'PENDING',
  'APPROVED',
  'EDITED',
  'REJECTED',
  'EXPIRED',
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ApprovalDecisionSchema = z.enum([
  'approve',
  'edit_and_approve',
  'reject',
]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

export const LlmProtocolSchema = z.enum([
  'anthropic',
  'google',
  'openai',
  'openai-compatible',
]);
export type LlmProtocol = z.infer<typeof LlmProtocolSchema>;

export const LlmRoleSchema = z.enum([
  'main_ops',
  'fast_worker',
  'memory_dream',
  'pet_social',
]);
export type LlmRole = z.infer<typeof LlmRoleSchema>;

export const UploadKindSchema = z.enum(['image', 'video', 'file']);
export type UploadKind = z.infer<typeof UploadKindSchema>;

export const UploadPurposeSchema = z.enum(['chat', 'pet_background']);
export type UploadPurpose = z.infer<typeof UploadPurposeSchema>;

export const VisionModeSchema = z.enum(['auto', 'supported', 'unsupported']);
export type VisionMode = z.infer<typeof VisionModeSchema>;

export const ErrorCodeSchema = z.enum([
  'UNAUTHORIZED',
  'BAD_REQUEST',
  'NOT_FOUND',
  'FORBIDDEN',
  'APPROVAL_REQUIRED',
  'INVALID_TOKEN',
  'EXEC_ERROR',
  'CONFLICT',
  'CIRCUIT_BREAKER',
  'PAYLOAD_TOO_LARGE',
  'INSUFFICIENT_STORAGE',
  'INTERNAL_ERROR',
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
