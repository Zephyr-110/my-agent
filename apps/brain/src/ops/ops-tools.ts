import { tool } from 'ai';
import { z } from 'zod';
import type { HandClientLike } from '../adapters/hand-client.js';
import { computeParamsSha256 } from '../approval/hmac.js';
import type { ApprovalService } from '../approval/service.js';
import type { OpsPetBridgeService } from '../runtime/ops-pet-bridge.js';
import { ApprovalPauseSignal, type RegisteredTool } from '../runtime/tool-registry.js';

/**
 * Ops-owned tools (`exec_shell`, `etckeeper_commit`, and Ops <-> Pet governance bridge tools).
 * Physically scoped to non-pet sessions (`scope: 'ops'`).
 */
export function createOpsTools(deps: {
  hand: HandClientLike;
  approvals: ApprovalService;
  opsPetBridge?: OpsPetBridgeService;
}): RegisteredTool[] {
  return [
    {
      name: 'exec_shell',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description:
            'Execute a shell command on the Linux VPS via Rust ops-hand. High-risk L3 commands automatically pause for owner approval.',
          inputSchema: z.object({
            command: z.string().describe('Shell command to execute'),
            cwd: z.string().optional().describe('Optional working directory'),
          }),
        }),
      execute: async (input, { task, toolCallId }) => {
        const cleanCwd =
          typeof input.cwd === 'string' && input.cwd.trim().length > 0
            ? input.cwd.trim()
            : undefined;
        const params: Record<string, unknown> = {
          command: String(input.command),
          ...(cleanCwd ? { cwd: cleanCwd } : {}),
        };
        const resp = await deps.hand.execShell(
          params as { command: string; cwd?: string },
          { taskId: task.id }
        );
        if (resp.requires_approval) {
          const rule = resp.error?.rule ?? 'l3_guard';
          const detail = resp.error?.message ?? 'Matched L3 high-risk rule';
          const approval = await deps.approvals.createPending({
            taskId: task.id,
            category: 'ops_shell',
            riskLevel: 'L3',
            title: `L3 高危运维命令 (${rule})`,
            payload: {
              action: 'shell.exec',
              command: params.command,
              params,
              rule,
              reason: detail,
            },
            paramsSha256: computeParamsSha256(params),
          });
          throw new ApprovalPauseSignal(approval.id, rule, detail, {
            toolCallId,
            toolName: 'exec_shell',
            action: 'shell.exec',
            input: params,
          });
        }
        if (!resp.ok) {
          const codePrefix = resp.error?.code ? `${resp.error.code}: ` : '';
          throw new Error(`${codePrefix}${resp.error?.message ?? 'shell.exec failed'}`);
        }
        return resp.data;
      },
    },
    {
      name: 'etckeeper_commit',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description: 'Commit a snapshot of /etc configuration changes via etckeeper.',
          inputSchema: z.object({
            message: z.string().describe('Commit message describing the /etc change'),
          }),
        }),
      execute: async (input, { task }) => {
        const resp = await deps.hand.etckeeper(
          { op: 'commit', message: String(input.message) },
          { taskId: task.id }
        );
        if (!resp.ok) throw new Error(resp.error?.message ?? 'etckeeper commit failed');
        return resp.data;
      },
    },
    {
      name: 'record_daily_note',
      scope: 'ops',
      isAvailable: () => Boolean(deps.opsPetBridge),
      buildDefinition: () =>
        tool({
          description:
            'Record a user daily event in Ops memory (memories/daily/YYYY-MM-DD.md) and pass it through the public-memory.md Sanitization Gate so Pet can use the sanitized version in its next diary (private notes are blocked/abstracted and never copied verbatim).',
          inputSchema: z.object({
            content: z.string().min(1).describe('The daily event or note to record'),
            sensitivity: z.enum(['auto', 'public_ok', 'private']).default('auto'),
            share_to_pet: z.boolean().default(true),
          }),
        }),
      execute: async (input, { task }) =>
        deps.opsPetBridge!.recordOpsDailyNote({
          content: String(input.content),
          sensitivity: (input.sensitivity as 'auto' | 'public_ok' | 'private') ?? 'auto',
          shareToPet: input.share_to_pet !== false,
          sourceTag: `ops_tool:${task.id}`,
        }),
    },
    {
      name: 'list_pet_drafts',
      scope: 'ops',
      isAvailable: () => Boolean(deps.opsPetBridge),
      buildDefinition: () =>
        tool({
          description:
            'List Pet social drafts awaiting Ops calm-persona review (includes objective boundary probe flags).',
          inputSchema: z.object({
            status: z
              .enum(['PENDING_OPS_REVIEW', 'OPS_APPROVED', 'OPS_NEEDS_REVISION', 'OPS_REJECTED'])
              .optional(),
            limit: z.number().int().min(1).max(30).optional(),
          }),
        }),
      execute: async (input) =>
        deps.opsPetBridge!.listPetDraftsForOps(
          input.status as
            | 'PENDING_OPS_REVIEW'
            | 'OPS_APPROVED'
            | 'OPS_NEEDS_REVISION'
            | 'OPS_REJECTED'
            | undefined,
          Number(input.limit ?? 20)
        ),
    },
    {
      name: 'review_pet_draft',
      scope: 'ops',
      isAvailable: () => Boolean(deps.opsPetBridge),
      buildDefinition: () =>
        tool({
          description:
            'Submit an Ops review verdict and critique comment on a Pet draft (governed by public-memory.md; NEVER auto-publishes—owner still gives final publishing approval).',
          inputSchema: z.object({
            post_id: z.string().describe('The social_posts ID of the Pet draft'),
            status: z.enum(['OPS_APPROVED', 'OPS_NEEDS_REVISION', 'OPS_REJECTED']),
            comment: z.string().min(1).describe('Calm-persona review critique and boundary notes'),
          }),
        }),
      execute: async (input) => {
        const updated = deps.opsPetBridge!.reviewPetDraft({
          postId: String(input.post_id),
          status: input.status as 'OPS_APPROVED' | 'OPS_NEEDS_REVISION' | 'OPS_REJECTED',
          comment: String(input.comment),
          reviewer: 'ops_agent',
        });
        if (!updated) throw new Error(`Pet draft "${String(input.post_id)}" not found`);
        return updated;
      },
    },
  ];
}
