import {
  EtckeeperRollbackBodySchema,
  EtckeeperRollbackTargetSchema,
  type EtckeeperRollbackBody,
} from '@my-agent/shared';
import { buildOpsRollbackApprovalCopy } from '../approval/copy.js';
import { computeParamsSha256 } from '../approval/hmac.js';
import type { ApprovalService } from '../approval/service.js';

const rollbackTargetBody = EtckeeperRollbackBodySchema.pick({ commit_hash: true });
const displayCommand = (commitHash?: string) => `etckeeper rollback ${commitHash ?? 'HEAD~1'}`;

export function rollbackParams(commitHash?: string) {
  return {
    op: 'rollback' as const,
    ...(commitHash === undefined ? {} : { commit_hash: commitHash }),
  };
}

export function extractRollbackParams(payload: Record<string, unknown>) {
  // The approval UI sends an edited command as text. It can only change the rollback target.
  if (typeof payload.text === 'string') {
    return rollbackParams(EtckeeperRollbackTargetSchema.parse(
      /^etckeeper rollback (\S+)$/.exec(payload.text.trim())?.[1]
    ));
  }
  // Existing approvals can have either nested UDS params or top-level fields.
  const source = payload.params && typeof payload.params === 'object' ? payload.params : payload;
  return rollbackParams(rollbackTargetBody.parse(source).commit_hash);
}

export function prepareRollbackPayload({ text, ...payload }: Record<string, unknown>) {
  const params = extractRollbackParams({ ...payload, text });
  return { ...payload, action: 'backup.etckeeper', command: displayCommand(params.commit_hash), params };
}

export function createEtckeeperRollbackApproval(
  approvals: ApprovalService,
  input: EtckeeperRollbackBody,
  taskId?: string
) {
  const params = rollbackParams(input.commit_hash);
  const target = params.commit_hash ?? 'HEAD~1';
  const copy = buildOpsRollbackApprovalCopy({ commitHash: input.commit_hash, reason: input.reason });
  return approvals.createPending({
    taskId,
    category: 'ops_shell',
    riskLevel: 'L3',
    title: `/etc 配置回滚 (${target})`,
    summary: copy.summary,
    suggestion: copy.suggestion,
    payload: {
      action: 'backup.etckeeper',
      params,
      command: displayCommand(params.commit_hash),
      reason: input.reason ?? 'Requested /etc rollback',
    },
    paramsSha256: computeParamsSha256(params),
  });
}
