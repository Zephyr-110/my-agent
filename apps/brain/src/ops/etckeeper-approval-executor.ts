import type { HandClientLike } from '../adapters/hand-client.js';
import type { ApprovalExecutor } from '../approval/executor.js';
import { computeParamsSha256, signApprovalToken } from '../approval/hmac.js';
import { makeId } from '../utils/id.js';
import { extractRollbackParams, prepareRollbackPayload } from './etckeeper-rollback.js';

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
    matches: (approval) =>
      approval.risk_level === 'L3' && approval.payload.action === 'backup.etckeeper',
    preparePayload: prepareRollbackPayload,
    computeParamsSha256: (finalPayload) => computeParamsSha256(extractRollbackParams(finalPayload)),
    async execute({ approval, finalPayload, resumeTask }) {
      const actionParams = extractRollbackParams(finalPayload);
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
        actionParams,
        { approvalToken: token, approvalId: approval.id }
      );
      return {
        execution: { hand_response: handResp },
        handledTaskResume: true,
      };
    },
  };
}
