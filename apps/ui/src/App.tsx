import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  BookOpen,
  Command,
  Home,
  Menu,
  Sparkles,
} from 'lucide-react';
import type { ApprovalDto, SessionDto, TaskDto, WsServerEvent } from '@my-agent/shared';
import { ChatView } from './components/ChatView';
import { CommandPalette } from './components/console/CommandPalette';
import { ConsoleScreenView } from './components/console/ConsoleScreenView';
import { DesktopSidebar } from './components/home/DesktopSidebar';
import { LoginGate } from './components/LoginGate';
import { MemoryProseView } from './components/memory/MemoryProseView';
import { MobileSidebarDrawer } from './components/MobileSidebarDrawer';
import { PetAvatar } from './components/PetAvatar';
import { PetView } from './components/PetView';
import { RootSceneStage } from './components/RootSceneStage';
import type { StateBackgroundStageBounds } from './components/StateBackgroundPlayer';
import { api, getStoredToken } from './lib/api';
import { summarizePendingApprovals } from './lib/approvalSummary';
import { subscribeGlobalToast } from './lib/clipboard';
import {
  advanceHorizontalSwipe,
  createSwipeTracker,
  isLeftEdgeSwipeStart,
  type SwipeTrackerState,
} from './lib/mobileSwipe';
import { usePageNavigationMotion, usePersonaSwitchMotion } from './lib/motionOrchestration';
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
  type PetSubTab,
  type SettingsSection,
  syncBrowserPath,
  type TabKey,
} from './lib/routes';
import {
  findPreferredSessionForMode,
  resolveSessionTarget,
} from './lib/sessionIsolation';
import {
  getStoredChatPersonaMode,
  resolveLoginTargetPersona,
  setStoredChatPersonaMode,
} from './lib/submissionQueue';
import type { AppTheme } from './lib/theme';
import { useAgentWebSocket } from './lib/ws';

export type { AppTheme, TabKey };

