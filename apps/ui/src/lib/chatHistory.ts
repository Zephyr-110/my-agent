import type { MessageDto, SessionDto } from '@my-agent/shared';

export const CHAT_HISTORY_PAGE_SIZE = 30;
export const CHAT_HISTORY_CACHE_SIZE = 5;

export interface ChatHistorySnapshot {
  session: SessionDto;
  messages: MessageDto[];
  hasMore: boolean;
}

export function rememberChatHistory(cache: Map<string, ChatHistorySnapshot>, snapshot: ChatHistorySnapshot) {
  cache.delete(snapshot.session.id);
  cache.set(snapshot.session.id, snapshot);
  if (cache.size > CHAT_HISTORY_CACHE_SIZE) cache.delete(cache.keys().next().value!);
}

export function shouldShowChatHistorySkeleton(
  activeId: string,
  loadedSessionId: string | undefined,
  loading: boolean,
): boolean {
  return loading && (!activeId || loadedSessionId !== activeId);
}

export function historyPagesOverlap(existing: MessageDto[], latest: MessageDto[]): boolean {
  const ids = new Set(existing.map((m) => m.id));
  return latest.some((m) => ids.has(m.id));
}

export function mergeSessionMessages(existing: MessageDto[], latest: MessageDto[]): MessageDto[] {
  // A short page is the entire history. A nonoverlapping full page would leave a gap.
  if (latest.length < CHAT_HISTORY_PAGE_SIZE || !historyPagesOverlap(existing, latest)) return latest;
  const latestIds = new Set(latest.map((m) => m.id));
  const oldestLatestTs = latest[0]!.created_at;
  return [...existing.filter((m) => !latestIds.has(m.id) && m.created_at <= oldestLatestTs), ...latest];
}
