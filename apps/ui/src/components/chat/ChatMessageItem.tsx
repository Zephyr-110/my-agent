import type { MessageDto, SessionDto } from '@my-agent/shared';
import { detectChatErrorMessage } from '../../lib/errorSummary';
import { getPersonaIdentity } from '../../lib/persona';
import type { AppTheme } from '../../lib/theme';
import { isWakeupMessage } from '../../lib/wakeupMessages';
import { MessageAttachmentsList } from '../ChatAttachments';
import { CopyButton } from '../CopyButton';
import { ErrorDetails } from '../ErrorDetails';
import { SegmentedBubbles, SegmentedMarkdown } from '../MarkdownBody';
import { OpsReplySurface, SubagentStatus } from './OpsReplySurface';
import { ToolCallCard, type ToolCallRecord } from './ToolCallCard';

interface ChatMessageItemProps {
  petName?: string;
  message: MessageDto;
  persona: AppTheme;
  sessionKind?: SessionDto['kind'];
  isNewlyAnimated: boolean;
  timestampLabel: string;
  retryPrompt?: string | null;
  retryDisabled?: boolean;
  onNavigatePath: (path: string) => void;
  onOpenLightbox: (src: string, name: string) => void;
  onQuoteReply: (content: string) => void;
  onRetryPrompt?: (prompt: string) => void;
}

/**
 * Renders a persisted message row cleanly by persona without in-chat avatar columns:
 * - Ops mode: flagship rounded AI bubble (`OpsReplySurface`), full horizontal breathing room, Copy/Quote/Retry toolbar
 * - Pet mode: existing persona label + playful grouped `SegmentedBubbles`
 */
