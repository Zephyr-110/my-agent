import type { LlmRouter } from '../adapters/llm.js';
import { crossPetSanitizationGate } from '../boundary/pet-boundary.js';
import type { AgentDatabase } from '../memory/db.js';
import type { VaultManager } from '../memory/vault.js';
import type { TurnHook } from '../runtime/turn-hooks.js';
import { formatOpsSkillsCatalogPrompt, listEnabledOpsSkillCatalog } from './ops-skills.js';

/**
 * Ops-owned prompt hook injecting a lightweight filename+title catalog of `skills/ops/`
 * into Ops/Main sessions (never body text, never Pet skills).
 */
export function createOpsSkillsCatalogHook(opsSkillsDir: string): TurnHook {
  return {
    id: 'ops.skills_catalog',
    appendSystemPrompt(ctx) {
      if (ctx.task.mode === 'pet_social') return null;
      return formatOpsSkillsCatalogPrompt(listEnabledOpsSkillCatalog(opsSkillsDir));
    },
  };
}

/**
 * Ops-owned post-turn hook feeding completed non-pet, attachment-free turn summaries
 * into `pet_snippets` strictly through `boundary/pet-boundary` (enforced by R5).
 */
export function createOpsTurnSnippetHook(deps: {
  db: AgentDatabase;
  vault: VaultManager;
  llm: LlmRouter;
}): TurnHook {
  return {
    id: 'ops.snippet_feed',
    async onTurnCompleted(ctx) {
      // REDLINE: NEVER feed any turn with user-uploaded attachments/images into pet_snippets!
      if (
        ctx.finalStatus !== 'COMPLETED' ||
        ctx.isPetMode ||
        ctx.hasCurrentAttachments ||
        ctx.finalText.length <= 20
      ) {
        return;
      }
      const boundaryDoc = deps.vault.readPublicBoundaryDoc().content;
      const gate = await crossPetSanitizationGate({
        rawText: `${ctx.task.goal} -> ${ctx.finalText.slice(0, 140)}`,
        sensitivity: 'auto',
        publicBoundaryDoc: boundaryDoc,
        llm: deps.llm,
      });
      if (gate.snippet) {
        deps.db.addPetSnippet({ sourceRef: `task:${ctx.task.id}`, content: gate.snippet });
      }
    },
  };
}
