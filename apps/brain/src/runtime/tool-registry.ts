import type { ToolSet } from 'ai';
import type { Attachment, TaskMode, UdsAction } from '@my-agent/shared';
import type { TaskRecord } from '../memory/db.js';

export interface PendingToolApprovalCheckpoint {
  toolCallId: string;
  toolName: string;
  action: UdsAction;
  input: Record<string, unknown>;
}

export class ApprovalPauseSignal extends Error {
  constructor(
    public readonly approvalId: string,
    public readonly rule: string,
    public readonly detail: string,
    public readonly pendingTool: PendingToolApprovalCheckpoint
  ) {
    super(`Approval required (${rule}): ${detail}`);
    this.name = 'ApprovalPauseSignal';
  }
}

export type ToolScope = 'pet' | 'ops' | 'both';

export interface ToolBuildContext {
  task: TaskRecord;
  isPetMode: boolean;
}

export interface ToolExecutionContext extends ToolBuildContext {
  toolCallId: string;
  spawnSubagentTask(input: {
    parentTaskId: string;
    parentSessionId: string;
    goal: string;
    mode?: TaskMode;
  }): { sessionId: string; taskId: string };
  deliverAttachment?: (attachment: Attachment, note?: string) => void;
}

export type ToolExecutorFn = (
  input: Record<string, unknown>,
  toolCallId: string
) => Promise<unknown>;

/**
 * Domain-neutral tool declaration + execution contract registered into `ToolRegistry`.
 * Preserves the existing AI SDK `tool(...)` definition shape (`ToolSet[string]`).
 */
export interface RegisteredTool {
  readonly name: string;
  readonly scope: ToolScope;
  isAvailable?: (ctx: ToolBuildContext) => boolean;
  buildDefinition(ctx: ToolBuildContext): ToolSet[string];
  execute(input: Record<string, unknown>, ctx: ToolExecutionContext): Promise<unknown>;
}

export class ToolRegistry {
  private readonly entries = new Map<string, RegisteredTool>();

  register(entry: RegisteredTool): void {
    this.entries.set(entry.name, entry);
  }

  registerMany(entries: readonly RegisteredTool[]): void {
    for (const entry of entries) {
      this.register(entry);
    }
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  buildForTask(
    buildCtx: ToolBuildContext,
    spawnSubagentTask: ToolExecutionContext['spawnSubagentTask'],
    deliverAttachment?: ToolExecutionContext['deliverAttachment']
  ): {
    tools: ToolSet;
    executors: Record<string, ToolExecutorFn>;
  } {
    const tools: ToolSet = {};
    const executors: Record<string, ToolExecutorFn> = {};

    for (const entry of this.entries.values()) {
      const visible =
        entry.scope === 'both' ||
        (entry.scope === 'pet' && buildCtx.isPetMode) ||
        (entry.scope === 'ops' && !buildCtx.isPetMode);
      if (!visible) continue;
      if (entry.isAvailable && !entry.isAvailable(buildCtx)) continue;

      tools[entry.name] = entry.buildDefinition(buildCtx);
      executors[entry.name] = (input, toolCallId) =>
        entry.execute(input, {
          ...buildCtx,
          toolCallId,
          spawnSubagentTask,
          deliverAttachment,
        });
    }

    return { tools, executors };
  }
}
