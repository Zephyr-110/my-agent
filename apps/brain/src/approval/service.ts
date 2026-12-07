import type {
  ApprovalCategory,
  ApprovalDecision,
  ApprovalDto,
  RiskLevel,
  SocialPlatform,
  UdsAction,
} from '@my-agent/shared';
import type { HandClientLike } from '../adapters/hand-client.js';
import type { NotifyAdapter } from '../adapters/notify.js';
import type { SocialAdapter } from '../adapters/social.js';
import type { BrainConfig } from '../config.js';
import type { WsHub } from '../gateway/ws-hub.js';
import type { AgentDatabase } from '../memory/db.js';
import { makeId, nowMs } from '../utils/id.js';
import { computeParamsSha256, signApprovalToken } from './hmac.js';

export type TaskResumeHandler = (input: {
  taskId: string;
  approvalId: string;
  approved: boolean;
  approvalToken?: string;
  finalPayload: Record<string, unknown>;
  reason?: string;
}) => Promise<void>;

export class ApprovalService {
  private resumeHandler: TaskResumeHandler | null = null;

  constructor(
    private readonly config: BrainConfig,
    private readonly db: AgentDatabase,
    private readonly wsHub: WsHub,
    private readonly notify: NotifyAdapter,
    private readonly hand: HandClientLike,
    private readonly social: SocialAdapter
  ) {}

  setTaskResumeHandler(handler: TaskResumeHandler): void {
    this.resumeHandler = handler;
  }

  async createPending(input: {
    taskId?: string | null;
    category: ApprovalCategory;
    riskLevel: RiskLevel;
    title: string;
    payload: Record<string, unknown>;
    paramsSha256?: string | null;
  }): Promise<ApprovalDto> {
    const approval = this.db.createApproval({
      taskId: input.taskId ?? null,
      category: input.category,
      riskLevel: input.riskLevel,
      title: input.title,
      payload: input.payload,
      paramsSha256: input.paramsSha256 ?? null,
    });

    const preview =
      typeof input.payload.command === 'string'
        ? input.payload.command
        : typeof input.payload.text === 'string'
          ? input.payload.text.slice(0, 160)
          : JSON.stringify(input.payload).slice(0, 160);

    this.wsHub.broadcast({
      type: 'approval.created',
      payload: {
        approval_id: approval.id,
        risk_level: approval.risk_level,
        category: approval.category,
        title: approval.title,
        preview,
      },
    });

    const priority = approval.risk_level === 'L3' ? 4 : 3;
    const tags = approval.risk_level === 'L3' ? ['warning', 'shield'] : ['memo', 'sparkles'];
    void this.notify.send({
      title: `[待审批] ${approval.risk_level} ${approval.title}`,
      message: `${preview}\n点击查看详情并批复。`,
      priority,
      tags,
      clickPath: `/approvals/${approval.id}`,
    });

    return approval;
  }

