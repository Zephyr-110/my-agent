import type { Attachment, MessageDto } from '@my-agent/shared';
import { isWakeupMessage } from './wakeupMessages.ts';

export type OptimisticMessageStatus = 'sending' | 'failed';

export interface OptimisticUserMessage {
  localId: string;
  sessionId: string;
  content: string;
  attachments: Attachment[];
  createdAt: number;
  status: OptimisticMessageStatus;
  error?: string;
}

/**
 * Converts a confirmed optimistic user message into a canonical `MessageDto`
 * keyed by the server-assigned `message_id`, preventing duplicate bubbles when
 * subsequent session reloads merge messages by `id`.
 */
export function promoteOptimisticToPersisted(
  opt: OptimisticUserMessage,
  serverMessageId: string
): MessageDto {
  return {
    id: serverMessageId,
    session_id: opt.sessionId,
    role: 'user',
    content: opt.content,
    tool_calls: null,
    attachments: opt.attachments,
    is_compacted: false,
    created_at: opt.createdAt,
  };
}

function attachmentSignature(attachments: Attachment[] | undefined): string {
  if (!attachments || attachments.length === 0) return '';
  return attachments
    .map((a) => a.id)
    .sort()
    .join(',');
}

/**
 * Drops any in-flight `sending` optimistic bubbles that have already appeared
 * in the persisted server message list (e.g. via a concurrent WS-triggered reload),
 * while ALWAYS preserving `failed` bubbles so failures are never silently swallowed.
 */
export function reconcileOptimisticWithPersisted(
  optimistic: OptimisticUserMessage[],
  persisted: MessageDto[],
  sessionId: string
): OptimisticUserMessage[] {
  if (optimistic.length === 0 || persisted.length === 0) return optimistic;
  const recentServerUsers = persisted.filter((m) => m.role === 'user' && !isWakeupMessage(m));
  if (recentServerUsers.length === 0) return optimistic;

  const claimedServerIds = new Set<string>();
  return optimistic.filter((opt) => {
    if (opt.sessionId !== sessionId || opt.status !== 'sending') {
      return true;
    }
    const optAttSig = attachmentSignature(opt.attachments);
    const match = recentServerUsers.find(
      (srv) =>
        !claimedServerIds.has(srv.id) &&
        srv.content === opt.content &&
        attachmentSignature(srv.attachments) === optAttSig &&
        Math.abs(srv.created_at - opt.createdAt) <= 120_000
    );
    if (match) {
      claimedServerIds.add(match.id);
      return false;
    }
    return true;
  });
}
