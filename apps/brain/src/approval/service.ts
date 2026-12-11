import type {
  ApprovalCategory,
  ApprovalDecision,
  ApprovalDto,
  RiskLevel,
} from '@my-agent/shared';
import type { NotifyAdapter } from '../adapters/notify.js';
import type { WsHub } from '../gateway/ws-hub.js';
import type { AgentDatabase } from '../memory/db.js';
import { type ApprovalExecutor, ApprovalExecutorRegistry } from './executor.js';

export type TaskResumeHandler = (input: {
  taskId: string;
  approvalId: string;
  approved: boolean;
  approvalToken?: string;
  finalPayload: Record<string, unknown>;
  reason?: string;
}) => Promise<void>;

/**
 * Domain-neutral Approval Pipeline.
 * Owns only generic lifecycle steps (create pending, WS broadcast, owner notification,
 * decision persistence, task resume callback, and executor registry dispatch).
 * Category-specific post-approval actions are registered externally via `registerExecutor`.
 */
export class ApprovalService {
  private resumeHandler: TaskResumeHandler | null = null;

  constructor(
    private readonly db: AgentDatabase,
    private readonly wsHub: WsHub,
    private readonly notify: NotifyAdapter,
    private readonly registry: ApprovalExecutorRegistry = new ApprovalExecutorRegistry()
  ) {}

  setTaskResumeHandler(handler: TaskResumeHandler): void {
    this.resumeHandler = handler;
  }

  registerExecutor(executor: ApprovalExecutor): void {
    this.registry.register(executor);
  }

  async createPending(input: {
    taskId?: string | null;
    category: ApprovalCategory;
    riskLevel: RiskLevel;
    title: string;
    summary?: string | null;
    suggestion?: string | null;
    payload: Record<string, unknown>;
    paramsSha256?: string | null;
    announce?: boolean;
  }): Promise<ApprovalDto> {
    const approval = this.db.createApproval({
      taskId: input.taskId ?? null,
      category: input.category,
      riskLevel: input.riskLevel,
      title: input.title,
      summary: input.summary ?? null,
      suggestion: input.suggestion ?? null,
      payload: input.payload,
      paramsSha256: input.paramsSha256 ?? null,
    });
    if (input.announce === false) return approval;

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

    const proposedPayload: Record<string, unknown> =
      input.decision === 'edit_and_approve' && input.editedPayload
        ? { ...existing.payload, ...input.editedPayload }
        : { ...existing.payload };

    const executor = this.registry.resolve(existing, proposedPayload);
    const approvingExecutor = input.decision === 'reject' ? undefined : executor;
    const finalPayload = approvingExecutor?.preparePayload?.(proposedPayload) ?? proposedPayload;
    const finalParamsSha256 = approvingExecutor?.computeParamsSha256?.(finalPayload, existing)
      ?? existing.params_sha256;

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

    // Registered domain executor flow
    if (executor) {
      const taskId = existing.task_id;
      const resumeHandler = this.resumeHandler;
      const result = await executor.execute({
        approval: updated,
        finalPayload,
        resumeTask:
          taskId && resumeHandler
            ? (resumeInput) => {
                void resumeHandler({
                  taskId,
                  approvalId: updated.id,
                  approved: true,
                  approvalToken: resumeInput.approvalToken,
                  finalPayload: resumeInput.finalPayload,
                });
              }
            : undefined,
      });

      if (!result.handledTaskResume && taskId && resumeHandler) {
        void resumeHandler({
          taskId,
          approvalId: updated.id,
          approved: true,
          finalPayload,
        });
      }

      return result.execution !== undefined
        ? { approval: updated, execution: result.execution }
        : { approval: updated };
    }

    // Unregistered category fallback (preserves legacy behavior verbatim)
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
}
