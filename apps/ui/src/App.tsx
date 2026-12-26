import { AppUpdates } from './components/settings/AppUpdates';
import { platform } from './platform/index.ts';
import { handleAppBack, useBackRoute } from './lib/appBack';
import { lazy, Suspense, type SetStateAction, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Command,
  Home,
  Menu,
} from 'lucide-react';
import type { ApprovalDto, SessionDto, TaskDto, WsServerEvent } from '@my-agent/shared';
import { CommandPalette } from './components/console/CommandPalette';
import { ChatHistorySkeleton } from './components/chat/ChatHistorySkeleton';
import { ConsoleCamera } from './components/console/ConsoleCamera';
import { ConsoleScreenView } from './components/console/ConsoleScreenView';
import { preloadConsoleSection } from './components/console/consoleSections';
import { DesktopSidebar } from './components/home/DesktopSidebar';
import { LoginGate } from './components/LoginGate';
import { MobileSidebarDrawer } from './components/MobileSidebarDrawer';
import { PetAvatar } from './components/PetAvatar';
import { RootSceneStage } from './components/RootSceneStage';
import type { StateBackgroundStageBounds } from './components/StateBackgroundPlayer';

const ChatView = lazy(() =>
  import('./components/ChatView').then((m) => ({ default: m.ChatView }))
);
const MemoryProseView = lazy(() =>
  import('./components/memory/MemoryProseView').then((m) => ({ default: m.MemoryProseView }))
);
const TenantHome = lazy(() =>
  import('./components/pet/TenantHome').then((m) => ({ default: m.TenantHome }))
);
import { api } from './lib/api';
import { isPetSocialApproval, summarizePendingApprovals } from './lib/approvalSummary';
import { subscribeGlobalToast } from './lib/clipboard';
import { installTouchPress } from './lib/touchPress';
import { installPointerMotion } from './lib/pointerMotion';
import { dismissMobileKeyboard, installMobileKeyboardDismissal } from './lib/mobileKeyboard';
import { SCENE_MS } from './lib/motionTimings';
import { usePageNavigationMotion, usePersonaSwitchMotion } from './lib/motionOrchestration';
import {
  INITIAL_HISTORY_DEPTH,
  recordHistoryPop,
  recordHistoryPush,
} from './lib/navigationHistory';
import {
  getStoredOpsBgMode,
  OPS_STATE_BG_MANIFEST_URL,
  OPS_STATE_BG_SCENE_URL,
  type OpsBackgroundMode,
  setStoredOpsBgMode,
} from './lib/opsStateBackground';
import {
  getStoredPetBackgroundId,
  isValidPetBackgroundId,
  type PetBackgroundId,
  setStoredPetBackgroundId,
} from './lib/petBackgrounds';
import {
  formatTurnSummaryForPersona,
  getPersonaIdentity,
} from './lib/persona';
import { usePetBackgroundSignals } from './lib/usePetBackgroundSignals';
import { type PetAvatarState, SLEEP_IDLE_THRESHOLD_MS } from './lib/petState';
import {
  deriveAvatarState,
  deriveSessionTurnAvatarState,
  INITIAL_TURN_MACHINE_STATE,
  reduceTurnState,
} from './lib/turnStateMachine';
import {
  buildCanonicalPath,
  type ConsoleSection,
  type OpsAnchor,
  parseDeepLink,
  type SettingsSection,
  syncBrowserPath,
  type TabKey,
} from './lib/routes';
import {
  findPreferredSessionForMode,
  findSessionAfterDeletion,
  resolveSessionTarget,
} from './lib/sessionIsolation';
import {
  getStoredChatPersonaMode,
  resolveLoginTargetPersona,
  setStoredChatPersonaMode,
} from './lib/submissionQueue';
import { applyTheme, type AppTheme } from './lib/theme';
import { useAccountSession } from './lib/useAccountSession';
import { useConsoleCamera } from './lib/useConsoleCamera';
import { type AgentConnection, useAgentWebSocket } from './lib/ws';

export type { AppTheme, TabKey };
const CONSOLE_CARD_BLUR_KEY = 'my_agent_console_card_blur';

export function App() {
  return platform.isNative ? <AppUpdates><AppContent /></AppUpdates> : <AppContent />;
}

function AppContent() {
  useEffect(installTouchPress, []);
  useEffect(installPointerMotion, []);
  useEffect(installMobileKeyboardDismissal, []);
  useEffect(() => platform.onBackButton(handleAppBack), []);
  const {
    role, checking, notice, ownerHandover, login, logout,
    validationError, retryValidation, dismissValidationError,
  } = useAccountSession();
  const connection = useAgentWebSocket(checking || role !== null, role !== null);
  if (checking || validationError) {
    return (
      <div className="login-cinema-root grid place-items-center p-6">
        <main className="w-full max-w-sm rounded-2xl border border-white/15 bg-white/5 p-6">
          {checking ? (
            <div role="status" aria-busy="true">
              <p>正在验证登录状态…</p>
              <div aria-hidden="true" className="mt-5 space-y-3">
                <div className="h-3 w-3/4 rounded-full bg-white/15" />
                <div className="h-3 w-1/2 rounded-full bg-white/10" />
              </div>
            </div>
          ) : (
            <>
              <p role="alert">{validationError}</p>
              <div className="mt-5 flex flex-wrap gap-3">
                <button type="button" className="rounded-lg bg-white/15 px-4 py-2" onClick={retryValidation}>重试</button>
                <button type="button" className="rounded-lg border border-white/15 px-4 py-2" onClick={dismissValidationError}>返回登录</button>
              </div>
            </>
          )}
        </main>
      </div>
    );
  }
  if (!role) return <LoginGate targetPersona={resolveLoginTargetPersona()} onAuthenticated={login} sessionNotice={notice} />;
  if (role === 'user') {
    return (
      <Suspense fallback={<div className="app-shell-viewport bg-[var(--bg-canvas)]" aria-busy="true" />}>
        <TenantHome connection={connection} onLogout={logout} />
      </Suspense>
    );
  }
  return <OwnerApp connection={connection} animateLogin={ownerHandover} onLogout={logout} />;
}

