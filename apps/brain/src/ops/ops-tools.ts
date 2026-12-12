import { EtckeeperRollbackBodySchema } from '@my-agent/shared';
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
      name: 'get_service_status',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description:
            'Read-only structured status check for allowlisted systemd services via ops-hand (no L3 approval required). Omit units to query all allowlisted services (max 10 units).',
          inputSchema: z.object({
            units: z
              .array(z.string().min(1))
              .max(10)
              .optional()
              .describe(
                'Optional allowlisted systemd unit names (max 10); omit to query all allowlisted services'
              ),
          }),
        }),
      execute: async (input, { task }) => {
        const units = Array.isArray(input.units)
          ? input.units.map((u) => String(u).trim()).filter(Boolean)
          : undefined;
        return deps.hand.serviceStatus(units && units.length > 0 ? units : undefined, {
          taskId: task.id,
        });
      },
    },
    {
      name: 'get_service_logs',
      scope: 'ops',
      buildDefinition: () =>
        tool({
          description:
            'Read-only structured journalctl logs for an allowlisted systemd service via ops-hand (no L3 approval required). Prefer this over exec_shell for checking service logs; returns ISO-timestamped logs capped at 32 KiB with credential redaction.',
          inputSchema: z.object({
            unit: z
              .string()
              .min(1)
              .describe('Allowlisted systemd unit name, e.g. "agent-brain.service"'),
            lines: z
              .number()
              .int()
              .min(1)
              .max(100)
              .optional()
              .describe('Number of recent log lines to fetch (1-100, default 50)'),
            since: z
              .string()
              .min(1)
              .max(32)
              .optional()
              .describe('Optional journalctl --since window, e.g. "15 minutes ago" or "2026-12-12 10:00:00"'),
          }),
        }),
      execute: async (input, { task }) => {
        const unit = String(input.unit ?? '').trim();
        const lines = input.lines !== undefined ? Number(input.lines) : undefined;
        const since =
          typeof input.since === 'string' && input.since.trim().length > 0
            ? input.since.trim()
            : undefined;
        return deps.hand.serviceLogs(
          {
            unit,
            ...(lines !== undefined ? { lines } : {}),
            ...(since !== undefined ? { since } : {}),
          },
          { taskId: task.id }
        );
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
  ];
}
