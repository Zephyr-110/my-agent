import type {
  ApprovalDto,
  CreatePetDraftPostInput,
  ListPetSnippetsOptions,
  PetCapabilityPort,
  PetDraftReviewDto,
  PetSnippetDto,
  RequestPetDraftApprovalInput,
  SocialPostDto,
  SubmitPetDraftReviewInput,
} from '@my-agent/shared';
import type { ApprovalService } from '../approval/service.js';
import type { WsHub } from '../gateway/ws-hub.js';
import type { AgentDatabase } from '../memory/db.js';
import type { VaultManager } from '../memory/vault.js';
import { probePetDraftBoundary, sanitizePetText } from './pet-boundary.js';

/**
 * Brain-side capability adapter implementing `PetCapabilityPort`.
 * Holds concrete infrastructure (`db`, `vault`, `approvals`, `wsHub`) on the base layer
 * so `persona/pet.ts` only sees the narrow, typed capability surface.
 */
export class PetCapabilityAdapter implements PetCapabilityPort {
  constructor(
    private readonly db: AgentDatabase,
    private readonly vault: VaultManager,
    private readonly approvals: ApprovalService,
    private readonly wsHub?: WsHub
  ) {}

  readPublicMemoryPrompt(): string {
    return this.vault.assembleMemoryPrompt({ petMode: true });
  }

  readFreelanceCard(): string | null {
    try {
      return this.vault.readMemory('profile/freelance-card.md', { petMode: true });
    } catch {
      return null;
    }
  }

  listSanitizedSnippets(options: ListPetSnippetsOptions = {}): PetSnippetDto[] {
    const usedFilter = options.unusedOnly === true ? false : undefined;
    const rows = this.db.listPetSnippets(usedFilter, options.limit);
    return rows.map((row) => ({
      ...row,
      content: sanitizePetText(row.content),
    }));
  }

  markSnippetUsed(snippetId: string): void {
    this.db.markPetSnippetUsed(snippetId);
  }

  sanitizeText(raw: string): string {
    return sanitizePetText(raw);
  }

  createDraftPost(input: CreatePetDraftPostInput): SocialPostDto {
    return this.db.createSocialPost({
      platform: input.platform,
      postType: input.postType,
      content: input.content,
      status: 'DRAFT',
    });
  }

  async requestDraftApproval(input: RequestPetDraftApprovalInput): Promise<ApprovalDto> {
    return this.approvals.createPending({
      taskId: input.taskId ?? null,
      category: input.category,
      riskLevel: 'L2',
      title: input.title,
      summary: input.summary ?? null,
      suggestion: input.suggestion ?? null,
      payload: input.payload,
      announce: false,
    });
  }

  submitDraftToOpsReview(input: SubmitPetDraftReviewInput): PetDraftReviewDto {
    const boundaryDoc = this.vault.readPublicBoundaryDoc().content;
    const probe = probePetDraftBoundary(input.post.content, boundaryDoc);
    const review = this.db.createPetDraftReview({
      postId: input.post.id,
      approvalId: input.approval.id,
      snippetId: input.snippetId ?? null,
      boundaryFlags: probe.flags,
    });

    this.wsHub?.broadcast({
      type: 'pet.draft_submitted',
      payload: {
        post_id: input.post.id,
        review_id: review.id,
        platform: input.post.platform,
        post_type: input.post.post_type,
        preview: input.post.content.slice(0, 160),
        boundary_flags: probe.flags,
      },
    });

    return review;
  }
}
