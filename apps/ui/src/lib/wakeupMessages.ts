import type { MessageDto } from '@my-agent/shared';

const WAKEUP_TAG_PREFIX_RE =
  /^\[(?:定时任务|定时提醒|系统唤醒|唤醒|heartbeat|scheduled[_\s-]?task)(?:[\s:：][^\]\r\n]*)?\]/i;

const LEGACY_HEARTBEAT_CHECKLIST_PREFIX =
  '请按 HEARTBEAT.md 推进以下未完成的跨天事项并汇报进展：';

const LEGACY_HEALTH_CHECK_RE =
  /^2C4G 宿主机指标越界：[\s\S]*请只读排查当前高占用进程并给出处置建议/;

export type WakeupCheckMessage = Pick<MessageDto, 'role' | 'content' | 'source'>;

/**
 * Identifies system-injected wake-up prompts (scheduled tasks / heartbeat ticks)
 * that remain stored in SQLite and LLM context, but must NOT render as ordinary
 * chat bubbles in the conversation UI.
 *
 * Matches both:
 * 1. Structured `source` markers (`'scheduled_task' | 'heartbeat'`) — new & DB-backfilled rows
 * 2. Legacy wake-up content markers on `user` / `system` rows without explicit `'user'` source
 */
export function isWakeupMessage(message: WakeupCheckMessage): boolean {
  if (message.source === 'scheduled_task' || message.source === 'heartbeat') {
    return true;
  }
  if (message.source === 'user') {
    return false;
  }
  if (message.role !== 'user' && message.role !== 'system') {
    return false;
  }
  const trimmed = message.content.trim();
  if (!trimmed) return false;
  if (WAKEUP_TAG_PREFIX_RE.test(trimmed)) return true;
  if (trimmed.startsWith(LEGACY_HEARTBEAT_CHECKLIST_PREFIX)) return true;
  if (LEGACY_HEALTH_CHECK_RE.test(trimmed)) return true;
  return false;
}

/**
 * Filters persisted session messages for UI display, hiding wake-up prompts
 * while keeping underlying history untouched.
 */
export function filterVisibleChatMessages<T extends WakeupCheckMessage>(messages: readonly T[]): T[] {
  return messages.filter((m) => !isWakeupMessage(m));
}

/**
 * Resolves the retryable human prompt immediately preceding an assistant message in raw
 * session history. Returns `null` when that assistant reply was triggered by a wake-up
 * prompt so retrying never re-sends an earlier unrelated human message.
 */
export function findRetryPromptForMessage(
  rawMessages: readonly Pick<MessageDto, 'id' | 'role' | 'content' | 'source'>[],
  messageId: string
): string | null {
  const idx = rawMessages.findIndex((m) => m.id === messageId);
  if (idx <= 0) return null;
  for (let i = idx - 1; i >= 0; i -= 1) {
    const candidate = rawMessages[i]!;
    if (candidate.role === 'user') {
      if (isWakeupMessage(candidate)) return null;
      return candidate.content.trim() ? candidate.content : null;
    }
  }
  return null;
}
