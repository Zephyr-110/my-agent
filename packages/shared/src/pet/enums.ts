import { z } from 'zod';

export const SocialPlatformSchema = z.enum(['x', 'douyin']);
export type SocialPlatform = z.infer<typeof SocialPlatformSchema>;

export const SocialPostTypeSchema = z.enum(['daily', 'promo', 'reply']);
export type SocialPostType = z.infer<typeof SocialPostTypeSchema>;

export const SocialPostStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'FAILED']);
export type SocialPostStatus = z.infer<typeof SocialPostStatusSchema>;

export const PetDraftReviewStatusSchema = z.enum([
  'PENDING_OPS_REVIEW',
  'OPS_APPROVED',
  'OPS_NEEDS_REVISION',
  'OPS_REJECTED',
]);
export type PetDraftReviewStatus = z.infer<typeof PetDraftReviewStatusSchema>;
