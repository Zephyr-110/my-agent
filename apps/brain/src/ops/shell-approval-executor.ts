import type { UdsAction } from '@my-agent/shared';
import type { HandClientLike } from '../adapters/hand-client.js';
import type { ApprovalExecutor } from '../approval/executor.js';
import { computeParamsSha256, signApprovalToken } from '../approval/hmac.js';
import { makeId } from '../utils/id.js';
import { extractOpsParams } from './ops-params.js';

/**
 * Ops-owned post-approval executor for L3 shell commands (`ops_shell` / `shell.exec`).
 * Signs a one-time HMAC token bound to canonical params and either resumes the suspended
 * task or directly invokes `hand.execShell` for standalone approvals.
 */
export function createShellApprovalExecutor(
  hand: HandClientLike,
  handHmacSecret: string
): ApprovalExecutor {
  return {
    id: 'ops.shell',
    categories: ['ops_shell'],
    matches: (approval, finalPayload) =>
      approval.category === 'ops_shell' &&
      approval.payload.action !== 'backup.etckeeper' &&
      finalPayload.action !== 'backup.etckeeper',
    computeParamsSha256: (finalPayload) => computeParamsSha256(extractOpsParams(finalPayload)),
    async execute({ approval, finalPayload, resumeTask }) {
      const action = (finalPayload.action as UdsAction | undefined) ?? 'shell.exec';
      const actionParams = extractOpsParams(finalPayload);
      const { token } = signApprovalToken({
        secret: handHmacSecret,
        reqId: makeId('req'),
        action,
        params: actionParams,
        ttlSec: 60,
      });

      if (approval.task_id && resumeTask) {
        resumeTask({
          approvalToken: token,
          finalPayload: { ...finalPayload, params: actionParams },
        });
        return {
          execution: { resumed_task_id: approval.task_id },
          handledTaskResume: true,
        };
      }

      const handResp = await hand.execShell(
        actionParams as { command: string; cwd?: string },
        { approvalToken: token, approvalId: approval.id }
      );
      return {
        execution: { hand_response: handResp },
        handledTaskResume: true,
      };
    },
  };
}
