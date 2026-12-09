import { z } from 'zod';
import {
  PetDraftReviewStatusSchema,
  SocialPlatformSchema,
  SocialPostStatusSchema,
  SocialPostTypeSchema,
} from './enums.js';

// Pet custom background limits & appearance DTOs
export const UPLOAD_MAX_BACKGROUND_BYTES = 8 * 1024 * 1024; // 8 MB
export const UPLOAD_MAX_CUSTOM_BACKGROUNDS = 8;

export const UiAppearanceSettingsDtoSchema = z.object({
  pet_background_id: z.string().min(1).max(128).default('default'),
  updated_at: z.number().nullable(),
});
export type UiAppearanceSettingsDto = z.infer<typeof UiAppearanceSettingsDtoSchema>;

export const UpdateUiAppearanceBodySchema = z.object({
  pet_background_id: z.string().min(1).max(128),
});
export type UpdateUiAppearanceBody = z.infer<typeof UpdateUiAppearanceBodySchema>;

// Pet social & Ops <-> Pet Sanitization/Review Channel DTOs (Group 4)
export const TriggerDailyBodySchema = z.object({
  platform: SocialPlatformSchema.default('x'),
  auto_publish: z.boolean().default(false),
  hint: z.string().max(500).optional(),
});
export type TriggerDailyBody = z.infer<typeof TriggerDailyBodySchema>;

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
