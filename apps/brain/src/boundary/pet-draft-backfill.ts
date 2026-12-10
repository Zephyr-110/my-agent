import type { ApprovalCategory, SocialPostDto } from '@my-agent/shared';
import type { AgentDatabase } from '../memory/db.js';
import type { VaultManager } from '../memory/vault.js';
import { probePetDraftBoundary } from './pet-boundary.js';

export interface PetDraftBackfillResult {
  scannedDrafts: number;
  createdReviews: number;
  createdApprovals: number;
  reusedApprovals: number;
  backfilledPostIds: string[];
}

function resolveBackfillApprovalMeta(post: SocialPostDto): {
  category: ApprovalCategory;
  title: string;
} {
  const platformLabel = post.platform.toUpperCase();
  if (post.post_type === 'promo') {
    return {
      category: 'social_promo',
      title: `宠物吐槽接单广子草稿 (${platformLabel})`,
    };
  }
  if (post.post_type === 'reply') {
    return {
      category: 'social_reply',
      title: `外网互动回复草稿 (${platformLabel})`,
    };
  }
  return {
    category: 'social_reply',
    title: `宠物日常动态草稿 (${platformLabel})`,
  };
}

/**
 * Idempotent startup backfill aligning orphaned `social_posts` (`status = 'DRAFT'`) rows
 * that predate Group 4 (`pet_draft_reviews`, commit d5c4a19) into both `pet_draft_reviews`
 * (`PENDING_OPS_REVIEW`) and `approvals` (`PENDING`, L2).
 *
 * Redlines enforced structurally:
 * - Only creates missing queue entries (`pet_draft_reviews` + `PENDING` approval if absent).
 * - NEVER decides any approval, NEVER publishes any post, NEVER modifies `social_posts.content`.
 * - Reuses an existing `PENDING` approval for the same `post_id` if one already exists.
 * - Safe to invoke repeatedly across restarts (strictly zero-op once aligned).
 */
export function backfillMissingPetDraftReviews(deps: {
  db: AgentDatabase;
  vault: VaultManager;
}): PetDraftBackfillResult {
  const missingDrafts = deps.db.listDraftSocialPostsWithoutReview();
  if (missingDrafts.length === 0) {
    return {
      scannedDrafts: 0,
      createdReviews: 0,
      createdApprovals: 0,
      reusedApprovals: 0,
      backfilledPostIds: [],
    };
  }

  const boundaryDoc = deps.vault.readPublicBoundaryDoc().content;
  let createdReviews = 0;
  let createdApprovals = 0;
  let reusedApprovals = 0;
  const backfilledPostIds: string[] = [];

  for (const post of missingDrafts) {
    deps.db.runInTransaction(() => {
      // Re-check inside transaction for strict idempotency
      if (deps.db.getPetDraftReviewByPostId(post.id)) {
        return;
      }

      const existingApproval = deps.db.findPendingApprovalByPostId(post.id);
      let approvalId: string;

      if (existingApproval) {
        approvalId = existingApproval.id;
        reusedApprovals += 1;
      } else {
        const meta = resolveBackfillApprovalMeta(post);
        const approval = deps.db.createApproval({
          taskId: null,
          category: meta.category,
          riskLevel: 'L2',
          title: meta.title,
          payload: {
            post_id: post.id,
            platform: post.platform,
            post_type: post.post_type,
            text: post.content,
            backfilled: true,
          },
        });
        approvalId = approval.id;
        createdApprovals += 1;
      }

      const probe = probePetDraftBoundary(post.content, boundaryDoc);
      deps.db.createPetDraftReview({
        postId: post.id,
        approvalId,
        snippetId: null,
        boundaryFlags: probe.flags,
      });

      createdReviews += 1;
      backfilledPostIds.push(post.id);
    });
  }

  return {
    scannedDrafts: missingDrafts.length,
    createdReviews,
    createdApprovals,
    reusedApprovals,
    backfilledPostIds,
  };
}
