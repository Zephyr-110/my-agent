import type { SessionDto } from '@my-agent/shared';
import type { AppTheme } from './theme';

export type ChatPersonaMode = 'main' | 'pet';

export function sessionKindToChatMode(kind: SessionDto['kind'] | undefined): ChatPersonaMode {
  return kind === 'pet' ? 'pet' : 'main';
}

export function sessionKindToTheme(kind: SessionDto['kind'] | undefined): AppTheme {
  return kind === 'pet' ? 'pet' : 'ops';
}

export function sessionKindToPersona(
  kind: SessionDto['kind'] | undefined,
  fallbackMode: ChatPersonaMode
): AppTheme {
  if (kind !== undefined) {
    return sessionKindToTheme(kind);
  }
  return fallbackMode === 'pet' ? 'pet' : 'ops';
}

export function isSessionInChatMode(
  session: Pick<SessionDto, 'kind'>,
  mode: ChatPersonaMode
): boolean {
  return mode === 'pet' ? session.kind === 'pet' : session.kind !== 'pet';
}

export function filterSessionsForChatMode<T extends Pick<SessionDto, 'kind'>>(
  sessions: readonly T[],
  mode: ChatPersonaMode
): T[] {
  return sessions.filter((s) => isSessionInChatMode(s, mode));
}

export function findPreferredSessionForMode<T extends Pick<SessionDto, 'id' | 'kind'>>(
  sessions: readonly T[],
  mode: ChatPersonaMode
): T | undefined {
  if (mode === 'pet') {
    return sessions.find((s) => s.kind === 'pet');
  }
  return sessions.find((s) => s.kind === 'main') ?? sessions.find((s) => s.kind !== 'pet');
}

export function resolveSessionTarget<T extends Pick<SessionDto, 'id' | 'kind'>>(
  sessions: readonly T[],
  sessionId: string | null | undefined
): { session: T; mode: ChatPersonaMode; theme: AppTheme } | null {
  if (!sessionId) return null;
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) return null;
  const mode = sessionKindToChatMode(session.kind);
  return { session, mode, theme: mode === 'pet' ? 'pet' : 'ops' };
}

export function resolveChatSessionPresentation(input: {
  activeId: string;
  sessions: readonly SessionDto[];
  loadedSession: SessionDto | null;
  failedSessionId: string | null;
  chatMode?: ChatPersonaMode;
}): {
  activeSession: SessionDto | null;
  currentMode: ChatPersonaMode;
  sessionPersona: AppTheme;
  isOpsSession: boolean;
  isSessionPending: boolean;
} {
  const { activeId, sessions, loadedSession, failedSessionId, chatMode } = input;
  const cached = sessions.find((s) => s.id === activeId) ?? null;
  const activeSession = loadedSession && loadedSession.id === activeId ? loadedSession : cached;
  const currentMode: ChatPersonaMode = activeSession
    ? sessionKindToChatMode(activeSession.kind)
    : (chatMode ?? 'pet');
  const sessionPersona = sessionKindToPersona(activeSession?.kind, currentMode);
  const hasUnloaded = Boolean(
    activeId && failedSessionId !== activeId && (!loadedSession || loadedSession.id !== activeId)
  );
  const hasModeMismatch = Boolean(
    activeSession && chatMode && sessionKindToChatMode(activeSession.kind) !== chatMode
  );
  return {
    activeSession,
    currentMode,
    sessionPersona,
    isOpsSession: sessionPersona === 'ops',
    isSessionPending: hasUnloaded || hasModeMismatch,
  };
}
