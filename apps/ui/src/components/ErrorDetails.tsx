interface ErrorDetailsProps {
  raw: string;
  fallback: string;
}

const errorSummaries: ReadonlyArray<readonly [RegExp, string]> = [
  [/unauthorized|invalid.?api.?key|invalid.?credential|authentication failed|\b401\b/i, '身份验证失败，请检查凭证是否有效。'],
  [/forbidden|permission denied|access denied|\b403\b/i, '权限不足，请检查当前账号或服务商的授权。'],
  [/rate.?limit|too many requests|\b429\b/i, '请求过于频繁，请稍后重试。'],
  [/timed? ?out|etimedout|deadline exceeded/i, '连接超时，请检查网络和服务地址。'],
  [/could not resolve|getaddrinfo|enotfound|eai_again|dns/i, '无法解析服务地址，请检查域名和网络。'],
  [/econnrefused|connection refused|failed to fetch|network error|networkerror/i, '无法连接服务，请检查网络和服务地址。'],
  [/not found|\b404\b/i, '未找到所请求的资源，请检查地址或配置。'],
  [/\b50[0234]\b|service unavailable|bad gateway/i, '服务暂时不可用，请稍后重试。'],
];

export function ErrorDetails({ raw, fallback }: ErrorDetailsProps) {
  const text = raw.trim();
  const known = errorSummaries.find(([pattern]) => pattern.test(text))?.[1];
  const localized = /^[\p{Script=Han}（「【][^\r\n]{0,120}$/u.test(text) &&
    !/[\p{Script=Latin} ]{20,}/u.test(text);
  const summary = localized ? text : known ?? fallback;

  return (
    <div className="min-w-0 space-y-1 break-words">
      <div role="alert">{summary}</div>
      {text && summary !== text && (
        <details>
          <summary className="cursor-pointer text-sm text-[var(--text-secondary)]">查看原始信息</summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-control)] bg-[var(--bg-soft)] p-3 text-sm text-[var(--text-secondary)]">{text}</pre>
        </details>
      )}
    </div>
  );
}