  async decide(input: {
    id: string;
    decision: ApprovalDecision;
    editedPayload?: Record<string, unknown>;
    reason?: string;
  }): Promise<{
    approval: ApprovalDto;
    execution?: Record<string, unknown>;
  }> {
    const existing = this.db.getApproval(input.id);
    if (!existing) {
      throw new Error('APPROVAL_NOT_FOUND');
    }
    if (existing.status !== 'PENDING') {
      throw new Error(`APPROVAL_ALREADY_DECIDED:${existing.status}`);
    }

    const finalPayload: Record<string, unknown> =
      input.decision === 'edit_and_approve' && input.editedPayload
        ? { ...existing.payload, ...input.editedPayload }
        : { ...existing.payload };

    const isOps = existing.category === 'ops_shell' || existing.payload.action === 'backup.etckeeper';
    let finalParamsSha256 = existing.params_sha256;
    if (isOps) {
      const actionParams = this.extractOpsParams(finalPayload);
      finalParamsSha256 = computeParamsSha256(actionParams);
    }

    const newStatus =
      input.decision === 'reject'
        ? 'REJECTED'
        : input.decision === 'edit_and_approve'
          ? 'EDITED'
          : 'APPROVED';

    const updated = this.db.updateApprovalDecision({
      id: existing.id,
      status: newStatus,
      payload: finalPayload,
      paramsSha256: finalParamsSha256,
      decisionNote: input.reason ?? null,
    })!;

    // Rejected flow
    if (input.decision === 'reject') {
      if (existing.task_id && this.resumeHandler) {
        void this.resumeHandler({
          taskId: existing.task_id,
          approvalId: updated.id,
          approved: false,
          finalPayload,
          reason: input.reason || 'User rejected the approval request',
        });
      }
      return { approval: updated };
    }

    // Approved / Edited ops_shell or etckeeper rollback flow
    if (isOps) {
      const action = (finalPayload.action as UdsAction | undefined) ?? 'shell.exec';
      const actionParams = this.extractOpsParams(finalPayload);
      const { token } = signApprovalToken({
        secret: this.config.handHmacSecret,
        reqId: makeId('req'),
        action,
        params: actionParams,
        ttlSec: 60,
      });

      if (existing.task_id && this.resumeHandler) {
        void this.resumeHandler({
          taskId: existing.task_id,
          approvalId: updated.id,
          approved: true,
          approvalToken: token,
          finalPayload: { ...finalPayload, params: actionParams },
        });
        return { approval: updated, execution: { resumed_task_id: existing.task_id } };
      }

      // Standalone ops approval (e.g. direct etckeeper rollback from Ops UI)
      const handResp =
        action === 'backup.etckeeper'
          ? await this.hand.etckeeper(
              actionParams as { op: 'commit' | 'rollback'; commit_hash?: string; message?: string },
              { approvalToken: token, approvalId: updated.id }
            )
          : await this.hand.execShell(
              actionParams as { command: string; cwd?: string },
              { approvalToken: token, approvalId: updated.id }
            );

      return { approval: updated, execution: { hand_response: handResp } };
    }

    // Approved / Edited social draft flow (promo / daily / reply)
    if (
      existing.category === 'social_promo' ||
      existing.category === 'social_reply' ||
      typeof finalPayload.post_id === 'string'
    ) {
      const text = String(finalPayload.text ?? finalPayload.content ?? '').trim();
      const platform = (finalPayload.platform as SocialPlatform | undefined) ?? 'x';
      const postId = typeof finalPayload.post_id === 'string' ? finalPayload.post_id : null;
      const mediaPaths = Array.isArray(finalPayload.media_paths)
        ? finalPayload.media_paths.map(String)
        : [];

      const publishRes = await this.social.publish({
        platform,
        content: text,
        mediaPaths,
      });

      if (postId) {
        this.db.updateSocialPost(postId, {
          content: text,
          status: publishRes.ok ? 'PUBLISHED' : 'FAILED',
          external_id: publishRes.externalId ?? null,
          published_at: publishRes.ok ? nowMs() : null,
        });
      }

      if (existing.task_id && this.resumeHandler) {
        void this.resumeHandler({
          taskId: existing.task_id,
          approvalId: updated.id,
          approved: true,
          finalPayload: { ...finalPayload, publish_result: publishRes },
        });
      }

      return {
        approval: updated,
        execution: { social_publish: publishRes },
      };
    }

    if (existing.task_id && this.resumeHandler) {
      void this.resumeHandler({
        taskId: existing.task_id,
        approvalId: updated.id,
        approved: true,
        finalPayload,
      });
    }

    return { approval: updated };
  }

  private extractOpsParams(payload: Record<string, unknown>): Record<string, unknown> {
    if (payload.params && typeof payload.params === 'object' && !Array.isArray(payload.params)) {
      const inner = { ...(payload.params as Record<string, unknown>) };
      if (typeof payload.command === 'string' && !inner.command) {
        inner.command = payload.command;
      }
      if (typeof payload.text === 'string' && typeof inner.command === 'string') {
        inner.command = payload.text;
      }
      return inner;
    }
    if (payload.action === 'backup.etckeeper') {
      return {
        op: payload.op ?? 'rollback',
        ...(payload.commit_hash ? { commit_hash: payload.commit_hash } : {}),
        ...(payload.message ? { message: payload.message } : {}),
      };
    }
    const command = String(payload.text ?? payload.command ?? '');
    return {
      command,
      ...(typeof payload.cwd === 'string' ? { cwd: payload.cwd } : {}),
    };
  }
}
