import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cpu,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { ApprovalDto, Attachment, MessageDto, SessionDto, TaskDto } from '@my-agent/shared';
import { api } from '../lib/api';
import {
  EMPTY_APPROVAL_SUMMARY,
  type PendingApprovalSummary,
} from '../lib/approvalSummary';
import {
  getStoredOpsLivingPanelCollapsed,
  setStoredOpsLivingPanelCollapsed,
} from '../lib/opsLivingPanel';
import {
  type OptimisticUserMessage,
  promoteOptimisticToPersisted,
  reconcileOptimisticWithPersisted,
} from '../lib/optimisticMessages';
import { getPersonaIdentity } from '../lib/persona';
import type { PetAvatarState } from '../lib/petState';
import type { AppTheme } from '../lib/theme';
import {
  CHAT_UPLOAD_ACCEPT,
  formatFileSize,
  UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE,
  validateClientChatFile,
} from '../lib/uploadValidation';
import type { WsSubscribeFn } from '../lib/ws';
import { ImageLightbox, MessageAttachmentsList } from './ChatAttachments';
import { SendSparkles } from './chat/SendSparkles';
import { CopyButton } from './CopyButton';
import { SegmentedBubbles, SegmentedMarkdown } from './MarkdownBody';
import { OpsLivingExpandButton, OpsLivingPanel } from './OpsLivingPanel';
import { SegmentedTabs } from './PageHeader';
import { PetAvatar } from './PetAvatar';
import type { StateBackgroundStageBounds } from './StateBackgroundPlayer';

interface ToolCallItem {
  tool: string;
  status: string;
  summary: string;
  input?: Record<string, unknown>;
  approval_id?: string;
}

interface ScrollAnchorSnapshot {
  msgId: string;
  offsetTopFromViewport: number;
  prevScrollHeight: number;
  prevScrollTop: number;
}

interface PendingComposerAttachment {
  localId: string;
  fileName: string;
  sizeBytes: number;
  previewUrl: string | null;
  progress: number;
  status: 'uploading' | 'ready' | 'error';
  error?: string;
  uploaded?: Attachment;
}

const LOAD_OLDER_THRESHOLD_PX = 96;
const BOTTOM_STICKY_THRESHOLD_PX = 80;
const INITIAL_SETTLE_WINDOW_MS = 800;

