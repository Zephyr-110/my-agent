import { ErrorDetails } from './ErrorDetails';
import { platform } from '../platform/index.ts';
import { detectChatErrorMessage } from '../lib/errorSummary';
import { useBackOverlay } from '../lib/appBack';
import {
  CHAT_HISTORY_PAGE_SIZE,
  type ChatHistorySnapshot,
  historyPagesOverlap,
  mergeSessionMessages,
  rememberChatHistory,
  shouldShowChatHistorySkeleton,
} from '../lib/chatHistory';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronUp,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  Play,
  RotateCcw,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import type { ApprovalDto, MessageDto, SessionDto, TaskDto } from '@my-agent/shared';
import { api } from '../lib/api';
import {
  EMPTY_APPROVAL_SUMMARY,
  type PendingApprovalSummary,
} from '../lib/approvalSummary';
import { usePrefersReducedMotion } from '../lib/mediaHooks';
import {
  getStoredLivingPanelCollapsed,
  setStoredLivingPanelCollapsed,
} from '../lib/opsLivingPanel';
import type { AppTheme } from '../lib/theme';
import {
  type OptimisticUserMessage,
  promoteOptimisticToPersisted,
  reconcileOptimisticWithPersisted,
} from '../lib/optimisticMessages';
import { getPersonaIdentity } from '../lib/persona';
import type { PetAvatarState } from '../lib/petState';
import { createSmoothBottomFollower } from '../lib/scrollMotion';
import {
  createSessionScope,
  filterSessionsForChatMode,
  findPreferredSessionForMode,
  findSessionAfterDeletion,
  resolveChatSessionPresentation,
  sessionKindToChatMode,
  updateSessionDraft,
} from '../lib/sessionIsolation';
import { setStoredChatPersonaMode } from '../lib/submissionQueue';
import { ApiError, MONTHLY_QUOTA_MESSAGE } from '../lib/tenant';
import {
  CHAT_UPLOAD_ACCEPT,
  formatFileSize,
  UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE,
} from '../lib/uploadValidation';
import {
  filterVisibleChatMessages,
  findRetryPromptForMessage,
  isWakeupMessage,
} from '../lib/wakeupMessages';
import type { WsSubscribeFn } from '../lib/ws';
import { ImageLightbox, MessageAttachmentsList } from './ChatAttachments';
import { LoadError } from './LoadError';
import { ChatImagePreviewContext } from './chat/imagePreviewContext';
import { useComposerAttachments } from './chat/useComposerAttachments';
import { ChatEmptyState } from './chat/ChatEmptyState';
import { ChatHistorySkeleton } from './chat/ChatHistorySkeleton';
import { ChatMessageItem } from './chat/ChatMessageItem';
import { ChatSessionDrawer } from './chat/ChatSessionDrawer';
import { OpsReplySurface, OpsThinkingPill } from './chat/OpsReplySurface';
import { SendSparkles } from './chat/SendSparkles';
import { PersonaComposerSwitch } from './chat/PersonaComposerSwitch';
import { ToolCallCard, type ToolCallRecord } from './chat/ToolCallCard';
import { SubmissionCard, type SubmissionDecisionInfo } from './home/SubmissionCard';
import { SegmentedBubbles, SegmentedMarkdown } from './MarkdownBody';
import { OpsLivingExpandButton, OpsLivingPanel } from './OpsLivingPanel';
import type { StateBackgroundStageBounds } from './StateBackgroundPlayer';

interface ScrollAnchorSnapshot {
  msgId: string;
  offsetTopFromViewport: number;
  prevScrollHeight: number;
  prevScrollTop: number;
}

const LOAD_OLDER_THRESHOLD_PX = 96;
const BOTTOM_STICKY_THRESHOLD_PX = 80;
const INITIAL_SETTLE_WINDOW_MS = 800;

interface ChatViewProps {
  isActive?: boolean;
  connected: boolean;
  subscribeWs: WsSubscribeFn;
  onJumpApprovals?: (approvalId?: string) => void;
  onNavigatePath: (path: string) => void;
  onApprovalDecided?: (info?: SubmissionDecisionInfo) => void;
  activeSessionId?: string;
  onActiveSessionIdChange?: (sessionId: string) => void;
  externalSessions?: SessionDto[];
  onSessionsSync?: (updater: SessionDto[] | ((prev: SessionDto[]) => SessionDto[])) => void;
  onSessionDeleted?: (session: SessionDto) => void;
  chatMode?: 'main' | 'pet';
  onChatModeChange?: (mode: 'main' | 'pet') => void;
  petState: PetAvatarState;
  petName?: string;
  pausedNotice?: string | null;
  onQuotaRejected?: () => void;
  sessionTurnAvatarState?: PetAvatarState | null;
  approvalSummary?: PendingApprovalSummary;
  pendingApprovals?: ApprovalDto[];
  focusApprovalId?: string | null;
  instantApprovalFocus?: boolean;
  onClearApprovalFocus?: () => void;
  onFallbackApprovalHistory?: (approvalId: string) => void;
  onOpsStageBoundsChange?: (bounds: StateBackgroundStageBounds | null) => void;
  onUserMessageSent?: () => void;
  onActiveTaskDetected?: (task: TaskDto | null, sessionId: string) => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function ChatView({
  isActive = true,
  connected,
  subscribeWs,
  onJumpApprovals,
  onNavigatePath,
  onApprovalDecided,
  activeSessionId,
  onActiveSessionIdChange,
  externalSessions,
  onSessionsSync,
  onSessionDeleted,
  chatMode,
  onChatModeChange,
  petState,
  petName,
  pausedNotice = null,
  onQuotaRejected,
  sessionTurnAvatarState = null,
  approvalSummary = EMPTY_APPROVAL_SUMMARY,
  pendingApprovals = [],
  focusApprovalId = null,
  instantApprovalFocus = false,
  onClearApprovalFocus,
  onFallbackApprovalHistory,
  onOpsStageBoundsChange,
  onUserMessageSent,
  onActiveTaskDetected,
}: ChatViewProps) {
  const deletedSessionIds = useRef(new Set<string>());
  const [historyCache] = useState(() => new Map<string, ChatHistorySnapshot>());
  const [localSessions, setLocalSessions] = useState<SessionDto[]>([]);
  const sessions = externalSessions && externalSessions.length > 0 ? externalSessions : localSessions;
  const updateSessions = useCallback(
    (list: SessionDto[]) => {
      const remaining = list.filter((s) => !deletedSessionIds.current.has(s.id));
      setLocalSessions(remaining);
      onSessionsSync?.(remaining);
    },
    [onSessionsSync]
  );
  const [internalActiveId, setInternalActiveId] = useState<string>(activeSessionId ?? '');
  const activeId = activeSessionId || internalActiveId;
  const setActiveId = useCallback((next: string) => {
    setInternalActiveId(next);
    onActiveSessionIdChange?.(next);
  }, [onActiveSessionIdChange]);

  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(Boolean(activeId));
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showSessionsDrawer, setShowSessionsDrawer] = useState(false);
  const [livingCollapsedByPersona, setLivingCollapsedByPersona] = useState<
    Record<AppTheme, boolean>
  >(() => ({
    ops: getStoredLivingPanelCollapsed('ops'),
    pet: getStoredLivingPanelCollapsed('pet'),
  }));
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [loadedSession, setLoadedSession] = useState<SessionDto | null>(null);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [failedSessionId, setFailedSessionId] = useState<string | null>(null);
  const [optimisticMessages, setOptimisticMessages] = useState<OptimisticUserMessage[]>([]);
  const [tasks, setTasks] = useState<TaskDto[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [hasUnreadNew, setHasUnreadNew] = useState(false);
  const [streamDraft, setStreamDraft] = useState('');
  const [liveInterimNotes, setLiveInterimNotes] = useState<string[]>([]);
  const [liveTools, setLiveTools] = useState<ToolCallRecord[]>([]);
  const [liveShell, setLiveShell] = useState<{ taskId: string; command: string; output: string } | null>(null);
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const input = drafts.get(activeId) ?? '';
  const setInput = useCallback((update: string | ((previous: string) => string)) => {
    setDrafts((prev) => updateSessionDraft(prev, activeId, update));
  }, [activeId]);
  const [sending, setSending] = useState(false);
  const [continuingId, setContinuingId] = useState<string | null>(null);
  const [modeToast, setModeToast] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; name: string } | null>(null);
  const openLightbox = useCallback((src: string, name: string) => setLightboxImage({ src, name }), []);
  const closeLightbox = useCallback(() => setLightboxImage(null), []);
  // Tracks IDs of non-streamed brand-new assistant messages eligible for bubble entrance animation (never set for history)
  const [animatedMsgIds, setAnimatedMsgIds] = useState<Set<string>>(() => new Set());
  const [sendBurstId, setSendBurstId] = useState(0);
  const [sendFeedbackActive, setSendFeedbackActive] = useState(false);
  const sendBurstSeqRef = useRef(0);

