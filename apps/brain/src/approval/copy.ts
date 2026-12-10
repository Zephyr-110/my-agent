function compactOneLine(raw: string, maxLen = 96): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

/**
 * Kuku (Ops) human-readable summary & suggestion builder for L3 shell approvals.
 * Deterministic and instant (never blocks L3 suspension on an extra LLM roundtrip).
 */
export function buildOpsShellApprovalCopy(input: {
  rule: string;
  command: string;
  detail: string;
}): { summary: string; suggestion: string } {
  const shortCmd = compactOneLine(input.command, 88);
  const shortDetail = compactOneLine(input.detail, 120);
  return {
    summary: `要在主机执行命中高危规则「${input.rule}」的命令：${shortCmd}`,
    suggestion: `建议先展开核对命令路径与影响范围（触发原因：${shortDetail}）。确认符合预期再点批准，放行后会签发 60 秒一次性令牌执行。`,
  };
}

/**
 * Kuku (Ops) human-readable summary & suggestion builder for /etc etckeeper rollback approvals.
 */
export function buildOpsRollbackApprovalCopy(input: {
  commitHash?: string;
  reason?: string;
}): { summary: string; suggestion: string } {
  const target = input.commitHash?.trim() || 'HEAD~1';
  const reasonText = input.reason?.trim()
    ? `理由：${compactOneLine(input.reason, 90)}。`
    : '';
  return {
    summary: `准备将主机 /etc 系统配置回滚至快照 ${target}`,
    suggestion: `${reasonText}回滚会覆盖当前 /etc 配置文件，建议确认目标快照时间点与正在运行的服务依赖无冲突后再批准。`,
  };
}
