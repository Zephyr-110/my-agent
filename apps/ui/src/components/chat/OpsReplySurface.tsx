import { CornerDownRight, RotateCcw } from 'lucide-react';
import { CopyButton } from '../CopyButton';
import { SegmentedMarkdown } from '../MarkdownBody';
import { ToolCallCard, type ToolCallRecord } from './ToolCallCard';

interface OpsThinkingPillProps {
  phase: 'awake' | 'thinking';
}

/**
 * Flagship AI waiting/thinking indicator for Ops chat (replaces in-chat floating avatar):
 * calm pulsing cyan orb + subtle shimmer label inside a soft rounded pill.
 */
export function OpsThinkingPill({ phase }: OpsThinkingPillProps) {
  return (
    <div
      data-ops-thinking="true"
      data-live-turn-avatar={phase}
      className="msg-assistant-enter inline-flex items-center gap-2.5 rounded-full border border-[var(--border)] bg-[var(--bg-card)]/85 backdrop-blur-md px-3.5 py-2"
    >
      <span
        aria-hidden="true"
        className="ops-thinking-orb h-2 w-2 rounded-full bg-[var(--primary)] shrink-0"
      />
      <span className="ops-thinking-shimmer text-xs font-medium tracking-wide">
        {phase === 'awake' ? '已收到指令，准备处理…' : '正在思考…'}
      </span>
    </div>
  );
}

interface OpsReplySurfaceProps {
  content: string;
  keyPrefix: string;
  tools?: ToolCallRecord[];
  shellOutput?: { command: string; output: string } | null;
  interimNotes?: string[];
  streaming?: boolean;
  animateEntrance?: boolean;
  timestampLabel?: string;
  subagentHeader?: { status: string; taskId: string } | null;
  systemLabel?: string | null;
  onNavigate: (path: string) => void;
  onRetry?: () => void;
  retryDisabled?: boolean;
  onQuote?: (content: string) => void;
}

/**
 * Flagship AI-style Ops assistant message surface:
 * - Zero in-chat avatar column (full horizontal breathing room, aligned with Claude / ChatGPT / Gemini)
 * - Single cohesive rounded bubble (`var(--radius-bubble)`) with seamless memoized Markdown flow
 * - Compact ToolCallCard tucked cleanly above without heavy divider bars
 * - Quiet action toolbar below (Copy, Quote follow-up, Regenerate latest, muted timestamp)
 */
export function OpsReplySurface({
  content,
  keyPrefix,
  tools = [],
  shellOutput = null,
  interimNotes,
  streaming = false,
  animateEntrance = false,
  timestampLabel,
  subagentHeader = null,
  systemLabel = null,
  onNavigate,
  onRetry,
  retryDisabled = false,
  onQuote,
}: OpsReplySurfaceProps) {
  const hasTools =
    tools.length > 0 || Boolean(shellOutput) || Boolean(interimNotes && interimNotes.length > 0);
  const showBubble = content.length > 0 || (streaming && !hasTools);

  return (
    <div
      data-ops-reply-surface="true"
      className="ops-turn-group w-full min-w-0 flex flex-col items-start gap-2"
    >
      {hasTools && (
        <div className={`w-full ${animateEntrance ? 'msg-assistant-enter' : ''}`}>
          <ToolCallCard
            tools={tools}
            shellOutput={shellOutput}
            interimNotes={interimNotes}
            keyPrefix={keyPrefix}
          />
        </div>
      )}

      {showBubble && (
        <div
          data-assistant-bubble="true"
          className={`ops-ai-bubble min-w-0 w-full max-w-[98%] md:max-w-[95%] px-4 sm:px-5 py-3.5 sm:py-4 ${
            subagentHeader ? 'border-l-2 border-l-[var(--primary)]' : ''
          } ${streaming ? 'ops-ai-bubble-streaming' : ''} ${
            animateEntrance || streaming ? 'msg-assistant-enter' : ''
          } ${animateEntrance && hasTools ? 'msg-stagger-1' : ''}`}
        >
          {(subagentHeader || systemLabel) && (
            <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-[var(--border)]/60 text-[11.5px]">
              <span className="font-semibold text-[var(--text-primary)]">
                {subagentHeader ? '后台分身回报' : systemLabel}
              </span>
              {subagentHeader && (
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  {subagentHeader.status} · {subagentHeader.taskId}
                </span>
              )}
            </div>
          )}

          <SegmentedMarkdown
            content={content}
            onNavigate={onNavigate}
            streaming={streaming}
            seamless
            className="leading-[1.74]"
          />
        </div>
      )}

      {/* Flagship AI Footer Action Bar (quiet icons below the bubble; calm streaming cue while active) */}
      {streaming ? (
        <div
          data-ops-streaming-footer="true"
          className="inline-flex items-center gap-2 px-1.5 text-[11px] text-[var(--text-muted)]"
        >
          <span
            aria-hidden="true"
            className="ops-thinking-orb h-1.5 w-1.5 rounded-full bg-[var(--primary)]"
          />
          <span>正在生成回复…</span>
        </div>
      ) : (
        <div
          data-ops-action-bar="true"
          className="ops-action-bar flex items-center gap-0.5 px-1"
        >
          <CopyButton
            text={content}
            label="复制"
            copiedLabel="已复制"
            ariaLabel="复制回复原文"
            badgeSide="right"
            className="ops-chat-pill"
          />

          {onQuote && content.trim().length > 0 && (
            <button
              type="button"
              onClick={() => onQuote(content)}
              title="引用此回复继续追问"
              aria-label="引用追问"
              className="btn-icon ops-chat-pill h-10 w-10 md:h-8 md:w-8 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <CornerDownRight className="h-3.5 w-3.5" />
            </button>
          )}

          {onRetry && (
            <button
              type="button"
              disabled={retryDisabled}
              onClick={onRetry}
              title="重新生成此回复"
              aria-label="重新生成"
              className="btn-icon ops-chat-pill h-10 w-10 md:h-8 md:w-8 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}

          {timestampLabel && (
            <span className="ml-1.5 text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
              {timestampLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
