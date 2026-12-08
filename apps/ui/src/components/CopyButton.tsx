import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { COPY_FEEDBACK_MS, copyPlainText } from '../lib/clipboard';

interface CopyButtonProps {
  text: string;
  label?: string;
  copiedLabel?: string;
  variant?: 'surface' | 'terminal';
  className?: string;
  ariaLabel?: string;
}

/**
 * Always-visible plain-text copy button (mobile-first >= 40px hit target on small screens,
 * navigator.clipboard primary + textarea/execCommand fallback + toast on failure).
 */
export function CopyButton({
  text,
  label = '复制',
  copiedLabel = '已复制',
  variant = 'surface',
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

  const baseTone =
    variant === 'terminal'
      ? copied
        ? 'bg-emerald-500/20 text-[#6EE7B7] border border-emerald-400/35'
        : 'bg-white/10 hover:bg-white/18 text-[var(--terminal-text)] border border-white/10'
      : copied
        ? 'bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)]'
        : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border)]';

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void handleCopy();
      }}
      aria-label={ariaLabel ?? (copied ? copiedLabel : label)}
      className={`btn-tactile btn-touch min-h-[40px] md:min-h-[28px] px-3 md:px-2.5 rounded-[var(--radius-pill)] text-[11.5px] md:text-[11px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 ${baseTone} ${className}`}
    >
      {copied ? (
        <>
          <Check className="h-3.5 w-3.5 md:h-3 md:w-3 shrink-0" />
          <span>{copiedLabel}</span>
        </>
      ) : (
        <>
          <Copy className="h-3.5 w-3.5 md:h-3 md:w-3 opacity-80 shrink-0" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}