  const sessionRef = useRef(createSessionScope(activeId));
  const deltaRafRef = useRef<number | null>(null);
  const initialChatModeRef = useRef(chatMode);
  const optimisticSeqRef = useRef(0);

  const cancelDeltaFrame = useCallback(() => {
    if (deltaRafRef.current !== null) {
      window.cancelAnimationFrame(deltaRafRef.current);
      deltaRafRef.current = null;
    }
  }, []);

  const resetLiveState = useCallback(() => {
    setStreamDraft('');
    setLiveInterimNotes([]);
    setLiveTools([]);
    setLiveShell(null);
  }, []);

  const clearLiveTurn = useCallback(() => {
    cancelDeltaFrame();
    sessionRef.current.streamText = '';
    sessionRef.current.hadLiveStream = false;
    resetLiveState();
  }, [cancelDeltaFrame, resetLiveState]);

  // Never commit the previous session's history or live tail under the new ID.
  const [viewSessionId, setViewSessionId] = useState(activeId);
  if (viewSessionId !== activeId) {
    const cached = historyCache.get(activeId);
    setViewSessionId(activeId);
    resetLiveState();
    setMessages(cached?.messages ?? []);
    setLoadedSession(cached?.session ?? null);
    setFailedSessionId(null);
    setTasks(null);
    setHasMore(cached?.hasMore ?? false);
    setAnimatedMsgIds(new Set());
    setHasUnreadNew(false);
    setLoadingOlder(false);
    setLoadingMessages(Boolean(activeId && !cached));
  }
  useLayoutEffect(() => {
    sessionRef.current = createSessionScope(activeId);
    return cancelDeltaFrame;
  }, [activeId, cancelDeltaFrame]);
  useLayoutEffect(() => {
    if (loadedSession?.id === activeId && !deletedSessionIds.current.has(activeId)) {
      rememberChatHistory(historyCache, { session: loadedSession, messages, hasMore });
    }
  }, [activeId, hasMore, historyCache, loadedSession, messages]);

  const toastTimerRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const smoothFollowerRef = useRef(createSmoothBottomFollower());
  const isStreamingRef = useRef(false);
  const reducedMotion = usePrefersReducedMotion();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Instant-anchoring & history-preservation refs (zero smooth animation)
  const pendingInitialAnchorRef = useRef(true);
  const anchorSettleUntilRef = useRef(0);
  const isAtBottomRef = useRef(true);
  const forceScrollBottomRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const prependingAnchorRef = useRef<ScrollAnchorSnapshot | null>(null);
  const prevTailSigRef = useRef<string>('');
  const savedScrollTopRef = useRef<number | null>(null);
  const prevIsActiveRef = useRef(isActive);
  const wasConnectedRef = useRef(connected);

  const pauseBottomFollowing = useCallback(() => {
    isAtBottomRef.current = false;
    forceScrollBottomRef.current = false;
    smoothFollowerRef.current.cancel();
  }, []);

  const scrollToBottomInstant = useCallback(() => {
    smoothFollowerRef.current.cancel();
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    savedScrollTopRef.current = el.scrollTop;
  }, []);

  const scrollToBottomSmooth = useCallback(() => {
    if (reducedMotion) {
      scrollToBottomInstant();
      return;
    }
    smoothFollowerRef.current.chase(
      () => scrollContainerRef.current,
      () => isAtBottomRef.current
    );
  }, [reducedMotion, scrollToBottomInstant]);

  const checkIsNearBottom = useCallback((el: HTMLElement): boolean => {
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    return dist <= BOTTOM_STICKY_THRESHOLD_PX;
  }, []);

