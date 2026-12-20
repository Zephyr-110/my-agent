import type { SessionDto, TaskDto, WsServerEvent } from '@my-agent/shared';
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

export function isDefaultSession(session: Pick<SessionDto, 'id' | 'is_default'>): boolean {
  return session.is_default ?? (session.id === 'sess_main' || session.id === 'sess_pet');
}

export function findSessionAfterDeletion<T extends Pick<SessionDto, 'id' | 'kind' | 'is_default'>>(
  sessions: readonly T[],
  deleted: Pick<SessionDto, 'id' | 'kind'>,
): T | undefined {
  const mode = sessionKindToChatMode(deleted.kind);
  const remaining = sessions.filter((s) => s.id !== deleted.id);
  return remaining.find((s) => s.kind === mode && isDefaultSession(s))
    ?? findPreferredSessionForMode(remaining, mode);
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

export function updateSessionDraft(
  drafts: ReadonlyMap<string, string>,
  sessionId: string,
  update: string | ((previous: string) => string)
): Map<string, string> {
  const next = new Map(drafts);
  const value = typeof update === 'function' ? update(drafts.get(sessionId) ?? '') : update;
  if (value) next.set(sessionId, value);
  else next.delete(sessionId);
  return next;
}

// A fresh scope per visit also invalidates requests from an earlier A → B → A visit.
// Shell chunks have no session_id; never infer ownership from the visible persona alone.
export function createSessionScope(sessionId: string) {
  const activeTasks = new Set<string>();
  return {
    sessionId,
    streamText: '',
    hadLiveStream: false,
    taskRevision: 0,
    historyRequest: 0,
    appliedHistoryRequest: 0,
    syncTasks(tasks: readonly TaskDto[]) {
      activeTasks.clear();
      for (const task of tasks) {
        if (task.session_id === sessionId && (task.status === 'PENDING' || task.status === 'RUNNING')) {
          activeTasks.add(task.id);
        }
      }
    },
    acceptEvent(event: WsServerEvent, isOps: boolean) {
      if (event.type === 'ops.shell_output') return isOps && activeTasks.has(event.payload.task_id);
      if (event.type === 'task.status' || event.type === 'chat.tool_call' || event.type === 'chat.delta') {
        if (!sessionId || event.payload.session_id !== sessionId) return false;
        if (event.type === 'chat.delta') {
          this.streamText += event.payload.delta_text;
          this.hadLiveStream = true;
        }
        if (event.type === 'task.status') this.taskRevision += 1;
        const { task_id } = event.payload;
        if (event.type === 'task.status' && !['PENDING', 'RUNNING'].includes(event.payload.status)) {
          activeTasks.delete(task_id);
        } else {
          activeTasks.add(task_id);
        }
      }
      return true;
    },
  };
}
