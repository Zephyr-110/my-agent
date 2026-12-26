import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { COPY_FEEDBACK_MS, copyPlainText } from '../lib/clipboard';

interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  variant?: 'surface' | 'terminal';
  badgeSide?: 'left' | 'right';
  className?: string;
  ariaLabel?: string;
}

/**
 * Compact icon-only plain-text copy button:
 * - 16px icon centered inside a 40x40px (mobile) / 36x36px (desktop) transparent hit area
 * - On success: icon turns into a green check + inline 1.5s floating micro-badge to the left
 *   (stays within header height so overflow-hidden code/tool containers never clip it)
 * - Uses clipboard primary + textarea/execCommand fallback (global toast only on hard failure)
 */
export function CopyButton({
  text,
  label = '复制',
  copiedLabel = '已复制',
  variant = 'surface',
  badgeSide = 'left',
  className = '',
  ariaLabel,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyPlainText(text);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
  };

  const buttonTone =
    variant === 'terminal'
      ? copied
        ? 'bg-transparent text-[var(--terminal-text)] hover:bg-white/10'
        : 'bg-transparent text-[var(--terminal-muted)] hover:text-[var(--terminal-text)] hover:bg-white/10'
      : copied
        ? 'bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
        : 'bg-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]';

  const badgeTone =
    variant === 'terminal'
      ? 'bg-[var(--terminal-header)] text-[var(--terminal-text)] border border-[var(--terminal-border)]'
      : 'bg-[var(--neutral-bg)] text-[var(--text-secondary)] border border-[var(--border)]';

  const resolvedTitle = copied ? copiedLabel : (ariaLabel ?? label);

  return (
    <span className={`relative inline-flex items-center shrink-0 ${className}`}>
      {copied && (
        <span
          role="status"
          data-copy-feedback="true"
          aria-live="polite"
          className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-20 whitespace-nowrap rounded-[var(--radius-pill)] px-2 py-1 text-xs font-medium leading-tight shadow-xs ${
            badgeSide === 'right' ? 'left-full ml-1' : 'right-full mr-1'
          } ${badgeTone}`}
        >
          {copiedLabel}
        </span>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void handleCopy();
        }}
        title={resolvedTitle}
        aria-label={ariaLabel ?? (copied ? copiedLabel : label)}
        className={`btn-icon h-10 w-10 md:h-9 md:w-9 cursor-pointer shrink-0 ${buttonTone}`}
      >
        {copied ? (
          <Check className="h-4 w-4 shrink-0" strokeWidth={2.25} />
        ) : (
          <Copy className="h-4 w-4 shrink-0" />
        )}
      </button>
    </span>
  );
}