function OwnerApp({
  connection, animateLogin, onLogout,
}: { connection: AgentConnection; animateLogin: boolean; onLogout: () => void }) {
  const { connected, send, subscribe } = connection;
  const initialRoute = parseDeepLink();
  const [loginHandover, setLoginHandover] = useState(animateLogin);
  const [tab, setTab] = useState<TabKey>(initialRoute.tab);
  const [consoleSection, setConsoleSection] = useState<ConsoleSection>(
    initialRoute.consoleSection ?? 'ops'
  );
  const [visitedTabs, setVisitedTabs] = useState<TabKey[]>(() =>
    initialRoute.tab === 'home' ? ['home'] : ['home', initialRoute.tab]
  );
  const [globalToast, setGlobalToast] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [consoleCardBlur, setConsoleCardBlur] = useState(() => {
    try {
      return sessionStorage.getItem(CONSOLE_CARD_BLUR_KEY) !== 'off';
    } catch {
      return true;
    }
  });
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const deletedSessionIds = useRef(new Set<string>());
  const syncSessions = useCallback((update: SetStateAction<SessionDto[]>) => {
    setSessions((previous) => {
      const next = typeof update === 'function' ? update(previous) : update;
      return next.filter((s) => !deletedSessionIds.current.has(s.id));
    });
  }, []);

  const globalToastTimerRef = useRef<number | null>(null);
  const [focusApprovalId, setFocusApprovalId] = useState<string | null>(
    initialRoute.tab === 'home' ? initialRoute.approvalId : null
  );
  const [instantApprovalFocus, setInstantApprovalFocus] = useState<boolean>(
    Boolean(initialRoute.instantApproval)
  );
  const [historyApprovalId, setHistoryApprovalId] = useState<string | null>(
    initialRoute.tab === 'console' ? initialRoute.approvalId : null
  );
  const [opsAnchorReq, setOpsAnchorReq] = useState<{
    anchor: OpsAnchor | null;
    nonce: number;
  }>({
    anchor: initialRoute.opsAnchor ?? null,
    nonce: initialRoute.opsAnchor ? 1 : 0,
  });
  const [vaultFileReq, setVaultFileReq] = useState<{
    path: string | null;
    nonce: number;
  }>({
    path: initialRoute.vaultFilePath ?? null,
    nonce: initialRoute.vaultFilePath ? 1 : 0,
  });
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    initialRoute.settingsSection ?? 'providers'
  );

  // Dual persona mode state (persisted across reloads; never auto-routed by content)
  const [activeChatSessionId, setActiveChatSessionId] = useState(initialRoute.sessionId ?? '');
  const [chatMode, setChatMode] = useState<'main' | 'pet'>(() => getStoredChatPersonaMode());
  const [lastPersonaTheme, setLastPersonaTheme] = useState<AppTheme>(() =>
    initialRoute.tab === 'console'
      ? 'ops'
      : getStoredChatPersonaMode() === 'pet'
        ? 'pet'
        : 'ops'
  );
  const activeChatSessionIdRef = useRef(activeChatSessionId);
  const chatModeRef = useRef(chatMode);
  const tabRef = useRef(tab);
  const historyDepthRef = useRef(INITIAL_HISTORY_DEPTH);
  useEffect(() => {
    activeChatSessionIdRef.current = activeChatSessionId;
    chatModeRef.current = chatMode;
    tabRef.current = tab;
  }, [activeChatSessionId, chatMode, tab]);

  // Redirect legacy /pet, /vault/pet* or /vault?tab=pet URLs to canonical / (no 404)
  useEffect(() => {
    if (initialRoute.redirectPath) {
      syncBrowserPath(initialRoute.redirectPath, 'replace');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [petBgId, setPetBgId] = useState<PetBackgroundId>(() => getStoredPetBackgroundId());
  const [opsBgMode, setOpsBgMode] = useState<OpsBackgroundMode>(() => getStoredOpsBgMode());
  const [opsStageBounds, setOpsStageBounds] = useState<StateBackgroundStageBounds | null>(null);

  // Real-event turn state machine & persona-split approval summary (zero client-side fake timers)
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalDto[]>([]);
  const approvalSummary = useMemo(
    () => summarizePendingApprovals(pendingApprovals),
    [pendingApprovals]
  );
  const pendingCount = approvalSummary.total;
  const [approvalSignal, setApprovalSignal] = useState(0);
  const [backupSignal, setBackupSignal] = useState(0);
  const [sessionHasRunningTask, setSessionHasRunningTask] = useState(false);
  const [turnState, dispatchTurn] = useReducer(reduceTurnState, INITIAL_TURN_MACHINE_STATE);
  const [lastActivityAt, setLastActivityAt] = useState<number>(() => Date.now());
  const [isSleeping, setIsSleeping] = useState(false);

  const activeTheme: AppTheme =
    tab === 'console'
      ? 'ops'
      : tab === 'home' || tab === 'memory'
        ? chatMode === 'pet'
          ? 'pet'
          : 'ops'
        : lastPersonaTheme;

  const activePersona = getPersonaIdentity(activeTheme);

  // Sync theme attribute on <html>, browser tab document.title, and mobile status-bar theme-color
  useLayoutEffect(() => {
    applyTheme(activeTheme);
    document.title = getPersonaIdentity(activeTheme).pageTitle;
  }, [activeTheme]);

  // Ctrl/Cmd+K shortcut to open Command Palette (instant jump to Console & foreground views)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const showGlobalNotice = useCallback((message: string) => {
    setGlobalToast(message);
    if (globalToastTimerRef.current !== null) {
      window.clearTimeout(globalToastTimerRef.current);
    }
    globalToastTimerRef.current = window.setTimeout(() => {
      setGlobalToast(null);
    }, 2600);
  }, []);

  // Global toast notifications (e.g. manual copy fallback in restricted mobile WebViews)
  useEffect(() => {
    const unsub = subscribeGlobalToast(showGlobalNotice);
    return () => {
      unsub();
      if (globalToastTimerRef.current !== null) {
        window.clearTimeout(globalToastTimerRef.current);
      }
    };
  }, [showGlobalNotice]);

  // Keep shared sessions list synced for MobileSidebarDrawer & ChatView
  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (!cancelled) setLoadingSessions(true);
        return api.listSessions();
      })
      .then((incoming) => {
        if (cancelled) return;
        const list = incoming.filter((s) => !deletedSessionIds.current.has(s.id));
        syncSessions(list);
        if (list.length > 0) {
          const currentId = activeChatSessionIdRef.current;
          const preferred = findPreferredSessionForMode(list, chatModeRef.current);
          const resolvedId =
            currentId && list.some((s) => s.id === currentId) ? currentId : preferred?.id ?? '';
          if (resolvedId && resolvedId !== currentId) setActiveChatSessionId(resolvedId);
          const resolved = resolveSessionTarget(list, resolvedId);
          if (resolved) {
            setChatMode(resolved.mode);
            if (tabRef.current === 'home' || tabRef.current === 'memory') {
              setLastPersonaTheme(resolved.theme);
            }
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingSessions(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mobileSidebarOpen, syncSessions]);

  useEffect(dismissMobileKeyboard, [tab, consoleSection, settingsSection, mobileSidebarOpen, paletteOpen]);

  // Auto-close mobile drawer if viewport expands into desktop breakpoint
  useEffect(() => {
    if (!mobileSidebarOpen) return;
    const onResize = () => {
      if (window.innerWidth >= 768) {
        setMobileSidebarOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [mobileSidebarOpen]);

  const markRealActivity = useCallback(() => {
    setLastActivityAt(Date.now());
    setIsSleeping(false);
  }, []);

  const handlePetBgChange = useCallback((nextId: PetBackgroundId) => {
    setPetBgId(nextId);
    setStoredPetBackgroundId(nextId);
    void api
      .updateAppearanceSettings(nextId)
      .then((saved) => {
        if (isValidPetBackgroundId(saved.pet_background_id)) {
          setPetBgId(saved.pet_background_id);
          setStoredPetBackgroundId(saved.pet_background_id);
        }
      })
      .catch(() => {
        // Keep local cache fallback; server sync will reconcile on reconnect
      });
  }, []);

  const handleMissingPetBackground = useCallback((missingBgId: PetBackgroundId) => {
    setPetBgId((prev) => {
      if (prev !== missingBgId) return prev;
      setStoredPetBackgroundId('default');
      return 'default';
    });
  }, []);

  const handleOpsBgModeChange = useCallback((nextMode: OpsBackgroundMode) => {
    setOpsBgMode(nextMode);
    setStoredOpsBgMode(nextMode);
  }, []);

  // Cross-device pet background sync (server is single source of truth; localStorage is fast cache)
  useEffect(() => {
    let cancelled = false;
    const syncFromServer = () => {
      void api
        .getAppearanceSettings()
        .then((res) => {
          if (cancelled) return;
          const resolved: PetBackgroundId = isValidPetBackgroundId(res.pet_background_id)
            ? res.pet_background_id
            : 'default';
          setPetBgId(resolved);
          setStoredPetBackgroundId(resolved);
        })
        .catch(() => {
          // Offline / transient error: keep localStorage cached value
        });
    };
    syncFromServer();
    const onVis = () => {
      if (document.visibilityState === 'visible') syncFromServer();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const handleChatModeChange = useCallback((nextMode: 'main' | 'pet') => {
    setStoredChatPersonaMode(nextMode);
    setChatMode(nextMode);
    setLastPersonaTheme(nextMode === 'pet' ? 'pet' : 'ops');
  }, []);

  const handleUserMessageSent = useCallback(() => {
    // Only reset idle sleep clock; turn phases are driven strictly by real server WS events
    markRealActivity();
  }, [markRealActivity]);

  const handleActiveTaskDetected = useCallback((activeTask: TaskDto | null, sessionId: string) => {
    setSessionHasRunningTask(
      Boolean(activeTask && (activeTask.status === 'PENDING' || activeTask.status === 'RUNNING'))
    );
    if (activeTask) setIsSleeping(false);
    dispatchTurn({ type: 'session_task_synced', task: activeTask, sessionId });
  }, []);

  const refreshPendingCount = useCallback(async () => {
    try {
      const pending = await api.listApprovals('PENDING');
      setPendingApprovals(pending);
      dispatchTurn({ type: 'approvals_synced', pendingCount: pending.length });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!loginHandover) return;
    const timer = window.setTimeout(() => setLoginHandover(false), SCENE_MS);
    return () => window.clearTimeout(timer);
  }, [loginHandover]);

  useEffect(() => {
    let cancelled = false;
    api
      .listApprovals('PENDING')
      .then((pending) => {
        if (!cancelled) {
          setPendingApprovals(pending);
          dispatchTurn({ type: 'approvals_synced', pendingCount: pending.length });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Real idle clock -> transitions into `sleeping` after SLEEP_IDLE_THRESHOLD_MS with zero activity/tasks/approvals
  const canEnterSleep =
    turnState.phase === 'idle' &&
    turnState.activeTaskId === null &&
    !sessionHasRunningTask &&
    pendingCount === 0;

  useEffect(() => {
    if (!canEnterSleep || isSleeping) return;
    const elapsed = Date.now() - lastActivityAt;
    const remaining = Math.max(0, SLEEP_IDLE_THRESHOLD_MS - elapsed);
    const timer = window.setTimeout(() => {
      setIsSleeping(true);
    }, remaining);
    return () => {
      window.clearTimeout(timer);
    };
  }, [canEnterSleep, isSleeping, lastActivityAt]);

  const handleWsEvent = useCallback(
    (event: WsServerEvent) => {
      // Ignore heartbeat pong & passive ops metrics for idle/sleeping clock
      if (event.type === 'pong' || event.type === 'ops.metrics' || event.type === 'pet.draft_submitted' ||
          (event.type === 'approval.created' && isPetSocialApproval(event.payload))) {
        return;
      }

      markRealActivity();
      dispatchTurn({ type: 'ws_event', event });

      if (event.type === 'approval.created') {
        setApprovalSignal((n) => n + 1);
        void refreshPendingCount();
      } else if (
        event.type === 'chat.tool_call' &&
        event.payload.status === 'waiting_approval'
      ) {
        void refreshPendingCount();
      } else if (
        event.type === 'task.status' &&
        event.payload.status === 'WAITING_APPROVAL'
      ) {
        void refreshPendingCount();
      }
    },
    [markRealActivity, refreshPendingCount]
  );

  useEffect(() => subscribe(handleWsEvent), [subscribe, handleWsEvent]);
  const petBgSignals = usePetBackgroundSignals({
    authed: true, turnState, isSleeping, chatMode, sessions,
    pendingPetApprovalCount: 0, petDraftingActive: false,
    petHappyTriggerCount: 0, subscribeWs: subscribe,
  });

  const petState: PetAvatarState = deriveAvatarState(turnState, {
    pendingApprovalsCount: pendingCount,
    isSleeping,
  });

  const sessionTurnAvatarState = deriveSessionTurnAvatarState(turnState, activeChatSessionId);

  // Top-bar status reflects real connection / active turn / error / sleep only (never persistent pending-approval nags)
  const headerTurnState: PetAvatarState =
    turnState.phase === 'error'
      ? 'alert'
      : turnState.phase === 'working' || turnState.phase === 'streaming'
        ? 'working'
        : turnState.phase === 'thinking'
          ? 'thinking'
          : turnState.phase === 'received'
            ? 'awake'
            : isSleeping
              ? 'sleeping'
              : 'idle';

  const formattedTurnSummary = formatTurnSummaryForPersona(turnState.summaryText, activeTheme);
  const statusText =
    headerTurnState === 'alert'
      ? formattedTurnSummary
      : headerTurnState === 'working' ||
          headerTurnState === 'thinking' ||
          headerTurnState === 'awake'
        ? formattedTurnSummary
        : headerTurnState === 'sleeping'
          ? activePersona.sleepingStatus
          : connected
            ? '运行正常 · 随时待命'
            : '正在重连服务端…';

  const statusDotColor =
    headerTurnState === 'alert'
      ? 'bg-[var(--text-primary)]'
      : headerTurnState === 'working' || headerTurnState === 'awake'
        ? 'bg-[var(--primary)] animate-pulse'
        : headerTurnState === 'thinking'
          ? 'bg-[var(--thinking)] animate-pulse'
          : headerTurnState === 'sleeping'
            ? 'bg-[var(--sleeping)]'
            : connected
              ? 'bg-[var(--success)] status-dot-breathe'
              : 'bg-[var(--text-muted)]';

  const handleLogout = () => {
    setStoredChatPersonaMode(chatMode);
    onLogout();
  };

  const syncUrlWithDepth = useCallback((nextPath: string, mode: 'replace' | 'push') => {
    const changed = syncBrowserPath(nextPath, mode);
    if (changed && mode === 'push') {
      historyDepthRef.current = recordHistoryPush(historyDepthRef.current);
    }
  }, []);
  const { play: playConsoleCamera, transition: consoleTransition, finish: finishConsoleTransition } = useConsoleCamera();
  useEffect(() => preloadConsoleSection('ops'), []);

  const navigateTab = useCallback(
    (
      next: TabKey,
      options: {
        syncUrl?: boolean;
        historyMode?: 'replace' | 'push';
        overrideTheme?: AppTheme;
        consoleSection?: ConsoleSection;
        settingsSection?: SettingsSection;
        homeApproval?: { id: string; instant: boolean };
      } = {}
    ) => {
      const prevTab = tabRef.current;
      const nextConsoleSec = options.consoleSection ?? 'ops';
      const direction = prevTab === 'home' && next === 'console' ? 'push'
        : prevTab === 'console' && next === 'home' ? 'pull' : null;
      if (next === 'console') preloadConsoleSection(nextConsoleSec);
      playConsoleCamera(direction, () => {
        if (next === 'console') {
          setConsoleSection(nextConsoleSec);
          setSettingsSection(options.settingsSection ?? 'providers');
          if (!options.consoleSection) {
            setHistoryApprovalId(null);
            setOpsAnchorReq((prev) => ({ anchor: null, nonce: prev.nonce + 1 }));
            setVaultFileReq((prev) => ({ path: null, nonce: prev.nonce + 1 }));
          }
        }
        setFocusApprovalId(options.homeApproval?.id ?? null);
        setInstantApprovalFocus(options.homeApproval?.instant ?? false);
        setVisitedTabs((prev) => (prev.includes(next) ? prev : [...prev, next]));
        setTab(next);
        if (options.overrideTheme) {
          setLastPersonaTheme(options.overrideTheme);
        } else if (next === 'console') {
          setLastPersonaTheme('ops');
        } else if (next === 'home' || next === 'memory') {
          setLastPersonaTheme(chatMode === 'pet' ? 'pet' : 'ops');
        }
        if (options.syncUrl !== false) {
          const mode = options.historyMode ?? (prevTab !== next ? 'push' : 'replace');
          syncUrlWithDepth(
            buildCanonicalPath({
              tab: next,
              consoleSection: next === 'console' ? nextConsoleSec : undefined,
              settingsSection:
                next === 'console' && nextConsoleSec === 'settings' ? options.settingsSection : undefined,
            }),
            mode
          );
        }
      }, opsStageBounds, (options.overrideTheme ?? (chatMode === 'pet' ? 'pet' : 'ops')) === 'pet');
    },
    [chatMode, opsStageBounds, playConsoleCamera, syncUrlWithDepth]
  );

  const handleConsoleCardBlurChange = (enabled: boolean) => {
    setConsoleCardBlur(enabled);
    try {
      sessionStorage.setItem(CONSOLE_CARD_BLUR_KEY, enabled ? 'on' : 'off');
    } catch {
      // The switch still works for the current page when storage is unavailable.
    }
  };

  useBackRoute(historyDepthRef, tab === 'home', () => navigateTab('home', { historyMode: 'replace' }));

  const navigateConsole = useCallback(
    (section: ConsoleSection, nextHistoryApprovalId?: string | null) => {
      setHistoryApprovalId(nextHistoryApprovalId ?? null);
      if (section === 'ops') {
        setOpsAnchorReq((prev) => ({ anchor: null, nonce: prev.nonce + 1 }));
      }
      navigateTab('console', { consoleSection: section });
    },
    [navigateTab]
  );

  const handleConsoleSectionChange = useCallback(
    (nextSec: ConsoleSection) => {
      setHistoryApprovalId(null);
      setConsoleSection(nextSec);
      setSettingsSection('providers');
      syncBrowserPath(
        buildCanonicalPath({
          tab: 'console',
          consoleSection: nextSec,
        }),
        'replace'
      );
    },
    []
  );

  const handleSettingsSectionChange = useCallback((nextSection: SettingsSection) => {
    setSettingsSection(nextSection);
    syncBrowserPath(
      buildCanonicalPath({
        tab: 'console',
        consoleSection: 'settings',
        settingsSection: nextSection,
      }),
      'replace'
    );
  }, []);

  const handleFallbackApprovalHistory = useCallback(
    (approvalId: string) => {
      setFocusApprovalId(null);
      setInstantApprovalFocus(false);
      navigateConsole('approvals', approvalId);
    },
    [navigateConsole]
  );

  const handleSidebarSelectSession = useCallback(
    (sessionId: string) => {
      const resolved = resolveSessionTarget(sessions, sessionId);
      if (resolved) {
        setStoredChatPersonaMode(resolved.mode);
        setChatMode(resolved.mode);
      }
      setActiveChatSessionId(sessionId);
      navigateTab('home', { overrideTheme: resolved?.theme });
    },
    [navigateTab, sessions]
  );

  const handleSessionDeleted = (deleted: SessionDto) => {
    deletedSessionIds.current.add(deleted.id);
    syncSessions((previous) => previous);
    if (activeChatSessionIdRef.current !== deleted.id) return;
    const fallback = findSessionAfterDeletion(sessions, deleted);
    setActiveChatSessionId(fallback?.id ?? '');
    if (parseDeepLink().sessionId === deleted.id) {
      syncBrowserPath(fallback ? `/chat?session=${encodeURIComponent(fallback.id)}` : '/', 'replace');
    }
  };

  const handleSidebarCreateSession = useCallback(
    async (kind: 'main' | 'pet') => {
      try {
        const created = await api.createSession(
          kind,
          getPersonaIdentity(kind === 'pet' ? 'pet' : 'ops').newSessionTitle
        );
        const list = await api.listSessions();
        syncSessions(list);
        setActiveChatSessionId(created.id);
        setStoredChatPersonaMode(kind);
        setChatMode(kind);
        navigateTab('home', { overrideTheme: kind === 'pet' ? 'pet' : 'ops' });
      } catch {
        showGlobalNotice('新建会话失败，请稍后重试');
      }
    },
    [navigateTab, showGlobalNotice, syncSessions]
  );

  const handleSidebarSwitchMode = useCallback(
    async (kind: 'main' | 'pet') => {
      const nextTheme: AppTheme = kind === 'pet' ? 'pet' : 'ops';
      setStoredChatPersonaMode(kind);
      const target = findPreferredSessionForMode(sessions, kind);
      if (target) {
        setChatMode(kind);
        setLastPersonaTheme(nextTheme);
        setActiveChatSessionId(target.id);
        if (tab !== 'home') navigateTab('home', { overrideTheme: nextTheme });
      } else {
        await handleSidebarCreateSession(kind);
      }
      showGlobalNotice(
        kind === 'pet'
          ? '正在和抠抠聊天'
          : '正在和酷酷聊天（运维主机 · 高危操作自动送审）'
      );
    },
    [handleSidebarCreateSession, navigateTab, sessions, showGlobalNotice, tab]
  );

  const applyParsedDeepLink = useCallback(
    (parsed: ReturnType<typeof parseDeepLink>, syncCanonical: boolean) => {
      const targetSession = resolveSessionTarget(sessions, parsed.sessionId);
      if (targetSession) {
        setStoredChatPersonaMode(targetSession.mode);
        setChatMode(targetSession.mode);
      }
      if (parsed.sessionId) setActiveChatSessionId(parsed.sessionId);
      if (parsed.tab === 'console') {
        setOpsAnchorReq((prev) => ({ anchor: parsed.opsAnchor ?? null, nonce: prev.nonce + 1 }));
        setVaultFileReq((prev) => ({ path: parsed.vaultFilePath ?? null, nonce: prev.nonce + 1 }));
        setHistoryApprovalId(parsed.approvalId);
      }
      navigateTab(parsed.tab, {
        syncUrl: false,
        overrideTheme: targetSession?.theme,
        consoleSection: parsed.consoleSection,
        settingsSection: parsed.settingsSection,
        homeApproval: parsed.tab === 'home' && parsed.approvalId
          ? { id: parsed.approvalId, instant: Boolean(parsed.instantApproval) }
          : undefined,
      });
      if (syncCanonical) {
        const targetPath =
          parsed.redirectPath ??
          buildCanonicalPath({
            tab: parsed.tab,
            consoleSection: parsed.consoleSection,
            approvalId: parsed.approvalId,
            settingsSection: parsed.settingsSection,
            vaultFilePath: parsed.vaultFilePath,
            opsAnchor: parsed.opsAnchor,
          });
        syncUrlWithDepth(targetPath, parsed.redirectPath ? 'replace' : 'push');
      } else if (parsed.redirectPath) {
        syncBrowserPath(parsed.redirectPath, 'replace');
      }
    },
    [navigateTab, sessions, syncUrlWithDepth]
  );

  const handleInternalPath = useCallback(
    (path: string) => {
      applyParsedDeepLink(parseDeepLink(path), true);
    },
    [applyParsedDeepLink]
  );

  useEffect(() => {
    const onPopState = () => {
      historyDepthRef.current = recordHistoryPop(historyDepthRef.current);
      applyParsedDeepLink(parseDeepLink(), false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [applyParsedDeepLink]);

  const cameraActive = consoleTransition !== null;
  const paneMotion = consoleTransition?.motion === 'dolly' ? undefined : consoleTransition?.motion;
  const pageMotionRole = (pane: 'home' | 'console') => paneMotion && (pane === tab ? 'incoming' : 'outgoing');
  const skipPaneMotion = cameraActive || (tab === 'home' && instantApprovalFocus);
  const enteringTab = usePageNavigationMotion(tab, skipPaneMotion);
  const personaSwitch = usePersonaSwitchMotion(activeTheme, consoleTransition?.motion === 'dolly');

  // Top-level entries: 家 (primary nav) + 后台 (corner icon entry)
  const navItems: Array<{
    key: TabKey;
    label: string;
    shortLabel: string;
    icon: typeof Home;
  }> = [
    { key: 'home', label: '家', shortLabel: '家', icon: Home },
  ];

  const isDesktopOpsChatSplit =
    tab === 'home' && Boolean(opsStageBounds && opsStageBounds.width > 0);
  const opsSurfaceContext: 'chat-desktop-split' | 'chat-full' | 'panel' = isDesktopOpsChatSplit
    ? 'chat-desktop-split'
    : tab === 'home'
      ? 'chat-full'
      : 'panel';
  return (
    <div
      data-theme={activeTheme}
      data-shell-moving={cameraActive || enteringTab || personaSwitch.switching || loginHandover ? 'true' : undefined}
      data-console-active={tab === 'console' ? 'true' : undefined}
      data-console-pane-motion={paneMotion}
      data-console-direction={consoleTransition?.direction}
      data-persona-switching={personaSwitch.switching ? 'true' : undefined}
      className="app-shell-viewport relative w-full muse-canvas-glow text-[var(--text-primary)] flex flex-col md:flex-row overflow-hidden"
    >
      {consoleTransition?.motion === 'dolly' && <ConsoleCamera transition={consoleTransition} finish={finishConsoleTransition} />}
      {/* Unified Root Full-Screen Background Stage (crossfade on Ops <-> Pet switch) */}
      <RootSceneStage
        activeTheme={activeTheme}
        outgoingTheme={personaSwitch.outgoingTheme}
        onSceneEntered={personaSwitch.finish}
        authed
        petBgId={petBgId}
        onMissingPetBackground={handleMissingPetBackground}
        petStateBgMode={petBgSignals.petStateBgMode}
        petTargetState={petBgSignals.targetState}
        petEventPulse={petBgSignals.eventPulse}
        isKoukouSleeping={petBgSignals.isKoukouSleeping}
        opsManifestUrl={OPS_STATE_BG_MANIFEST_URL}
        opsSceneUrl={OPS_STATE_BG_SCENE_URL}
        opsBgMode={opsBgMode}
        turnPhase={turnState.phase}
        isSleeping={isSleeping}
        opsSurfaceContext={opsSurfaceContext}
        opsStageBounds={isDesktopOpsChatSplit ? opsStageBounds : null}
      />

      {/* Global Toast Overlay (top-centered below header/mode bar so it never occludes composer or mode switch) */}
      {globalToast && (
        <div
          role="status"
          aria-live="polite"
          data-global-toast="true"
          className={`pointer-events-none fixed top-[calc(env(safe-area-inset-top,0px)+64px)] ${
            tab === 'home' ? 'md:top-[64px]' : 'md:top-[60px]'
          } left-1/2 md:left-[calc(50%+112px)] -translate-x-1/2 z-50 rounded-[var(--radius-pill)] bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] px-4 py-2 text-xs font-medium shadow-lg max-w-[90vw] text-center`}
        >
          {globalToast}
        </div>
      )}

      {/* Desktop Sidebar (家 + corner 后台) */}
      <DesktopSidebar
        activeTheme={activeTheme}
        avatarState={headerTurnState}
        connected={connected}
        tab={tab}
        onNavigateTab={(next) => navigateTab(next)}
        onLogout={() => void handleLogout()}
      />

      {/* Main Column */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0 min-h-0">
        {/* Clean Status Bar: Mobile brand + drawer trigger & status pill on left; Memory Prose + Command Palette on right */}
        <header className="h-14 md:h-13 shrink-0 px-3 md:px-6 border-b border-[var(--border)] bg-[var(--bg-header)] backdrop-blur-md flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {tab === 'home' ? (
              <button
                type="button"
                data-persona-handover="true"
                onClick={() => setMobileSidebarOpen(true)}
                aria-label="打开导航边栏"
                title="打开导航与会话边栏"
                className="md:hidden btn-tactile h-10 px-3 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] inline-flex items-center gap-2 shrink-0 cursor-pointer"
              >
                <PetAvatar persona={activeTheme} variant="badge" size="xs" state={headerTurnState} />
                <span className="pet-display-title text-sm font-bold text-[var(--text-primary)] leading-none">
                  Coco
                </span>
                <Menu className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              </button>
            ) : (
              <button
                type="button"
                data-mobile-back="true"
                onClick={tab === 'console' ? () => navigateTab('home', { historyMode: 'replace' }) : handleAppBack}
                aria-label={tab === 'console' ? '回家' : '返回'}
                title={tab === 'console' ? '回家' : '返回上一页'}
                className="md:hidden btn-tactile h-10 px-3 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] text-[var(--text-primary)] inline-flex items-center gap-2 text-sm font-medium shrink-0 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4 text-[var(--text-secondary)]" />
                <span>{tab === 'console' ? '回家' : '返回'}</span>
              </button>
            )}

            <button
              type="button"
              data-status-pill-tone={headerTurnState}
              onClick={() => {
                if (turnState.phase === 'error') {
                  dispatchTurn({ type: 'clear_error' });
                } else {
                  navigateConsole('ops');
                }
              }}
              className={`btn-tactile inline-flex items-center gap-2 h-10 md:h-8 px-3 rounded-[var(--radius-pill)] text-sm font-medium cursor-pointer min-w-0 max-w-full sm:max-w-[85%] ${
                headerTurnState === 'alert'
                  ? 'bg-[var(--neutral-bg)] border-transparent text-[var(--text-primary)]'
                  : headerTurnState === 'thinking'
                    ? 'bg-[var(--thinking-soft)] border-[var(--thinking-border)] text-[var(--thinking)]'
                    : headerTurnState === 'sleeping'
                      ? 'bg-[var(--sleeping-soft)] border-[var(--sleeping-border)] text-[var(--sleeping)]'
                      : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span
                data-status-dot="true"
                className={`h-2 w-2 rounded-full shrink-0 ${statusDotColor}`}
              />
              <span className="truncate">{statusText}</span>
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              data-memory-prose-entry="true"
              onClick={() => navigateTab(tab === 'memory' ? 'home' : 'memory')}
              aria-label="我对你的了解"
              title="我对你的了解（只读记忆散文）"
              className={`btn-icon h-10 w-10 md:h-8 md:w-8 border cursor-pointer shrink-0 ${
                tab === 'memory'
                  ? 'border-[var(--border-strong)] bg-[var(--bg-active-pill)] text-[var(--text-active-pill)]'
                  : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
              }`}
            >
              <BookOpen className="h-4 w-4" />
            </button>

            <button
              type="button"
              data-command-palette-trigger="true"
              onClick={() => {
                setMobileSidebarOpen(false);
                setPaletteOpen(true);
              }}
              aria-label="命令面板"
              title="命令面板（Ctrl/⌘ + K）"
              className="btn-icon touch-manipulation h-10 w-10 md:h-8 md:w-8 bg-[var(--bg-surface)] cursor-pointer shrink-0"
            >
              <Command className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Persistent Layered Page Stage: transparent over unified App-root background */}
        <main
          className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-transparent"
          onAnimationEnd={paneMotion && consoleTransition ? (event) => {
            if (event.target instanceof HTMLElement && event.target.dataset.consoleTransitionRole === 'incoming') {
              finishConsoleTransition(consoleTransition);
            }
          } : undefined}
        >
          <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
            {visitedTabs.includes('home') && (
              <section
                aria-hidden={tab !== 'home'}
                inert={tab !== 'home'}
                data-surface="chat"
                data-theme={chatMode === 'pet' ? 'pet' : 'ops'}
                data-console-transition-role={pageMotionRole('home')}
                data-pane-entering={enteringTab === 'home' ? 'true' : undefined}
                data-skip-motion={tab === 'home' && skipPaneMotion ? 'true' : undefined}
                className={`page-pane ${tab === 'home' ? 'page-pane-active' : 'page-pane-inactive'}`}
              >
                <Suspense fallback={
                  <div role="status" aria-label="正在加载对话" className="mx-auto w-full max-w-4xl px-4 py-5">
                    <ChatHistorySkeleton />
                  </div>
                }>
                  <ChatView
                    isActive={tab === 'home'}
                    connected={connected}
                    subscribeWs={subscribe}
                    externalSessions={sessions}
                    onSessionsSync={syncSessions}
                    onSessionDeleted={handleSessionDeleted}
                    activeSessionId={activeChatSessionId}
                    onActiveSessionIdChange={setActiveChatSessionId}
                    chatMode={chatMode}
                    onChatModeChange={handleChatModeChange}
                    petState={petState}
                    sessionTurnAvatarState={sessionTurnAvatarState}
                    approvalSummary={approvalSummary}
                    pendingApprovals={pendingApprovals}
                    focusApprovalId={focusApprovalId}
                    instantApprovalFocus={instantApprovalFocus}
                    onClearApprovalFocus={() => {
                      setFocusApprovalId(null);
                      setInstantApprovalFocus(false);
                      syncBrowserPath('/', 'replace');
                    }}
                    onFallbackApprovalHistory={handleFallbackApprovalHistory}
                    onOpsStageBoundsChange={setOpsStageBounds}
                    onUserMessageSent={handleUserMessageSent}
                    onActiveTaskDetected={handleActiveTaskDetected}
                    onJumpApprovals={(approvalId) => {
                      navigateConsole('approvals', approvalId ?? null);
                    }}
                    onNavigatePath={handleInternalPath}
                    onApprovalDecided={() => {
                      setApprovalSignal((n) => n + 1);
                      void refreshPendingCount();
                    }}
                  />
                </Suspense>
              </section>
            )}

            {visitedTabs.includes('memory') && (
              <section
                aria-hidden={tab !== 'memory'}
                data-surface="panel"
                data-pane-entering={enteringTab === 'memory' ? 'true' : undefined}
                className={`page-pane ${tab === 'memory' ? 'page-pane-active' : 'page-pane-inactive'}`}
              >
                <Suspense fallback={null}>
                  <MemoryProseView
                    isActive={tab === 'memory'}
                    onBackHome={handleAppBack}
                    hideBackButtonOnMobile
                    onOpenVaultRawFiles={() => navigateConsole('vault')}
                  />
                </Suspense>
              </section>
            )}

            {visitedTabs.includes('console') && (
              <section
                aria-hidden={tab !== 'console'}
                inert={tab !== 'console'}
                data-surface="panel"
                data-theme="ops"
                data-console-transition-role={pageMotionRole('console')}
                data-skip-motion={tab === 'console' && cameraActive ? 'true' : undefined}
                data-pane-entering={enteringTab === 'console' ? 'true' : undefined}
                className={`page-pane ${tab === 'console' ? 'page-pane-active' : 'page-pane-inactive'}`}
              >
                <ConsoleScreenView
                  isActive={tab === 'console'}
                  skipMotion={cameraActive}
                  section={consoleSection}
                  onSectionChange={handleConsoleSectionChange}
                  onBack={() => navigateTab('home', { historyMode: 'replace' })}
                  activeTheme={activeTheme}
                  subscribeWs={subscribe}
                  sendWs={send}
                  opsFocusAnchor={opsAnchorReq.anchor}
                  opsFocusAnchorNonce={opsAnchorReq.nonce}
                  backupSignal={backupSignal}
                  approvalSignal={approvalSignal}
                  historyApprovalId={historyApprovalId}
                  onApprovalsChanged={() => void refreshPendingCount()}
                  vaultFocusFilePath={vaultFileReq.path}
                  vaultFocusFileNonce={vaultFileReq.nonce}
                  onBackupChanged={() => setBackupSignal((n) => n + 1)}
                  settingsSection={settingsSection}
                  onSettingsSectionChange={handleSettingsSectionChange}
                  petBgId={petBgId}
                  onPetBgChange={handlePetBgChange}
                  onMissingPetBg={handleMissingPetBackground}
                  opsBgMode={opsBgMode}
                  onOpsBgModeChange={handleOpsBgModeChange}
                  defaultPersona={petBgSignals.defaultPersona}
                  onDefaultPersonaChange={petBgSignals.setDefaultPersona}
                  petStateBgMode={petBgSignals.petStateBgMode}
                  onPetStateBgModeChange={petBgSignals.setPetStateBgMode}
                  consoleCardBlur={consoleCardBlur}
                  onConsoleCardBlurChange={handleConsoleCardBlurChange}
                />
              </section>
            )}
          </div>
        </main>
      </div>

      {/* Mobile Left Navigation Sidebar Drawer (left-edge right-swipe + top-bar avatar button) */}
      <MobileSidebarDrawer
        open={mobileSidebarOpen}
        onOpenChange={setMobileSidebarOpen}
        gesturesEnabled={!paletteOpen}
        navItems={navItems}
        activeTab={tab}
        onNavigateTab={(next) => navigateTab(next)}
        onOpenConsole={() => navigateTab('console')}
        onOpenMemoryProse={() => navigateTab('memory')}
        chatMode={chatMode}
        onSwitchMode={(mode) => void handleSidebarSwitchMode(mode)}
        sessions={sessions}
        loadingSessions={loadingSessions}
        activeSessionId={activeChatSessionId}
        onSelectSession={handleSidebarSelectSession}
        onSessionDeleted={handleSessionDeleted}
        onCreateSession={(kind) => void handleSidebarCreateSession(kind)}
        activeTheme={activeTheme}
        avatarState={headerTurnState}
        connected={connected}
        onLogout={() => void handleLogout()}
      />

      {/* Minimal Keyboard-First Command Palette (Ctrl/⌘ + K) */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onSelectPath={handleInternalPath}
        sessions={sessions}
      />

      {/* Seamless post-login persona-closeup handover overlay (crossfades out over live App) */}
      {loginHandover && <LoginGate onAuthenticated={() => {}} exiting targetPersona={chatMode} />}
    </div>
  );
}

export default App;
