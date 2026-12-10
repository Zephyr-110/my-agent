import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  Inbox,
  LogOut,
  Menu,
  MessageCircle,
  Search,
  Sliders,
  Sparkles,
} from 'lucide-react';
import type { ApprovalDto, SessionDto, TaskDto, WsServerEvent } from '@my-agent/shared';
import { ApprovalsView } from './components/ApprovalsView';
import { ChatView } from './components/ChatView';
import { GlobalSearchOverlay } from './components/GlobalSearchOverlay';
import { LoginGate } from './components/LoginGate';
import { MobileSidebarDrawer } from './components/MobileSidebarDrawer';
import { OpsView } from './components/OpsView';
import { PetAvatar } from './components/PetAvatar';
import { PetView } from './components/PetView';
import { RootSceneStage } from './components/RootSceneStage';
import { SettingsView } from './components/SettingsView';
import type { StateBackgroundStageBounds } from './components/StateBackgroundPlayer';
import { VaultPetView, type VaultSubTab } from './components/VaultPetView';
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
import { type PetAvatarState, SLEEP_IDLE_THRESHOLD_MS } from './lib/petState';
import {
  deriveAvatarState,
  deriveSessionTurnAvatarState,
  INITIAL_TURN_MACHINE_STATE,
  reduceTurnState,
} from './lib/turnStateMachine';
import {
  buildCanonicalPath,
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
  const [visitedTabs, setVisitedTabs] = useState<TabKey[]>(() =>
    initialRoute.tab === 'chat' ? ['chat'] : ['chat', initialRoute.tab]
  );
  const [globalToast, setGlobalToast] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);

  const globalToastTimerRef = useRef<number | null>(null);
  const [focusApprovalId, setFocusApprovalId] = useState<string | null>(initialRoute.approvalId);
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

  // Dual persona mode state (single source of truth for data-theme="pet" | "ops")
  const [activeChatSessionId, setActiveChatSessionId] = useState(initialRoute.sessionId ?? '');
  const [chatMode, setChatMode] = useState<'main' | 'pet'>('pet');
  const [petSubTab, setPetSubTab] = useState<PetSubTab>(initialRoute.petSubTab ?? 'social');
  const [vaultSubTab, setVaultSubTab] = useState<VaultSubTab>(
    initialRoute.vaultSubTab ?? 'vault'
  );
  const [lastPersonaTheme, setLastPersonaTheme] = useState<AppTheme>(
    initialRoute.tab === 'ops' ? 'ops' : 'pet'
  );
  const activeChatSessionIdRef = useRef(activeChatSessionId);
  const tabRef = useRef(tab);
  useEffect(() => {
    activeChatSessionIdRef.current = activeChatSessionId;
    tabRef.current = tab;
  }, [activeChatSessionId, tab]);

  // Redirect legacy /vault/pet* or /vault?tab=pet URLs to canonical /pet (no 404)
  useEffect(() => {
    if (initialRoute.redirectPath) {
      syncBrowserPath(initialRoute.redirectPath, 'replace');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pet-only switchable background (persisted in localStorage + server sync)
  const [petBgId, setPetBgId] = useState<PetBackgroundId>(() => getStoredPetBackgroundId());
  // Ops-only background mode: nook (default) / pure-black / off (localStorage persisted per zero-backend freeze)
  const [opsBgMode, setOpsBgMode] = useState<OpsBackgroundMode>(() => getStoredOpsBgMode());
  // Desktop wide-screen right living zone rect reported by OpsLivingPanel inside ChatView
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
    tab === 'ops'
      ? 'ops'
      : tab === 'chat'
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

  // Desktop Ctrl/Cmd+K shortcut to open global search
  useEffect(() => {
    if (!authed) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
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
          const resolvedId =
            currentId && list.some((s) => s.id === currentId) ? currentId : list[0]!.id;
          if (resolvedId !== currentId) setActiveChatSessionId(resolvedId);
          const resolved = resolveSessionTarget(list, resolvedId);
          if (resolved) {
            setChatMode(resolved.mode);
            if (tabRef.current === 'chat') setLastPersonaTheme(resolved.theme);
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
    if (!authed || searchOpen || mobileSidebarOpen) return;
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
  }, [authed, searchOpen, mobileSidebarOpen]);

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
    await api.logout();
    setAuthed(false);
  };

  const navigateTab = useCallback(
    (next: TabKey, options: { syncUrl?: boolean; overrideTheme?: AppTheme } = {}) => {
      setFocusApprovalId(null);
      setVisitedTabs((prev) => (prev.includes(next) ? prev : [...prev, next]));
      setTab(next);
      if (options.overrideTheme) {
        setLastPersonaTheme(options.overrideTheme);
      } else if (next === 'ops') {
        setLastPersonaTheme('ops');
      } else if (next === 'chat') {
        setLastPersonaTheme(chatMode === 'pet' ? 'pet' : 'ops');
      }
      if (options.syncUrl !== false) {
        syncBrowserPath(
          buildCanonicalPath({
            tab: next,
            settingsSection: next === 'settings' ? settingsSection : undefined,
            petSubTab: next === 'pet' ? petSubTab : undefined,
            vaultSubTab: next === 'vault' ? vaultSubTab : undefined,
          }),
          'replace'
        );
      }
    },
    [chatMode, petSubTab, settingsSection, vaultSubTab]
  );

  const handlePetSubTabChange = useCallback((nextSub: PetSubTab) => {
    setPetSubTab(nextSub);
    syncBrowserPath(buildCanonicalPath({ tab: 'pet', petSubTab: nextSub }), 'replace');
  }, []);

  const handleVaultSubTabChange = useCallback((nextSub: VaultSubTab) => {
    setVaultSubTab(nextSub);
    syncBrowserPath(buildCanonicalPath({ tab: 'vault', vaultSubTab: nextSub }), 'replace');
  }, []);

  const handleSettingsSectionChange = useCallback((nextSection: SettingsSection) => {
    setSettingsSection(nextSection);
    syncBrowserPath(buildCanonicalPath({ tab: 'settings', settingsSection: nextSection }), 'replace');
  }, []);

  const handleSidebarSelectSession = useCallback(
    (sessionId: string) => {
      const resolved = resolveSessionTarget(sessions, sessionId);
      if (resolved) setChatMode(resolved.mode);
      setActiveChatSessionId(sessionId);
      navigateTab('chat', { overrideTheme: resolved?.theme });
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
        setChatMode(kind);
        navigateTab('chat', { overrideTheme: kind === 'pet' ? 'pet' : 'ops' });
      } catch {
        showGlobalNotice('新建会话失败，请稍后重试');
      }
    },
    [navigateTab, showGlobalNotice]
  );

  const handleSidebarSwitchMode = useCallback(
    async (kind: 'main' | 'pet') => {
      const nextTheme: AppTheme = kind === 'pet' ? 'pet' : 'ops';
      const target = findPreferredSessionForMode(sessions, kind);
      if (target) {
        setChatMode(kind);
        setLastPersonaTheme(nextTheme);
        setActiveChatSessionId(target.id);
        if (tab === 'ops' || tab === 'pet') navigateTab('chat', { overrideTheme: nextTheme });
      } else {
        await handleSidebarCreateSession(kind);
      }
      showGlobalNotice(
        kind === 'pet'
          ? '已切换至营业模式：写文案、回评论（隔离主机权限）'
          : '已切换至运维模式：管主机、查日志、跑命令'
      );
    },
    [handleSidebarCreateSession, navigateTab, sessions, showGlobalNotice, tab]
  );

  const handleInternalPath = useCallback(
    (path: string) => {
      const parsed = parseDeepLink(path);
      if (parsed.settingsSection) setSettingsSection(parsed.settingsSection);
      if (parsed.petSubTab) setPetSubTab(parsed.petSubTab);
      if (parsed.vaultSubTab) setVaultSubTab(parsed.vaultSubTab);
      const targetSession = resolveSessionTarget(sessions, parsed.sessionId);
      if (targetSession) setChatMode(targetSession.mode);
      if (parsed.sessionId) setActiveChatSessionId(parsed.sessionId);
      if (parsed.opsAnchor) {
        setOpsAnchorReq((prev) => ({ anchor: parsed.opsAnchor ?? null, nonce: prev.nonce + 1 }));
      }
      if (parsed.vaultFilePath) {
        setVaultFileReq((prev) => ({ path: parsed.vaultFilePath ?? null, nonce: prev.nonce + 1 }));
      }
      navigateTab(parsed.tab, { syncUrl: false, overrideTheme: targetSession?.theme });
      setFocusApprovalId(parsed.approvalId);
      setFocusPetDraftId(parsed.petDraftId ?? null);
      syncBrowserPath(
        parsed.redirectPath ??
          buildCanonicalPath({
            tab: parsed.tab,
            approvalId: parsed.approvalId,
            settingsSection: parsed.settingsSection,
            petSubTab: parsed.petSubTab,
            vaultSubTab: parsed.vaultSubTab,
          }),
        'replace'
      );
    },
    [navigateTab, sessions]
  );

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseDeepLink();
      if (parsed.settingsSection) setSettingsSection(parsed.settingsSection);
      if (parsed.petSubTab) setPetSubTab(parsed.petSubTab);
      if (parsed.vaultSubTab) setVaultSubTab(parsed.vaultSubTab);
      const targetSession = resolveSessionTarget(sessions, parsed.sessionId);
      if (targetSession) setChatMode(targetSession.mode);
      if (parsed.sessionId) setActiveChatSessionId(parsed.sessionId);
      if (parsed.opsAnchor) {
        setOpsAnchorReq((prev) => ({ anchor: parsed.opsAnchor ?? null, nonce: prev.nonce + 1 }));
      }
      if (parsed.vaultFilePath) {
        setVaultFileReq((prev) => ({ path: parsed.vaultFilePath ?? null, nonce: prev.nonce + 1 }));
      }
      navigateTab(parsed.tab, { syncUrl: false, overrideTheme: targetSession?.theme });
      setFocusApprovalId(parsed.approvalId);
      setFocusPetDraftId(parsed.petDraftId ?? null);
      if (parsed.redirectPath) syncBrowserPath(parsed.redirectPath, 'replace');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [navigateTab, sessions]);

  const { direction: pageDirection, enteringTab } = usePageNavigationMotion(tab);
  const personaSwitch = usePersonaSwitchMotion(activeTheme, 300);

  if (checkingAuth) {
    return <div className="login-cinema-root" aria-busy="true" />;
  }

  if (!authed) {
    return (
      <LoginGate
        onAuthenticated={() => {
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

  const navItems: Array<{
    key: TabKey;
    label: string;
    shortLabel: string;
    icon: typeof MessageCircle;
  }> = [
    { key: 'chat', label: '对话', shortLabel: '对话', icon: MessageCircle },
    { key: 'pet', label: '宠物', shortLabel: '宠物', icon: Sparkles },
    { key: 'approvals', label: '审批', shortLabel: '审批', icon: Inbox },
    { key: 'vault', label: '记忆', shortLabel: '记忆', icon: BookOpen },
    { key: 'ops', label: '主机体检', shortLabel: '体检', icon: Activity },
    { key: 'settings', label: '设置', shortLabel: '设置', icon: Sliders },
  ];

  const activeNavIndex = Math.max(
    0,
    navItems.findIndex((item) => item.key === tab)
  );

  const isDesktopOpsChatSplit =
    tab === 'chat' && activeTheme === 'ops' && Boolean(opsStageBounds && opsStageBounds.width > 0);
  const opsSurfaceContext: 'chat-desktop-split' | 'chat-full' | 'panel' = isDesktopOpsChatSplit
    ? 'chat-desktop-split'
    : tab === 'chat'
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
            tab === 'chat' ? 'md:top-[114px]' : 'md:top-[60px]'
          } left-1/2 md:left-[calc(50%+112px)] -translate-x-1/2 z-50 rounded-[var(--radius-pill)] bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] px-4 py-2 text-xs font-medium shadow-lg max-w-[90vw] text-center`}
        >
          {globalToast}
        </div>
      )}

      {/* Desktop Flat Sidebar (single component skinned by CSS variables) */}
      <aside className="relative z-10 hidden md:flex w-[224px] shrink-0 flex-col app-sidebar-surface border-r border-[var(--border)]">
        <div
          data-ops-gold-divider="sidebar-brand"
          data-persona-handover="true"
          className="px-4 py-4 flex items-center gap-3 border-b border-[var(--border)]"
        >
          <PetAvatar persona={activeTheme} variant="badge" size="sm" state={petState} />
          <div className="min-w-0">
            <div data-ops-display-spot="brand" className="flex items-baseline gap-1.5">
              <span
                data-persona-brand-name="desktop"
                className="pet-display-title ops-display-brand text-[16px] font-bold text-[var(--text-primary)] leading-tight"
              >
                {activePersona.name}
              </span>
              <span className="ops-display-kicker text-[11px] font-mono text-[var(--text-muted)]">
                {activePersona.badgeTag}
              </span>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 text-[11.5px] text-[var(--text-secondary)]">
              <span
                className={`h-2 w-2 rounded-full ${
                  connected ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]'
                }`}
              />
              <span>{connected ? '已连接' : '重连中'}</span>
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-3 overflow-y-auto">
          <div className="relative space-y-1">
            <span
              aria-hidden="true"
              data-nav-bg-slider="true"
              className="nav-bg-slider pointer-events-none absolute inset-x-0 top-0 h-10 rounded-[var(--radius-card)] bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-[var(--shadow-soft)] z-0"
              style={{ transform: `translate3d(0, ${activeNavIndex * 44}px, 0)` }}
            />
            <span
              aria-hidden="true"
              className="nav-indicator pointer-events-none absolute left-0 top-2 w-[3px] h-6 rounded-[var(--radius-pill)] bg-[var(--primary)] z-20"
              style={{ transform: `translate3d(0, ${activeNavIndex * 44}px, 0)` }}
            />
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  data-sidebar-nav-item="true"
                  onClick={() => navigateTab(item.key)}
                  className={`btn-tactile relative z-10 w-full h-10 flex items-center justify-between px-3.5 rounded-[var(--radius-card)] text-[13.5px] cursor-pointer border border-transparent ${
                    active
                      ? 'bg-transparent text-[var(--text-primary)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon
                      className={`h-4 w-4 ${active ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'}`}
                    />
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        <div className="p-3 border-t border-[var(--border)] space-y-1">
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="btn-tactile w-full h-9 flex items-center gap-2.5 px-3.5 rounded-[var(--radius-control)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            退出登录
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0 min-h-0">
        {/* Clean Status Bar: Mobile sidebar trigger + sole active status/approval pill on left; Search on right */}
        <header className="h-14 md:h-13 shrink-0 px-3 md:px-6 border-b border-[var(--border)] bg-[var(--bg-header)] backdrop-blur-md flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              data-persona-handover="true"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="打开导航边栏"
              title="打开导航与会话边栏"
              className="md:hidden btn-tactile h-10 px-2 rounded-[var(--radius-pill)] border border-[var(--border)] bg-[var(--bg-surface)] inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
            >
              <PetAvatar persona={activeTheme} variant="badge" size="xs" state={petState} />
              <Menu className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
            </button>

            <button
              type="button"
              data-status-pill-tone={headerTurnState}
              onClick={() => {
                if (turnState.phase === 'error') {
                  dispatchTurn({ type: 'clear_error' });
                } else {
                  navigateTab('ops');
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

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setMobileSidebarOpen(false);
                setSearchOpen(true);
              }}
              aria-label="全局搜索"
              title="全局搜索（Ctrl/⌘ + K）"
              className="btn-icon h-10 w-10 md:h-8 md:w-8 border border-[var(--border)] bg-[var(--bg-surface)] cursor-pointer shrink-0"
            >
              <Search className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Persistent Layered Page Stage: transparent over unified App-root background */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-transparent">
          <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
            {visitedTabs.includes('chat') && (
            <section
              aria-hidden={tab !== 'chat'}
              data-surface="chat"
              data-pane-dir={tab === 'chat' ? pageDirection : undefined}
              data-pane-entering={enteringTab === 'chat' ? 'true' : undefined}
              className={`page-pane ${tab === 'chat' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <ChatView
                isActive={tab === 'chat'}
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
                draftReviewSignal={draftReviewSignal}
                onOpsStageBoundsChange={setOpsStageBounds}
                onUserMessageSent={handleUserMessageSent}
                onActiveTaskDetected={handleActiveTaskDetected}
                onJumpApprovals={(approvalId) => {
                  navigateTab('approvals');
                  setFocusApprovalId(approvalId ?? null);
                }}
                onNavigatePath={handleInternalPath}
                onApprovalDecided={() => {
                  setApprovalSignal((n) => n + 1);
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
                  onNavigateSettingsAppearance={() => handleInternalPath('/settings?section=appearance')}
                />
              </div>
            </section>
          )}
          {visitedTabs.includes('approvals') && (
            <section
              aria-hidden={tab !== 'approvals'}
              data-surface="panel"
              data-pane-dir={tab === 'approvals' ? pageDirection : undefined}
              data-pane-entering={enteringTab === 'approvals' ? 'true' : undefined}
              className={`page-pane ${tab === 'approvals' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <ApprovalsView
                activeTheme={activeTheme}
                refreshSignal={approvalSignal}
                focusApprovalId={focusApprovalId}
                onChanged={() => void refreshPendingCount()}
              />
            </section>
          )}
          {visitedTabs.includes('ops') && (
            <section
              aria-hidden={tab !== 'ops'}
              data-surface="panel"
              data-ops-short-scrim="true"
              data-pane-dir={tab === 'ops' ? pageDirection : undefined}
              data-pane-entering={enteringTab === 'ops' ? 'true' : undefined}
              className={`page-pane ${tab === 'ops' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <OpsView
                isActive={tab === 'ops'}
                focusAnchor={opsAnchorReq.anchor}
                focusAnchorNonce={opsAnchorReq.nonce}
                subscribeWs={subscribe}
                sendWs={send}
                draftReviewSignal={draftReviewSignal}
                backupSignal={backupSignal}
                onJumpApprovals={() => navigateTab('approvals')}
                onJumpPetReviews={() => handleInternalPath('/pet?tab=reviews')}
                onJumpVaultBackup={() => handleInternalPath('/vault?tab=backup')}
              />
            </section>
          )}
          {visitedTabs.includes('vault') && (
            <section
              aria-hidden={tab !== 'vault'}
              data-surface="panel"
              data-pane-dir={tab === 'vault' ? pageDirection : undefined}
              data-pane-entering={enteringTab === 'vault' ? 'true' : undefined}
              className={`page-pane ${tab === 'vault' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <VaultPetView
                activeTheme={activeTheme}
                isActive={tab === 'vault'}
                activeSubTab={vaultSubTab}
                onSubTabChange={handleVaultSubTabChange}
                focusFilePath={vaultFileReq.path}
                focusFileNonce={vaultFileReq.nonce}
                onBackupChanged={() => setBackupSignal((n) => n + 1)}
              />
            </section>
          )}
          {visitedTabs.includes('settings') && (
            <section
              aria-hidden={tab !== 'settings'}
              data-surface="panel"
              data-ops-short-scrim="true"
              data-pane-dir={tab === 'settings' ? pageDirection : undefined}
              data-pane-entering={enteringTab === 'settings' ? 'true' : undefined}
              className={`page-pane ${tab === 'settings' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <SettingsView
                isActive={tab === 'settings'}
                activeSection={settingsSection}
                onSectionChange={handleSettingsSectionChange}
                petBgId={petBgId}
                onPetBgChange={handlePetBgChange}
                onMissingPetBg={handleMissingPetBackground}
                opsBgMode={opsBgMode}
                onOpsBgModeChange={handleOpsBgModeChange}
                isPetTheme={activeTheme === 'pet'}
              />
            </section>
          )}
          </div>
        </main>
      </div>

      {/* Mobile Left Navigation Sidebar Drawer (left-edge right-swipe + top-bar avatar button; replaces mobile bottom bar) */}
      <MobileSidebarDrawer
        open={mobileSidebarOpen}
        onClose={() => setMobileSidebarOpen(false)}
        navItems={navItems}
        activeTab={tab}
        onNavigateTab={(next) => navigateTab(next)}
        chatMode={chatMode}
        onSwitchMode={(mode) => void handleSidebarSwitchMode(mode)}
        sessions={sessions}
        loadingSessions={loadingSessions}
        activeSessionId={activeChatSessionId}
        onSelectSession={handleSidebarSelectSession}
        onCreateSession={(kind) => void handleSidebarCreateSession(kind)}
        petState={petState}
        activeTheme={activeTheme}
        connected={connected}
        onLogout={() => void handleLogout()}
      />

      {/* Full-Screen Global Search Overlay (z-50) */}
      <GlobalSearchOverlay
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectPath={handleInternalPath}
        onSessionsLoaded={setSessions}
      />

      {/* Seamless 340ms post-login CRT handover overlay (crossfades out over live App) */}
      {loginHandover && <LoginGate onAuthenticated={() => {}} exiting />}
    </div>
  );
}

export default App;
