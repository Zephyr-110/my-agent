import type { MessageDto, SessionDto } from '@my-agent/shared';
import { getPersonaIdentity } from '../../lib/persona';
import type { PetAvatarState } from '../../lib/petState';
import type { AppTheme } from '../../lib/theme';
import { MessageAttachmentsList } from '../ChatAttachments';
import { CopyButton } from '../CopyButton';
import { SegmentedBubbles, SegmentedMarkdown } from '../MarkdownBody';
import { PetAvatar } from '../PetAvatar';
import { OpsReplySurface } from './OpsReplySurface';
import { ToolCallCard, type ToolCallRecord } from './ToolCallCard';

interface ChatMessageItemProps {
  petName?: string;
  message: MessageDto;
  persona: AppTheme;
  sessionKind?: SessionDto['kind'];
  isNewlyAnimated: boolean;
  msgAvatarState: PetAvatarState;
  timestampLabel: string;
  retryPrompt?: string | null;
  retryDisabled?: boolean;
  onNavigatePath: (path: string) => void;
  onOpenLightbox: (src: string, name: string) => void;
  onQuoteReply: (content: string) => void;
  onRetryPrompt?: (prompt: string) => void;
}

/**
 * Renders a persisted message row cleanly by persona:
 * - Ops mode: flagship rounded AI bubble (`OpsReplySurface`), ZERO in-chat avatar column, Copy/Quote/Retry toolbar
 * - Pet mode: warm Koukou avatar + playful grouped `SegmentedBubbles`
 */
