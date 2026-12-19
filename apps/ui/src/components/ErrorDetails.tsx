import { summarizeError } from '../lib/errorSummary';

interface ErrorDetailsProps {
  raw: string;
  details?: string;
  fallback: string;
}

export function ErrorDetails({ raw, details, fallback }: ErrorDetailsProps) {
  const { summary, rawText, hasDetails } = summarizeError(raw, fallback);
  const detailText = details?.trim() || rawText;

  return (
    <div className="min-w-0 space-y-1 break-words">
      <div role="alert">{summary}</div>
      {(hasDetails || detailText !== rawText) && (
        <details>
          <summary className="cursor-pointer text-sm text-[var(--text-secondary)]">查看原始信息</summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-control)] bg-[var(--bg-soft)] p-3 text-sm text-[var(--text-secondary)]">{detailText}</pre>
        </details>
      )}
    </div>
  );
}