  const captureFirstVisibleAnchor = useCallback((): ScrollAnchorSnapshot | null => {
    const container = scrollContainerRef.current;
    if (!container) return null;
    const containerRect = container.getBoundingClientRect();
    const nodes = container.querySelectorAll<HTMLElement>('[data-msg-id]');
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom > containerRect.top + 1) {
        return {
          msgId: node.dataset.msgId ?? '',
          offsetTopFromViewport: rect.top - containerRect.top,
          prevScrollHeight: container.scrollHeight,
          prevScrollTop: container.scrollTop,
        };
      }
    }
    return {
      msgId: '',
      offsetTopFromViewport: 0,
      prevScrollHeight: container.scrollHeight,
      prevScrollTop: container.scrollTop,
    };
  }, []);

  useEffect(() => {
    const follower = smoothFollowerRef.current;
    return () => {
      follower.cancel();
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = (msg: string) => {
    setModeToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setModeToast(null), 2400);
  };

  const reloadSessionData = useCallback(
    async (sid: string, options: { replace?: boolean; clearLive?: boolean } = {}) => {
      const scope = sessionRef.current;
      if (!sid || scope.sessionId !== sid) return;
      const taskRevision = ++scope.taskRevision;
      const request = ++scope.historyRequest;
      const data = await api.getSessionMessages(sid, CHAT_HISTORY_PAGE_SIZE);
      if (sessionRef.current !== scope || request < scope.appliedHistoryRequest) return;
      scope.appliedHistoryRequest = request;
      setLoadedSession(data.session);
      setFailedSessionId(null);
      const wasStreamingLive = scope.hadLiveStream;
      if (options.replace) {
        setMessages(data.messages);
        setHasMore(data.messages.length >= CHAT_HISTORY_PAGE_SIZE);
      } else {
        setMessages((prev) => {
          const prevIds = new Set(prev.map((m) => m.id));
          const merged = mergeSessionMessages(prev, data.messages);
          // Only animate brand-new non-streamed assistant replies (streamed bubbles already entered live)
          if (!wasStreamingLive) {
            const newlyArrivedAssistantIds = data.messages
              .filter((m) => m.role !== 'user' && !isWakeupMessage(m) && !prevIds.has(m.id))
              .map((m) => m.id);
            if (newlyArrivedAssistantIds.length > 0) {
              setAnimatedMsgIds((old) => {
                const next = new Set(old);
                for (const id of newlyArrivedAssistantIds) next.add(id);
                return next;
              });
            }
          }
          return merged;
        });
      }
      setOptimisticMessages((prev) => reconcileOptimisticWithPersisted(prev, data.messages, sid));
      const currentTaskSnapshot = scope.taskRevision === taskRevision;
      if (currentTaskSnapshot) {
        scope.syncTasks(data.tasks);
        setTasks(data.tasks);
      }
      if (currentTaskSnapshot && options.clearLive !== false) {
        clearLiveTurn();
      }
    },
    [clearLiveTurn]
  );

  useEffect(() => {
    let cancelled = false;
    api
      .listSessions()
      .then((incoming) => {
        if (cancelled) return;
        const list = incoming.filter((s) => !deletedSessionIds.current.has(s.id));
        updateSessions(list);
        if (list.length > 0) {
          const desiredMode = initialChatModeRef.current ?? 'main';
          const preferred = findPreferredSessionForMode(list, desiredMode);
          const currentId = sessionRef.current.sessionId;
          if (preferred && !list.some((s) => s.id === currentId)) setActiveId(preferred.id);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingInitial(false);
      });
    return () => {
      cancelled = true;
    };
  }, [setActiveId, updateSessions]);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    const scope = sessionRef.current;
    const taskRevision = ++scope.taskRevision;
    const request = ++scope.historyRequest;
    const cached = historyCache.get(activeId);
    pendingInitialAnchorRef.current = true;
    isAtBottomRef.current = true;
    savedScrollTopRef.current = null;
    prependingAnchorRef.current = null;
    loadingOlderRef.current = false;
    prevTailSigRef.current = '';

    api.getSessionMessages(activeId, CHAT_HISTORY_PAGE_SIZE)
      .then((data) => {
        if (cancelled || scope !== sessionRef.current || request < scope.appliedHistoryRequest ||
            deletedSessionIds.current.has(data.session.id)) return;
        scope.appliedHistoryRequest = request;
        setLoadedSession(data.session);
        setFailedSessionId(null);
        setLocalSessions((prev) =>
          prev.some((s) => s.id === data.session.id) ? prev : [data.session, ...prev]
        );
        onSessionsSync?.((prev) =>
          prev.some((s) => s.id === data.session.id) ? prev : [data.session, ...prev]
        );
        setMessages((previous) => mergeSessionMessages(previous, data.messages));
        setOptimisticMessages((prev) =>
          reconcileOptimisticWithPersisted(prev, data.messages, activeId)
        );
        if (scope.taskRevision === taskRevision) {
          scope.syncTasks(data.tasks);
          setTasks(data.tasks);
        }
        setHasMore((previous) => data.messages.length >= CHAT_HISTORY_PAGE_SIZE &&
          (previous || !cached || !historyPagesOverlap(cached.messages, data.messages)));
      })
      .catch((error: unknown) => {
        if (cancelled || scope !== sessionRef.current || request < scope.appliedHistoryRequest) return;
        if (error instanceof ApiError && error.status === 404) {
          scope.appliedHistoryRequest = request;
          historyCache.delete(activeId);
          setMessages([]);
          setLoadedSession(null);
          setHasMore(false);
          setFailedSessionId(activeId);
        } else if (!cached) {
          setFailedSessionId(activeId);
        }
      })
      .finally(() => {
        if (!cancelled && scope === sessionRef.current) setLoadingMessages(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, historyAttempt, historyCache, onSessionsSync]);

  useEffect(() => {
    const reconnected = connected && !wasConnectedRef.current;
    wasConnectedRef.current = connected;
    if (reconnected && activeId) void reloadSessionData(activeId).catch(() => {});
  }, [activeId, connected, reloadSessionData]);

  const { activeSession, currentMode, sessionPersona, isOpsSession, isSessionPending } =
    resolveChatSessionPresentation({ activeId, sessions, loadedSession, failedSessionId, chatMode });
  const opsLivingCollapsed = livingCollapsedByPersona[sessionPersona];
  const isChatExpanded = Boolean(petName) || opsLivingCollapsed;
  const toggleOpsLivingPanel = useCallback(
    (next: boolean) => {
      setLivingCollapsedByPersona((prev) => ({ ...prev, [sessionPersona]: next }));
      setStoredLivingPanelCollapsed(sessionPersona, next);
    },
    [sessionPersona]
  );
  const sessionIdentity = getPersonaIdentity(sessionPersona);
  const {
    pendingAttachments, uploadNotice, setUploadNotice, handleFilesSelected,
    handleRemovePendingAttachment, clearPendingAttachments, isUploadingAttachments, readyAttachments,
  } = useComposerAttachments(activeId, sessionPersona);
  const previewScope = isActive ? `${sessionPersona}:${activeId}` : null;
  const [previousPreviewScope, setPreviousPreviewScope] = useState(previewScope);
  if (previewScope !== previousPreviewScope) {
    setPreviousPreviewScope(previewScope);
    setLightboxImage(null);
  }
  const modeFilteredSessions = useMemo(
    () => filterSessionsForChatMode(sessions, currentMode),
    [sessions, currentMode]
  );
  const loadedSessionId = loadedSession?.id;
  const sessionTasks = tasks?.filter((task) => task.session_id === activeId) ?? [];
  const runningTask = sessionTasks.find((t) => t.status === 'RUNNING' || t.status === 'PENDING') ?? null;
  const activeTurnTask =
    runningTask ?? sessionTasks.find((t) => t.status === 'WAITING_APPROVAL') ?? null;
  const waitingContinueTask = sessionTasks[0]?.status === 'WAITING_CONTINUE' ? sessionTasks[0] : null;

  // Reconcile App mode whenever activeSession resolves (guards stale persisted/URL mode mismatch)
  useLayoutEffect(() => {
    if (!activeSession) return;
    onChatModeChange?.(sessionKindToChatMode(activeSession.kind));
  }, [activeSession, onChatModeChange]);

  // Report live active server task back to App.tsx turn state machine
  useEffect(() => {
    if (tasks && !loadingMessages && loadedSessionId === activeId) onActiveTaskDetected?.(activeTurnTask, activeId);
  }, [activeTurnTask, activeId, loadedSessionId, loadingMessages, onActiveTaskDetected, tasks]);

  useLayoutEffect(() => {
    const scope = sessionRef.current;
    return subscribeWs((event) => {
      const firstChunk = !scope.streamText;
      if (!scope.acceptEvent(event, isOpsSession && !petName)) return;
      if (event.type === 'chat.delta') {
        if (firstChunk) {
          setStreamDraft(scope.streamText);
        } else if (deltaRafRef.current === null) {
          deltaRafRef.current = window.requestAnimationFrame(() => {
            deltaRafRef.current = null;
            setStreamDraft(scope.streamText);
          });
        }
      } else if (event.type === 'chat.tool_call') {
        if (event.payload.status === 'started') {
          const combined = scope.streamText.trim();
          cancelDeltaFrame();
          scope.streamText = '';
          setStreamDraft('');
          if (combined) setLiveInterimNotes((prev) => [...prev, combined]);
        }
        setLiveTools((prev) => {
          const incoming: ToolCallRecord = {
            tool: event.payload.tool,
            status: event.payload.status,
            summary: event.payload.summary,
          };
          if (incoming.status !== 'started') {
            for (let i = prev.length - 1; i >= 0; i -= 1) {
              if (prev[i]!.tool === incoming.tool && prev[i]!.status === 'started') {
                const updated = [...prev];
                updated[i] = incoming;
                return updated;
              }
            }
          }
          return [...prev, incoming];
        });
      } else if (event.type === 'ops.shell_output') {
        setLiveShell((prev) => ({
          taskId: event.payload.task_id,
          command: event.payload.command,
          output: `${prev?.taskId === event.payload.task_id ? prev.output : ''}${event.payload.chunk}`.slice(-6000),
        }));
      } else if (event.type === 'chat.system_notice') {
        if (activeId && event.payload.session_id === activeId) {
          void reloadSessionData(activeId, { clearLive: false }).catch(() => {});
        }
      } else if (event.type === 'approval.created') {
        if (activeId) void reloadSessionData(activeId, { clearLive: false }).catch(() => {});
      } else if (event.type === 'task.status') {
        const { task_id, status, step } = event.payload;
        setTasks((prev) => {
          if (!prev?.some((task) => task.id === task_id)) return prev;
          return prev.map((task) => task.id === task_id ? { ...task, status, step_count: step } : task);
        });
        if (
          [
            'COMPLETED',
            'FAILED',
            'ABORTED',
            'WAITING_APPROVAL',
            'WAITING_CONTINUE',
          ].includes(status)
        ) {
          void reloadSessionData(activeId).catch(() => {});
        }
      }
    });
  }, [activeId, cancelDeltaFrame, isOpsSession, petName, reloadSessionData, subscribeWs]);

  const isStreamingTail = streamDraft.length > 0 || liveTools.length > 0 || Boolean(liveShell);
  const livePetError = !isOpsSession && streamDraft ? detectChatErrorMessage(streamDraft) : null;
  useEffect(() => {
    isStreamingRef.current = isStreamingTail;
  }, [isStreamingTail]);

  const visibleMessages = useMemo(() => filterVisibleChatMessages(messages), [messages]);
  const activeOptimisticMessages = optimisticMessages.filter((m) => m.sessionId === activeId);
  const historyFailed = failedSessionId === activeId;
  const isLoading = shouldShowChatHistorySkeleton(
    activeId, loadedSessionId, loadingInitial || loadingMessages || isSessionPending,
  );

  // Synchronous pre-paint layout effect:
  // 1) Initial / session-switch instant bottom anchoring (first frame, zero animation)
  // 2) Prepending older history -> exact scrollTop compensation on first visible message anchor
  // 3) Incoming new message/stream -> stay anchored if at bottom/self-sent, else show "有新消息 ↓" pill
  useLayoutEffect(() => {
    if (isLoading) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    const latestMsgId = visibleMessages.length > 0 ? visibleMessages[visibleMessages.length - 1]!.id : '';
    const optimisticSig = activeOptimisticMessages
      .map((m) => `${m.localId}:${m.status}`)
      .join(',');
    const liveToolsSig = liveTools.map((t) => `${t.tool}:${t.status}`).join(',');
    const tailSig = `${latestMsgId}|${optimisticSig}|${streamDraft.length}|${liveInterimNotes.length}|${liveToolsSig}|${liveShell?.output.length ?? 0}|${sessionTurnAvatarState ?? ''}`;

    // Case 1: Restore anchor position after prepending older messages (no jump!)
    if (prependingAnchorRef.current) {
      const anchor = prependingAnchorRef.current;
      prependingAnchorRef.current = null;
      const anchorEl = anchor.msgId
        ? container.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(anchor.msgId)}"]`)
        : null;
      if (anchorEl) {
        const containerRect = container.getBoundingClientRect();
        const newRect = anchorEl.getBoundingClientRect();
        const delta = newRect.top - containerRect.top - anchor.offsetTopFromViewport;
        container.scrollTop += delta;
      } else {
        const heightDelta = container.scrollHeight - anchor.prevScrollHeight;
        container.scrollTop = anchor.prevScrollTop + heightDelta;
      }
      savedScrollTopRef.current = container.scrollTop;
      prevTailSigRef.current = tailSig;
      return;
    }

    // Case 2: First frame after entering / switching session -> instantaneous anchor to bottom
    if (pendingInitialAnchorRef.current) {
      pendingInitialAnchorRef.current = false;
      scrollToBottomInstant();
      isAtBottomRef.current = true;
      anchorSettleUntilRef.current = Date.now() + INITIAL_SETTLE_WINDOW_MS;
      prevTailSigRef.current = tailSig;
      return;
    }

    // Case 3: New content arrived at tail
    const tailChanged = tailSig !== prevTailSigRef.current;
    prevTailSigRef.current = tailSig;
    if (!tailChanged) return;

    if (forceScrollBottomRef.current || isAtBottomRef.current) {
      const forced = forceScrollBottomRef.current;
      forceScrollBottomRef.current = false;
      if (!forced && isStreamingTail) {
        scrollToBottomSmooth();
      } else {
        scrollToBottomInstant();
      }
      isAtBottomRef.current = true;
      setHasUnreadNew(false);
    } else {
      // User is reading history: NEVER yank viewport back to bottom
      setHasUnreadNew(true);
    }
  }, [
    isLoading,
    isStreamingTail,
    visibleMessages,
    activeOptimisticMessages,
    streamDraft,
    liveInterimNotes,
    liveTools,
    liveShell,
    sessionTurnAvatarState,
    scrollToBottomInstant,
    scrollToBottomSmooth,
  ]);

  // Secondary non-animated correction when images or markdown blocks expand asynchronously
  useEffect(() => {
    const contentEl = contentRef.current;
    const containerEl = scrollContainerRef.current;
    if (!contentEl || !containerEl) return;

    const maybeReanchorSilent = () => {
      if (prependingAnchorRef.current || loadingOlderRef.current) return;
      if (isAtBottomRef.current) {
        const withinSettleWindow = Date.now() <= anchorSettleUntilRef.current;
        if (isStreamingRef.current && !withinSettleWindow) {
          scrollToBottomSmooth();
        } else {
          scrollToBottomInstant();
        }
      }
    };

    const ro = new ResizeObserver(() => {
      maybeReanchorSilent();
    });
    ro.observe(contentEl);

    // Capture-phase load listener catches <img> load events inside markdown bubbles
    containerEl.addEventListener('load', maybeReanchorSilent, true);
    return () => {
      ro.disconnect();
      containerEl.removeEventListener('load', maybeReanchorSilent, true);
    };
  }, [scrollToBottomInstant, scrollToBottomSmooth]);

  const handleLoadOlder = useCallback(async () => {
    if (!activeId || messages.length === 0 || loadingOlderRef.current || !hasMore) return;
    const scope = sessionRef.current;
    const oldest = messages[0]!;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const data = await api.getSessionMessages(activeId, 30, oldest.id);
      if (sessionRef.current !== scope) return;
      setHasMore(data.messages.length >= 30);
      if (data.messages.length > 0) {
        // Capture first visible message anchor immediately prior to prepend
        prependingAnchorRef.current = captureFirstVisibleAnchor();
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const freshOlder = data.messages.filter((m) => !existingIds.has(m.id));
          return freshOlder.length > 0 ? [...freshOlder, ...prev] : prev;
        });
      }
    } finally {
      if (sessionRef.current === scope) {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
      }
    }
  }, [activeId, captureFirstVisibleAnchor, hasMore, messages]);

  const handleMessageScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const movedUp = savedScrollTopRef.current !== null && el.scrollTop < savedScrollTopRef.current;
    savedScrollTopRef.current = el.scrollTop;
    if (movedUp && el.scrollHeight - el.clientHeight - el.scrollTop > 1) {
      pauseBottomFollowing();
    } else if (checkIsNearBottom(el)) {
      isAtBottomRef.current = true;
      if (hasUnreadNew) setHasUnreadNew(false);
    }

    // Primary upward-scroll pagination trigger near top
    if (
      el.scrollTop <= LOAD_OLDER_THRESHOLD_PX &&
      hasMore &&
      !loadingOlderRef.current &&
      !isLoading &&
      messages.length > 0
    ) {
      void handleLoadOlder();
    }
  }, [checkIsNearBottom, handleLoadOlder, hasMore, hasUnreadNew, isLoading, messages.length, pauseBottomFollowing]);

  // Preserve exact scroll offset across primary tab switches (WebView safeguard)
  useLayoutEffect(() => {
    const wasActive = prevIsActiveRef.current;
    prevIsActiveRef.current = isActive;
    if (!wasActive && isActive && !isLoading) {
      const el = scrollContainerRef.current;
      if (!el) return;
      if (isAtBottomRef.current) {
        scrollToBottomInstant();
      } else if (
        savedScrollTopRef.current !== null &&
        Math.abs(el.scrollTop - savedScrollTopRef.current) > 2
      ) {
        el.scrollTop = savedScrollTopRef.current;
      }
    }
  }, [isActive, isLoading, scrollToBottomInstant]);

  const handleJumpToLatest = () => {
    isAtBottomRef.current = true;
    setHasUnreadNew(false);
    scrollToBottomInstant();
  };

  const dispatchOptimisticMessage = async (opt: OptimisticUserMessage) => {
    try {
      const sent = await api.sendMessage(opt.sessionId, opt.content, opt.attachments);
      // Reconcile immediately: replace temporary optimistic bubble with canonical server message_id (zero duplicates)
      setOptimisticMessages((prev) => prev.filter((item) => item.localId !== opt.localId));
      if (sessionRef.current.sessionId === opt.sessionId) {
        const confirmed = promoteOptimisticToPersisted(opt, sent.message_id);
        setMessages((prev) =>
          prev.some((m) => m.id === confirmed.id) ? prev : [...prev, confirmed]
        );
      }
      onUserMessageSent?.();
      // Non-blocking background sync for task/approval metadata without wiping active live stream
      void reloadSessionData(opt.sessionId, { clearLive: false }).catch(() => {});
    } catch (err) {
      if (err instanceof Error && err.message === MONTHLY_QUOTA_MESSAGE) onQuotaRejected?.();
      const errMsg =
        err instanceof Error && err.message.trim()
          ? err.message
          : '发送失败，请检查网络连接后重试';
      setOptimisticMessages((prev) =>
        prev.map((item) =>
          item.localId === opt.localId ? { ...item, status: 'failed', error: errMsg } : item
        )
      );
    }
  };

  const handleSend = async (textOverride?: string) => {
    if (pausedNotice) return;
    const text = (textOverride ?? input).trim();
    const attachmentsToSend = textOverride !== undefined ? [] : readyAttachments;
    if ((!text && attachmentsToSend.length === 0) || !activeId || sending || isUploadingAttachments) {
      return;
    }

    const targetSessionId = activeId;
    optimisticSeqRef.current += 1;
    const optimisticMsg: OptimisticUserMessage = {
      localId: `opt_${Date.now()}_${optimisticSeqRef.current}`,
      sessionId: targetSessionId,
      content: text,
      attachments: attachmentsToSend,
      createdAt: Date.now(),
      status: 'sending',
    };

    setSending(true);
    setUploadNotice(null);
    // Non-stacking send bounce + composer cyan flash + Pet decorative sparkles
    if (!reducedMotion) {
      const nextBurstId = ++sendBurstSeqRef.current;
      setSendFeedbackActive(false);
      window.requestAnimationFrame(() => {
        setSendFeedbackActive(true);
        if (sessionPersona === 'pet') setSendBurstId(nextBurstId);
      });
    }
    if (textOverride === undefined) {
      setInput('');
      clearPendingAttachments();
    }
    clearLiveTurn();

    // Optimistic render on frame 0 (zero network wait) & snap instantaneously to bottom
    forceScrollBottomRef.current = true;
    isAtBottomRef.current = true;
    setHasUnreadNew(false);
    setOptimisticMessages((prev) => [...prev, optimisticMsg]);
    scrollToBottomInstant();

    try {
      await dispatchOptimisticMessage(optimisticMsg);
    } finally {
      setSending(false);
    }
  };

  const handleRetryOptimistic = async (localId: string) => {
    const target = optimisticMessages.find((m) => m.localId === localId);
    if (!target || target.status === 'sending') return;
    const retrying: OptimisticUserMessage = {
      ...target,
      status: 'sending',
      error: undefined,
      createdAt: Date.now(),
    };
    setOptimisticMessages((prev) =>
      prev.map((item) => (item.localId === localId ? retrying : item))
    );
    forceScrollBottomRef.current = true;
    isAtBottomRef.current = true;
    await dispatchOptimisticMessage(retrying);
  };

  const handleDismissOptimistic = (localId: string) => {
    setOptimisticMessages((prev) => prev.filter((item) => item.localId !== localId));
  };

  const handleCreateSession = useCallback(
    async (kind: 'main' | 'pet') => {
      const created = await api.createSession(
        kind,
        petName ? `${petName}的新会话` : getPersonaIdentity(kind === 'pet' ? 'pet' : 'ops').newSessionTitle
      );
      const list = await api.listSessions();
      updateSessions(list);
      if (!petName) setStoredChatPersonaMode(kind);
      onChatModeChange?.(kind);
      setActiveId(created.id);
      setShowSessionsDrawer(false);
    },
    [onChatModeChange, petName, setActiveId, updateSessions]
  );

  const handleSelectSession = (sessionId: string) => {
    const found = sessions.find((s) => s.id === sessionId);
    if (found) {
      const mode = sessionKindToChatMode(found.kind);
      if (!petName) setStoredChatPersonaMode(mode);
      onChatModeChange?.(mode);
    }
    setActiveId(sessionId);
  };

  const handleSessionDeleted = (deleted: SessionDto) => {
    deletedSessionIds.current.add(deleted.id);
    historyCache.delete(deleted.id);
    const remove = (list: SessionDto[]) => list.filter((s) => s.id !== deleted.id);
    setLocalSessions(remove);
    setDrafts((previous) => updateSessionDraft(previous, deleted.id, ''));
    setOptimisticMessages((previous) => previous.filter((m) => m.sessionId !== deleted.id));
    if (onSessionDeleted) {
      onSessionDeleted(deleted);
      return;
    }
    onSessionsSync?.(remove);
    if (sessionRef.current.sessionId === deleted.id) {
      setActiveId(findSessionAfterDeletion(sessions, deleted)?.id ?? '');
    }
  };

  const handleSwitchMode = useCallback(
    async (kind: 'main' | 'pet') => {
      if (kind === currentMode) return;
      setStoredChatPersonaMode(kind);
      if (kind === 'pet') setShowSessionsDrawer(false);
      const target = findPreferredSessionForMode(sessions, kind);
      if (target) {
        onChatModeChange?.(kind);
        setActiveId(target.id);
      } else {
        await handleCreateSession(kind);
      }
      showToast(
        kind === 'pet'
          ? '正在和抠抠聊天'
          : '正在和酷酷聊天（运维主机 · 高危操作自动送审）'
      );
    },
    [currentMode, handleCreateSession, onChatModeChange, sessions, setActiveId]
  );

  // Explicit one-key persona toggle (`Alt + S`) — never auto-routes by content
  useEffect(() => {
    if (!isActive || petName) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyS') {
        e.preventDefault();
        void handleSwitchMode(currentMode === 'pet' ? 'main' : 'pet');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentMode, handleSwitchMode, isActive, petName]);

  const handleAbort = async (taskId: string) => {
    await api.abortTask(taskId);
    await reloadSessionData(activeId);
  };

  const handleContinueTask = async (taskId: string) => {
    setContinuingId(taskId);
    clearLiveTurn();
    forceScrollBottomRef.current = true;
    isAtBottomRef.current = true;
    setHasUnreadNew(false);
    onUserMessageSent?.();
    try {
      await api.continueTask(taskId, 30);
      await reloadSessionData(activeId);
    } finally {
      setContinuingId(null);
    }
  };

  const insertShellPrefix = () => {
    setInput((prev) => (prev.startsWith('/shell ') ? prev : `/shell ${prev}`));
    if (platform.allowsAutoFocus) textareaRef.current?.focus();
  };

  const handleQuoteReply = useCallback((replyText: string) => {
    const firstLine = replyText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    const snippet = firstLine ? firstLine.slice(0, 72) : replyText.trim().slice(0, 72);
    if (!snippet) return;
    setInput((prev) => (prev.trim() ? `${prev}\n> ${snippet}\n` : `> ${snippet}\n\n`));
    if (platform.allowsAutoFocus) textareaRef.current?.focus();
  }, [setInput]);

  // Auto-grow compact composer textarea from 1 line on mobile (capped cleanly at 136px)
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`;
  }, [input]);

  useBackOverlay(isActive && showSessionsDrawer, () => setShowSessionsDrawer(false));
  // Escape closes desktop session list drawer when open
  useEffect(() => {
    if (!isActive || !showSessionsDrawer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowSessionsDrawer(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, showSessionsDrawer]);

  return (
    <div
      data-active-session-kind={activeSession?.kind ?? ''}
      data-session-persona={sessionPersona}
      className="h-full flex overflow-hidden relative"
    >
      {/* Mode Switch Toast (top-centered below header so it never occludes composer) */}
      {modeToast && (
        <div
          role="status"
          data-mode-toast="true"
          className="pointer-events-none fixed top-[calc(env(safe-area-inset-top,0px)+64px)] md:top-[64px] left-1/2 md:left-[calc(50%+112px)] -translate-x-1/2 z-50 rounded-[var(--radius-pill)] bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] px-4 py-2 text-xs font-medium shadow-lg max-w-[90vw] truncate"
        >
          {modeToast}
        </div>
      )}

      {/* Desktop Collapsible Persona Session Drawer (unified for Kuku & Koukou) */}
      <ChatSessionDrawer
        petName={petName}
        open={showSessionsDrawer}
        loading={loadingInitial}
        chatMode={currentMode}
        sessions={sessions}
        activeId={activeId}
        onSelect={handleSelectSession}
        onDeleted={handleSessionDeleted}
        onCreate={(kind) => void handleCreateSession(kind)}
        onClose={() => setShowSessionsDrawer(false)}
      />

      {/* Main Chat Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Unified Context Strip: session drawer toggle + active task abort + right-panel restore */}
        <div className={`${petName ? 'flex' : 'hidden md:flex'} px-4 md:px-6 py-2 border-b border-[var(--border)] bg-[var(--bg-reading-scrim)] flex-wrap items-center justify-between gap-2 shrink-0`}>
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              data-kuku-session-drawer-btn={petName ? undefined : 'true'}
              data-session-drawer-btn={currentMode}
              data-active-tab={showSessionsDrawer ? 'true' : undefined}
              onClick={() => setShowSessionsDrawer((v) => !v)}
              className={`btn-tactile h-8 px-3 rounded-[var(--radius-pill)] text-sm font-medium inline-flex items-center gap-2 border cursor-pointer ${
                showSessionsDrawer
                  ? 'bg-[var(--bg-active-pill)] border-[var(--bg-active-pill)] text-[var(--text-active-pill)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span>{petName ? '聊天记录' : currentMode === 'pet' ? '抠抠会话' : '酷酷会话'}</span>
              <span
                className={`font-mono text-xs tabular-nums ${
                  showSessionsDrawer ? 'opacity-80' : 'text-[var(--text-muted)]'
                }`}
              >
                {loadingInitial ? '…' : modeFilteredSessions.length}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {runningTask && (
              <button
                type="button"
                onClick={() => void handleAbort(runningTask.id)}
                className="btn-secondary h-8 px-3 text-sm tabular-nums inline-flex items-center gap-2 cursor-pointer"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                中止任务 ({runningTask.step_count}/{runningTask.max_steps})
              </button>
            )}
            {!petName && opsLivingCollapsed && (
              <OpsLivingExpandButton onExpand={() => toggleOpsLivingPanel(false)} />
            )}
          </div>
        </div>

        <ChatImagePreviewContext.Provider value={openLightbox}>
        {/* Content Pane: Unified Desktop horizontal split (left chat column + right living zone) for both personas */}
        <div className="relative flex-1 min-h-0 flex flex-row overflow-hidden">
          <div
            data-ops-chat-pane={petName ? undefined : opsLivingCollapsed ? 'expanded' : 'split'}
            className={`relative min-w-0 min-h-0 flex flex-col overflow-hidden w-full bg-[var(--bg-reading-scrim)] lg:shrink-0 lg:border-r lg:transition-[width,border-color] lg:duration-[var(--motion-duration-panel)] lg:ease-[var(--motion-ease-signature)] motion-reduce:transition-none ${
              isChatExpanded
                ? 'lg:w-full lg:border-transparent'
                : 'lg:w-[min(760px,55%)] lg:border-[var(--border)]/50'
            }`}
          >
            {/* Foreground Submission Card (top of Home chat area; zero placeholder when queue is empty) */}
            {(pendingApprovals.length > 0 || focusApprovalId) && (
              <div className="relative z-10 px-3 md:px-6 pt-3 shrink-0 empty:hidden">
                <div
                  className={`w-full mx-auto empty:hidden ${
                    isChatExpanded ? 'max-w-3xl lg:max-w-4xl' : 'max-w-3xl'
                  }`}
                >
                  <SubmissionCard
                    pendingApprovals={pendingApprovals}
                    focusApprovalId={focusApprovalId}
                    instantFocus={instantApprovalFocus}
                    onDecided={async (info) => {
                      onApprovalDecided?.(info);
                      if (activeId) {
                        await reloadSessionData(activeId, { clearLive: false });
                      }
                    }}
                    onClearFocus={onClearApprovalFocus}
                    onFallbackToHistory={onFallbackApprovalHistory}
                  />
                </div>
              </div>
            )}

          {/* Message Stream Container (relative wrapper for floating "有新消息 ↓" pill) */}
          <div className="relative z-10 flex-1 min-h-0 flex flex-col">
            <div
              ref={scrollContainerRef}
              onScroll={handleMessageScroll}
              onWheelCapture={(e) => {
                if (e.deltaY < 0 && e.currentTarget.scrollTop > 0) pauseBottomFollowing();
              }}
              onTouchStart={() => smoothFollowerRef.current.cancel()}
              className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] px-3 md:px-6 py-4 flex flex-col"
            >
              <div
                ref={contentRef}
                className={`w-full mx-auto grow shrink-0 flex flex-col justify-end space-y-4 lg:transition-[max-width] lg:duration-[var(--motion-duration-panel)] lg:ease-[var(--motion-ease-signature)] motion-reduce:transition-none ${
                  isChatExpanded ? 'max-w-3xl lg:max-w-4xl' : 'max-w-3xl'
                }`}
              >
                {hasMore && !isLoading && (
                  <div className="flex justify-center pb-1">
                    <button
                      type="button"
                      disabled={loadingOlder}
                      data-loading={loadingOlder ? 'true' : undefined}
                      onClick={() => void handleLoadOlder()}
                      className="btn-secondary inline-flex items-center gap-2 px-4 py-2 text-sm cursor-pointer"
                    >
                      {loadingOlder ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ChevronUp className="h-3.5 w-3.5" />
                      )}
                      {loadingOlder ? '正在加载更早消息…' : '查看更早消息'}
                    </button>
                  </div>
                )}

                {isLoading && (
                  <div role="status" aria-label="正在加载对话历史">
                    <ChatHistorySkeleton />
                  </div>
                )}

                {!isLoading && historyFailed && (
                  <LoadError
                    message="没能加载对话历史，请检查网络连接。"
                    onRetry={() => {
                      setLoadingMessages(true);
                      setFailedSessionId(null);
                      setHistoryAttempt((n) => n + 1);
                    }}
                  />
                )}

                {!isLoading && !historyFailed &&
                  visibleMessages.length === 0 &&
                  activeOptimisticMessages.length === 0 &&
                  !streamDraft &&
                  liveTools.length === 0 &&
                  !liveShell &&
                  sessionTurnAvatarState !== 'awake' &&
                  sessionTurnAvatarState !== 'thinking' && (
                    <ChatEmptyState
                      petName={petName}
                      persona={sessionPersona}
                      petState={petState}
                      onQuickSend={(text) => void handleSend(text)}
                    />
                  )}

                {!isLoading &&
                  visibleMessages.map((m, msgIndex) => {
                    const isLatestAssistant = msgIndex === visibleMessages.length - 1 && m.role !== 'user';
                    const retryPrompt =
                      isOpsSession && isLatestAssistant
                        ? findRetryPromptForMessage(messages, m.id)
                        : null;
                    return (
                      <ChatMessageItem
                        petName={petName}
                        key={m.id}
                        message={m}
                        persona={sessionPersona}
                        sessionKind={activeSession?.kind}
                        isNewlyAnimated={animatedMsgIds.has(m.id)}
                        timestampLabel={formatTime(m.created_at)}
                        retryPrompt={retryPrompt}
                        retryDisabled={sending || Boolean(runningTask)}
                        onNavigatePath={onNavigatePath}
                        onOpenLightbox={openLightbox}
                        onQuoteReply={handleQuoteReply}
                        onRetryPrompt={(prompt) => void handleSend(prompt)}
                      />
                    );
                  })}

                {/* Optimistic User Bubbles (instant render on send; visible error + retry on failure) */}
                {!isLoading &&
                  activeOptimisticMessages.map((opt) => {
                    const isFailed = opt.status === 'failed';
                    return (
                      <div
                        key={opt.localId}
                        data-msg-id={opt.localId}
                        data-optimistic-status={opt.status}
                        className="flex flex-col items-end gap-2"
                      >
                        {opt.attachments.length > 0 && (
                          <MessageAttachmentsList
                            attachments={opt.attachments}
                            align="end"
                            onOpenLightbox={openLightbox}
                          />
                        )}
                        {opt.content.trim().length > 0 && (
                          <div
                            data-user-enter="true"
                            className={`msg-user-enter max-w-[88%] md:max-w-[85%] rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)] px-4 py-3 text-sm leading-[var(--leading-copy)] text-[var(--text-primary)] whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${
                              isFailed
                                ? 'bg-[var(--bg-soft)]'
                                : 'bg-[var(--bg-user-bubble)]'
                            }`}
                          >
                            {opt.content}
                          </div>
                        )}
                        {isFailed ? (
                          <div className="flex flex-wrap items-center justify-end gap-2 px-2 text-sm">
                            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <ErrorDetails key={opt.error} raw={opt.error ?? ''} fallback="消息发送失败，可以重发。" />
                            <button
                              type="button"
                              onClick={() => void handleRetryOptimistic(opt.localId)}
                              className="btn-secondary h-8 md:h-7 px-3 text-sm inline-flex items-center gap-1 cursor-pointer"
                            >
                              <RotateCcw className="h-3 w-3" />
                              重发
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDismissOptimistic(opt.localId)}
                              aria-label="移除发送失败的消息"
                              className="btn-icon h-8 w-8 md:h-7 md:w-7 text-[var(--text-muted)] cursor-pointer"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] px-2">
                            <span aria-hidden="true" className="skeleton h-2 w-6 rounded-full" />
                            <span>发送中…</span>
                          </span>
                        )}
                      </div>
                    );
                  })}

                {/* Live Waiting/Thinking Turn Indicator (no in-chat avatar column) */}
                {!isLoading &&
                  (sessionTurnAvatarState === 'awake' || sessionTurnAvatarState === 'thinking') &&
                  !streamDraft &&
                  liveTools.length === 0 &&
                  !liveShell &&
                  liveInterimNotes.length === 0 &&
                  (isOpsSession ? (
                    <OpsThinkingPill phase={sessionTurnAvatarState} />
                  ) : (
                    <div
                      data-live-turn-avatar={sessionTurnAvatarState}
                      className="msg-assistant-enter flex flex-col items-start gap-1 py-1"
                    >
                      <div className="flex items-center gap-2 px-1 text-sm leading-tight text-[var(--text-muted)]">
                        <span className="font-medium text-[var(--text-secondary)]">
                          {petName ?? sessionIdentity.name}
                        </span>
                        {!petName && <><span>·</span><span>陪伴聊天</span></>}
                      </div>
                      <div className="assistant-bubble assistant-bubble-first inline-flex items-center px-4 py-2 text-sm text-[var(--text-secondary)]">
                        <span>{sessionTurnAvatarState === 'awake' ? '听到啦，马上回复…' : '正在想怎么回你…'}</span>
                      </div>
                    </div>
                  ))}

                {/* Live Streaming Assistant Turn (Ops: unified flagship rounded surface; Pet: grouped multi-bubble) */}
                {(liveTools.length > 0 || liveShell || liveInterimNotes.length > 0 || streamDraft) &&
                  (isOpsSession ? (
                    <div className="w-full min-w-0">
                      <OpsReplySurface
                        content={streamDraft}
                        keyPrefix="live"
                        tools={liveTools}
                        shellOutput={liveShell}
                        interimNotes={liveInterimNotes}
                        streaming
                        onNavigate={onNavigatePath}
                      />
                    </div>
                  ) : (
                  <div className="w-full min-w-0 flex flex-col items-start gap-2">
                    <div className="flex items-center gap-2 px-1 text-sm leading-tight text-[var(--text-muted)]">
                      <span className="font-medium text-[var(--text-secondary)]">
                        {activeSession?.kind === 'subagent' ? '后台子代理' : petName ?? sessionIdentity.name}
                      </span>
                      {!petName && <><span>·</span><span>{sessionPersona === 'pet' ? '陪伴聊天' : '运维模式'}</span></>}
                    </div>

                    {(liveTools.length > 0 || liveShell || liveInterimNotes.length > 0) && (
                      <ToolCallCard
                        tools={liveTools}
                        shellOutput={liveShell}
                        interimNotes={liveInterimNotes}
                        keyPrefix="live"
                      />
                    )}

                    {(liveTools.length > 0 || liveShell || liveInterimNotes.length > 0) &&
                      streamDraft && (
                        <div className="w-full max-w-[96%] md:max-w-[92%] flex items-center gap-2 px-1 py-1">
                          <span className="h-px flex-1 bg-[var(--border)]" />
                          <span className="text-xs font-medium text-[var(--text-muted)] shrink-0">
                            最终答复
                          </span>
                          <span className="h-px flex-1 bg-[var(--border)]" />
                        </div>
                      )}

                    {streamDraft &&
                      (livePetError ? (
                        <div className="assistant-bubble assistant-bubble-first max-w-[96%] px-4 py-3 text-sm">
                          <ErrorDetails {...livePetError} />
                        </div>
                      ) : activeSession?.kind === 'subagent' ? (
                        <div className="msg-assistant-enter assistant-bubble-streaming max-w-[96%] md:max-w-[92%] muse-card-soft rounded-[var(--radius-bubble)] rounded-tl-[var(--radius-bubble-tail)] px-4 py-3 border-[var(--primary-border)]">
                          <SegmentedMarkdown
                            content={streamDraft}
                            onNavigate={onNavigatePath}
                            streaming
                          />
                        </div>
                      ) : (
                        <SegmentedBubbles
                          content={streamDraft}
                          onNavigate={onNavigatePath}
                          streaming
                          animateEntrance
                        />
                      ))}
                  </div>
                  ))}

                {/* Lightweight "Continue +30 turns" pill when latest task paused in WAITING_CONTINUE */}
                {!isLoading && waitingContinueTask && !runningTask && (
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      disabled={continuingId === waitingContinueTask.id}
                      data-loading={continuingId === waitingContinueTask.id ? 'true' : undefined}
                      onClick={() => void handleContinueTask(waitingContinueTask.id)}
                      className="btn-primary ops-chat-pill h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
                    >
                      {continuingId === waitingContinueTask.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current" />
                      )}
                      {continuingId === waitingContinueTask.id ? '正在续跑…' : '再给 30 轮继续'}
                    </button>
                    <span className="text-sm text-[var(--text-secondary)] tabular-nums">
                      已完成本阶段 {waitingContinueTask.step_count} / {waitingContinueTask.max_steps}{' '}
                      轮，点击或回复「继续」即可续跑
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Floating "有新消息 ↓" Pill when user is reading history */}
            {hasUnreadNew && (
              <div className="pointer-events-none absolute bottom-3 left-0 right-0 z-20 flex justify-center px-4">
                <button
                  type="button"
                  onClick={handleJumpToLatest}
                  className="pointer-events-auto btn-primary ops-chat-pill h-10 md:h-8 px-4 text-sm inline-flex items-center gap-2 shadow-lg cursor-pointer whitespace-nowrap"
                >
                  <span>有新消息</span>
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Docked Composer (compact 1-line auto-growing start on mobile; desktop height preserved) */}
          <div className="relative z-10 px-3 md:px-6 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:pb-4 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              data-chat-composer="true"
              onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) setSendFeedbackActive(false);
              }}
              data-send-flash={sendFeedbackActive ? 'true' : undefined}
              className={`mx-auto muse-card rounded-[var(--radius-composer)] border border-[var(--border-strong)] focus-within:border-[var(--primary)] transition lg:transition-[max-width,border-color] lg:duration-[var(--motion-duration-panel)] lg:ease-[var(--motion-ease-signature)] motion-reduce:transition-none ${
                isChatExpanded ? 'max-w-3xl lg:max-w-4xl' : 'max-w-3xl'
              } ${sendFeedbackActive ? 'composer-flash-cyan' : ''}`}
            >
              {uploadNotice && (
                <div className="mx-4 mt-3 rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-3 py-2 text-sm text-[var(--text-secondary)] flex items-center justify-between gap-2">
                  <span className="min-w-0 break-words">{uploadNotice}</span>
                  <button
                    type="button"
                    onClick={() => setUploadNotice(null)}
                    aria-label="关闭上传提示"
                    className="btn-icon h-7 w-7 text-[var(--text-secondary)] shrink-0 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {pendingAttachments.length > 0 && (
                <div className="px-4 pt-3 flex flex-wrap gap-2">
                  {pendingAttachments.map((item) => (
                    <div
                      key={item.localId}
                      className={`relative rounded-[var(--radius-control)] px-3 py-2 flex items-center gap-2 max-w-[220px] ${
                        item.status === 'error'
                          ? 'bg-[var(--neutral-bg)]'
                          : 'bg-[var(--bg-soft)]'
                      }`}
                    >
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.fileName}
                          className="h-9 w-9 rounded-[var(--radius-control)] object-cover shrink-0 border border-[var(--border)]"
                        />
                      ) : (
                        <span className="h-9 w-9 rounded-[var(--radius-control)] bg-[var(--bg-surface)] flex items-center justify-center shrink-0 text-[var(--text-secondary)]">
                          {item.uploaded?.kind === 'video' ? (
                            <Film className="h-4 w-4" />
                          ) : item.uploaded?.kind === 'image' ? (
                            <ImageIcon className="h-4 w-4" />
                          ) : (
                            <FileText className="h-4 w-4" />
                          )}
                        </span>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-[var(--text-primary)] truncate">
                          {item.fileName}
                        </div>
                        {item.status === 'uploading' ? (
                          <div className="mt-1 space-y-1">
                            <div className="h-1 w-full rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] overflow-hidden">
                              <div
                                className="h-full bg-[var(--primary)]"
                                style={{ width: `${item.progress}%` }}
                              />
                            </div>
                            <div className="text-xs font-mono text-[var(--text-muted)] tabular-nums">
                              上传中 {item.progress}%
                            </div>
                          </div>
                        ) : item.status === 'error' ? (
                          <ErrorDetails key={item.error} raw={item.error ?? ''} fallback="附件上传失败。" />
                        ) : (
                          <div className="text-xs font-mono text-[var(--text-muted)] tabular-nums">
                            {formatFileSize(item.sizeBytes)}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => handleRemovePendingAttachment(item.localId)}
                        aria-label={`移除附件 ${item.fileName}`}
                        className="btn-icon h-7 w-7 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={CHAT_UPLOAD_ACCEPT}
                onChange={(e) => {
                  if (e.target.files) {
                    void handleFilesSelected(e.target.files);
                  }
                  e.target.value = '';
                }}
                className="hidden"
              />

              {pausedNotice && (
                <p
                  role="status"
                  data-composer-paused-notice="true"
                  className="px-4 pt-3 pb-1 text-sm text-[var(--text-secondary)]"
                >
                  {pausedNotice}
                </p>
              )}

              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                disabled={Boolean(pausedNotice)}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => {
                  if (pausedNotice) return;
                  const files = e.clipboardData?.files;
                  if (files && files.length > 0) {
                    e.preventDefault();
                    void handleFilesSelected(files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={
                  pausedNotice
                    ? ''
                    : petName
                      ? `和${petName}聊聊…`
                      : sessionIdentity.composerPlaceholder
                }
                className="w-full resize-none bg-transparent px-4 pt-3 md:pt-4 pb-1 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none leading-[var(--leading-copy)] min-h-[38px] md:min-h-[60px] max-h-[136px] overflow-y-auto disabled:opacity-60 disabled:cursor-not-allowed"
              />

              <div className="composer-actions px-3 md:px-4 pb-2 md:pb-3 pt-1 flex flex-wrap items-center gap-2">
                {!petName && <PersonaComposerSwitch currentMode={currentMode} onSwitch={handleSwitchMode} />}
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={
                      Boolean(pausedNotice) ||
                      pendingAttachments.filter((p) => p.status !== 'error').length >=
                        UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE
                    }
                    onClick={() => fileInputRef.current?.click()}
                    title={`上传图片/视频/文件（最多 ${UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE} 个）`}
                    aria-label="添加附件"
                    className="btn-icon ops-chat-pill h-9 w-9 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>
                  {isOpsSession && (
                    <button
                      type="button"
                      onClick={insertShellPrefix}
                      aria-label="/shell 命令"
                      title="/shell 命令"
                      className="composer-shell btn-secondary ops-chat-pill h-9 md:h-7 px-3 text-sm font-mono inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Terminal className="h-3 w-3 text-[var(--text-muted)]" />
                      <span>/shell</span>
                      <span className="hidden sm:inline">命令</span>
                    </button>
                  )}
                </div>

                <div className="ml-auto flex items-center gap-2 shrink-0">
                  {runningTask && (
                    <button
                      type="button"
                      onClick={() => void handleAbort(runningTask.id)}
                      className="composer-stop md:hidden btn-secondary ops-chat-pill h-9 px-3 text-sm inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      中止
                    </button>
                  )}
                  <span className="relative inline-flex shrink-0">
                    {sessionPersona === 'pet' && sendBurstId > 0 && (
                      <SendSparkles
                        burstId={sendBurstId}
                        onComplete={(id) => setSendBurstId((prev) => (prev === id ? 0 : prev))}
                      />
                    )}
                    <button
                      type="submit"
                      disabled={
                        Boolean(pausedNotice) ||
                        (!input.trim() && readyAttachments.length === 0) ||
                        sending ||
                        isUploadingAttachments
                      }
                      data-loading={sending || isUploadingAttachments ? 'true' : undefined}
                      data-send-bounce={sendFeedbackActive ? 'true' : undefined}
                      aria-label="发送"
                      className={`btn-primary ops-chat-pill h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer shrink-0 ${
                        sendFeedbackActive ? 'send-btn-bounce' : ''
                      }`}
                    >
                      <span>{isUploadingAttachments ? '上传中' : sending ? '发送中' : '发送'}</span>
                      {sending || isUploadingAttachments ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5" />}
                    </button>
                  </span>
                </div>
              </div>
            </form>
          </div>
          </div>

          {!petName && <OpsLivingPanel
            persona={sessionPersona}
            isActive={isActive}
            collapsed={opsLivingCollapsed}
            onCollapse={() => toggleOpsLivingPanel(true)}
            approvalSummary={approvalSummary}
            subscribeWs={subscribeWs}
            onJumpApprovals={() => onJumpApprovals?.()}
            onJumpOpsHealth={() => onNavigatePath('/ops#health')}
            onStageBoundsChange={onOpsStageBoundsChange}
          />}
        </div>
        </ChatImagePreviewContext.Provider>
      </div>

      <ImageLightbox image={lightboxImage} onClose={closeLightbox} />
    </div>
  );
}