interface ChatViewProps {
  isActive?: boolean;
  subscribeWs: WsSubscribeFn;
  onJumpApprovals: (approvalId?: string) => void;
  onNavigatePath: (path: string) => void;
  onApprovalDecided: () => void;
  activeSessionId?: string;
  onActiveSessionIdChange?: (sessionId: string) => void;
  externalSessions?: SessionDto[];
  onSessionsSync?: (updater: SessionDto[] | ((prev: SessionDto[]) => SessionDto[])) => void;
  onChatModeChange?: (mode: 'main' | 'pet') => void;
  petState: PetAvatarState;
  sessionTurnAvatarState?: PetAvatarState | null;
  approvalSummary?: PendingApprovalSummary;
  draftReviewSignal?: number;
  onOpsStageBoundsChange?: (bounds: StateBackgroundStageBounds | null) => void;
  onUserMessageSent?: () => void;
  onActiveTaskDetected?: (task: TaskDto | null, sessionId: string) => void;
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function mergeSessionMessages(existing: MessageDto[], latest: MessageDto[]): MessageDto[] {
  if (existing.length === 0) return latest;
  if (latest.length === 0) return existing;
  const latestMap = new Map(latest.map((m) => [m.id, m]));
  const oldestLatestTs = latest[0]!.created_at;
  const preservedOlder = existing.filter(
    (m) => !latestMap.has(m.id) && m.created_at <= oldestLatestTs
  );
  return [...preservedOlder, ...latest];
}

function CollapsibleToolPill({
  tool,
  status,
  summary,
  detail,
  stepIndex,
}: {
  tool: string;
  status: string;
  summary: string;
  detail?: string;
  stepIndex?: number;
}) {
  const [open, setOpen] = useState(false);
  const isShell = tool === 'exec_shell' || tool === 'shell.exec';
  const rawDetailText = detail || summary;

  const statusTone =
    status === 'error'
      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
      : status === 'waiting_approval'
        ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
        : status === 'started'
          ? 'bg-[var(--primary-soft)] text-[var(--primary)]'
          : 'bg-[var(--success-soft)] text-[var(--success)]';

  const statusLabel =
    status === 'started'
      ? '执行中'
      : status === 'completed'
        ? '完成'
        : status === 'waiting_approval'
          ? '待审批'
          : '异常';

  return (
    <div className="rounded-[var(--radius-control)] bg-[var(--bg-surface)]/80 border border-[var(--border)] overflow-hidden max-w-full">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="btn-tactile w-full min-h-[40px] md:min-h-[34px] px-3 py-1.5 flex items-center gap-2 text-left text-xs hover:bg-[var(--bg-hover)] cursor-pointer"
      >
        {stepIndex !== undefined && (
          <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums shrink-0">
            {String(stepIndex).padStart(2, '0')}
          </span>
        )}
        {isShell ? (
          <Terminal className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        ) : (
          <Wrench className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        )}
        <span className="font-mono text-[11px] font-medium text-[var(--text-secondary)] shrink-0">
          {tool}
        </span>
        <span
          className={`text-[10px] font-medium px-1.5 py-0.5 rounded-[var(--radius-pill)] shrink-0 inline-flex items-center gap-1 ${statusTone}`}
        >
          {status === 'started' && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
          {statusLabel}
        </span>
        <span className="text-[11px] text-[var(--text-muted)] truncate flex-1 font-mono">
          {summary}
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        )}
      </button>

      {open && (
        <div className="p-2 pt-0">
          <div className="rounded-[var(--radius-control)] bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
            <div className="pl-3 pr-1 py-0.5 bg-[var(--terminal-header)] border-b border-[var(--terminal-border)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="h-2 w-2 rounded-full bg-[#D4564A]/80 shrink-0" />
                <span className="h-2 w-2 rounded-full bg-[#E5A93B]/80 shrink-0" />
                <span className="h-2 w-2 rounded-full bg-[#2A8556]/80 shrink-0" />
                <span className="ml-1.5 text-[10px] font-mono text-[var(--terminal-muted)] truncate">
                  {tool} · 输入与输出
                </span>
              </div>
              <CopyButton
                text={rawDetailText}
                label="复制详情"
                copiedLabel="已复制"
                variant="terminal"
                ariaLabel={`复制 ${tool} 工具详情`}
              />
            </div>
            <pre className="px-3.5 py-2.5 text-[11.5px] font-mono text-[var(--terminal-text)] whitespace-pre-wrap overflow-x-auto max-h-56 overflow-y-auto leading-relaxed">
              {rawDetailText}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

function ProcessStepsSection({
  tools,
  shellOutput,
  interimNotes,
  keyPrefix,
}: {
  tools: ToolCallItem[];
  shellOutput?: { command: string; output: string } | null;
  interimNotes?: string[];
  keyPrefix: string;
}) {
  const totalSteps = tools.length + (shellOutput ? 1 : 0);
  if (totalSteps === 0 && (!interimNotes || interimNotes.length === 0)) return null;

  const hasRunning = tools.some((t) => t.status === 'started');
  const hasWaiting = tools.some((t) => t.status === 'waiting_approval');
  const hasError = tools.some((t) => t.status === 'error');

  const summaryBadge = hasRunning
    ? { label: '执行中…', tone: 'bg-[var(--primary-soft)] text-[var(--primary)]' }
    : hasWaiting
      ? { label: '待审批', tone: 'bg-[var(--warning-soft)] text-[var(--warning)]' }
      : hasError
        ? { label: '含异常', tone: 'bg-[var(--danger-soft)] text-[var(--danger)]' }
        : { label: '已完成', tone: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]' };

  return (
    <div className="w-full max-w-[92%] md:max-w-[88%] rounded-[var(--radius-card)] bg-[var(--bg-soft)]/90 border border-[var(--border)] px-3 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-1.5 text-[var(--text-secondary)] font-medium min-w-0">
          <Layers className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
          <span>执行过程</span>
          {totalSteps > 0 && (
            <span className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
              · {totalSteps} 步
            </span>
          )}
        </div>
        <span
          className={`px-2 py-0.5 rounded-[var(--radius-pill)] text-[10px] font-medium shrink-0 inline-flex items-center gap-1 ${summaryBadge.tone}`}
        >
          {hasRunning && <Loader2 className="h-2.5 w-2.5 animate-spin" />}
          {summaryBadge.label}
        </span>
      </div>

      {interimNotes && interimNotes.length > 0 && (
        <div className="space-y-1">
          {interimNotes.map((note, idx) => (
            <p
              key={`${keyPrefix}-note-${idx}`}
              className="text-[12px] text-[var(--text-secondary)] leading-relaxed px-2.5 py-1.5 rounded-[var(--radius-control)] bg-[var(--bg-surface)]/60 border border-[var(--border)]/70 whitespace-pre-wrap break-words"
            >
              {note}
            </p>
          ))}
        </div>
      )}

      {totalSteps > 0 && (
        <div className="space-y-1.5">
          {tools.map((t, idx) => (
            <CollapsibleToolPill
              key={`${keyPrefix}-tool-${idx}`}
              stepIndex={idx + 1}
              tool={t.tool}
              status={t.status}
              summary={t.summary}
              detail={
                t.input
                  ? `${JSON.stringify(t.input, null, 2)}\n\n→ ${t.summary}`
                  : t.summary
              }
            />
          ))}
          {shellOutput && (
            <CollapsibleToolPill
              stepIndex={tools.length + 1}
              tool="exec_shell"
              status="completed"
              summary={`$ ${shellOutput.command}`}
              detail={shellOutput.output}
            />
          )}
        </div>
      )}
    </div>
  );
}

function ChatHistorySkeleton() {
  return (
    <div className="space-y-4 py-4" aria-label="正在加载对话历史">
      <div className="flex justify-end">
        <div className="skeleton h-10 w-56 rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)]" />
      </div>
      <div className="flex items-start gap-2.5">
        <div className="skeleton h-7 w-7 rounded-full shrink-0 mt-1" />
        <div className="space-y-2 flex-1 max-w-md">
          <div className="skeleton h-20 w-full rounded-[var(--radius-bubble)] rounded-tl-[var(--radius-bubble-tail)]" />
        </div>
      </div>
      <div className="flex justify-end">
        <div className="skeleton h-9 w-40 rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)]" />
      </div>
    </div>
  );
}

export function ChatView({
  isActive = true,
  subscribeWs,
  onJumpApprovals,
  onNavigatePath,
  onApprovalDecided,
  activeSessionId,
  onActiveSessionIdChange,
  externalSessions,
  onSessionsSync,
  onChatModeChange,
  petState,
  sessionTurnAvatarState = null,
  approvalSummary = EMPTY_APPROVAL_SUMMARY,
  draftReviewSignal = 0,
  onOpsStageBoundsChange,
  onUserMessageSent,
  onActiveTaskDetected,
}: ChatViewProps) {
  const [localSessions, setLocalSessions] = useState<SessionDto[]>([]);
  const sessions = externalSessions && externalSessions.length > 0 ? externalSessions : localSessions;
  const updateSessions = useCallback(
    (list: SessionDto[]) => {
      setLocalSessions(list);
      onSessionsSync?.(list);
    },
    [onSessionsSync]
  );
  const [internalActiveId, setInternalActiveId] = useState<string>(activeSessionId ?? '');
  const activeId = activeSessionId || internalActiveId;
  const setActiveId = useCallback(
    (next: string | ((prev: string) => string)) => {
      setInternalActiveId((prev) => {
        const resolved = typeof next === 'function' ? next(activeSessionId || prev) : next;
        onActiveSessionIdChange?.(resolved);
        return resolved;
      });
    },
    [activeSessionId, onActiveSessionIdChange]
  );

  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showSessionsDrawer, setShowSessionsDrawer] = useState(false);
  const [opsLivingCollapsed, setOpsLivingCollapsed] = useState(getStoredOpsLivingPanelCollapsed);
  const toggleOpsLivingPanel = useCallback((next: boolean) => {
    setOpsLivingCollapsed(next);
    setStoredOpsLivingPanelCollapsed(next);
  }, []);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [optimisticMessages, setOptimisticMessages] = useState<OptimisticUserMessage[]>([]);
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [sessionApprovals, setSessionApprovals] = useState<ApprovalDto[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [hasUnreadNew, setHasUnreadNew] = useState(false);
  const [streamDraft, setStreamDraft] = useState('');
  const [liveInterimNotes, setLiveInterimNotes] = useState<string[]>([]);
  const [liveTools, setLiveTools] = useState<ToolCallItem[]>([]);
  const [liveShell, setLiveShell] = useState<{ command: string; output: string } | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [continuingId, setContinuingId] = useState<string | null>(null);
  const [modeToast, setModeToast] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingComposerAttachment[]>([]);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; name: string } | null>(null);
  // Tracks IDs of non-streamed brand-new assistant messages eligible for bubble entrance animation (never set for history)
  const [animatedMsgIds, setAnimatedMsgIds] = useState<Set<string>>(() => new Set());
  const [sendBurstId, setSendBurstId] = useState(0);
  const [sendFeedbackActive, setSendFeedbackActive] = useState(false);
  const sendFeedbackTimerRef = useRef<number | null>(null);
  const sendBurstSeqRef = useRef(0);

  const streamDraftRef = useRef('');
  const pendingDeltaRef = useRef('');
  const deltaRafRef = useRef<number | null>(null);
  const hadLiveStreamRef = useRef(false);
  const activeIdRef = useRef(activeId);
  const optimisticSeqRef = useRef(0);

  const resetPendingDelta = useCallback(() => {
    pendingDeltaRef.current = '';
    if (deltaRafRef.current !== null) {
      window.cancelAnimationFrame(deltaRafRef.current);
      deltaRafRef.current = null;
    }
  }, []);

  const flushPendingDelta = useCallback(() => {
    if (deltaRafRef.current !== null) {
      window.cancelAnimationFrame(deltaRafRef.current);
      deltaRafRef.current = null;
    }
    const chunk = pendingDeltaRef.current;
    if (!chunk) return;
    pendingDeltaRef.current = '';
    setStreamDraft((prev) => {
      const next = prev + chunk;
      streamDraftRef.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);

  const toastTimerRef = useRef<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());

  // Instant-anchoring & history-preservation refs (zero smooth animation)
  const pendingInitialAnchorRef = useRef(true);
  const anchorSettleUntilRef = useRef(0);
  const isAtBottomRef = useRef(true);
  const userScrolledAwayRef = useRef(false);
  const forceScrollBottomRef = useRef(false);
  const loadingOlderRef = useRef(false);
  const prependingAnchorRef = useRef<ScrollAnchorSnapshot | null>(null);
  const prevTailSigRef = useRef<string>('');
  const savedScrollTopRef = useRef<number | null>(null);
  const prevIsActiveRef = useRef(isActive);

  const scrollToBottomInstant = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, []);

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
    const urls = previewUrlsRef.current;
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (deltaRafRef.current !== null) {
        window.cancelAnimationFrame(deltaRafRef.current);
        deltaRafRef.current = null;
      }
      for (const u of urls) {
        URL.revokeObjectURL(u);
      }
      urls.clear();
    };
  }, []);

  const showToast = (msg: string) => {
    setModeToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setModeToast(null), 2400);
  };

  const reloadSessionData = useCallback(
    async (sid: string, options: { replace?: boolean; clearLive?: boolean } = {}) => {
      if (!sid) return;
      const data = await api.getSessionMessages(sid, 30);
      if (activeIdRef.current !== sid) return;
      const wasStreamingLive = hadLiveStreamRef.current;
      if (options.replace) {
        setMessages(data.messages);
        setHasMore(data.messages.length >= 30);
      } else {
        setMessages((prev) => {
          const prevIds = new Set(prev.map((m) => m.id));
          const merged = mergeSessionMessages(prev, data.messages);
          // Only animate brand-new non-streamed assistant replies (streamed bubbles already entered live)
          if (!wasStreamingLive) {
            const newlyArrivedAssistantIds = data.messages
              .filter((m) => m.role !== 'user' && !prevIds.has(m.id))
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
      setTasks(data.tasks);
      setSessionApprovals(data.approvals);
      if (options.clearLive !== false) {
        resetPendingDelta();
        hadLiveStreamRef.current = false;
        streamDraftRef.current = '';
        setStreamDraft('');
        setLiveInterimNotes([]);
        setLiveTools([]);
        setLiveShell(null);
      }
    },
    [resetPendingDelta]
  );

  useEffect(() => {
    let cancelled = false;
    api
      .listSessions()
      .then((list) => {
        if (cancelled) return;
        updateSessions(list);
        if (list.length > 0) {
          setActiveId((prev) =>
            prev && list.some((s) => s.id === prev) ? prev : list[0]!.id
          );
        } else {
          setLoadingMessages(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadingMessages(false);
      })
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
    pendingInitialAnchorRef.current = true;
    userScrolledAwayRef.current = false;
    isAtBottomRef.current = true;
    savedScrollTopRef.current = null;
    prependingAnchorRef.current = null;
    loadingOlderRef.current = false;
    prevTailSigRef.current = '';

    Promise.resolve()
      .then(() => {
        if (!cancelled) {
          setLoadingMessages(true);
          setHasUnreadNew(false);
          setLoadingOlder(false);
        }
        return api.getSessionMessages(activeId, 30);
      })
      .then((data) => {
        if (cancelled) return;
        setLocalSessions((prev) =>
          prev.some((s) => s.id === data.session.id) ? prev : [data.session, ...prev]
        );
        onSessionsSync?.((prev) =>
          prev.some((s) => s.id === data.session.id) ? prev : [data.session, ...prev]
        );
        setMessages(data.messages);
        setOptimisticMessages((prev) =>
          reconcileOptimisticWithPersisted(prev, data.messages, activeId)
        );
        setTasks(data.tasks);
        setSessionApprovals(data.approvals);
        setHasMore(data.messages.length >= 30);
        setAnimatedMsgIds(new Set());
        resetPendingDelta();
        hadLiveStreamRef.current = false;
        streamDraftRef.current = '';
        setStreamDraft('');
        setLiveInterimNotes([]);
        setLiveTools([]);
        setLiveShell(null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingMessages(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, onSessionsSync, resetPendingDelta]);

  const activeSession = sessions.find((s) => s.id === activeId);
  const currentMode: 'main' | 'pet' = activeSession?.kind === 'pet' ? 'pet' : 'main';
  const runningTask = tasks.find((t) => t.status === 'RUNNING' || t.status === 'PENDING') ?? null;
  const activeTurnTask =
    runningTask ?? tasks.find((t) => t.status === 'WAITING_APPROVAL') ?? null;
  const waitingContinueTask = tasks[0]?.status === 'WAITING_CONTINUE' ? tasks[0] : null;
  const pendingInlineApprovals = sessionApprovals.filter((a) => a.status === 'PENDING');

  // Notify App.tsx whenever active session mode resolves/changes
  useEffect(() => {
    if (!activeSession) return;
    onChatModeChange?.(activeSession.kind === 'pet' ? 'pet' : 'main');
  }, [activeSession, onChatModeChange]);

  // Report live active server task back to App.tsx turn state machine
  useEffect(() => {
    onActiveTaskDetected?.(activeTurnTask, activeId);
  }, [activeTurnTask, activeId, onActiveTaskDetected]);

  useEffect(() => {
    return subscribeWs((event) => {
      if (event.type === 'chat.delta' && event.payload.session_id === activeId) {
        hadLiveStreamRef.current = true;
        const isFirstChunk = !streamDraftRef.current && !pendingDeltaRef.current;
        pendingDeltaRef.current += event.payload.delta_text;
        if (isFirstChunk) {
          flushPendingDelta();
        } else if (deltaRafRef.current === null) {
          deltaRafRef.current = window.requestAnimationFrame(flushPendingDelta);
        }
      } else if (event.type === 'chat.tool_call' && event.payload.session_id === activeId) {
        if (event.payload.status === 'started') {
          const combined = (streamDraftRef.current + pendingDeltaRef.current).trim();
          resetPendingDelta();
          if (combined) {
            streamDraftRef.current = '';
            setStreamDraft('');
            setLiveInterimNotes((prev) => [...prev, combined]);
          }
        }
        setLiveTools((prev) => {
          const incoming: ToolCallItem = {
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
          command: event.payload.command,
          output: `${prev?.output ?? ''}${event.payload.chunk}`.slice(-6000),
        }));
      } else if (event.type === 'approval.created') {
        if (activeId) void reloadSessionData(activeId);
      } else if (event.type === 'task.status' && event.payload.session_id === activeId) {
        if (
          [
            'COMPLETED',
            'FAILED',
            'ABORTED',
            'WAITING_APPROVAL',
            'WAITING_CONTINUE',
          ].includes(event.payload.status)
        ) {
          void reloadSessionData(activeId);
        } else {
          setTasks((prev) => {
            const idx = prev.findIndex((t) => t.id === event.payload.task_id);
            if (idx === -1) return prev;
            const copy = [...prev];
            copy[idx] = {
              ...copy[idx]!,
              status: event.payload.status,
              step_count: event.payload.step,
            };
            return copy;
          });
        }
      }
    });
  }, [activeId, flushPendingDelta, reloadSessionData, resetPendingDelta, subscribeWs]);

  const activeOptimisticMessages = optimisticMessages.filter((m) => m.sessionId === activeId);
  const isLoading = loadingInitial || loadingMessages;

  // Synchronous pre-paint layout effect:
  // 1) Initial / session-switch instant bottom anchoring (first frame, zero animation)
  // 2) Prepending older history -> exact scrollTop compensation on first visible message anchor
  // 3) Incoming new message/stream -> stay anchored if at bottom/self-sent, else show "有新消息 ↓" pill
  useLayoutEffect(() => {
    if (isLoading) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    const latestMsgId = messages.length > 0 ? messages[messages.length - 1]!.id : '';
    const optimisticSig = activeOptimisticMessages
      .map((m) => `${m.localId}:${m.status}`)
      .join(',');
    const liveToolsSig = liveTools.map((t) => `${t.tool}:${t.status}`).join(',');
    const tailSig = `${latestMsgId}|${optimisticSig}|${streamDraft.length}|${liveInterimNotes.length}|${liveToolsSig}|${pendingInlineApprovals.length}|${liveShell?.output.length ?? 0}|${sessionTurnAvatarState ?? ''}`;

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
      isAtBottomRef.current = checkIsNearBottom(container);
      prevTailSigRef.current = tailSig;
      return;
    }

    // Case 2: First frame after entering / switching session -> instantaneous anchor to bottom
    if (pendingInitialAnchorRef.current) {
      pendingInitialAnchorRef.current = false;
      scrollToBottomInstant();
      isAtBottomRef.current = true;
      userScrolledAwayRef.current = false;
      anchorSettleUntilRef.current = Date.now() + INITIAL_SETTLE_WINDOW_MS;
      prevTailSigRef.current = tailSig;
      return;
    }

    // Case 3: New content arrived at tail
    const tailChanged = tailSig !== prevTailSigRef.current;
    prevTailSigRef.current = tailSig;
    if (!tailChanged) return;

    if (forceScrollBottomRef.current || isAtBottomRef.current) {
      forceScrollBottomRef.current = false;
      scrollToBottomInstant();
      isAtBottomRef.current = true;
      setHasUnreadNew(false);
    } else {
      // User is reading history: NEVER yank viewport back to bottom
      setHasUnreadNew(true);
    }
  }, [
    isLoading,
    messages,
    activeOptimisticMessages,
    streamDraft,
    liveInterimNotes,
    liveTools,
    liveShell,
    pendingInlineApprovals.length,
    sessionTurnAvatarState,
    checkIsNearBottom,
    scrollToBottomInstant,
  ]);

  // Secondary non-animated correction when images or markdown blocks expand asynchronously
  useEffect(() => {
    const contentEl = contentRef.current;
    const containerEl = scrollContainerRef.current;
    if (!contentEl || !containerEl) return;

    const maybeReanchorSilent = () => {
      if (prependingAnchorRef.current || loadingOlderRef.current) return;
      const withinSettleWindow =
        Date.now() <= anchorSettleUntilRef.current && !userScrolledAwayRef.current;
      if (isAtBottomRef.current || withinSettleWindow) {
        scrollToBottomInstant();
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
  }, [scrollToBottomInstant]);

  const handleLoadOlder = useCallback(async () => {
    if (!activeId || messages.length === 0 || loadingOlderRef.current || !hasMore) return;
    const oldest = messages[0]!;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const data = await api.getSessionMessages(activeId, 30, oldest.id);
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
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [activeId, captureFirstVisibleAnchor, hasMore, messages]);

  const handleMessageScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    savedScrollTopRef.current = el.scrollTop;
    const nearBottom = checkIsNearBottom(el);
    isAtBottomRef.current = nearBottom;
    if (nearBottom) {
      userScrolledAwayRef.current = false;
      if (hasUnreadNew) setHasUnreadNew(false);
    } else {
      userScrolledAwayRef.current = true;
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
  }, [checkIsNearBottom, handleLoadOlder, hasMore, hasUnreadNew, isLoading, messages.length]);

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
    userScrolledAwayRef.current = false;
    isAtBottomRef.current = true;
    setHasUnreadNew(false);
    scrollToBottomInstant();
  };

  const mainSession = sessions.find((s) => s.kind === 'main');
  const petSession = sessions.find((s) => s.kind === 'pet');

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploadNotice(null);

    const activeCount = pendingAttachments.filter((p) => p.status !== 'error').length;
    const remainingSlots = UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE - activeCount;
    if (remainingSlots <= 0) {
      setUploadNotice(`单条消息最多附带 ${UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE} 个附件。`);
      return;
    }

    const accepted = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      setUploadNotice(
        `单条消息最多 ${UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE} 个附件，已自动选取前 ${remainingSlots} 个。`
      );
    }

    for (const file of accepted) {
      const check = validateClientChatFile(file);
      if (!check.ok) {
        setUploadNotice(check.error);
        continue;
      }

      const localId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const isImg =
        file.type.startsWith('image/') &&
        !file.name.toLowerCase().endsWith('.svg') &&
        !file.type.includes('svg');
      const previewUrl = isImg ? URL.createObjectURL(file) : null;
      if (previewUrl) previewUrlsRef.current.add(previewUrl);

      setPendingAttachments((prev) => [
        ...prev,
        {
          localId,
          fileName: file.name,
          sizeBytes: file.size,
          previewUrl,
          progress: 2,
          status: 'uploading',
        },
      ]);

      void api
        .uploadFile(file, {
          purpose: 'chat',
          sessionId: activeId || undefined,
          onProgress: (pct) => {
            setPendingAttachments((prev) =>
              prev.map((item) =>
                item.localId === localId ? { ...item, progress: pct } : item
              )
            );
          },
        })
        .then((uploaded) => {
          const att: Attachment = {
            id: uploaded.id,
            kind: uploaded.kind,
            name: uploaded.name,
            mime_type: uploaded.mime_type,
            size_bytes: uploaded.size_bytes,
            path: uploaded.path,
            url: uploaded.url,
            created_at: uploaded.created_at,
          };
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.localId === localId
                ? { ...item, progress: 100, status: 'ready', uploaded: att }
                : item
            )
          );
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : '上传失败';
          setUploadNotice(message);
          setPendingAttachments((prev) =>
            prev.map((item) =>
              item.localId === localId ? { ...item, status: 'error', error: message } : item
            )
          );
        });
    }
  };

  const handleRemovePendingAttachment = (localId: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((p) => p.localId === localId);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
        previewUrlsRef.current.delete(target.previewUrl);
      }
      return prev.filter((p) => p.localId !== localId);
    });
  };

  const isUploadingAttachments = pendingAttachments.some((p) => p.status === 'uploading');
  const readyAttachments = pendingAttachments
    .filter((p): p is PendingComposerAttachment & { uploaded: Attachment } => p.status === 'ready' && Boolean(p.uploaded))
    .map((p) => p.uploaded);

  const dispatchOptimisticMessage = async (opt: OptimisticUserMessage) => {
    try {
      const sent = await api.sendMessage(opt.sessionId, opt.content, opt.attachments);
      // Reconcile immediately: replace temporary optimistic bubble with canonical server message_id (zero duplicates)
      setOptimisticMessages((prev) => prev.filter((item) => item.localId !== opt.localId));
      if (activeIdRef.current === opt.sessionId) {
        const confirmed = promoteOptimisticToPersisted(opt, sent.message_id);
        setMessages((prev) =>
          prev.some((m) => m.id === confirmed.id) ? prev : [...prev, confirmed]
        );
      }
      onUserMessageSent?.();
      // Non-blocking background sync for task/approval metadata without wiping active live stream
      void reloadSessionData(opt.sessionId, { clearLive: false }).catch(() => {});
    } catch (err) {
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
    if (sendFeedbackTimerRef.current !== null) window.clearTimeout(sendFeedbackTimerRef.current);
    const nextBurstId = ++sendBurstSeqRef.current;
    setSendFeedbackActive(false);
    window.requestAnimationFrame(() => {
      setSendFeedbackActive(true);
      if (currentMode === 'pet') setSendBurstId(nextBurstId);
    });
    sendFeedbackTimerRef.current = window.setTimeout(() => setSendFeedbackActive(false), 340);
    if (textOverride === undefined) {
      setInput('');
      for (const item of pendingAttachments) {
        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
          previewUrlsRef.current.delete(item.previewUrl);
        }
      }
      setPendingAttachments([]);
    }
    resetPendingDelta();
    hadLiveStreamRef.current = false;
    streamDraftRef.current = '';
    setStreamDraft('');
    setLiveInterimNotes([]);
    setLiveTools([]);
    setLiveShell(null);

    // Optimistic render on frame 0 (zero network wait) & snap instantaneously to bottom
    forceScrollBottomRef.current = true;
    isAtBottomRef.current = true;
    userScrolledAwayRef.current = false;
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
    userScrolledAwayRef.current = false;
    await dispatchOptimisticMessage(retrying);
  };

  const handleDismissOptimistic = (localId: string) => {
    setOptimisticMessages((prev) => prev.filter((item) => item.localId !== localId));
  };

  const handleInlineDecision = async (approvalId: string, decision: 'approve' | 'reject') => {
    setDecidingId(approvalId);
    try {
      await api.decideApproval(approvalId, { decision });
      onApprovalDecided();
      await reloadSessionData(activeId);
    } finally {
      setDecidingId(null);
    }
  };

  const handleCreateSession = async (kind: 'main' | 'pet') => {
    const created = await api.createSession(
      kind,
      getPersonaIdentity(kind === 'pet' ? 'pet' : 'ops').newSessionTitle
    );
    const list = await api.listSessions();
    updateSessions(list);
    setActiveId(created.id);
    setShowSessionsDrawer(false);
  };

  const handleSwitchMode = async (kind: 'main' | 'pet') => {
    if (kind === currentMode) return;
    const target = kind === 'main' ? mainSession : petSession;
    if (target) {
      setActiveId(target.id);
    } else {
      await handleCreateSession(kind);
    }
    showToast(
      kind === 'pet'
        ? '已切换至营业模式：写文案、回评论（隔离主机权限）'
        : '已切换至运维模式：管主机、查日志、跑命令'
    );
  };

  const handleAbort = async (taskId: string) => {
    await api.abortTask(taskId);
    await reloadSessionData(activeId);
  };

  const handleContinueTask = async (taskId: string) => {
    setContinuingId(taskId);
    resetPendingDelta();
    hadLiveStreamRef.current = false;
    streamDraftRef.current = '';
    setStreamDraft('');
    setLiveInterimNotes([]);
    setLiveTools([]);
    setLiveShell(null);
    forceScrollBottomRef.current = true;
    isAtBottomRef.current = true;
    userScrolledAwayRef.current = false;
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
    textareaRef.current?.focus();
  };

  // Auto-grow compact composer textarea from 1 line on mobile (capped cleanly at 136px)
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`;
  }, [input]);

  const chatPersona: AppTheme = currentMode === 'pet' ? 'pet' : 'ops';
  const chatIdentity = getPersonaIdentity(chatPersona);

  return (
    <div className="h-full flex overflow-hidden relative">
      {/* Mode Switch Toast */}
      {modeToast && (
        <div
          role="status"
          className="fixed top-16 left-1/2 -translate-x-1/2 z-40 rounded-[var(--radius-pill)] bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] px-4 py-1.5 text-xs font-medium shadow-lg max-w-[90vw] truncate"
        >
          {modeToast}
        </div>
      )}

      {/* Desktop Collapsible Session List Drawer (mobile uses unified MobileSidebarDrawer) */}
      {showSessionsDrawer && (
        <aside className="hidden md:flex w-64 shrink-0 border-r border-[var(--border)] app-sidebar-surface flex-col">
          <div className="h-12 px-3.5 border-b border-[var(--border)] flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">全部会话</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleCreateSession('main')}
                className="btn-secondary h-10 md:h-7 px-3 md:px-2.5 text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                运维
              </button>
              <button
                type="button"
                onClick={() => void handleCreateSession('pet')}
                className="btn-secondary h-10 md:h-7 px-3 md:px-2.5 text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="h-3 w-3" />
                营业
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            {sessions.map((s) => {
              const active = s.id === activeId;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setActiveId(s.id);
                    setShowSessionsDrawer(false);
                  }}
                  className={`btn-tactile w-full min-h-[42px] md:min-h-[36px] text-left px-3 py-2 rounded-[var(--radius-control)] border cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] shadow-sm font-semibold'
                      : 'border-transparent hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs truncate">{s.title}</span>
                    <span className="text-[10px] px-1.5 py-0.2 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                      {s.kind === 'pet' ? '营业' : s.kind === 'subagent' ? '后台' : '运维'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>
      )}

      {/* Main Chat Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Desktop Top Mode Bar + All Sessions Trigger (mobile moves sessions & mode into MobileSidebarDrawer) */}
        <div className="hidden md:flex px-4 md:px-6 py-2.5 border-b border-[var(--border)] bg-[var(--bg-bar)] backdrop-blur-sm flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setShowSessionsDrawer((v) => !v)}
              className={`btn-tactile h-10 md:h-8 px-3 rounded-[var(--radius-pill)] text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer ${
                showSessionsDrawer
                  ? 'bg-[var(--bg-active-pill)] border-[var(--bg-active-pill)] text-[var(--text-active-pill)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span>全部会话</span>
              <span
                className={`font-mono text-[10.5px] tabular-nums ${
                  showSessionsDrawer ? 'opacity-80' : 'text-[var(--text-muted)]'
                }`}
              >
                {loadingInitial ? '…' : sessions.length}
              </span>
            </button>

            <SegmentedTabs
              size="sm"
              activeKey={currentMode}
              onChange={(key) => void handleSwitchMode(key)}
              items={[
                {
                  key: 'main',
                  label: '运维模式',
                  icon: <Cpu className="h-3.5 w-3.5" />,
                },
                {
                  key: 'pet',
                  label: '营业模式',
                  icon: <Sparkles className="h-3.5 w-3.5" />,
                },
              ]}
            />

            <span className="hidden lg:inline text-xs text-[var(--text-secondary)] truncate">
              {currentMode === 'pet'
                ? '营业：写社媒文案、回外网评论（物理隔离主机权限）'
                : '运维：管主机、查日志、跑命令（高危操作自动送审）'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {runningTask && (
              <button
                type="button"
                onClick={() => void handleAbort(runningTask.id)}
                className="btn-danger-outline h-10 md:h-8 px-3 text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                中止任务 ({runningTask.step_count}/{runningTask.max_steps})
              </button>
            )}
            {currentMode === 'main' && opsLivingCollapsed && (
              <OpsLivingExpandButton onExpand={() => toggleOpsLivingPanel(false)} />
            )}
          </div>
        </div>

        {/* Desktop Permanent Hero Mascot Strip on Pet Persona Chat Header (mobile keeps only top bar + messages + composer) */}
        {currentMode === 'pet' && (
          <div className="hidden md:block px-4 md:px-6 py-2 border-b border-[var(--border)] bg-[var(--bg-bar)] backdrop-blur-sm shrink-0">
            <div className="max-w-3xl mx-auto flex items-center gap-3 min-w-0">
              <PetAvatar persona="pet" variant="hero" size="md" interactive state={petState} />
              <div className="min-w-0 flex-1">
                <span className="text-[13.5px] font-bold text-[var(--text-primary)]">
                  抠抠 · Coco
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Content Pane: Desktop Ops horizontal split (left workspace + right living zone); mobile & Pet remain single column */}
        <div className="relative flex-1 min-h-0 flex flex-row overflow-hidden">
          <div
            data-ops-chat-pane={currentMode === 'main' ? (opsLivingCollapsed ? 'expanded' : 'split') : 'pet'}
            className={`relative min-w-0 min-h-0 flex flex-col overflow-hidden ${
              currentMode === 'main'
                ? `w-full lg:shrink-0 lg:border-r lg:transition-[width,border-color] lg:duration-[var(--motion-duration-panel)] lg:ease-[var(--motion-ease-signature)] motion-reduce:transition-none ${
                    opsLivingCollapsed
                      ? 'lg:w-full lg:border-transparent'
                      : 'lg:w-[min(760px,55%)] lg:border-[var(--border)]/50'
                  }`
                : 'flex-1'
            }`}
          >

          {/* Message Stream Container (relative wrapper for floating "有新消息 ↓" pill) */}
          <div className="relative z-10 flex-1 min-h-0 flex flex-col">
            <div
              ref={scrollContainerRef}
              onScroll={handleMessageScroll}
              className="flex-1 overflow-y-auto px-4 md:px-6 py-4 flex flex-col"
            >
              <div
                ref={contentRef}
                className={`w-full mx-auto flex-1 flex flex-col justify-end space-y-4 lg:transition-[max-width] lg:duration-[var(--motion-duration-panel)] lg:ease-[var(--motion-ease-signature)] motion-reduce:transition-none ${
                  currentMode === 'main' && opsLivingCollapsed ? 'max-w-3xl lg:max-w-4xl' : 'max-w-3xl'
                }`}
              >
                {hasMore && !isLoading && (
                  <div className="flex justify-center pb-1">
                    <button
                      type="button"
                      disabled={loadingOlder}
                      data-loading={loadingOlder ? 'true' : undefined}
                      onClick={() => void handleLoadOlder()}
                      className="btn-secondary inline-flex items-center gap-1.5 px-4 py-1.5 text-xs cursor-pointer"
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

                {isLoading && <ChatHistorySkeleton />}

                {!isLoading &&
                  messages.length === 0 &&
                  activeOptimisticMessages.length === 0 &&
                  !streamDraft &&
                  liveTools.length === 0 &&
                  !liveShell &&
                  sessionTurnAvatarState !== 'awake' &&
                  sessionTurnAvatarState !== 'thinking' && (
                  <div
                    className="my-auto py-8 px-4 rounded-[var(--radius-card-lg)] flex flex-col items-center text-center"
                    style={{ backgroundImage: 'var(--deco-warm-empty-halo)' }}
                  >
                    <PetAvatar
                      persona={chatPersona}
                      variant="hero"
                      size="lg"
                      interactive
                      state={petState}
                    />
                    <h2 className="mt-4 text-[18px] font-bold text-[var(--text-primary)]">
                      {chatIdentity.readyHeadline}
                    </h2>
                    <p className="mt-1.5 text-[13px] text-[var(--text-secondary)] max-w-md">
                      {currentMode === 'pet'
                        ? '当前处于隔离营业模式，只读人设与接单名片，绝不碰主机配置。'
                        : '可以直接聊天排障，或点击下面快捷示例快速体验。'}
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 mt-5">
                      <button
                        type="button"
                        onClick={() => void handleSend('/shell echo ok')}
                        className="btn-secondary px-4 py-2 text-xs cursor-pointer"
                      >
                        试试本机终端
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleSend(
                            '/shell echo "/etc/ssh/sshd_config" | Out-Null; echo "L3_APPROVED"'
                          )
                        }
                        className="btn-secondary px-4 py-2 text-xs cursor-pointer"
                      >
                        触发 L3 审批卡片
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSend('帮我去发个广子吐槽我一下')}
                        className="btn-secondary px-4 py-2 text-xs cursor-pointer"
                      >
                        写一条吐槽软广
                      </button>
                    </div>
                  </div>
                )}

                {!isLoading &&
                  messages.map((m, msgIndex) => {
                    const isUser = m.role === 'user';
                    const isNewlyAnimated = animatedMsgIds.has(m.id);
                    const isLatestAssistant = msgIndex === messages.length - 1 && !isUser;
                    const msgAvatarState: PetAvatarState =
                      isLatestAssistant &&
                      (sessionTurnAvatarState === 'alert' ||
                        sessionTurnAvatarState === 'waiting_approval')
                        ? sessionTurnAvatarState
                        : 'idle';
                    const subagentMatch =
                      !isUser &&
                      m.content.match(/^\[后台任务\s+([^\s]+)\s+\(([^)]+)\)\]\s*([\s\S]*)$/);
                    const persistedTools = Array.isArray(m.tool_calls)
                      ? (m.tool_calls as ToolCallItem[])
                      : [];

                    if (subagentMatch) {
                      const [, taskId, status, body] = subagentMatch;
                      return (
                        <div key={m.id} data-msg-id={m.id} className="flex items-start gap-2.5">
                          <PetAvatar
                            persona={chatPersona}
                            variant="badge"
                            size="xs"
                            state={msgAvatarState}
                            className="mt-1"
                          />
                          <div className="flex-1 min-w-0 flex flex-col items-start gap-1.5">
                            <div
                              className={`w-full max-w-[92%] md:max-w-[88%] muse-card-soft border-l-4 border-l-[var(--primary)] px-4 py-3 space-y-2 ${
                                isNewlyAnimated ? 'msg-assistant-enter' : ''
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-semibold text-[var(--text-primary)]">
                                  后台分身回报
                                </span>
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
                              <span className="text-[11px] font-mono text-[var(--text-secondary)]">
                                {formatTime(m.created_at)}
                              </span>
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
                        <div
                          key={m.id}
                          data-msg-id={m.id}
                          className="flex flex-col items-end gap-1.5"
                        >
                          {msgAttachments.length > 0 && (
                            <MessageAttachmentsList
                              attachments={msgAttachments}
                              align="end"
                              onOpenLightbox={(src, name) => setLightboxImage({ src, name })}
                            />
                          )}
                          {m.content.trim().length > 0 && (
                            <div className="max-w-[85%] rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)] bg-[var(--bg-user-bubble)] border border-[var(--border-user-bubble)] px-4 py-2.5 text-[14px] leading-[1.65] text-[var(--text-primary)] whitespace-pre-wrap break-words">
                              {m.content}
                            </div>
                          )}
                          <span className="text-[11px] font-mono text-[var(--text-secondary)] px-1.5">
                            {formatTime(m.created_at)}
                          </span>
                        </div>
                      );
                    }

                    const isGroupedAssistantReply =
                      m.role === 'assistant' && activeSession?.kind !== 'subagent';

                    if (!isGroupedAssistantReply) {
                      return (
                        <div key={m.id} data-msg-id={m.id} className="flex items-start gap-2.5">
                          <PetAvatar
                            persona={chatPersona}
                            variant="badge"
                            size="xs"
                            state={msgAvatarState}
                            className="mt-1"
                          />
                          <div className="flex-1 min-w-0 flex flex-col items-start gap-2">
                            {persistedTools.length > 0 && (
                              <>
                                <ProcessStepsSection
                                  tools={persistedTools}
                                  keyPrefix={m.id}
                                />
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
                                    : activeSession?.kind === 'subagent'
                                      ? '后台子代理'
                                      : chatIdentity.name}
                                </span>
                                <span>·</span>
                                <span>{currentMode === 'pet' ? '营业模式' : '运维模式'}</span>
                              </div>
                              <SegmentedMarkdown content={m.content} onNavigate={onNavigatePath} />
                            </div>

                            <div className="flex items-center gap-1 px-1">
                              <span className="text-[11px] font-mono text-[var(--text-secondary)]">
                                {formatTime(m.created_at)}
                              </span>
                              <CopyButton
                                text={m.content}
                                label="复制"
                                copiedLabel="已复制"
                                ariaLabel="复制消息原文"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={m.id} data-msg-id={m.id} className="flex items-start gap-2.5">
                        <PetAvatar
                          persona={chatPersona}
                          variant="badge"
                          size="xs"
                          state={msgAvatarState}
                          className="mt-0.5"
                        />
                        <div className="flex-1 min-w-0 flex flex-col items-start gap-1.5">
                          {/* Single sender nameplate above the first bubble of the group */}
                          <div className="flex items-center gap-1.5 px-1 text-[11.5px] leading-tight text-[var(--text-muted)]">
                            <span className="font-semibold text-[var(--text-secondary)]">
                              {chatIdentity.name}
                            </span>
                            <span>·</span>
                            <span>{currentMode === 'pet' ? '营业模式' : '运维模式'}</span>
                          </div>

                          {persistedTools.length > 0 && (
                            <>
                              <ProcessStepsSection
                                tools={persistedTools}
                                keyPrefix={m.id}
                              />
                              <div className="w-full max-w-[92%] md:max-w-[88%] flex items-center gap-2 px-1 py-0.5">
                                <span className="h-px flex-1 bg-[var(--border)]" />
                                <span className="text-[10.5px] font-medium text-[var(--text-muted)] shrink-0">
                                  最终答复
                                </span>
                                <span className="h-px flex-1 bg-[var(--border)]" />
                              </div>
                            </>
                          )}

                          <SegmentedBubbles
                            content={m.content}
                            onNavigate={onNavigatePath}
                            animateEntrance={isNewlyAnimated}
                          />

                          {/* Always-visible Assistant Action Bar once below the last bubble */}
                          <div className="flex items-center gap-1 px-1">
                            <span className="text-[11px] font-mono text-[var(--text-secondary)]">
                              {formatTime(m.created_at)}
                            </span>
                            <CopyButton
                              text={m.content}
                              label="复制"
                              copiedLabel="已复制"
                              ariaLabel="复制助手回复原文"
                            />
                          </div>
                        </div>
                      </div>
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
                        className="flex flex-col items-end gap-1.5"
                      >
                        {opt.attachments.length > 0 && (
                          <MessageAttachmentsList
                            attachments={opt.attachments}
                            align="end"
                            onOpenLightbox={(src, name) => setLightboxImage({ src, name })}
                          />
                        )}
                        {opt.content.trim().length > 0 && (
                          <div
                            data-user-enter="true"
                            className={`msg-user-enter max-w-[85%] rounded-[var(--radius-bubble)] rounded-br-[var(--radius-bubble-tail)] px-4 py-2.5 text-[14px] leading-[1.65] text-[var(--text-primary)] whitespace-pre-wrap break-words border ${
                              isFailed
                                ? 'bg-[var(--danger-soft)] border-[var(--danger-border)]'
                                : 'bg-[var(--bg-user-bubble)] border-[var(--border-user-bubble)]'
                            }`}
                          >
                            {opt.content}
                          </div>
                        )}
                        {isFailed ? (
                          <div className="flex flex-wrap items-center justify-end gap-2 px-1.5 text-[11px]">
                            <span className="inline-flex items-center gap-1 text-[var(--danger)] font-medium">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span className="max-w-[220px] truncate">
                                发送失败{opt.error ? ` · ${opt.error}` : ''}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleRetryOptimistic(opt.localId)}
                              className="btn-danger-outline h-8 md:h-7 px-2.5 text-[11px] inline-flex items-center gap-1 cursor-pointer"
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
                          <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--text-muted)] px-1.5">
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                            <span>发送中…</span>
                          </span>
                        )}
                      </div>
                    );
                  })}

                {/* Inline Pending Approval Cards */}
                {!isLoading &&
                  pendingInlineApprovals.map((apr) => {
                    const isL3 = apr.risk_level === 'L3';
                    const preview =
                      typeof apr.payload.command === 'string'
                        ? apr.payload.command
                        : typeof apr.payload.text === 'string'
                          ? apr.payload.text
                          : JSON.stringify(apr.payload, null, 2);

                    return (
                      <div key={apr.id} className="ml-[38px] max-w-[88%] muse-card overflow-hidden">
                        <div
                          className={`h-1 w-full ${
                            isL3 ? 'bg-[var(--danger)]' : 'bg-[var(--warning)]'
                          }`}
                        />
                        <div className="p-4 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] flex-wrap">
                              <AlertTriangle
                                className={`h-4 w-4 ${
                                  isL3 ? 'text-[var(--danger)]' : 'text-[var(--warning)]'
                                }`}
                              />
                              <span>{apr.title}</span>
                              <span
                                className={`text-[11px] font-mono px-2 py-0.5 rounded-[var(--radius-pill)] ${
                                  isL3
                                    ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                                    : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                                }`}
                              >
                                {isL3 ? 'L3 高危' : 'L2 外发'}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => onJumpApprovals(apr.id)}
                              className="btn-tactile btn-touch px-2 rounded-[var(--radius-control)] text-xs font-medium text-[var(--primary)] hover:underline cursor-pointer shrink-0 inline-flex items-center"
                            >
                              去审批页编辑
                            </button>
                          </div>

                          {isL3 ? (
                            <div className="rounded-[var(--radius-control)] bg-[var(--terminal-bg)] border border-[var(--terminal-border)] px-3.5 py-2.5 font-mono text-xs text-[var(--terminal-text)] whitespace-pre-wrap overflow-x-auto">
                              $ {preview}
                            </div>
                          ) : (
                            <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">
                              {preview}
                            </div>
                          )}

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={decidingId === apr.id}
                              data-loading={decidingId === apr.id ? 'true' : undefined}
                              onClick={() => void handleInlineDecision(apr.id, 'approve')}
                              className="btn-approve h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              {decidingId === apr.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Check className="h-3.5 w-3.5" />
                              )}
                              通过
                            </button>
                            <button
                              type="button"
                              disabled={decidingId === apr.id}
                              data-loading={decidingId === apr.id ? 'true' : undefined}
                              onClick={() => void handleInlineDecision(apr.id, 'reject')}
                              className="btn-danger h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              {decidingId === apr.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <X className="h-3.5 w-3.5" />
                              )}
                              拒绝
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                {/* Live Avatar-Only Turn Posture (received/awake -> thinking face covering silent wait, zero status/thinking text) */}
                {!isLoading &&
                  (sessionTurnAvatarState === 'awake' || sessionTurnAvatarState === 'thinking') &&
                  !streamDraft &&
                  liveTools.length === 0 &&
                  !liveShell &&
                  liveInterimNotes.length === 0 && (
                    <div
                      data-live-turn-avatar={sessionTurnAvatarState}
                      className="bubble-enter flex items-start gap-2.5 py-0.5"
                    >
                      <PetAvatar
                        persona={chatPersona}
                        variant="hero"
                        size="sm"
                        state={sessionTurnAvatarState}
                      />
                    </div>
                  )}

                {/* Live Streaming Assistant Turn (unified grouped multi-bubble layout with persisted messages) */}
                {(liveTools.length > 0 || liveShell || liveInterimNotes.length > 0 || streamDraft) && (
                  <div className="flex items-start gap-2.5">
                    <PetAvatar
                      persona={chatPersona}
                      variant="badge"
                      state={sessionTurnAvatarState ?? 'working'}
                      size="xs"
                      className="mt-0.5"
                    />
                    <div className="flex-1 min-w-0 flex flex-col items-start gap-1.5">
                      <div className="flex items-center gap-1.5 px-1 text-[11.5px] leading-tight text-[var(--text-muted)]">
                        <span className="font-semibold text-[var(--text-secondary)]">
                          {activeSession?.kind === 'subagent' ? '后台子代理' : chatIdentity.name}
                        </span>
                        <span>·</span>
                        <span>{currentMode === 'pet' ? '营业模式' : '运维模式'}</span>
                      </div>

                      {(liveTools.length > 0 || liveShell || liveInterimNotes.length > 0) && (
                        <ProcessStepsSection
                          tools={liveTools}
                          shellOutput={liveShell}
                          interimNotes={liveInterimNotes}
                          keyPrefix="live"
                        />
                      )}

                      {(liveTools.length > 0 || liveShell || liveInterimNotes.length > 0) &&
                        streamDraft && (
                          <div className="w-full max-w-[92%] md:max-w-[88%] flex items-center gap-2 px-1 py-0.5">
                            <span className="h-px flex-1 bg-[var(--border)]" />
                            <span className="text-[10.5px] font-medium text-[var(--text-muted)] shrink-0">
                              最终答复
                            </span>
                            <span className="h-px flex-1 bg-[var(--border)]" />
                          </div>
                        )}

                      {streamDraft &&
                        (activeSession?.kind === 'subagent' ? (
                          <div className="msg-assistant-enter assistant-bubble-streaming max-w-[92%] md:max-w-[88%] muse-card-soft rounded-[var(--radius-bubble)] rounded-tl-[var(--radius-bubble-tail)] px-4 py-3 border-[var(--primary-border)]">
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
                  </div>
                )}

                {/* Lightweight "Continue +30 turns" pill when latest task paused in WAITING_CONTINUE */}
                {!isLoading && waitingContinueTask && !runningTask && (
                  <div className="ml-[38px] flex flex-wrap items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      disabled={continuingId === waitingContinueTask.id}
                      data-loading={continuingId === waitingContinueTask.id ? 'true' : undefined}
                      onClick={() => void handleContinueTask(waitingContinueTask.id)}
                      className="btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {continuingId === waitingContinueTask.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current" />
                      )}
                      {continuingId === waitingContinueTask.id ? '正在续跑…' : '再给 30 轮继续'}
                    </button>
                    <span className="text-xs text-[var(--text-secondary)]">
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
                  className="pointer-events-auto btn-primary h-10 md:h-8 px-4 text-xs inline-flex items-center gap-1.5 shadow-lg cursor-pointer whitespace-nowrap"
                >
                  <span>有新消息</span>
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {/* Docked Composer (compact 1-line auto-growing start on mobile; desktop height preserved) */}
          <div className="relative z-10 px-3 md:px-6 pt-1.5 md:pt-2 pb-[max(0.625rem,env(safe-area-inset-bottom))] md:pb-3.5 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              data-send-flash={sendFeedbackActive ? 'true' : undefined}
              className={`mx-auto muse-card rounded-[var(--radius-composer)] focus-within:border-[var(--primary)] transition lg:transition-[max-width,border-color] lg:duration-[var(--motion-duration-panel)] lg:ease-[var(--motion-ease-signature)] motion-reduce:transition-none ${
                currentMode === 'main' && opsLivingCollapsed ? 'max-w-3xl lg:max-w-4xl' : 'max-w-3xl'
              } ${sendFeedbackActive ? 'composer-flash-cyan' : ''}`}
            >
              {uploadNotice && (
                <div className="mx-3.5 mt-3 rounded-[var(--radius-control)] bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-1.5 text-xs text-[var(--danger)] flex items-center justify-between gap-2">
                  <span className="min-w-0 break-words">{uploadNotice}</span>
                  <button
                    type="button"
                    onClick={() => setUploadNotice(null)}
                    aria-label="关闭上传提示"
                    className="btn-icon h-7 w-7 text-[var(--danger)] shrink-0 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {pendingAttachments.length > 0 && (
                <div className="px-3.5 pt-3 flex flex-wrap gap-2">
                  {pendingAttachments.map((item) => (
                    <div
                      key={item.localId}
                      className={`relative rounded-[var(--radius-control)] border px-2.5 py-1.5 flex items-center gap-2 max-w-[220px] ${
                        item.status === 'error'
                          ? 'bg-[var(--danger-soft)] border-[var(--danger-border)]'
                          : 'bg-[var(--bg-soft)] border-[var(--border)]'
                      }`}
                    >
                      {item.previewUrl ? (
                        <img
                          src={item.previewUrl}
                          alt={item.fileName}
                          className="h-9 w-9 rounded-[var(--radius-sm)] object-cover shrink-0 border border-[var(--border)]"
                        />
                      ) : (
                        <span className="h-9 w-9 rounded-[var(--radius-sm)] bg-[var(--bg-surface)] border border-[var(--border)] flex items-center justify-center shrink-0 text-[var(--text-secondary)]">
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
                        <div className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                          {item.fileName}
                        </div>
                        {item.status === 'uploading' ? (
                          <div className="mt-1 space-y-0.5">
                            <div className="h-1 w-full rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] overflow-hidden">
                              <div
                                className="h-full bg-[var(--primary)]"
                                style={{ width: `${item.progress}%` }}
                              />
                            </div>
                            <div className="text-[10px] font-mono text-[var(--text-muted)] tabular-nums">
                              上传中 {item.progress}%
                            </div>
                          </div>
                        ) : item.status === 'error' ? (
                          <div className="text-[10px] text-[var(--danger)] truncate">
                            {item.error || '上传失败'}
                          </div>
                        ) : (
                          <div className="text-[10px] font-mono text-[var(--text-muted)] tabular-nums">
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

              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => {
                  const files = e.clipboardData?.files;
                  if (files && files.length > 0) {
                    e.preventDefault();
                    void handleFilesSelected(files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
                placeholder={chatIdentity.composerPlaceholder}
                className="w-full resize-none bg-transparent px-3.5 md:px-4 pt-2.5 md:pt-3.5 pb-1 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none leading-relaxed min-h-[38px] md:min-h-[60px] max-h-[136px] overflow-y-auto"
              />

              <div className="px-2.5 md:px-3.5 pb-2 md:pb-3 pt-0.5 md:pt-1 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    disabled={pendingAttachments.filter((p) => p.status !== 'error').length >= UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE}
                    onClick={() => fileInputRef.current?.click()}
                    title={`上传图片/视频/文件（最多 ${UI_UPLOAD_MAX_ATTACHMENTS_PER_MESSAGE} 个）`}
                    aria-label="添加附件"
                    className="btn-icon h-10 w-10 md:h-9 md:w-9 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>
                  {currentMode === 'main' && (
                    <button
                      type="button"
                      onClick={insertShellPrefix}
                      className="btn-secondary h-10 md:h-7 px-3 md:px-2.5 text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Terminal className="h-3 w-3 text-[var(--text-muted)]" />
                      /shell 命令
                    </button>
                  )}
                  {runningTask && (
                    <button
                      type="button"
                      onClick={() => void handleAbort(runningTask.id)}
                      className="md:hidden btn-danger-outline h-10 px-2.5 text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      <Square className="h-2.5 w-2.5 fill-current" />
                      中止
                    </button>
                  )}
                </div>

                <span className="relative inline-flex shrink-0">
                  {currentMode === 'pet' && sendBurstId > 0 && (
                    <SendSparkles
                      burstId={sendBurstId}
                      onComplete={(id) => setSendBurstId((prev) => (prev === id ? 0 : prev))}
                    />
                  )}
                  <button
                    type="submit"
                    disabled={(!input.trim() && readyAttachments.length === 0) || sending || isUploadingAttachments}
                    data-loading={sending || isUploadingAttachments ? 'true' : undefined}
                    data-send-bounce={sendFeedbackActive ? 'true' : undefined}
                    aria-label="发送"
                    className={`btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer shrink-0 ${
                      sendFeedbackActive ? 'send-btn-bounce' : ''
                    }`}
                  >
                    <span>{isUploadingAttachments ? '上传中' : sending ? '发送中' : '发送'}</span>
                    {sending || isUploadingAttachments ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowUp className="h-3.5 w-3.5" />}
                  </button>
                </span>
              </div>
            </form>
          </div>
          </div>

          {currentMode === 'main' && (
            <OpsLivingPanel
              isActive={isActive && currentMode === 'main'}
              collapsed={opsLivingCollapsed}
              onCollapse={() => toggleOpsLivingPanel(true)}
              approvalSummary={approvalSummary}
              draftReviewSignal={draftReviewSignal}
              subscribeWs={subscribeWs}
              onJumpApprovals={() => onJumpApprovals()}
              onJumpOpsHealth={() => onNavigatePath('/ops#health')}
              onJumpPetReviews={() => onNavigatePath('/pet?tab=reviews')}
              onStageBoundsChange={onOpsStageBoundsChange}
            />
          )}
        </div>
      </div>

      <ImageLightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  );
}
