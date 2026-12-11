/**
 * Canonical parameter extraction for shell approvals.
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
  const command = String(payload.text ?? payload.command ?? '');
  return {
    command,
    ...(typeof payload.cwd === 'string' ? { cwd: payload.cwd } : {}),
  };
}