export function App() {
  const initialRoute = parseDeepLink();
  const [authed, setAuthed] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(() => Boolean(getStoredToken()));
  const [loginHandover, setLoginHandover] = useState(false);
  const loginHandoverTimerRef = useRef<number | null>(null);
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
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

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
  const [focusPetDraftId, setFocusPetDraftId] = useState<string | null>(
    initialRoute.petDraftId ?? null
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
  const [petSubTab, setPetSubTab] = useState<PetSubTab>(initialRoute.petSubTab ?? 'social');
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
  useEffect(() => {
    activeChatSessionIdRef.current = activeChatSessionId;
    chatModeRef.current = chatMode;
    tabRef.current = tab;
  }, [activeChatSessionId, chatMode, tab]);

  // Redirect legacy /vault/pet* or /vault?tab=pet URLs to canonical /pet (no 404)
  useEffect(() => {
    if (initialRoute.redirectPath) {
      syncBrowserPath(initialRoute.redirectPath, 'replace');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [petBgId, setPetBgId] = useState<PetBackgroundId>(() => getStoredPetBackgroundId());
  const [opsBgMode, setOpsBgMode] = useState<OpsBackgroundMode>(() => getStoredOpsBgMode());
  const [petDraftingActive, setPetDraftingActive] = useState(false);
  const [petHappySeq, setPetHappySeq] = useState(0);
  const [opsStageBounds, setOpsStageBounds] = useState<StateBackgroundStageBounds | null>(null);

  // Real-event turn state machine & persona-split approval summary (zero client-side fake timers)
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalDto[]>([]);
  const approvalSummary = useMemo(
    () => summarizePendingApprovals(pendingApprovals),
    [pendingApprovals]
  );
  const pendingCount = approvalSummary.total;
  const [approvalSignal, setApprovalSignal] = useState(0);
  const [draftReviewSignal, setDraftReviewSignal] = useState(0);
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
  useEffect(() => {
    const resolved: AppTheme = authed ? activeTheme : 'pet';
    document.documentElement.dataset.theme = resolved;
    document.title = getPersonaIdentity(resolved).pageTitle;
    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = resolved === 'ops' ? '#0C0B0A' : '#FAF6F0';
    }
  }, [authed, activeTheme]);

  // Ctrl/Cmd+K shortcut to open Command Palette (instant jump to Console & foreground views)
  useEffect(() => {
    if (!authed) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authed]);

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
    if (!authed) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (!cancelled) setLoadingSessions(true);
        return api.listSessions();
      })
      .then((list) => {
        if (cancelled) return;
        setSessions(list);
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
  }, [authed, mobileSidebarOpen]);

  // Mobile (<768px) left-edge right-swipe gesture to open sidebar drawer
  useEffect(() => {
    if (!authed || paletteOpen || mobileSidebarOpen) return;
    let tracker: SwipeTrackerState | null = null;

    const onTouchStart = (e: TouchEvent) => {
      if (window.innerWidth >= 768 || e.touches.length !== 1) return;
      const t = e.touches[0]!;
      tracker = isLeftEdgeSwipeStart(t.clientX)
        ? createSwipeTracker({ x: t.clientX, y: t.clientY })
        : null;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!tracker || e.touches.length !== 1) return;
      const t = e.touches[0]!;
      const step = advanceHorizontalSwipe(tracker, { x: t.clientX, y: t.clientY }, 'open');
      tracker = step.state;
      if (step.action === 'cancel') {
        tracker = null;
        return;
      }
      if (step.action === 'trigger') {
        tracker = null;
        setMobileSidebarOpen(true);
      }
    };

    const clear = () => {
      tracker = null;
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', clear, { passive: true });
    window.addEventListener('touchcancel', clear, { passive: true });
    return () => {
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', clear);
      window.removeEventListener('touchcancel', clear);
    };
  }, [authed, paletteOpen, mobileSidebarOpen]);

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
    if (!authed) return;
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
  }, [authed]);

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
    if (activeTask) {
      setIsSleeping(false);
      dispatchTurn({ type: 'session_task_synced', task: activeTask, sessionId });
    }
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
    let cancelled = false;
    const token = getStoredToken();
    if (!token) {
      return () => {
        cancelled = true;
      };
    }
    api
      .me()
      .then(() => {
        if (!cancelled) {
          setAuthed(true);
          setLastActivityAt(Date.now());
          setIsSleeping(false);
        }
      })
      .catch(() => {
        if (!cancelled) setAuthed(false);
      })
      .finally(() => {
        if (!cancelled) setCheckingAuth(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (loginHandoverTimerRef.current !== null) {
        window.clearTimeout(loginHandoverTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!authed) return;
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
  }, [authed]);

  // Real idle clock -> transitions into `sleeping` after SLEEP_IDLE_THRESHOLD_MS with zero activity/tasks/approvals
  const canEnterSleep =
    authed &&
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
      if (event.type === 'pong' || event.type === 'ops.metrics') {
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

  const { connected, send, subscribe } = useAgentWebSocket(authed, handleWsEvent);
  const petBgSignals = usePetBackgroundSignals({
    authed, turnState, isSleeping, chatMode, sessions,
    pendingPetApprovalCount: approvalSummary.petCount, petDraftingActive,
    petHappyTriggerCount: petHappySeq, subscribeWs: subscribe,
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
      ? 'bg-[var(--danger)]'
      : headerTurnState === 'working' || headerTurnState === 'awake'
        ? 'bg-[var(--primary)] animate-pulse'
        : headerTurnState === 'thinking'
          ? 'bg-[var(--thinking)] animate-pulse'
          : headerTurnState === 'sleeping'
            ? 'bg-[var(--sleeping)]'
            : connected
              ? 'bg-[var(--success)] status-dot-breathe'
              : 'bg-[var(--text-muted)]';

  const handleLogout = async () => {
    setStoredChatPersonaMode(chatMode);
    await api.logout();
    setAuthed(false);
  };

  const navigateTab = useCallback(
    (
      next: TabKey,
      options: {
        syncUrl?: boolean;
        overrideTheme?: AppTheme;
        consoleSection?: ConsoleSection;
      } = {}
    ) => {
      const nextConsoleSec = options.consoleSection ?? consoleSection;
      if (options.consoleSection) setConsoleSection(options.consoleSection);
      setFocusApprovalId(null);
      setInstantApprovalFocus(false);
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
        syncBrowserPath(
          buildCanonicalPath({
            tab: next,
            consoleSection: next === 'console' ? nextConsoleSec : undefined,
            settingsSection:
              next === 'console' && nextConsoleSec === 'settings' ? settingsSection : undefined,
            petSubTab: next === 'pet' ? petSubTab : undefined,
          }),
          'replace'
        );
      }
    },
    [chatMode, consoleSection, petSubTab, settingsSection]
  );

  const navigateConsole = useCallback(
    (section: ConsoleSection, nextHistoryApprovalId?: string | null) => {
      setHistoryApprovalId(nextHistoryApprovalId ?? null);
      navigateTab('console', { consoleSection: section });
    },
    [navigateTab]
  );

  const handleConsoleSectionChange = useCallback(
    (nextSec: ConsoleSection) => {
      setHistoryApprovalId(null);
      setConsoleSection(nextSec);
      syncBrowserPath(
        buildCanonicalPath({
          tab: 'console',
          consoleSection: nextSec,
          settingsSection: nextSec === 'settings' ? settingsSection : undefined,
        }),
        'replace'
      );
    },
    [settingsSection]
  );

  const handlePetSubTabChange = useCallback((nextSub: PetSubTab) => {
    setPetSubTab(nextSub);
    syncBrowserPath(buildCanonicalPath({ tab: 'pet', petSubTab: nextSub }), 'replace');
  }, []);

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

  const handleSidebarCreateSession = useCallback(
    async (kind: 'main' | 'pet') => {
      try {
        const created = await api.createSession(
          kind,
          getPersonaIdentity(kind === 'pet' ? 'pet' : 'ops').newSessionTitle
        );
        const list = await api.listSessions();
        setSessions(list);
        setActiveChatSessionId(created.id);
        setStoredChatPersonaMode(kind);
        setChatMode(kind);
        navigateTab('home', { overrideTheme: kind === 'pet' ? 'pet' : 'ops' });
      } catch {
        showGlobalNotice('新建会话失败，请稍后重试');
      }
    },
    [navigateTab, showGlobalNotice]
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
          ? '正在和抠抠聊天（社媒营业 · 隔离主机权限）'
          : '正在和酷酷聊天（运维主机 · 高危操作自动送审）'
      );
    },
    [handleSidebarCreateSession, navigateTab, sessions, showGlobalNotice, tab]
  );

  const applyParsedDeepLink = useCallback(
    (parsed: ReturnType<typeof parseDeepLink>, syncCanonical: boolean) => {
      if (parsed.settingsSection) setSettingsSection(parsed.settingsSection);
      if (parsed.petSubTab) setPetSubTab(parsed.petSubTab);
      if (parsed.consoleSection) setConsoleSection(parsed.consoleSection);
      const targetSession = resolveSessionTarget(sessions, parsed.sessionId);
      if (targetSession) {
        setStoredChatPersonaMode(targetSession.mode);
        setChatMode(targetSession.mode);
      }
      if (parsed.sessionId) setActiveChatSessionId(parsed.sessionId);
      if (parsed.opsAnchor) {
        setOpsAnchorReq((prev) => ({ anchor: parsed.opsAnchor ?? null, nonce: prev.nonce + 1 }));
      }
      if (parsed.vaultFilePath) {
        setVaultFileReq((prev) => ({ path: parsed.vaultFilePath ?? null, nonce: prev.nonce + 1 }));
      }
      navigateTab(parsed.tab, {
        syncUrl: false,
        overrideTheme: targetSession?.theme,
        consoleSection: parsed.consoleSection,
      });
      if (parsed.tab === 'home' && parsed.approvalId) {
        setFocusApprovalId(parsed.approvalId);
        setInstantApprovalFocus(Boolean(parsed.instantApproval));
        setHistoryApprovalId(null);
      } else if (parsed.tab === 'console' && parsed.approvalId) {
        setHistoryApprovalId(parsed.approvalId);
      }
      setFocusPetDraftId(parsed.petDraftId ?? null);
      if (syncCanonical) {
        syncBrowserPath(
          parsed.redirectPath ??
            buildCanonicalPath({
              tab: parsed.tab,
              consoleSection: parsed.consoleSection,
              approvalId: parsed.approvalId,
              settingsSection: parsed.settingsSection,
              petSubTab: parsed.petSubTab,
            }),
          'replace'
        );
      } else if (parsed.redirectPath) {
        syncBrowserPath(parsed.redirectPath, 'replace');
      }
    },
    [navigateTab, sessions]
  );

  const handleInternalPath = useCallback(
    (path: string) => {
      applyParsedDeepLink(parseDeepLink(path), true);
    },
    [applyParsedDeepLink]
  );

  useEffect(() => {
    const onPopState = () => {
      applyParsedDeepLink(parseDeepLink(), false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [applyParsedDeepLink]);

  const { direction: pageDirection, enteringTab } = usePageNavigationMotion(tab);
  const personaSwitch = usePersonaSwitchMotion(activeTheme, 300);

  if (checkingAuth) {
    return <div className="login-cinema-root" aria-busy="true" />;
  }

  if (!authed) {
    const loginTargetPersona = resolveLoginTargetPersona();
    return (
      <LoginGate
        targetPersona={loginTargetPersona}
        onAuthenticated={() => {
          const preferred = resolveLoginTargetPersona();
          setStoredChatPersonaMode(preferred);
          setChatMode(preferred);
          setLastPersonaTheme(preferred === 'pet' ? 'pet' : 'ops');
          if (!initialRoute.sessionId) setActiveChatSessionId('');
          setAuthed(true);
          setLoginHandover(true);
          setLastActivityAt(Date.now());
          setIsSleeping(false);
          if (loginHandoverTimerRef.current !== null) {
            window.clearTimeout(loginHandoverTimerRef.current);
          }
          loginHandoverTimerRef.current = window.setTimeout(() => {
            setLoginHandover(false);
          }, 360);
        }}
      />
    );
  }

  // Strictly 3 top-level entries: 家 + 抠抠 (primary nav) + 后台 (corner icon entry)
  const navItems: Array<{
    key: TabKey;
    label: string;
    shortLabel: string;
    icon: typeof Home;
  }> = [
    { key: 'home', label: '家', shortLabel: '家', icon: Home },
    { key: 'pet', label: '抠抠', shortLabel: '抠抠', icon: Sparkles },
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
      data-persona-switching={personaSwitch.switching ? 'true' : undefined}
      className={`app-shell-viewport relative w-full muse-canvas-glow text-[var(--text-primary)] flex flex-col md:flex-row overflow-hidden ${
        loginHandover ? 'app-login-handover-in' : ''
      }`}
    >
      {/* Unified Root Full-Screen Background Stage (300ms crossfade on Ops <-> Pet switch) */}
      <RootSceneStage
        activeTheme={activeTheme}
        outgoingTheme={personaSwitch.outgoingTheme}
        switchSeq={personaSwitch.switchSeq}
        authed={authed}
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

      {/* Desktop Sidebar (strictly 3 top-level entries: 家 / 抠抠 + corner 后台) */}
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
            <button
              type="button"
              data-persona-handover="true"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="打开导航边栏"
              title="打开导航与会话边栏"
              className="md:hidden btn-tactile h-10 px-2.5 rounded-[var(--radius-pill)] border border-[var(--border)] bg-[var(--bg-surface)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <PetAvatar persona={activeTheme} variant="badge" size="xs" state={headerTurnState} />
              <span className="pet-display-title text-[13.5px] font-bold text-[var(--text-primary)] leading-none">
                Coco
              </span>
              <Menu className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            </button>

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
              className={`btn-tactile inline-flex items-center gap-2 h-10 md:h-8 px-3 rounded-[var(--radius-pill)] border text-xs font-medium cursor-pointer min-w-0 max-w-full sm:max-w-[85%] ${
                headerTurnState === 'alert'
                  ? 'bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]'
                  : headerTurnState === 'thinking'
                    ? 'bg-[var(--thinking-soft)] border-[var(--thinking-border)] text-[var(--thinking)]'
                    : headerTurnState === 'sleeping'
                      ? 'bg-[var(--sleeping-soft)] border-[var(--sleeping-border)] text-[var(--sleeping)]'
                      : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span
                data-status-dot="true"
                className={`h-2 w-2 rounded-full shrink-0 ${statusDotColor}`}
              />
              <span className="truncate">{statusText}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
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
              className="btn-icon h-10 w-10 md:h-8 md:w-8 border border-[var(--border)] bg-[var(--bg-surface)] cursor-pointer shrink-0"
            >
              <Command className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Persistent Layered Page Stage: transparent over unified App-root background */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-transparent">
          <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
            {visitedTabs.includes('home') && (
              <section
                aria-hidden={tab !== 'home'}
                data-surface="chat"
                data-pane-dir={tab === 'home' ? pageDirection : undefined}
                data-pane-entering={enteringTab === 'home' && !instantApprovalFocus ? 'true' : undefined}
                data-skip-motion={tab === 'home' && instantApprovalFocus ? 'true' : undefined}
                className={`page-pane ${tab === 'home' ? 'page-pane-active' : 'page-pane-inactive'}`}
              >
                <ChatView
                  isActive={tab === 'home'}
                  subscribeWs={subscribe}
                  externalSessions={sessions}
                  onSessionsSync={setSessions}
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
                  draftReviewSignal={draftReviewSignal}
                  onOpsStageBoundsChange={setOpsStageBounds}
                  onUserMessageSent={handleUserMessageSent}
                  onActiveTaskDetected={handleActiveTaskDetected}
                  onJumpApprovals={(approvalId) => {
                    navigateConsole('approvals', approvalId ?? null);
                  }}
                  onNavigatePath={handleInternalPath}
                  onApprovalDecided={(info) => {
                    setApprovalSignal((n) => n + 1);
                    if (info?.decision === 'approve' && info.deliverer === 'pet') setPetHappySeq((n) => n + 1);
                    void refreshPendingCount();
                  }}
                />
              </section>
            )}

            {visitedTabs.includes('pet') && (
              <section
                aria-hidden={tab !== 'pet'}
                data-theme="ops"
                data-pet-console-pane="true"
                data-pane-dir={tab === 'pet' ? pageDirection : undefined}
                data-pane-entering={enteringTab === 'pet' ? 'true' : undefined}
                className={`page-pane bg-[var(--bg-canvas)] text-[var(--text-primary)] ${
                  tab === 'pet' ? 'page-pane-active' : 'page-pane-inactive'
                }`}
              >
                <div aria-hidden="true" className="ops-canvas-grain" />
                <div data-surface="panel" className="relative h-full">
                  <PetView
                    isActive={tab === 'pet'}
                    activeSubTab={petSubTab}
                    onSubTabChange={(sub) => {
                      setFocusPetDraftId(null);
                      handlePetSubTabChange(sub);
                    }}
                    focusDraftId={focusPetDraftId}
                    petBgId={petBgId}
                    onMissingPetBg={handleMissingPetBackground}
                    subscribeWs={subscribe}
                    onApprovalCreated={() => {
                      setApprovalSignal((n) => n + 1);
                      void refreshPendingCount();
                    }}
                    onDraftReviewsChanged={() => setDraftReviewSignal((n) => n + 1)}
                    onDraftingChange={setPetDraftingActive}
                    onPetDraftApproved={() => setPetHappySeq((n) => n + 1)}
                    onNavigateSettingsAppearance={() =>
                      handleInternalPath('/settings?section=appearance')
                    }
                  />
                </div>
              </section>
            )}

            {visitedTabs.includes('memory') && (
              <section
                aria-hidden={tab !== 'memory'}
                data-surface="panel"
                data-pane-dir={tab === 'memory' ? pageDirection : undefined}
                data-pane-entering={enteringTab === 'memory' ? 'true' : undefined}
                className={`page-pane ${tab === 'memory' ? 'page-pane-active' : 'page-pane-inactive'}`}
              >
                <MemoryProseView
                  isActive={tab === 'memory'}
                  onBackHome={() => navigateTab('home')}
                  onOpenVaultRawFiles={() => navigateConsole('vault')}
                />
              </section>
            )}

            {visitedTabs.includes('console') && (
              <section
                aria-hidden={tab !== 'console'}
                data-surface="panel"
                data-pane-dir={tab === 'console' ? pageDirection : undefined}
                data-pane-entering={enteringTab === 'console' ? 'true' : undefined}
                className={`page-pane ${tab === 'console' ? 'page-pane-active' : 'page-pane-inactive'}`}
              >
                <ConsoleScreenView
                  isActive={tab === 'console'}
                  section={consoleSection}
                  onSectionChange={handleConsoleSectionChange}
                  activeTheme={activeTheme}
                  subscribeWs={subscribe}
                  sendWs={send}
                  opsFocusAnchor={opsAnchorReq.anchor}
                  opsFocusAnchorNonce={opsAnchorReq.nonce}
                  draftReviewSignal={draftReviewSignal}
                  backupSignal={backupSignal}
                  onJumpPetReviews={() => handleInternalPath('/pet?tab=reviews')}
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
                />
              </section>
            )}
          </div>
        </main>
      </div>

      {/* Mobile Left Navigation Sidebar Drawer (left-edge right-swipe + top-bar avatar button) */}
      <MobileSidebarDrawer
        open={mobileSidebarOpen}
        onClose={() => setMobileSidebarOpen(false)}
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

      {/* Seamless 360ms post-login persona-closeup handover overlay (crossfades out over live App) */}
      {loginHandover && <LoginGate onAuthenticated={() => {}} exiting targetPersona={chatMode} />}
    </div>
  );
}

export default App;
