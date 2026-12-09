import { z } from 'zod';
import { SocialPlatformSchema, SocialPostTypeSchema } from './enums.js';

export const WsPetDraftSubmittedEventSchema = z.object({
  type: z.literal('pet.draft_submitted'),
  payload: z.object({
    post_id: z.string(),
    review_id: z.string(),
    platform: SocialPlatformSchema,
    post_type: SocialPostTypeSchema,
    preview: z.string(),
    boundary_flags: z.array(z.string()),
  }),
});
