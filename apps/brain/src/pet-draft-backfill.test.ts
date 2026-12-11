import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backfillMissingPetDraftReviews } from './boundary/pet-draft-backfill.js';
import { type BrainRuntimeContext, bootstrapBrain } from './index.js';
import { createOpsTools } from './ops/ops-tools.js';

function createTempBrainAt(dir: string): BrainRuntimeContext {
  return bootstrapBrain({
    dataDir: dir,
    dbPath: path.join(dir, 'agent.db'),
    memoriesDir: path.join(dir, 'memories'),
    skillsDir: path.join(dir, 'skills'),
    mediaTmpDir: path.join(dir, 'media_tmp'),
    uploadsDir: path.join(dir, 'uploads'),
    outboxDir: path.join(dir, 'outbox'),
    backupDir: path.join(dir, 'backups'),
    brainEnvPath: path.join(dir, 'brain.env'),
    masterToken: 'pet-backfill-token',
    handHmacSecret: 'pet-backfill-hmac',
  });
}

describe('Batch 2 Item 2: Pet draft review queue consistency & idempotent backfill', () => {
  const dirs: string[] = [];
  const contexts: BrainRuntimeContext[] = [];

  afterEach(() => {
    while (contexts.length > 0) {
      const ctx = contexts.pop()!;
      ctx.heartbeat.stop();
      ctx.db.close();
    }
    while (dirs.length > 0) {
      fs.rmSync(dirs.pop()!, { recursive: true, force: true });
    }
  });

  it('reports the same pending draft total through the ops tool and UI requests despite their different limits', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-pet-draft-count-'));
    dirs.push(dir);
    const ctx = createTempBrainAt(dir);
    contexts.push(ctx);

    for (let i = 0; i < 53; i += 1) {
      const post = ctx.db.createSocialPost({
        platform: 'x', postType: 'daily', content: `Draft ${i}`, status: 'DRAFT',
      });
      ctx.db.createPetDraftReview({ postId: post.id });
      if (i === 51) ctx.db.updateSocialPost(post.id, { status: 'PUBLISHED' });
      if (i === 52) {
        ctx.db.submitPetDraftReview({ postId: post.id, status: 'OPS_APPROVED', comment: 'Reviewed' });
      }
    }
    ctx.db.createApproval({
      category: 'ops_shell', riskLevel: 'L3', title: 'Unrelated approval', payload: {},
    });

    const tool = createOpsTools(ctx).find(({ name }) => name === 'list_pet_drafts')!;
    const session = ctx.db.createSession({ kind: 'main', title: 'Draft count' });
    const task = ctx.db.createTask({ sessionId: session.id, mode: 'ops', goal: 'List drafts', maxSteps: 8 });
    const toolResult = await tool.execute({}, {
      task, isPetMode: false, toolCallId: 'draft-count',
      spawnSubagentTask: (input) => ctx.runtime.spawnSubagentTask(input),
    });

    const headers = { Authorization: 'Bearer pet-backfill-token' };
    const topBar = await ctx.app.request('/api/ops/pet-drafts', { headers });
    const rightBar = await ctx.app.request('/api/ops/pet-drafts?status=PENDING_OPS_REVIEW&limit=1', { headers });
    expect(topBar.status).toBe(200);
    expect(rightBar.status).toBe(200);
    const topBarPage = await topBar.json();
    const rightBarPage = await rightBar.json();

    expect(toolResult).toEqual({ drafts: topBarPage.data.slice(0, 20), total: 51, pending_total: 51 });
    expect(topBarPage.data).toHaveLength(50);
    expect(topBarPage.total).toBe(53);
    expect(topBarPage.pending_total).toBe(51);
    expect(rightBarPage).toEqual({ ok: true, data: topBarPage.data.slice(0, 1), total: 51, pending_total: 51 });
  });

  it('1) creates exactly one review row and one PENDING approval for every live capability draft path', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-pet-draft-consistency-'));
    dirs.push(dir);
    const ctx = createTempBrainAt(dir);
    contexts.push(ctx);

    const daily = await ctx.pet.draftDailyPost({
      platform: 'x',
      autoPublish: false,
      hint: '今天 2C4G 内存占用稳稳的',
    });
    const promo = await ctx.pet.draftPromoRoast({
      platform: 'x',
      userInstruction: '帮我发个接单软广顺便吐槽一下',
    });
    const reply = await ctx.pet.draftExternalReply({
      platform: 'douyin',
      author: 'visitor_1',
      externalText: '电子宠物好可爱！',
    });

    const drafts = ctx.db.listSocialPosts(undefined, 50).filter((p) => p.status === 'DRAFT');
    const reviews = ctx.db.listPetDraftReviews('PENDING_OPS_REVIEW', 50);
    const approvals = ctx.db.listApprovals('PENDING', 50);

    expect(drafts).toHaveLength(3);
    expect(reviews).toHaveLength(3);
    expect(approvals).toHaveLength(3);

    for (const item of [daily, promo, reply]) {
      const rev = ctx.db.getPetDraftReviewByPostId(item.post.id);
      expect(rev).not.toBeNull();
      expect(rev!.review_status).toBe('PENDING_OPS_REVIEW');
      expect(rev!.approval_id).toBe(item.approval!.id);
    }

    // Running backfill on already-aligned drafts is a strict no-op
    const noop = backfillMissingPetDraftReviews({ db: ctx.db, vault: ctx.vault });
    expect(noop.scannedDrafts).toBe(0);
    expect(noop.createdReviews).toBe(0);
    expect(noop.createdApprovals).toBe(0);
  });

  it('2) aligns 7 DRAFT posts (2 orphaned legacy + 5 reviewed) to 7 PENDING_OPS_REVIEW + 7 PENDING approvals idempotently without modifying text or deciding approvals', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-pet-draft-backfill-'));
    dirs.push(dir);
    const ctx1 = createTempBrainAt(dir);
    contexts.push(ctx1);

    // Seed 2 orphaned pre-Group-4 DRAFT rows (no pet_draft_reviews, no approvals)
    const legacyContent1 = '老草稿 1：2026-12-07 22:53 的机房日记原文，不可改动一字。';
    const legacyContent2 = '老草稿 2：2026-12-08 19:01 的日常动态原文，不可改动一字。';
    const legacyPost1 = ctx1.db.createSocialPost({
      platform: 'x',
      postType: 'daily',
      content: legacyContent1,
      status: 'DRAFT',
    });
    const legacyPost2 = ctx1.db.createSocialPost({
      platform: 'douyin',
      postType: 'promo',
      content: legacyContent2,
      status: 'DRAFT',
    });

    // Seed a PUBLISHED post that must NOT enter the draft review backfill
    const publishedPost = ctx1.db.createSocialPost({
      platform: 'x',
      postType: 'daily',
      content: '已发布的帖子，不应被回填进草稿队列。',
      status: 'PUBLISHED',
    });

    // Seed 5 normal reviewed DRAFT rows via live capability path
    const existingApprovalIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await ctx1.pet.draftDailyPost({
        platform: 'x',
        autoPublish: false,
        hint: `第 ${i + 1} 条正常路径草稿`,
      });
      existingApprovalIds.push(res.approval!.id);
    }

    // Confirm pre-backfill mismatch: 7 DRAFT vs 5 PENDING_OPS_REVIEW vs 5 PENDING approvals
    expect(ctx1.db.listSocialPosts(undefined, 50).filter((p) => p.status === 'DRAFT')).toHaveLength(
      7
    );
    expect(ctx1.db.listPetDraftReviews('PENDING_OPS_REVIEW', 50)).toHaveLength(5);
    expect(ctx1.db.listApprovals('PENDING', 50)).toHaveLength(5);

    // Trigger startup reconciliation by closing and rebooting brain on the same DB
    ctx1.heartbeat.stop();
    ctx1.db.close();
    contexts.pop();

    const ctx2 = createTempBrainAt(dir);
    contexts.push(ctx2);

    const draftsAfter = ctx2.db.listSocialPosts(undefined, 50).filter((p) => p.status === 'DRAFT');
    const reviewsAfter = ctx2.db.listPetDraftReviews('PENDING_OPS_REVIEW', 50);
    const approvalsAfter = ctx2.db.listApprovals('PENDING', 50);

    // 7 DRAFT = 7 PENDING_OPS_REVIEW = 7 PENDING approvals
    expect(draftsAfter).toHaveLength(7);
    expect(reviewsAfter).toHaveLength(7);
    expect(approvalsAfter).toHaveLength(7);

    // PUBLISHED post was NOT touched
    expect(ctx2.db.getPetDraftReviewByPostId(publishedPost.id)).toBeNull();

    // Original 5 approvals remain untouched PENDING
    for (const aprId of existingApprovalIds) {
      const apr = ctx2.db.getApproval(aprId)!;
      expect(apr.status).toBe('PENDING');
      expect(apr.decided_at).toBeNull();
    }

    // Legacy 2 drafts preserve byte-identical content & DRAFT status, and gain linked review + approval
    const p1 = ctx2.db.getSocialPost(legacyPost1.id)!;
    const p2 = ctx2.db.getSocialPost(legacyPost2.id)!;
    expect(p1.content).toBe(legacyContent1);
    expect(p1.status).toBe('DRAFT');
    expect(p1.published_at).toBeNull();
    expect(p2.content).toBe(legacyContent2);
    expect(p2.status).toBe('DRAFT');
    expect(p2.published_at).toBeNull();

    const rev1 = ctx2.db.getPetDraftReviewByPostId(legacyPost1.id)!;
    const rev2 = ctx2.db.getPetDraftReviewByPostId(legacyPost2.id)!;
    expect(rev1.review_status).toBe('PENDING_OPS_REVIEW');
    expect(rev2.review_status).toBe('PENDING_OPS_REVIEW');
    expect(rev1.approval_id).toBeTruthy();
    expect(rev2.approval_id).toBeTruthy();

    const apr1 = ctx2.db.getApproval(rev1.approval_id!)!;
    const apr2 = ctx2.db.getApproval(rev2.approval_id!)!;
    expect(apr1.status).toBe('PENDING');
    expect(apr1.risk_level).toBe('L2');
    expect(apr1.category).toBe('social_reply');
    expect(apr1.payload.post_id).toBe(legacyPost1.id);
    expect(apr1.payload.text).toBe(legacyContent1);
    expect(apr2.status).toBe('PENDING');
    expect(apr2.risk_level).toBe('L2');
    expect(apr2.category).toBe('social_promo');
    expect(apr2.payload.post_id).toBe(legacyPost2.id);
    expect(apr2.payload.text).toBe(legacyContent2);

    // Idempotency: calling backfill repeatedly creates zero duplicates
    const secondRun = backfillMissingPetDraftReviews({ db: ctx2.db, vault: ctx2.vault });
    const thirdRun = backfillMissingPetDraftReviews({ db: ctx2.db, vault: ctx2.vault });
    expect(secondRun).toEqual({
      scannedDrafts: 0,
      createdReviews: 0,
      createdApprovals: 0,
      reusedApprovals: 0,
      backfilledPostIds: [],
    });
    expect(thirdRun.createdReviews).toBe(0);
    expect(ctx2.db.listPetDraftReviews(undefined, 50)).toHaveLength(7);
    expect(ctx2.db.listApprovals(undefined, 50)).toHaveLength(7);
  });

  it('3) reuses an existing PENDING approval when an orphaned DRAFT already has one instead of duplicating approvals', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-pet-draft-reuse-apr-'));
    dirs.push(dir);
    const ctx = createTempBrainAt(dir);
    contexts.push(ctx);

    const orphan = ctx.db.createSocialPost({
      platform: 'x',
      postType: 'daily',
      content: '已有 PENDING 审批但缺评审行的历史草稿',
      status: 'DRAFT',
    });
    const preExistingApr = ctx.db.createApproval({
      category: 'social_reply',
      riskLevel: 'L2',
      title: '历史审批单',
      payload: {
        post_id: orphan.id,
        platform: 'x',
        post_type: 'daily',
        text: orphan.content,
      },
    });

    const result = backfillMissingPetDraftReviews({ db: ctx.db, vault: ctx.vault });
    expect(result).toEqual({
      scannedDrafts: 1,
      createdReviews: 1,
      createdApprovals: 0,
      reusedApprovals: 1,
      backfilledPostIds: [orphan.id],
    });

    const review = ctx.db.getPetDraftReviewByPostId(orphan.id)!;
    expect(review.approval_id).toBe(preExistingApr.id);
    expect(ctx.db.listApprovals('PENDING', 50)).toHaveLength(1);
  });
});
