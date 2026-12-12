import { EtckeeperRollbackBodySchema, type PetDraftReviewStatus } from '@my-agent/shared';
import { tool } from 'ai';
import { z } from 'zod';
import type { HandClientLike } from '../adapters/hand-client.js';
import { buildOpsShellApprovalCopy } from '../approval/copy.js';
import { computeParamsSha256 } from '../approval/hmac.js';
import type { ApprovalService } from '../approval/service.js';
import type { OpsPetBridgeService } from '../runtime/ops-pet-bridge.js';
import { ApprovalPauseSignal, type RegisteredTool } from '../runtime/tool-registry.js';
import { createEtckeeperRollbackApproval, rollbackParams } from './etckeeper-rollback.js';

export const DEFAULT_ETCKEEPER_LOG_LIMIT = 15;
export const MAX_ETCKEEPER_LOG_LIMIT = 50;

/**
 * Ops-owned shell, etckeeper, and Ops <-> Pet governance tools.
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
          const copy = buildOpsShellApprovalCopy({
            rule,
            command: String(params.command),
            detail,
          });
          const approval = await deps.approvals.createPending({
            taskId: task.id,
            category: 'ops_shell',
            riskLevel: 'L3',
            title: `L3 高危运维命令 (${rule})`,
            summary: copy.summary,
            suggestion: copy.suggestion,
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
      name: 'get_sys_metrics',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description:
            'Read current host system metrics (CPU usage/load, memory, disk usage, uptime) via ops-hand (read-only, no approval required).',
          inputSchema: z.object({}),
        }),
      execute: async () => deps.hand.sysMetrics(),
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
      name: 'etckeeper_rollback',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description: 'Request owner L3 approval to roll back /etc via etckeeper. The task waits for the owner. Defaults to HEAD~1.',
          inputSchema: EtckeeperRollbackBodySchema,
        }),
      execute: async (input, { task, toolCallId }) => {
        const request = EtckeeperRollbackBodySchema.parse(input);
        const approval = await createEtckeeperRollbackApproval(deps.approvals, request, task.id);
        throw new ApprovalPauseSignal(approval.id, 'etckeeper_rollback', 'Owner L3 approval is required', {
          toolCallId,
          toolName: 'etckeeper_rollback',
          action: 'backup.etckeeper',
          input: rollbackParams(request.commit_hash),
        });
      },
    },
    {
      name: 'etckeeper_log',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description:
            'Inspect recent /etc configuration commit history via etckeeper (read-only, no L3 approval required). Returns a list of commits with hash, date, and message.',
          inputSchema: z.object({
            limit: z
              .number()
              .int()
              .min(1)
              .max(MAX_ETCKEEPER_LOG_LIMIT)
              .optional()
              .describe(
                `Maximum number of commits to return (1-${MAX_ETCKEEPER_LOG_LIMIT}, default ${DEFAULT_ETCKEEPER_LOG_LIMIT})`
              ),
          }),
        }),
      execute: async (input, { task }) => {
        const rawLimit =
          input.limit !== undefined ? Number(input.limit) : DEFAULT_ETCKEEPER_LOG_LIMIT;
        const limit = Number.isFinite(rawLimit)
          ? Math.min(MAX_ETCKEEPER_LOG_LIMIT, Math.max(1, Math.trunc(rawLimit)))
          : DEFAULT_ETCKEEPER_LOG_LIMIT;
        const resp = await deps.hand.etckeeper(
          { op: 'log', limit },
          { taskId: task.id }
        );
        if (!resp.ok) {
          const codePrefix = resp.error?.code ? `${resp.error.code}: ` : '';
          throw new Error(`${codePrefix}${resp.error?.message ?? 'etckeeper log failed'}`);
        }
        const data = (resp.data ?? {}) as {
          commits?: Array<{ hash?: unknown; date?: unknown; message?: unknown }>;
          exit_code?: unknown;
        };
        const commits = Array.isArray(data.commits)
          ? data.commits.map((c) => ({
              hash: String(c.hash ?? ''),
              date: String(c.date ?? ''),
              message: String(c.message ?? ''),
            }))
          : [];
        return {
          op: 'log' as const,
          limit,
          count: commits.length,
          commits,
          ...(typeof data.exit_code === 'number' ? { exit_code: data.exit_code } : {}),
        };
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
            'List Pet social drafts and the total matching count before limiting the list. Defaults to drafts awaiting Ops review and includes boundary probe flags.',
          inputSchema: z.object({
            status: z
              .enum(['PENDING_OPS_REVIEW', 'OPS_APPROVED', 'OPS_NEEDS_REVISION', 'OPS_REJECTED'])
              .optional(),
            limit: z.number().int().min(1).max(30).optional(),
          }),
        }),
      execute: async (input) =>
        deps.opsPetBridge!.listPetDraftsForOps(
          (input.status ?? 'PENDING_OPS_REVIEW') as PetDraftReviewStatus,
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