export function ChatMessageItem({
  petName,
  message: m,
  persona,
  sessionKind,
  isNewlyAnimated,
  msgAvatarState,
  timestampLabel,
  retryPrompt = null,
  retryDisabled = false,
  onNavigatePath,
  onOpenLightbox,
  onQuoteReply,
  onRetryPrompt,
}: ChatMessageItemProps) {
  const isOps = persona === 'ops';
  const identity = getPersonaIdentity(persona);
  const isUser = m.role === 'user';
  const subagentMatch =
    !isUser && m.content.match(/^\[后台任务\s+([^\s]+)\s+\(([^)]+)\)\]\s*([\s\S]*)$/);
  const persistedTools = Array.isArray(m.tool_calls) ? (m.tool_calls as ToolCallRecord[]) : [];

  if (subagentMatch) {
    const [, taskId, status, body] = subagentMatch;
    if (isOps) {
      return (
        <div
          data-msg-id={m.id}
          data-msg-persona={persona}
          data-session-kind={sessionKind ?? ''}
          className="flex items-start gap-2.5"
        >
          <PetAvatar persona="ops" variant="badge" size="xs" state={msgAvatarState} className="mt-0.5" />
          <div className="flex-1 min-w-0">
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
        </div>
      );
    }
    return (
      <div data-msg-id={m.id} data-msg-persona={persona} data-session-kind={sessionKind ?? ''} className="flex items-start gap-2.5">
        <PetAvatar persona="pet" name={petName} variant="badge" size="xs" state={msgAvatarState} className="mt-1" />
        <div className="flex-1 min-w-0 flex flex-col items-start gap-1.5">
          <div
            className={`w-full max-w-[92%] md:max-w-[88%] muse-card-soft border-l-4 border-l-[var(--primary)] px-4 py-3 space-y-2 ${
              isNewlyAnimated ? 'msg-assistant-enter' : ''
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[var(--text-primary)]">后台分身回报</span>
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                {status} · {taskId}
              </span>
            </div>
            <SegmentedMarkdown
              content={body ?? ''}
              onNavigate={onNavigatePath}
              className="text-[13.5px]"
            />
          </div>
          <div className="flex items-center gap-1 px-1">
            <span className="text-[11px] font-mono text-[var(--text-secondary)] tabular-nums">{timestampLabel}</span>
            <CopyButton
              text={m.content}
              label="复制"
              copiedLabel="已复制"
              ariaLabel="复制后台任务回报原文"
            />
          </div>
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
          <div className="max-w-[85%] rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)] bg-[var(--bg-user-bubble)] border border-[var(--border-user-bubble)] px-4 py-2.5 text-[14px] leading-[1.65] text-[var(--text-primary)] whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {m.content}
          </div>
        )}
        <div className="ops-action-bar flex items-center gap-0.5 px-1">
          {isOps && m.content.trim().length > 0 && (
            <CopyButton
              text={m.content}
              label="复制"
              copiedLabel="已复制"
              ariaLabel="复制我的消息"
              className="ops-chat-pill"
            />
          )}
          <span className="text-[11px] font-mono text-[var(--text-muted)] px-1 tabular-nums">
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
        className="flex items-start gap-2.5"
      >
        <PetAvatar persona="ops" variant="badge" size="xs" state={msgAvatarState} className="mt-0.5" />
        <div className="flex-1 min-w-0">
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
      </div>
    );
  }

  // Pet mode: warm Koukou avatar + grouped multi-bubble conversation
  const isGroupedAssistantReply = m.role === 'assistant' && sessionKind !== 'subagent';

  if (!isGroupedAssistantReply) {
    return (
      <div data-msg-id={m.id} data-msg-persona={persona} data-session-kind={sessionKind ?? ''} className="flex items-start gap-2.5">
        <PetAvatar persona="pet" name={petName} variant="badge" size="xs" state={msgAvatarState} className="mt-1" />
        <div className="flex-1 min-w-0 flex flex-col items-start gap-2">
          {persistedTools.length > 0 && (
            <>
              <ToolCallCard tools={persistedTools} keyPrefix={m.id} />
              <div className="w-full max-w-[92%] md:max-w-[88%] flex items-center gap-2 px-1">
                <span className="h-px flex-1 bg-[var(--deco-warm-divider)]" />
                <span className="text-[10.5px] font-medium text-[var(--text-muted)] shrink-0">
                  最终答复
                </span>
                <span className="h-px flex-1 bg-[var(--deco-warm-divider)]" />
              </div>
            </>
          )}

          <div
            className={`max-w-[92%] md:max-w-[88%] muse-card-soft rounded-[var(--radius-bubble)] rounded-tl-[var(--radius-bubble-tail)] px-4 py-3 ${
              isNewlyAnimated ? 'msg-assistant-enter' : ''
            }`}
          >
            <div className="flex items-center gap-2 mb-1.5 text-[11.5px] text-[var(--text-muted)]">
              <span className="font-semibold text-[var(--text-secondary)]">
                {m.role === 'system'
                  ? '系统消息'
                  : sessionKind === 'subagent'
                    ? '后台子代理'
                    : petName ?? identity.name}
              </span>
              <span>·</span>
              <span>营业模式</span>
            </div>
            <SegmentedMarkdown content={m.content} onNavigate={onNavigatePath} />
          </div>

          <div className="flex items-center gap-1 px-1">
            <span className="text-[11px] font-mono text-[var(--text-secondary)] tabular-nums">{timestampLabel}</span>
            <CopyButton text={m.content} label="复制" copiedLabel="已复制" ariaLabel="复制消息原文" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-msg-id={m.id} data-msg-persona={persona} data-session-kind={sessionKind ?? ''} className="flex items-start gap-2.5">
      <PetAvatar persona="pet" name={petName} variant="badge" size="xs" state={msgAvatarState} className="mt-0.5" />
      <div className="flex-1 min-w-0 flex flex-col items-start gap-1.5">
        <div className="flex items-center gap-1.5 px-1 text-[11.5px] leading-tight text-[var(--text-muted)]">
          <span className="font-semibold text-[var(--text-secondary)]">{petName ?? identity.name}</span>
          <span>·</span>
          <span>营业模式</span>
        </div>

        {persistedTools.length > 0 && (
          <>
            <ToolCallCard tools={persistedTools} keyPrefix={m.id} />
            <div className="w-full max-w-[92%] md:max-w-[88%] flex items-center gap-2 px-1 py-0.5">
              <span className="h-px flex-1 bg-[var(--deco-warm-divider)]" />
              <span className="text-[10.5px] font-medium text-[var(--text-muted)] shrink-0">
                最终答复
              </span>
              <span className="h-px flex-1 bg-[var(--deco-warm-divider)]" />
            </div>
          </>
        )}

        <SegmentedBubbles
          content={m.content}
          onNavigate={onNavigatePath}
          animateEntrance={isNewlyAnimated}
        />

        <div className="flex items-center gap-1 px-1">
          <span className="text-[11px] font-mono text-[var(--text-secondary)] tabular-nums">{timestampLabel}</span>
          <CopyButton text={m.content} label="复制" copiedLabel="已复制" ariaLabel="复制助手回复原文" />
        </div>
      </div>
    </div>
  );
}
