import type { PetCapabilityPort } from '@my-agent/shared';
import type { PetPersonaService } from './pet.js';

export const PET_DAILY_MIN_HOUR = 19;

/**
 * Pet-owned daily isolated slice draft job (runs at or after 19:00 local once per day
 * when unused sanitized snippets exist).
 * Reuses existing `PetCapabilityPort.listSanitizedSnippets` and `PetPersonaService.draftDailyPost`
 * with zero changes to `pet.ts` or `PetCapabilityPort`, and zero cross-layer imports.
 */
export function createPetDailyDraftJob(deps: {
  port: PetCapabilityPort;
  pet: PetPersonaService;
}) {
  let lastPetDailyDate = '';

  return {
    id: 'pet.daily_draft',
    schedule: { kind: 'periodic' as const },
    resultKey: 'petDrafted' as const,
    isDue: (ctx: { now: Date; today: string }) =>
      ctx.now.getHours() >= PET_DAILY_MIN_HOUR && lastPetDailyDate !== ctx.today,
    async run(ctx: { now: Date; today: string }): Promise<boolean> {
      const unused = deps.port.listSanitizedSnippets({ unusedOnly: true, limit: 1 });
      if (unused.length === 0) {
        return false;
      }
      lastPetDailyDate = ctx.today;
      try {
        await deps.pet.draftDailyPost({ platform: 'x', autoPublish: false });
        return true;
      } catch {
        // ignore transient draft errors
        return false;
      }
    },
  };
}
