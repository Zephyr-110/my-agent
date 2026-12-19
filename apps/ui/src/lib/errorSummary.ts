import { sanitizeRawSystemIds } from './formatDisplay.ts';

const ERROR_SUMMARIES: ReadonlyArray<readonly [RegExp, string]> = [
  [/auth_unavailable|no auth available/i, '上游模型服务暂无可用凭证，请稍后重试或检查中转站状态。'],
  [/unauthorized|invalid.?api.?key|invalid.?credential|authentication failed|\b401\b/i, '身份验证失败，请检查凭证是否有效。'],
  [/forbidden|permission denied|access denied|\b403\b/i, '权限不足，请检查当前账号或服务商的授权。'],
  [/rate.?limit|too many requests|\b429\b/i, '请求过于频繁，请稍后重试。'],
  [/timed? ?out|etimedout|deadline exceeded/i, '连接超时，请检查网络和服务地址。'],
  [/could not resolve|getaddrinfo|enotfound|eai_again|dns/i, '无法解析服务地址，请检查域名和网络。'],
  [/econnrefused|connection refused|failed to fetch|network error|networkerror/i, '无法连接服务，请检查网络和服务地址。'],
  [/not found|\b404\b/i, '未找到所请求的资源，请检查地址或配置。'],
  [/\b50[0234]\b|service unavailable|bad gateway/i, '服务暂时不可用，请稍后重试。'],
  [/ops-hand.*(?:hmac|鉴权失败)|invalid_token|hmac signature/i, '运维执行通道鉴权失败，任务已中止，请检查服务密钥配置。'],
  [/ops-hand.*不可达|ops-hand 未启动/i, '运维执行服务暂时不可达，请检查主机服务状态。'],
  [/\bAI_[A-Za-z]+Error\b|\bAPICallError\b/i, '模型接口调用失败，请稍后重试或检查模型服务配置。'],
];

const TECHNICAL_ERROR_TOKEN_RE =
  /\b(?:AI_[A-Za-z]+Error|APICallError|RetryError|FORBIDDEN|UNAUTHORIZED|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|auth_unavailable|get_service_logs|exec_shell|ops-hand)\b/i;

const CHAT_ERROR_PREFIX_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^任务执行出错[:：]\s*([\s\S]+)$/, '任务执行失败，请展开查看原始信息或稍后重试。'],
  [/^执行失败[:：]\s*([\s\S]+)$/, '命令执行失败，请展开查看原始信息。'],
  [/^触发重复报错熔断[（(][\s\S]+$/, '连续出现相同错误，任务已自动中止，请展开查看原始信息。'],
  [/^`?ops-hand`?\s*(?:HMAC\s*鉴权失败|连续不可达)[\s\S]+$/, '运维执行通道异常，任务已中止，请展开查看原始信息。'],
  [/^`?get_service_logs`?[\s:：]+FORBIDDEN\b/i, '查询服务日志失败，请展开查看原始信息。'],
  [/^(?:(?:AI_[A-Za-z]+Error|APICallError|RetryError|TypeError|auth_unavailable|FORBIDDEN|UNAUTHORIZED)(?=[:：\s]|$)|Error:)/, '执行遇到错误，请展开查看原始信息。'],
];

export interface SummarizedError {
  summary: string;
  rawText: string;
  hasDetails: boolean;
}

export function isLocalizedErrorText(text: string): boolean {
  if (!text) return false;
  if (/^(?:任务执行出错|执行失败)[:：]/.test(text)) return false;
  if (/^触发重复报错熔断[（(]/.test(text)) return false;
  if (TECHNICAL_ERROR_TOKEN_RE.test(text)) return false;
  if (!/^[\p{Script=Han}（「【][^\r\n]{0,120}$/u.test(text)) return false;
  if (/[\p{Script=Latin} ]{16,}/u.test(text)) return false;
  if (/[A-Za-z][A-Za-z0-9_.:/-]{13,}/.test(text)) return false;
  return true;
}

export function summarizeError(raw: string, fallback: string): SummarizedError {
  const text = raw.trim();
  const known = ERROR_SUMMARIES.find(([pattern]) => pattern.test(text))?.[1];
  const localized = isLocalizedErrorText(text);
  const summary = known && /^触发重复报错熔断[（(]/.test(text)
    ? `连续出现相同错误，任务已中止。${known}`
    : localized ? sanitizeRawSystemIds(text) : known ?? fallback;
  return {
    summary,
    rawText: text,
    hasDetails: Boolean(text && summary !== text),
  };
}

export interface DetectedChatError {
  raw: string;
  fallback: string;
}

export function detectChatErrorMessage(
  content: string,
  opts?: { subagentStatus?: string | null }
): DetectedChatError | null {
  const trimmed = content.trim();
  if (!trimmed) return null;

  for (const [pattern, fallback] of CHAT_ERROR_PREFIX_PATTERNS) {
    const match = trimmed.match(pattern);
    if (match) {
      const inner = match[1]?.trim();
      if (inner && isLocalizedErrorText(inner)) {
        return { raw: inner, fallback };
      }
      return { raw: trimmed, fallback };
    }
  }

  if (opts?.subagentStatus?.toUpperCase() === 'FAILED' && !isLocalizedErrorText(trimmed)) {
    return {
      raw: trimmed,
      fallback: '后台任务执行失败，请展开查看原始信息。',
    };
  }

  return null;
}
