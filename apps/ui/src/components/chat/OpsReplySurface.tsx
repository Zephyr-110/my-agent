import { CornerDownRight, RotateCcw } from 'lucide-react';
import { detectChatErrorMessage } from '../../lib/errorSummary';
import { CopyButton } from '../CopyButton';
import { CopyIdTag } from '../CopyIdTag';
import { ErrorDetails } from '../ErrorDetails';
import { SegmentedMarkdown } from '../MarkdownBody';
import { ToolCallCard, type ToolCallRecord } from './ToolCallCard';

function formatSubagentStatusLabel(status: string): string {
  switch (status.toUpperCase()) {
    case 'COMPLETED':
      return '已完成';
    case 'FAILED':
      return '执行失败';
    case 'ABORTED':
      return '已中止';
    case 'RUNNING':
      return '运行中';
    default:
      return status;
  }
}

export function SubagentStatus({ status, taskId }: { status: string; taskId: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
      <span>{formatSubagentStatusLabel(status)}</span>
      {taskId && (
        <details>
          <summary className="cursor-pointer select-none hover:text-[var(--text-primary)]">详情</summary>
          <div className="mt-1"><CopyIdTag id={taskId} showRaw /></div>
        </details>
      )}
    </div>
  );
}

interface OpsThinkingPillProps {
  phase: 'awake' | 'thinking';
}

/**
 * Flagship AI waiting/thinking indicator for Ops chat (replaces in-chat floating avatar):
 * calm pulsing activity indicator + subtle shimmer label inside a soft rounded pill.
 */
export function OpsThinkingPill({ phase }: OpsThinkingPillProps) {
  return (
    <div
      data-ops-thinking="true"
      data-live-turn-avatar={phase}
      className="msg-assistant-enter inline-flex items-center gap-3 rounded-full bg-[var(--bg-card)]/85 backdrop-blur-md px-4 py-2"
    >
      <span
        aria-hidden="true"
        className="ops-thinking-orb h-2 w-2 rounded-full bg-[var(--primary)] shrink-0"
      />
      <span className="ops-thinking-shimmer text-sm font-medium tracking-wide">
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
  const chatError = detectChatErrorMessage(content, { subagentStatus: subagentHeader?.status });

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
          className={`ops-ai-bubble min-w-0 w-full max-w-[98%] md:max-w-[95%] px-4 sm:px-6 py-4 ${
            subagentHeader ? 'border-l-2 border-l-[var(--primary)]' : ''
          } ${
            animateEntrance || streaming ? 'msg-assistant-enter' : ''
          } ${animateEntrance && hasTools ? 'msg-stagger-1' : ''}`}
        >
          {(subagentHeader || systemLabel) && (
            <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-[var(--border)]/60 text-sm">
              <span className="font-medium text-[var(--text-primary)]">
                {subagentHeader ? '后台分身回报' : systemLabel}
              </span>
              {subagentHeader && <SubagentStatus {...subagentHeader} />}
            </div>
          )}

          {chatError ? (
            <ErrorDetails key={content} raw={chatError.raw} fallback={chatError.fallback} />
          ) : (
            <SegmentedMarkdown
              content={content}
              onNavigate={onNavigate}
              streaming={streaming}
              seamless
            />
          )}
        </div>
      )}

      {/* Flagship AI Footer Action Bar (quiet icons below the bubble; calm streaming cue while active) */}
      {streaming ? (
        <div
          data-ops-streaming-footer="true"
          className="inline-flex items-center gap-2 px-2 text-sm text-[var(--text-muted)]"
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
          className="ops-action-bar flex items-center gap-1 px-1"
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
            <span className="ml-2 text-xs font-mono text-[var(--text-muted)] tabular-nums">
              {timestampLabel}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
