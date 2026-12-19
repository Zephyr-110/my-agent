import { Fragment, isValidElement, type ReactNode, useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Copy } from 'lucide-react';
import { COPY_FEEDBACK_MS, copyPlainText } from '../lib/clipboard';
import { describeRawSystemId, splitTextWithRawIds } from '../lib/formatDisplay';

interface CopyIdTagProps {
  id: string;
  className?: string;
  showRaw?: boolean;
}

export function CopyIdTag({ id, className = '', showRaw = false }: CopyIdTagProps) {
  const [expanded, setExpanded] = useState(false);
  if (showRaw) return <RawIdButton id={id} className={className} />;
  return (
    <span className={`inline-flex max-w-full flex-wrap items-center gap-1 align-baseline ${className}`}>
      <button
        type="button"
        className="inline-flex items-center gap-1 cursor-pointer rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] px-2 py-1 text-xs text-[var(--text-secondary)]"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {describeRawSystemId(id)}
        <ChevronRight className={`h-3 w-3 ${expanded ? 'rotate-90' : ''}`} />
      </button>
      {expanded && <RawIdButton id={id} />}
    </span>
  );
}

function RawIdButton({ id, className = '' }: CopyIdTagProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyPlainText(id);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
  };

  return (
    <button
      type="button"
      data-copy-id-tag={id}
      onClick={(e) => {
        e.stopPropagation();
        void handleCopy();
      }}
      title={copied ? '已复制' : `点击复制 ${id}`}
      aria-label={copied ? `已复制 ${id}` : `复制 ${describeRawSystemId(id)} ${id}`}
      className={`inline-flex max-w-full items-center gap-1 px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] hover:bg-[var(--bg-surface-hover)] font-mono text-xs leading-tight text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums align-baseline cursor-pointer transition-colors ${className}`}
    >
      <span className="break-all">{copied ? '已复制' : id}</span>
      {copied ? (
        <Check className="h-3 w-3 text-[var(--text-secondary)] shrink-0" strokeWidth={2.25} />
      ) : (
        <Copy className="h-2.5 w-2.5 text-[var(--text-muted)] shrink-0" />
      )}
    </button>
  );
}

/**
 * Renders plain prose with embedded raw system IDs (`apr_*`, `tsk_*`, `pst_*`)
 * turned into clickable `<CopyIdTag />` chips.
 */
export function CopyIdText({ text }: { text: string }) {
  const segments = splitTextWithRawIds(text);
  if (segments.length <= 1 && segments[0]?.kind === 'text') {
    return <>{text}</>;
  }
  return (
    <>
      {segments.map((seg, idx) =>
        seg.kind === 'id' ? (
          <CopyIdTag key={`id-${idx}-${seg.value}`} id={seg.value} className="mx-0.5" />
        ) : (
          <Fragment key={`txt-${idx}`}>{seg.value}</Fragment>
        )
      )}
    </>
  );
}

/**
 * Renders ReactMarkdown prose children (`p`, `li`, `td`) with raw system IDs
 * replaced inline by clickable `<CopyIdTag />` chips.
 */
export function CopyIdNodes({ children }: { children?: ReactNode }) {
  if (typeof children === 'string') {
    return <CopyIdText text={children} />;
  }
  if (Array.isArray(children)) {
    return (
      <>
        {children.map((child, idx) => (
          <Fragment key={idx}>
            {typeof child === 'string' ? (
              <CopyIdText text={child} />
            ) : isValidElement(child) ? (
              child
            ) : (
              child
            )}
          </Fragment>
        ))}
      </>
    );
  }
  return <>{children}</>;
}
