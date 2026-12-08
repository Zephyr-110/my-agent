import type {
  OpsDailyNoteResultDto,
  PetDraftReviewDto,
  PetDraftReviewStatus,
} from '@my-agent/shared';
import type { LlmRouter } from '../adapters/llm.js';
import type { AgentDatabase } from '../memory/db.js';
import {
  probeDraftAgainstPublicBoundary,
  sanitizeOpsEventForPet,
} from '../memory/sanitizer.js';
import type { VaultManager } from '../memory/vault.js';
import { todayDateString } from '../utils/id.js';

/**
 * Group 4: Ops <-> Pet Bidirectional Governance Bridge (Ops-side ONLY).
 *
 * - Ops -> Pet: records raw user events to Ops's private `daily/YYYY-MM-DD.md`, then
 *   passes ONLY through `sanitizeOpsEventForPet` (governed by `public-memory.md`) into `pet_snippets`.
 * - Pet -> Ops: exposes Pet drafts (with independent objective boundary probe flags) to Ops
 *   for calm-persona review & critique. NEVER auto-publishes; owner approval remains mandatory.
 */
export class OpsPetBridgeService {
  constructor(
    private readonly db: AgentDatabase,
    private readonly vault: VaultManager,
    private readonly llm?: LlmRouter
  ) {}

  async recordOpsDailyNote(input: {
    content: string;
    sensitivity?: 'auto' | 'public_ok' | 'private';
    shareToPet?: boolean;
    sourceTag?: string;
  }): Promise<OpsDailyNoteResultDto> {
    const cleanRaw = input.content.trim();
    const today = todayDateString();
    const dailyPath = this.vault.appendDailyNote(cleanRaw, today);

    if (input.shareToPet === false) {
      return {
        daily_path: dailyPath,
        pet_gate_action: 'skipped',
        reason: '已仅写入运维日记（未开启同步至宠物素材池）',
        boundary_flags: [],
        snippet: null,
      };
    }

    const boundaryDoc = this.vault.readPublicBoundaryDoc().content;
    const gate = await sanitizeOpsEventForPet({
      rawText: cleanRaw,
      sensitivity: input.sensitivity ?? 'auto',
      publicBoundaryDoc: boundaryDoc,
      llm: this.llm,
    });

    if (gate.action === 'blocked' || !gate.snippet) {
      return {
        daily_path: dailyPath,
        pet_gate_action: 'blocked',
        reason: gate.reason,
        boundary_flags: gate.boundaryFlags,
        snippet: null,
      };
    }

    const snippet = this.db.addPetSnippet({
      sourceRef: `${input.sourceTag || 'ops_note'}:${today}`,
      content: gate.snippet,
    });

    return {
      daily_path: dailyPath,
      pet_gate_action: gate.action,
      reason: gate.reason,
      boundary_flags: gate.boundaryFlags,
      snippet,
    };
  }

  listPetDraftsForOps(status?: PetDraftReviewStatus, limit = 50): PetDraftReviewDto[] {
    return this.db.listPetDraftReviews(status, limit);
  }

  reviewPetDraft(input: {
    postId: string;
    status: Exclude<PetDraftReviewStatus, 'PENDING_OPS_REVIEW'>;
    comment: string;
    reviewer?: string;
  }): PetDraftReviewDto | null {
    return this.db.submitPetDraftReview({
      postId: input.postId,
      status: input.status,
      comment: input.comment,
      reviewer: input.reviewer || 'ops',
    });
  }

  /**
   * Calm-persona Ops reviewer + independent objective boundary probe ("自审之外留客观探针兜底").
   * Never auto-publishes: even `OPS_APPROVED` leaves the post as DRAFT awaiting owner approval.
   */
  async aiReviewPetDraft(postId: string): Promise<PetDraftReviewDto | null> {
    const existing = this.db.getPetDraftReviewByPostId(postId);
    if (!existing) return null;

    const boundary = this.vault.readPublicBoundaryDoc();
    const probe = probeDraftAgainstPublicBoundary(existing.content, boundary.content);

    // Objective probe ALWAYS has veto power even if LLM thinks a draft looks fine
    if (!probe.clean) {
      return this.db.submitPetDraftReview({
        postId,
        status: 'OPS_REJECTED',
        reviewer: 'ops_probe',
        comment: `客观边界探针拦截：草稿命中风险项（${probe.flags.join(', ')}），违反 ${boundary.path ?? 'public-memory.md'} 公开红线，禁止外发，请退回重写。`,
      });
    }

    const role = this.llm?.hasConfiguredRole('main_ops')
      ? 'main_ops'
      : this.llm?.hasConfiguredRole('fast_worker')
        ? 'fast_worker'
        : null;

    if (this.llm && role) {
      try {
        const res = await this.llm.generateTextForRole(role, {
          system: `你是冷静理性的运维管理人格，负责在主人终审前先对宠物侧（抠抠 Coco）的社媒草稿进行把关点评。请严格对照 public-memory.md 审查，输出严格 JSON：{"status":"OPS_APPROVED"|"OPS_NEEDS_REVISION"|"OPS_REJECTED","comment":string}。注意：本批只做过审点评，不自动发布。\n\n公开记忆边界（${boundary.path ?? 'public-memory.md'}）：\n${boundary.content.slice(0, 3000)}`,
          prompt: `目标平台：${existing.platform}\n类型：${existing.post_type}\n草稿正文：\n${existing.content}`,
        });
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]) as { status?: string; comment?: string };
          const validStatus =
            parsed.status === 'OPS_APPROVED' ||
            parsed.status === 'OPS_NEEDS_REVISION' ||
            parsed.status === 'OPS_REJECTED'
              ? parsed.status
              : 'OPS_APPROVED';
          const comment =
            typeof parsed.comment === 'string' && parsed.comment.trim()
              ? parsed.comment.trim()
              : '运维初审通过：未发现隐私与红线风险，已转交主人终审（不自动发布）。';
          return this.db.submitPetDraftReview({
            postId,
            status: validStatus,
            reviewer: `ops_ai:${role}`,
            comment,
          });
        }
      } catch {
        // fall through to deterministic calm-ops review below
      }
    }

    const tooLongForX = existing.platform === 'x' && existing.content.length > 260;
    const status = tooLongForX ? 'OPS_NEEDS_REVISION' : 'OPS_APPROVED';
    const comment = tooLongForX
      ? `客观边界探针通过（0 敏感项），但 X 平台文案偏长（${existing.content.length} 字），建议精简至 200 字以内后再交主人终审。`
      : `运维初审通过：客观边界探针未命中 ${boundary.path ?? 'public-memory.md'} 隐私或抖音/外发红线（${existing.content.length} 字），可提交主人终审（不自动发布）。`;

    return this.db.submitPetDraftReview({
      postId,
      status,
      reviewer: 'ops_auto',
      comment,
    });
  }
}
