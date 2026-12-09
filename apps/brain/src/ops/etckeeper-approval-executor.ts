import type { HandClientLike } from '../adapters/hand-client.js';
import type { ApprovalExecutor } from '../approval/executor.js';
import { computeParamsSha256, signApprovalToken } from '../approval/hmac.js';
import { makeId } from '../utils/id.js';
import { extractOpsParams } from './ops-params.js';

/**
 * Ops-owned post-approval executor for L3 `/etc` configuration rollback (`backup.etckeeper`).
 * Signs a one-time HMAC token bound to canonical params and invokes `hand.etckeeper`
 * (or resumes a linked task if present).
 */
export function createEtckeeperApprovalExecutor(
  hand: HandClientLike,
  handHmacSecret: string
): ApprovalExecutor {
  return {
    id: 'ops.etckeeper',
    categories: ['ops_shell', 'other'],
    matches: (approval, finalPayload) =>
      approval.payload.action === 'backup.etckeeper' || finalPayload.action === 'backup.etckeeper',
    computeParamsSha256: (finalPayload) => computeParamsSha256(extractOpsParams(finalPayload)),
    async execute({ approval, finalPayload, resumeTask }) {
      const actionParams = extractOpsParams(finalPayload);
      const { token } = signApprovalToken({
        secret: handHmacSecret,
        reqId: makeId('req'),
        action: 'backup.etckeeper',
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

      const handResp = await hand.etckeeper(
        actionParams as { op: 'commit' | 'rollback'; commit_hash?: string; message?: string },
        { approvalToken: token, approvalId: approval.id }
      );
      return {
        execution: { hand_response: handResp },
        handledTaskResume: true,
      };
    },
  };
}
