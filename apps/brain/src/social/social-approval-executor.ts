import type { SocialPlatform } from '@my-agent/shared';
import type { SocialAdapter } from '../adapters/social.js';
import type { ApprovalExecutor } from '../approval/executor.js';
import { nowMs } from '../utils/id.js';

export interface SocialPostStatusRepository {
  updateSocialPost(
    id: string,
    patch: {
      content?: string;
      status?: 'DRAFT' | 'PUBLISHED' | 'FAILED';
      external_id?: string | null;
      published_at?: number | null;
    }
  ): unknown;
}

/**
 * Social-owned post-approval executor for L2 pet social drafts (`social_promo` / `social_reply`).
 * Publishes approved copy through `SocialAdapter`, updates `social_posts` status, and notifies
 * any suspended task with `publish_result`. Kept outside `persona/` so pet isolation stays intact.
 */
export function createSocialApprovalExecutor(
  social: SocialAdapter,
  postRepo: SocialPostStatusRepository
): ApprovalExecutor {
  return {
    id: 'social.publish',
    categories: ['social_promo', 'social_reply', 'other'],
    matches: (approval, finalPayload) =>
      approval.category === 'social_promo' ||
      approval.category === 'social_reply' ||
      typeof finalPayload.post_id === 'string',
    async execute({ approval, finalPayload, resumeTask }) {
      const text = String(finalPayload.text ?? finalPayload.content ?? '').trim();
      const platform = (finalPayload.platform as SocialPlatform | undefined) ?? 'x';
      const postId = typeof finalPayload.post_id === 'string' ? finalPayload.post_id : null;
      const mediaPaths = Array.isArray(finalPayload.media_paths)
        ? finalPayload.media_paths.map(String)
        : [];

      const publishRes = await social.publish({
        platform,
        content: text,
        mediaPaths,
      });

      if (postId) {
        postRepo.updateSocialPost(postId, {
          content: text,
          status: publishRes.ok ? 'PUBLISHED' : 'FAILED',
          external_id: publishRes.externalId ?? null,
          published_at: publishRes.ok ? nowMs() : null,
        });
      }

      if (approval.task_id && resumeTask) {
        resumeTask({
          finalPayload: { ...finalPayload, publish_result: publishRes },
        });
      }

      return {
        execution: { social_publish: publishRes },
        handledTaskResume: true,
      };
    },
  };
}
