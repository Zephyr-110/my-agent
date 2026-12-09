import { tool } from 'ai';
import { z } from 'zod';
import type { PetCapabilityPort } from '@my-agent/shared';
import type { PetPersonaService } from './pet.js';

/**
 * Pet-owned tools (`list_pet_snippets`, `draft_pet_daily`, `draft_pet_promo`).
 * Uses ONLY `@my-agent/shared` (`PetCapabilityPort`) and same-layer `PetPersonaService`,
 * matching `RegisteredTool` structurally so zero `persona -> runtime/memory` imports exist.
 */
export function createPetTools(deps: {
  port: PetCapabilityPort;
  pet: PetPersonaService;
}) {
  return [
    {
      name: 'list_pet_snippets',
      scope: 'pet' as const,
      buildDefinition: () =>
        tool({
          description:
            'Read sanitized daily life/work snippets from pet_snippets (the ONLY permitted feed from Ops).',
          inputSchema: z.object({
            unused_only: z.boolean().optional(),
            limit: z.number().int().min(1).max(20).optional(),
          }),
        }),
      execute: async (input: Record<string, unknown>) =>
        deps.port.listSanitizedSnippets({
          unusedOnly: input.unused_only === true,
          limit: Number(input.limit ?? 10),
        }),
    },
    {
      name: 'draft_pet_daily',
      scope: 'pet' as const,
      buildDefinition: () =>
        tool({
          description:
            'Draft an electronic pet daily slice post for X or Douyin from sanitized pet_snippets and submit to Ops review + owner approval (no auto-publish).',
          inputSchema: z.object({
            platform: z.enum(['x', 'douyin']).default('x'),
            hint: z.string().optional(),
          }),
        }),
      execute: async (input: Record<string, unknown>) => {
        const res = await deps.pet.draftDailyPost({
          platform: (input.platform as 'x' | 'douyin') ?? 'x',
          autoPublish: false,
          hint: typeof input.hint === 'string' ? input.hint : undefined,
        });
        return {
          post_id: res.post.id,
          review_id: res.review.id,
          review_status: res.review.review_status,
          approval_id: res.approval?.id,
          snippet_id: res.snippet_id,
          content: res.post.content,
        };
      },
    },
    {
      name: 'draft_pet_promo',
      scope: 'both' as const,
      buildDefinition: ({ isPetMode }: { isPetMode: boolean }) =>
        tool({
          description: isPetMode
            ? 'Draft a dialogue-triggered "roast owner + promote freelance" soft-ad post and submit to Ops review + owner approval.'
            : 'Route an explicit owner promo request to the isolated pet persona pipeline to draft a soft-ad for approval.',
          inputSchema: z.object({
            platform: z.enum(['x', 'douyin']).default('x'),
            instruction: z.string(),
          }),
        }),
      execute: async (
        input: Record<string, unknown>,
        ctx: { task: { id: string }; isPetMode: boolean }
      ) => {
        const res = await deps.pet.draftPromoRoast({
          platform: (input.platform as 'x' | 'douyin') ?? 'x',
          userInstruction: String(input.instruction),
          taskId: ctx.task.id,
        });
        if (ctx.isPetMode) {
          return {
            post_id: res.post.id,
            review_id: res.review.id,
            review_status: res.review.review_status,
            approval_id: res.approval.id,
            content: res.post.content,
          };
        }
        return { post_id: res.post.id, approval_id: res.approval.id, content: res.post.content };
      },
    },
  ];
}
