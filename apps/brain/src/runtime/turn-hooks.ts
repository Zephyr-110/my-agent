import type { TaskRecord } from '../memory/db.js';

export interface TurnBeforeHookContext {
  task: TaskRecord;
  isRestored: boolean;
}

export interface TurnInterceptResult {
  reply: string;
  resultSummary: string;
  statusSummary: string;
}

export interface TurnPromptHookContext {
  task: TaskRecord;
  sessionSummary: string | null;
}

export interface TurnCompletedHookContext {
  task: TaskRecord;
  isPetMode: boolean;
  finalStatus: 'COMPLETED' | 'FAILED';
  finalText: string;
  hasCurrentAttachments: boolean;
}

/**
 * Domain-neutral lifecycle hooks allowing upper layers (e.g., Pet, Ops)
 * to participate in chat turns without `RuntimeEngine` importing those domains.
 */
export interface TurnHook {
  readonly id: string;
  beforeTurn?: (ctx: TurnBeforeHookContext) => Promise<TurnInterceptResult | null>;
  buildSystemPrompt?: (ctx: TurnPromptHookContext) => string | null | undefined;
  appendSystemPrompt?: (ctx: TurnPromptHookContext) => string | null | undefined;
  onTurnCompleted?: (ctx: TurnCompletedHookContext) => Promise<void>;
}

export class TurnHookRegistry {
  private readonly hooks: TurnHook[] = [];

  register(hook: TurnHook): void {
    const idx = this.hooks.findIndex((item) => item.id === hook.id);
    if (idx >= 0) {
      this.hooks[idx] = hook;
    } else {
      this.hooks.push(hook);
    }
  }

  async runBeforeTurn(ctx: TurnBeforeHookContext): Promise<TurnInterceptResult | null> {
    for (const hook of this.hooks) {
      if (!hook.beforeTurn) continue;
      const result = await hook.beforeTurn(ctx);
      if (result) return result;
    }
    return null;
  }

  resolveSystemPrompt(ctx: TurnPromptHookContext): string | null {
    for (const hook of this.hooks) {
      if (!hook.buildSystemPrompt) continue;
      const prompt = hook.buildSystemPrompt(ctx);
      if (typeof prompt === 'string') return prompt;
    }
    return null;
  }

  collectExtraSystemPrompts(ctx: TurnPromptHookContext): string[] {
    const sections: string[] = [];
    for (const hook of this.hooks) {
      if (!hook.appendSystemPrompt) continue;
      const section = hook.appendSystemPrompt(ctx);
      if (typeof section === 'string' && section.trim().length > 0) {
        sections.push(section.trim());
      }
    }
    return sections;
  }

  async runOnTurnCompleted(ctx: TurnCompletedHookContext): Promise<void> {
    for (const hook of this.hooks) {
      if (!hook.onTurnCompleted) continue;
      await hook.onTurnCompleted(ctx);
    }
  }
}