export function ChatMessageItem({
  petName,
  message: m,
  persona,
  sessionKind,
  isNewlyAnimated,
  timestampLabel,
  retryPrompt = null,
  retryDisabled = false,
  onNavigatePath,
  onOpenLightbox,
  onQuoteReply,
  onRetryPrompt,
}: ChatMessageItemProps) {
  if (isWakeupMessage(m)) {
    return null;
  }

  const isOps = persona === 'ops';
  const identity = getPersonaIdentity(persona);
  const isUser = m.role === 'user';
  const subagentMatch =
    !isUser && m.content.match(/^\[后台任务\s+([^\s]+)\s+\(([^)]+)\)\]\s*([\s\S]*)$/);
  const persistedTools = Array.isArray(m.tool_calls) ? (m.tool_calls as ToolCallRecord[]) : [];

  if (subagentMatch) {
    const [, taskId, status, body] = subagentMatch;
    const subError = detectChatErrorMessage(body ?? '', { subagentStatus: status });
    if (isOps) {
      return (
        <div
          data-msg-id={m.id}
          data-msg-persona={persona}
          data-session-kind={sessionKind ?? ''}
          className="w-full min-w-0"
        >
          <OpsReplySurface
            content={body ?? ''}
            keyPrefix={m.id}
            animateEntrance={isNewlyAnimated}
            timestampLabel={timestampLabel}
            subagentHeader={{ status: status ?? '', taskId: taskId ?? '' }}
            onNavigate={onNavigatePath}
            onQuote={onQuoteReply}
          />
        </div>
      );
    }
    return (
      <div
        data-msg-id={m.id}
        data-msg-persona={persona}
        data-session-kind={sessionKind ?? ''}
        className="w-full min-w-0 flex flex-col items-start gap-2"
      >
        <div
          className={`w-full max-w-[96%] md:max-w-[92%] muse-card-soft border-l-4 border-l-[var(--primary)] px-4 py-3 space-y-2 ${
            isNewlyAnimated ? 'msg-assistant-enter' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="font-medium text-[var(--text-primary)]">后台分身回报</span>
            <SubagentStatus status={status ?? ''} taskId={taskId ?? ''} />
          </div>
          {subError ? (
            <ErrorDetails key={body} {...subError} />
          ) : (
            <SegmentedMarkdown content={body ?? ''} onNavigate={onNavigatePath} className="text-sm" />
          )}
        </div>
        <div className="flex items-center gap-1 px-1">
          <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">{timestampLabel}</span>
          <CopyButton
            text={m.content}
            label="复制"
            copiedLabel="已复制"
            ariaLabel="复制后台任务回报原文"
          />
        </div>
      </div>
    );
  }

  if (isUser) {
    const msgAttachments = Array.isArray(m.attachments) ? m.attachments : [];
    return (
      <div data-msg-id={m.id} className="ops-turn-group flex flex-col items-end gap-1">
        {msgAttachments.length > 0 && (
          <MessageAttachmentsList
            attachments={msgAttachments}
            align="end"
            onOpenLightbox={onOpenLightbox}
          />
        )}
        {m.content.trim().length > 0 && (
          <div className="max-w-[88%] md:max-w-[85%] rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)] bg-[var(--bg-user-bubble)] px-4 py-3 text-sm leading-[var(--leading-copy)] text-[var(--text-primary)] whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {m.content}
          </div>
        )}
        <div className="ops-action-bar flex items-center gap-1 px-1">
          {isOps && m.content.trim().length > 0 && (
            <CopyButton
              text={m.content}
              label="复制"
              copiedLabel="已复制"
              ariaLabel="复制我的消息"
              className="ops-chat-pill"
            />
          )}
          <span className="text-xs font-mono text-[var(--text-muted)] px-1 tabular-nums">
            {timestampLabel}
          </span>
        </div>
      </div>
    );
  }

  if (isOps) {
    return (
      <div
        data-msg-id={m.id}
        data-msg-persona={persona}
        data-session-kind={sessionKind ?? ''}
        className="w-full min-w-0"
      >
        <OpsReplySurface
          content={m.content}
          keyPrefix={m.id}
          tools={persistedTools}
          animateEntrance={isNewlyAnimated}
          timestampLabel={timestampLabel}
          systemLabel={
            m.role === 'system' ? '系统消息' : sessionKind === 'subagent' ? '后台子代理' : null
          }
          onNavigate={onNavigatePath}
          onQuote={onQuoteReply}
          onRetry={
            retryPrompt && onRetryPrompt ? () => onRetryPrompt(retryPrompt) : undefined
          }
          retryDisabled={retryDisabled}
        />
      </div>
    );
  }

  // Pet mode: existing persona label + grouped multi-bubble conversation
  const isGroupedAssistantReply = m.role === 'assistant' && sessionKind !== 'subagent';
  const chatError = detectChatErrorMessage(m.content);

  if (!isGroupedAssistantReply) {
    return (
      <div
        data-msg-id={m.id}
        data-msg-persona={persona}
        data-session-kind={sessionKind ?? ''}
        className="w-full min-w-0 flex flex-col items-start gap-2"
      >
        {persistedTools.length > 0 && (
          <>
            <ToolCallCard tools={persistedTools} keyPrefix={m.id} />
            <div className="w-full max-w-[96%] md:max-w-[92%] flex items-center gap-2 px-1">
              <span className="h-px flex-1 bg-[var(--border)]" />
              <span className="text-xs font-medium text-[var(--text-muted)] shrink-0">
                最终答复
              </span>
              <span className="h-px flex-1 bg-[var(--border)]" />
            </div>
          </>
        )}

        <div
          className={`max-w-[96%] md:max-w-[92%] muse-card-soft rounded-[var(--radius-bubble)] rounded-tl-[var(--radius-bubble-tail)] px-4 py-3 ${
            isNewlyAnimated ? 'msg-assistant-enter' : ''
          }`}
        >
          <div className="flex items-center gap-2 mb-2 text-xs text-[var(--text-muted)]">
            <span className="font-medium text-[var(--text-secondary)]">
              {m.role === 'system'
                ? '系统消息'
                : sessionKind === 'subagent'
                  ? '后台子代理'
                  : petName ?? identity.name}
            </span>
            <span>·</span>
            <span>陪伴聊天</span>
          </div>
          {chatError ? (
            <ErrorDetails key={m.content} {...chatError} />
          ) : (
            <SegmentedMarkdown content={m.content} onNavigate={onNavigatePath} />
          )}
        </div>

        <div className="flex items-center gap-1 px-1">
          <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">{timestampLabel}</span>
          <CopyButton text={m.content} label="复制" copiedLabel="已复制" ariaLabel="复制消息原文" />
        </div>
      </div>
    );
  }

  return (
    <div
      data-msg-id={m.id}
      data-msg-persona={persona}
      data-session-kind={sessionKind ?? ''}
      className="w-full min-w-0 flex flex-col items-start gap-2"
    >
      <div className="flex items-center gap-2 px-1 text-xs leading-tight text-[var(--text-muted)]">
        <span className="font-medium text-[var(--text-secondary)]">{petName ?? identity.name}</span>
        <span>·</span>
        <span>陪伴聊天</span>
      </div>

      {persistedTools.length > 0 && (
        <>
          <ToolCallCard tools={persistedTools} keyPrefix={m.id} />
          <div className="w-full max-w-[96%] md:max-w-[92%] flex items-center gap-2 px-1 py-1">
            <span className="h-px flex-1 bg-[var(--border)]" />
            <span className="text-xs font-medium text-[var(--text-muted)] shrink-0">
              最终答复
            </span>
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>
        </>
      )}

      {chatError ? (
        <div
          data-assistant-bubble="true"
          className={`assistant-bubble assistant-bubble-first min-w-0 max-w-[96%] md:max-w-[92%] px-4 py-3 text-sm ${
            isNewlyAnimated ? 'msg-assistant-enter' : ''
          }`}
        >
          <ErrorDetails key={m.content} {...chatError} />
        </div>
      ) : (
        <SegmentedBubbles
          content={m.content}
          onNavigate={onNavigatePath}
          animateEntrance={isNewlyAnimated}
        />
      )}

      <div className="flex items-center gap-1 px-1">
        <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">{timestampLabel}</span>
        <CopyButton text={m.content} label="复制" copiedLabel="已复制" ariaLabel="复制助手回复原文" />
      </div>
    </div>
  );
}
