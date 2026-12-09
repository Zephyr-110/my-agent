/**
 * Canonical parameter extraction for Ops approval payloads (shell.exec / backup.etckeeper).
 * Kept identical to pre-refactor ApprovalService behavior so HMAC params_sha256 parity holds.
 */
export function extractOpsParams(payload: Record<string, unknown>): Record<string, unknown> {
  if (payload.params && typeof payload.params === 'object' && !Array.isArray(payload.params)) {
    const inner = { ...(payload.params as Record<string, unknown>) };
    if (typeof payload.command === 'string' && !inner.command) {
      inner.command = payload.command;
    }
    if (typeof payload.text === 'string' && typeof inner.command === 'string') {
      inner.command = payload.text;
    }
    return inner;
  }
  if (payload.action === 'backup.etckeeper') {
    return {
      op: payload.op ?? 'rollback',
      ...(payload.commit_hash ? { commit_hash: payload.commit_hash } : {}),
      ...(payload.message ? { message: payload.message } : {}),
    };
  }
  const command = String(payload.text ?? payload.command ?? '');
  return {
    command,
    ...(typeof payload.cwd === 'string' ? { cwd: payload.cwd } : {}),
  };
}
