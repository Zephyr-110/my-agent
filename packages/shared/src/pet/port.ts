import type { ApprovalDto } from '../core/api.js';
import type { PetDraftReviewDto, PetSnippetDto, SocialPostDto } from './api.js';
import type { SocialPlatform, SocialPostType } from './enums.js';

export type PetDraftApprovalCategory = 'social_promo' | 'social_reply';

export interface ListPetSnippetsOptions {
  unusedOnly?: boolean;
  limit?: number;
}

export interface CreatePetDraftPostInput {
  platform: SocialPlatform;
  postType: SocialPostType;
  content: string;
}

export interface RequestPetDraftApprovalInput {
  taskId?: string | null;
  category: PetDraftApprovalCategory;
  title: string;
  summary?: string | null;
  suggestion?: string | null;
  payload: Record<string, unknown>;
}

export interface SubmitPetDraftReviewInput {
  post: SocialPostDto;
  approval: ApprovalDto;
  snippetId?: string | null;
}

/**
 * Capability-based structural boundary for the Electronic Pet persona.
 *
 * Every method maps 1:1 to a capability actually invoked by `PetPersonaService`.
 * Operations outside this list (raw DB access, non-public Vault reads, L3/ops approvals,
 * direct publishing, ops-hand execution) are unreachable at the type level.
 */
export interface PetCapabilityPort {
  /** Reads the assembled public persona & public memory prompt (strictly petMode allowlist). */
  readPublicMemoryPrompt(): string;
  /** Reads `profile/freelance-card.md` under the public pet allowlist, or null if unavailable. */
  readFreelanceCard(): string | null;
  /** Reads sanitized snippets from the pet pool (re-passed through the sanitization gate inside the adapter). */
  listSanitizedSnippets(options?: ListPetSnippetsOptions): PetSnippetDto[];
  /** Marks a consumed pet snippet as used. */
  markSnippetUsed(snippetId: string): void;
  /** Redacts/sanitizes untrusted or LLM-generated text via the pet sanitization boundary. */
  sanitizeText(raw: string): string;
  /** Persists a social post strictly in DRAFT state (publishing is unreachable via this port). */
  createDraftPost(input: CreatePetDraftPostInput): SocialPostDto;
  /** Queues an L2 owner approval for a pet social draft (L3 / ops_shell are unreachable via this port). */
  requestDraftApproval(input: RequestPetDraftApprovalInput): Promise<ApprovalDto>;
  /** Runs the objective public-memory boundary probe, records the Ops review entry, and notifies listeners. */
  submitDraftToOpsReview(input: SubmitPetDraftReviewInput): PetDraftReviewDto;
}
