import type { PetPersonaService } from './pet.js';

/**
 * Pet-owned turn lifecycle hook registered into `RuntimeEngine` at bootstrap.
 * Handles dialogue-triggered promo intent interception and `pet_social` system prompt assembly.
 * Imports ONLY same-layer `PetPersonaService` (structural match to `TurnHook`, zero `persona -> runtime`).
 */
export function createPetTurnHook(pet: PetPersonaService) {
  return {
    id: 'pet.turn_hook',
    async beforeTurn(ctx: {
      task: { id: string; goal: string };
      isRestored: boolean;
    }): Promise<{ reply: string; resultSummary: string; statusSummary: string } | null> {
      if (ctx.isRestored || !pet.isPromoIntent(ctx.task.goal)) {
        return null;
      }
      const { post, approval } = await pet.draftPromoRoast({
        userInstruction: ctx.task.goal,
        taskId: ctx.task.id,
      });
      return {
        reply: `已切入电子宠物吐槽广子管线，读取了 \`profile/freelance-card.md\` 与近期日记，生成 **${post.platform.toUpperCase()}** 软广草稿并送入审批箱（\`${approval.id}\`）：\n\n> ${post.content}\n\n请前往审批箱确认、修改或拒绝。`,
        resultSummary: `Generated promo draft (${approval.id})`,
        statusSummary: 'Promo draft queued for approval',
      };
    },
    buildSystemPrompt(ctx: { task: { mode: string } }): string | null {
      if (ctx.task.mode !== 'pet_social') return null;
      return pet.buildPetSystemPrompt();
    },
  };
}
