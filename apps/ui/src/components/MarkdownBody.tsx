import { isValidElement, memo, type ReactNode, useContext, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { highlightCodeToHtml } from '../lib/codeHighlight';
import { RAW_SYSTEM_ID_EXACT_RE } from '../lib/formatDisplay';
import { splitMarkdownSegments } from '../lib/markdownSegments';
import { MarkdownImage } from './ChatAttachments';
import { ChatImagePreviewContext, MarkdownImageLinkContext } from './chat/imagePreviewContext';
import { CopyButton } from './CopyButton';
import { CopyIdNodes, CopyIdTag } from './CopyIdTag';

interface MarkdownBodyProps {
  content: string;
  className?: string;
  onNavigate?: (path: string) => void;
}

interface SegmentedMarkdownProps {
  content: string;
  className?: string;
  onNavigate?: (path: string) => void;
  streaming?: boolean;
  seamless?: boolean;
  animateEntrance?: boolean;
  staggerMs?: number;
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

const CodeBlock = memo(function CodeBlock({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const highlighted = useMemo(() => highlightCodeToHtml(code, language), [code, language]);

  return (
    <div className="ops-chat-codeblock my-2.5 first:mt-0 last:mb-0 w-full min-w-0 max-w-full rounded-[var(--radius-card)] bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-clip">
      <div className="pl-3.5 pr-1.5 py-1 bg-[var(--terminal-header)] border-b border-[var(--terminal-border)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span data-code-dots="true" className="inline-flex items-center gap-1.5 mr-1 shrink-0">
            <span className="h-2 w-2 rounded-full bg-[#D4564A]/85 shrink-0" />
            <span className="h-2 w-2 rounded-full bg-[#E5A93B]/85 shrink-0" />
            <span className="h-2 w-2 rounded-full bg-[#2A8556]/85 shrink-0" />
          </span>
          <span className="text-[11px] font-mono text-[var(--terminal-muted)] truncate">
            {language || 'code'}
          </span>
        </div>

        <CopyButton
          text={code}
          label="复制代码"
          copiedLabel="已复制"
          variant="terminal"
          ariaLabel={`复制 ${language || '代码'} 代码块`}
        />
      </div>

      <pre className="px-4 py-3 text-[12px] font-mono text-[var(--terminal-text)] overflow-auto max-w-full leading-5 whitespace-pre [[data-session-persona]_&]:max-h-80 [[data-session-persona]_&]:overscroll-y-auto!">
        <code
          data-hl-lang={highlighted.resolvedLanguage ?? 'plain'}
          className="code-hl block w-max min-w-full"
          dangerouslySetInnerHTML={{ __html: highlighted.html }}
        />
      </pre>
    </div>
  );
});

export function MarkdownBody({ content, className = '', onNavigate }: MarkdownBodyProps) {
  const openPreview = useContext(ChatImagePreviewContext);
  const renderedContent = onNavigate ? normalizeLegacyGuidanceLinks(content) : content;

  return (
    <div
      className={`min-w-0 max-w-full text-[14px] leading-[1.7] text-[var(--text-primary)] break-words [overflow-wrap:anywhere] ${className}`}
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
          p: ({ children }) => (
            <p className="my-2 first:mt-0 last:mb-0">
              <CopyIdNodes>{children}</CopyIdNodes>
            </p>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-[var(--text-primary)]">{children}</strong>
          ),
          em: ({ children }) => <em className="italic text-[var(--text-secondary)]">{children}</em>,
          ul: ({ children }) => (
            <ul className="my-2 first:mt-0 last:mb-0 pl-5 list-disc space-y-1 marker:text-[var(--primary)]">
              {children}
            </ul>
          ),
          ol: ({ children, start }) => (
            <ol start={start} className="my-2 first:mt-0 last:mb-0 pl-[3ch] list-decimal space-y-1 marker:text-[var(--primary)] marker:font-mono marker:text-xs">
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li className="leading-[1.68]">
              <CopyIdNodes>{children}</CopyIdNodes>
            </li>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-2.5 rounded-r-[var(--radius-control)] border-l-[3px] border-[var(--primary)] bg-[var(--bg-soft)] px-3.5 py-2 text-[13.5px] text-[var(--text-secondary)]">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-3 border-[var(--border)]" />,
          img: ({ src, alt, title }) => <MarkdownImage src={src} alt={alt} title={title} />,
          a: ({ href, children, node }) => {
            const internal = href?.startsWith('/') && !href.startsWith('//') && onNavigate;
            const linkedImage = node?.children.length === 1 && node.children[0]?.type === 'element' && node.children[0].tagName === 'img';
            return (
              <a
                href={href}
                target={internal ? undefined : '_blank'}
                rel="noreferrer noopener"
                className={`text-[var(--primary)] underline decoration-[var(--primary-border)] underline-offset-2 hover:text-[var(--primary-hover)] ${linkedImage && openPreview ? 'cursor-zoom-in' : ''}`}
                onClick={(event) => {
                  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  if (linkedImage && openPreview) {
                    const image = event.currentTarget.querySelector('img');
                    if (image?.currentSrc) {
                      event.preventDefault();
                      openPreview(image.currentSrc, image.alt || image.title || '图片');
                      return;
                    }
                  }
                  if (internal && href) {
                    event.preventDefault();
                    internal(href);
                  }
                }}
              >
                <MarkdownImageLinkContext.Provider value>{children}</MarkdownImageLinkContext.Provider>
              </a>
            );
          },
          table: ({ children }) => (
            <div className="my-2.5 max-w-full overflow-auto rounded-[var(--radius-control)] border border-[var(--border)] [[data-session-persona]_&]:max-h-80 [[data-session-persona]_&]:overscroll-y-auto!">
              <table className="w-full text-left text-xs border-collapse">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-[var(--bg-sidebar)] text-[var(--text-secondary)]">
              {children}
            </thead>
          ),
          th: ({ children }) => (
            <th className="min-w-24 px-3 py-2 font-semibold border-b border-[var(--border)]">{children}</th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 border-b border-[var(--border)] last:border-b-0">
              <CopyIdNodes>{children}</CopyIdNodes>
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
          code: ({ children }) => {
            const raw = extractText(children).trim();
            if (RAW_SYSTEM_ID_EXACT_RE.test(raw)) {
              return <CopyIdTag id={raw} className="mx-0.5" />;
            }
            return (
              <code className="px-1.5 py-0.5 mx-0.5 rounded-md bg-[var(--neutral-bg)] font-mono text-[12px] text-[var(--text-primary)]">
                {children}
              </code>
            );
          },
        }}
      >
        {renderedContent}
      </ReactMarkdown>
    </div>
  );
}

const MemoMarkdownSegment = memo(function MarkdownSegment({
  segment,
  className,
  onNavigate,
  reveal = false,
}: {
  segment: string;
  className?: string;
  onNavigate?: (path: string) => void;
  reveal?: boolean;
}) {
  return (
    <div className={`md-segment ${reveal ? 'ops-seg-reveal' : ''}`}>
      <MarkdownBody content={segment} className={className} onNavigate={onNavigate} />
    </div>
  );
});

/**
 * Renders Markdown as independent memoized logical blocks for both persisted history
 * and live streaming. Completed blocks (0 .. N-2) never re-render when new tokens
 * arrive in the trailing active block, preventing full-bubble re-layout flicker.
 */
function StreamingCursor({ className = '' }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-streaming-cursor="true"
      className={`inline-flex items-center align-middle select-none ${className}`}
    >
      {/* Ops crisp pixel block */}
      <span className="streaming-cursor-ops h-3.5 w-2 bg-[var(--primary)]" />
      {/* Pet pixel paw print */}
      <svg
        width="12"
        height="12"
        viewBox="0 0 8 8"
        shapeRendering="crispEdges"
        className="streaming-cursor-pet text-[var(--primary)]"
      >
        <rect x="1" y="1" width="1" height="2" fill="currentColor" />
        <rect x="3" y="0" width="2" height="2" fill="currentColor" />
        <rect x="6" y="1" width="1" height="2" fill="currentColor" />
        <rect x="2" y="3" width="4" height="3" fill="currentColor" />
        <rect x="1" y="4" width="1" height="2" fill="currentColor" />
        <rect x="6" y="4" width="1" height="2" fill="currentColor" />
        <rect x="3" y="6" width="2" height="1" fill="currentColor" />
      </svg>
    </span>
  );
}

export function SegmentedMarkdown({
  content,
  className = '',
  onNavigate,
  streaming = false,
  seamless = false,
}: SegmentedMarkdownProps) {
  const segments = useMemo(() => splitMarkdownSegments(content), [content]);

  if (segments.length === 0) {
    if (!streaming) return null;
    return <StreamingCursor />;
  }

  return (
    <div className={`min-w-0 ${seamless ? 'ops-md-flow' : ''}`}>
      {segments.map((seg, idx) => (
        <MemoMarkdownSegment
          key={idx}
          segment={seg}
          className={className}
          onNavigate={onNavigate}
          reveal={seamless && streaming && idx === segments.length - 1}
        />
      ))}
      {streaming && <StreamingCursor className="mt-1.5" />}
    </div>
  );
}

const MemoMarkdownBubble = memo(function MarkdownBubble({
  segment,
  className,
  onNavigate,
  isFirst,
  isStreamingTail,
  animateEntrance = false,
  enterDelayMs = 0,
}: {
  segment: string;
  className?: string;
  onNavigate?: (path: string) => void;
  isFirst: boolean;
  isStreamingTail: boolean;
  animateEntrance?: boolean;
  enterDelayMs?: number;
}) {
  return (
    <div
      data-assistant-bubble="true"
      className={`assistant-bubble min-w-0 max-w-[96%] md:max-w-[92%] has-[table]:w-full has-[pre]:w-full px-4 py-3 ${
        isFirst ? 'assistant-bubble-first' : ''
      } ${
        isStreamingTail ? 'assistant-bubble-streaming' : ''
      } ${animateEntrance ? 'msg-assistant-enter' : ''}`}
      style={
        animateEntrance && enterDelayMs > 0 ? { animationDelay: `${enterDelayMs}ms` } : undefined
      }
    >
      <MarkdownBody content={segment} className={className} onNavigate={onNavigate} />
      {isStreamingTail && <StreamingCursor className="mt-1.5" />}
    </div>
  );
});

/**
 * Renders an assistant reply as a left-aligned group of independent bubbles (one per
 * `splitMarkdownSegments` segment, 8px vertical gap). Completed segments (0 .. N-2) stay
 * memoized and never re-render or reflow while segment N-1 streams tokens.
 */
export function SegmentedBubbles({
  content,
  className = '',
  onNavigate,
  streaming = false,
  animateEntrance = false,
  staggerMs = 40,
}: SegmentedMarkdownProps) {
  const segments = useMemo(() => splitMarkdownSegments(content), [content]);
  const shouldAnimate = animateEntrance || streaming;

  if (segments.length === 0) {
    if (!streaming) return null;
    return (
      <div className="w-full min-w-0 flex flex-col items-start gap-2">
        <div
          data-assistant-bubble="true"
          className="assistant-bubble assistant-bubble-first assistant-bubble-streaming msg-assistant-enter px-4 py-3"
        >
          <StreamingCursor />
        </div>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 flex flex-col items-start gap-2">
      {segments.map((seg, idx) => (
        <MemoMarkdownBubble
          key={idx}
          segment={seg}
          className={className}
          onNavigate={onNavigate}
          isFirst={idx === 0}
          isStreamingTail={streaming && idx === segments.length - 1}
          animateEntrance={shouldAnimate}
          enterDelayMs={!streaming && shouldAnimate ? Math.min(idx * staggerMs, 220) : 0}
        />
      ))}
    </div>
  );
}
