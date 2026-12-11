import type { ApprovalCategory, ApprovalDto } from '@my-agent/shared';

export interface ApprovalTaskResumeInput {
  approvalToken?: string;
  finalPayload: Record<string, unknown>;
}

export interface ApprovalExecutionContext {
  approval: ApprovalDto;
  finalPayload: Record<string, unknown>;
  resumeTask?: (input: ApprovalTaskResumeInput) => void;
}

export interface ApprovalExecutionResult {
  execution?: Record<string, unknown>;
  handledTaskResume?: boolean;
}

/**
 * Domain-neutral contract implemented by each approval category's post-approval executor.
 * Registered into `ApprovalExecutorRegistry` at the composition root.
 */
export interface ApprovalExecutor {
  readonly id: string;
  readonly categories: readonly ApprovalCategory[];
  matches?: (approval: ApprovalDto, finalPayload: Record<string, unknown>) => boolean;
  preparePayload?: (payload: Record<string, unknown>) => Record<string, unknown>;
  computeParamsSha256?: (
    finalPayload: Record<string, unknown>,
    approval: ApprovalDto
  ) => string | null;
  execute(ctx: ApprovalExecutionContext): Promise<ApprovalExecutionResult>;
}

export class ApprovalExecutorRegistry {
  private readonly byCategory = new Map<ApprovalCategory, ApprovalExecutor[]>();

  register(executor: ApprovalExecutor): void {
    for (const category of executor.categories) {
      const list = this.byCategory.get(category) ?? [];
      const existingIdx = list.findIndex((item) => item.id === executor.id);
      if (existingIdx >= 0) {
        list[existingIdx] = executor;
      } else {
        list.push(executor);
      }
      this.byCategory.set(category, list);
    }
  }

  listByCategory(category: ApprovalCategory): readonly ApprovalExecutor[] {
    return this.byCategory.get(category) ?? [];
  }

  resolve(
    approval: ApprovalDto,
    finalPayload: Record<string, unknown>
  ): ApprovalExecutor | undefined {
    const candidates = this.byCategory.get(approval.category);
    if (!candidates || candidates.length === 0) return undefined;
    for (const candidate of candidates) {
      if (!candidate.matches || candidate.matches(approval, finalPayload)) {
        return candidate;
      }
    }
    return undefined;
  }
}
