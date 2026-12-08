import { isValidElement, type ReactNode, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownBodyProps {
  content: string;
  className?: string;
  onNavigate?: (path: string) => void;
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('');
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

function normalizeLegacyGuidanceLinks(content: string): string {
  return content
    .replace(
      /\*\*Settings（模型与路由）\*\*/g,
      '[去设置 → 模型凭证](/settings?section=providers)'
    )
    .replace(
      /Settings（模型与路由）/g,
      '[去设置 → 模型凭证](/settings?section=providers)'
    )
    .replace(
      /\*\*设置 → 模型凭证\*\*/g,
      '[去设置 → 模型凭证](/settings?section=providers)'
    )
    .replace(
      /\*\*设置 → 角色路由\*\*/g,
      '[去设置 → 角色路由](/settings?section=routes)'
    );
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

  return (
    <div className="my-2.5 rounded-[var(--radius-card)] bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
      <div className="px-3.5 py-1.5 bg-[var(--terminal-header)] border-b border-[var(--terminal-border)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="h-2 w-2 rounded-full bg-[#D4564A]/85 shrink-0" />
          <span className="h-2 w-2 rounded-full bg-[#E5A93B]/85 shrink-0" />
          <span className="h-2 w-2 rounded-full bg-[#2A8556]/85 shrink-0" />
          <span className="ml-1.5 text-[10.5px] font-mono text-[var(--terminal-muted)] truncate">
            {language || 'code'}
          </span>
        </div>

        <button
          type="button"
          onClick={() => void handleCopy()}
          className="h-6 px-2.5 rounded-[var(--radius-pill)] bg-white/10 hover:bg-white/15 text-[11px] font-medium text-[var(--terminal-text)] inline-flex items-center gap-1 transition cursor-pointer shrink-0"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#6EE7B7]" />
              已复制
            </>
          ) : (
            <>
              <Copy className="h-3 w-3 opacity-80" />
              复制
            </>
          )}
        </button>
      </div>

      <pre className="px-4 py-3 text-[12px] font-mono text-[var(--terminal-text)] overflow-x-auto leading-[1.65] whitespace-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownBody({ content, className = '', onNavigate }: MarkdownBodyProps) {
  const renderedContent = onNavigate ? normalizeLegacyGuidanceLinks(content) : content;

  return (
    <div
      className={`text-[14px] leading-[1.7] text-[var(--text-primary)] break-words ${className}`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="text-[18px] font-bold text-[var(--text-primary)] mt-4 mb-2 first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="text-[16px] font-bold text-[var(--text-primary)] mt-3.5 mb-1.5 first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)] mt-3 mb-1 first:mt-0">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="text-[13.5px] font-semibold text-[var(--text-secondary)] mt-2.5 mb-1 first:mt-0">
              {children}
            </h4>
          ),
          p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
          strong: ({ children }) => (
            <strong className="font-semibold text-[var(--text-primary)]">{children}</strong>
          ),
          em: ({ children }) => <em className="italic text-[var(--text-secondary)]">{children}</em>,
          ul: ({ children }) => (
            <ul className="my-2 first:mt-0 last:mb-0 pl-5 list-disc space-y-1 marker:text-[var(--primary)]">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="my-2 first:mt-0 last:mb-0 pl-5 list-decimal space-y-1 marker:text-[var(--primary)] marker:font-mono marker:text-xs">
              {children}
            </ol>
          ),
          li: ({ children }) => <li className="leading-[1.68]">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="my-2.5 rounded-r-xl border-l-[3px] border-[var(--primary)] bg-[var(--bg-soft)] px-3.5 py-2 text-[13.5px] text-[var(--text-secondary)]">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-3 border-[var(--border)]" />,
          a: ({ href, children }) => {
            if (href && href.startsWith('/') && onNavigate) {
              return (
                <button
                  type="button"
                  onClick={() => onNavigate(href)}
                  className="inline-flex items-center gap-0.5 mx-0.5 px-2.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--primary-soft)] hover:bg-[var(--primary)] text-[var(--primary)] hover:text-[var(--primary-fg)] border border-[var(--primary-border)] text-[13px] font-semibold transition cursor-pointer align-baseline"
                >
                  <span>{children}</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              );
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noreferrer noopener"
                className="text-[var(--primary)] underline decoration-[var(--primary-border)] underline-offset-2 hover:text-[var(--primary-hover)]"
              >
                {children}
              </a>
            );
          },
          table: ({ children }) => (
            <div className="my-2.5 overflow-x-auto rounded-xl border border-[var(--border)]">
              <table className="w-full text-left text-xs border-collapse">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 font-semibold border-b border-[var(--border)]">{children}</th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 border-b border-[var(--border)] last:border-b-0">
              {children}
            </td>
          ),
          pre: ({ children }) => {
            let language = '';
            if (isValidElement<{ className?: string }>(children)) {
              const cls = children.props.className ?? '';
              const match = cls.match(/language-([^\s]+)/);
              if (match?.[1]) language = match[1];
            }
            const rawCode = extractText(children).replace(/\n$/, '');
            return <CodeBlock code={rawCode} language={language} />;
          },
          code: ({ children }) => (
            <code className="px-1.5 py-0.5 mx-0.5 rounded-md bg-[var(--neutral-bg)] font-mono text-[12px] text-[var(--text-primary)]">
              {children}
            </code>
          ),
        }}
      >
        {renderedContent}
      </ReactMarkdown>
    </div>
  );
}
