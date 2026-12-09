import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  Inbox,
  LogOut,
  MessageCircle,
  Search,
  Sliders,
  Sparkles,
} from 'lucide-react';
import type { TaskDto, WsServerEvent } from '@my-agent/shared';
import { ApprovalsView } from './components/ApprovalsView';
import { ChatView } from './components/ChatView';
import { GlobalSearchOverlay } from './components/GlobalSearchOverlay';
import { LoginGate } from './components/LoginGate';
import { OpsView } from './components/OpsView';
import { PetAvatar } from './components/PetAvatar';
import { PetView } from './components/PetView';
import { type SettingsSection, SettingsView } from './components/SettingsView';
import { VaultPetView, type VaultSubTab } from './components/VaultPetView';
import { api, getStoredToken } from './lib/api';
import { subscribeGlobalToast } from './lib/clipboard';
import {
  getStoredPetBackgroundId,
  isValidPetBackgroundId,
  type PetBackgroundId,
  setStoredPetBackgroundId,
} from './lib/petBackgrounds';
import { type PetAvatarState, SLEEP_IDLE_THRESHOLD_MS } from './lib/petState';
import {
  buildCanonicalPath,
  type OpsAnchor,
  parseDeepLink,
  type PetSubTab,
  syncBrowserPath,
  type TabKey,
} from './lib/routes';
import { useAgentWebSocket } from './lib/ws';

export type { TabKey };
export type AppTheme = 'pet' | 'ops';

interface LiveActivityState {
  kind: 'idle' | 'thinking' | 'working' | 'alert';
  text: string;
  activeTaskId: string | null;
}

function formatToolActivity(tool: string): string {
  switch (tool) {
    case 'exec_shell':
      return '正在执行主机命令…';
    case 'read_memory':
      return '正在翻阅记忆档案…';
    case 'write_memory':
      return '正在写入记忆档案…';
    case 'search_sessions':
    case 'read_session':
      return '正在检索历史对话…';
    case 'etckeeper_commit':
      return '正在保存配置快照…';
    case 'draft_pet_promo':
    case 'draft_pet_daily':
      return '正在起草社媒文案…';
    case 'record_daily_note':
      return '正在记录日常并过脱敏关口…';
    case 'list_pet_drafts':
    case 'review_pet_draft':
      return '正在运维过审宠物草稿…';
    case 'list_pet_snippets':
      return '正在翻看脱敏素材池…';
    case 'spawn_task':
      return '正在执行后台分身任务…';
    default:
      return `正在执行 ${tool}…`;
  }
}

export function App() {
  const initialRoute = parseDeepLink();
  const [authed, setAuthed] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<TabKey>(initialRoute.tab);
  const [visitedTabs, setVisitedTabs] = useState<TabKey[]>(() =>
    initialRoute.tab === 'chat' ? ['chat'] : ['chat', initialRoute.tab]
  );
  const [globalToast, setGlobalToast] = useState<string | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  // Detect mobile soft keyboard via visualViewport so fixed bottom nav never rides above keyboard
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let baselineHeight = Math.max(window.innerHeight, vv.height);

    const evaluate = () => {
      if (window.innerWidth >= 768) {
        setKeyboardOpen(false);
        return;
      }
      const active = document.activeElement;
      const isEditable =
        active instanceof HTMLElement &&
        (active.tagName === 'TEXTAREA' ||
          active.tagName === 'INPUT' ||
          active.isContentEditable);
      if (!isEditable && vv.height > baselineHeight) {
        baselineHeight = vv.height;
      }
      const heightDiff = Math.max(window.innerHeight - vv.height, baselineHeight - vv.height);
      setKeyboardOpen(isEditable && heightDiff > 120);
    };

    const handleFocusChange = () => {
      window.setTimeout(evaluate, 60);
    };

    vv.addEventListener('resize', evaluate);
    window.addEventListener('focusin', handleFocusChange);
    window.addEventListener('focusout', handleFocusChange);
    return () => {
      vv.removeEventListener('resize', evaluate);
      window.removeEventListener('focusin', handleFocusChange);
      window.removeEventListener('focusout', handleFocusChange);
    };
  }, []);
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

  // Redirect legacy /vault/pet* or /vault?tab=pet URLs to canonical /pet (no 404)
  useEffect(() => {
    if (initialRoute.redirectPath) {
      syncBrowserPath(initialRoute.redirectPath, 'replace');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pet-only switchable background (persisted in localStorage)
  const [petBgId, setPetBgId] = useState<PetBackgroundId>(() => getStoredPetBackgroundId());

  // Avatar state machine signals (driven strictly by real WS events, session tasks, approvals & idle clock)
  const [pendingCount, setPendingCount] = useState(0);
  const [approvalSignal, setApprovalSignal] = useState(0);
  const [draftReviewSignal, setDraftReviewSignal] = useState(0);
  const [backupSignal, setBackupSignal] = useState(0);
  const [sessionHasRunningTask, setSessionHasRunningTask] = useState(false);
  const [liveActivity, setLiveActivity] = useState<LiveActivityState>({
    kind: 'idle',
    text: '运行正常 · 随时待命',
    activeTaskId: null,
  });
  const [lastActivityAt, setLastActivityAt] = useState<number>(() => Date.now());
  const [isSleeping, setIsSleeping] = useState(false);
  const activeStreamTasksRef = useRef(new Set<string>());

  const activeTheme: AppTheme =
    tab === 'ops'
      ? 'ops'
      : tab === 'pet'
        ? 'pet'
        : tab === 'chat'
          ? chatMode === 'pet'
            ? 'pet'
            : 'ops'
          : lastPersonaTheme;

  // Sync theme attribute on <html> and mobile status-bar theme-color
  useEffect(() => {
    const resolved: AppTheme = authed ? activeTheme : 'pet';
    document.documentElement.dataset.theme = resolved;
    const metaTheme = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.content = resolved === 'ops' ? '#0B0F14' : '#FAF6F0';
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

  // Global toast notifications (e.g. manual copy fallback in restricted mobile WebViews)
  useEffect(() => {
    const unsub = subscribeGlobalToast((message) => {
      setGlobalToast(message);
      if (globalToastTimerRef.current !== null) {
        window.clearTimeout(globalToastTimerRef.current);
      }
      globalToastTimerRef.current = window.setTimeout(() => {
        setGlobalToast(null);
      }, 2600);
    });
    return () => {
      unsub();
      if (globalToastTimerRef.current !== null) {
        window.clearTimeout(globalToastTimerRef.current);
      }
    };
  }, []);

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

  const handleUserMessageSent = useCallback(
    (taskId?: string) => {
      markRealActivity();
      setLiveActivity((prev) => {
        if (taskId && activeStreamTasksRef.current.has(taskId)) {
          return prev;
        }
        return {
          kind: 'thinking',
          text: '抠抠正在思考…',
          activeTaskId: taskId ?? prev.activeTaskId ?? '__pending__',
        };
      });
    },
    [markRealActivity]
  );

  const handleActiveTaskDetected = useCallback((runningTask: TaskDto | null) => {
    setSessionHasRunningTask(Boolean(runningTask));
    if (runningTask) {
      setIsSleeping(false);
      setLiveActivity((prev) => {
        if (prev.kind === 'working' || prev.kind === 'alert') return prev;
        const alreadyStreamed = activeStreamTasksRef.current.has(runningTask.id);
        if (runningTask.status === 'PENDING' || (runningTask.step_count === 0 && !alreadyStreamed)) {
          return {
            kind: 'thinking',
            text: '抠抠正在思考…',
            activeTaskId: runningTask.id,
          };
        }
        return {
          kind: 'working',
          text: '抠抠正在干活…',
          activeTaskId: runningTask.id,
        };
      });
    }
  }, []);

  const refreshPendingCount = useCallback(async () => {
    try {
      const pending = await api.listApprovals('PENDING');
      setPendingCount(pending.length);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const token = getStoredToken();
    if (!token) {
      Promise.resolve().then(() => {
        if (!cancelled) setCheckingAuth(false);
      });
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
    if (!authed) return;
    let cancelled = false;
    api
      .listApprovals('PENDING')
      .then((pending) => {
        if (!cancelled) setPendingCount(pending.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authed]);

  // Real idle clock -> transitions into `sleeping` after SLEEP_IDLE_THRESHOLD_MS with zero activity/tasks/approvals
  const canEnterSleep =
    authed &&
    liveActivity.kind === 'idle' &&
    liveActivity.activeTaskId === null &&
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

      if (event.type === 'approval.created') {
        setApprovalSignal((n) => n + 1);
        void refreshPendingCount();
      } else if (event.type === 'chat.delta') {
        activeStreamTasksRef.current.add(event.payload.task_id);
        setLiveActivity({
          kind: 'working',
          text: '抠抠正在回复…',
          activeTaskId: event.payload.task_id,
        });
      } else if (event.type === 'chat.tool_call') {
        if (event.payload.status === 'started') {
          activeStreamTasksRef.current.add(event.payload.task_id);
          setLiveActivity({
            kind: 'working',
            text: formatToolActivity(event.payload.tool),
            activeTaskId: event.payload.task_id,
          });
        } else if (event.payload.status === 'completed') {
          setLiveActivity({
            kind: 'thinking',
            text: '抠抠正在整理结果…',
            activeTaskId: event.payload.task_id,
          });
        } else if (event.payload.status === 'waiting_approval') {
          void refreshPendingCount();
          setLiveActivity({
            kind: 'idle',
            text: '等待审批确认',
            activeTaskId: null,
          });
        } else if (event.payload.status === 'error') {
          setLiveActivity({
            kind: 'alert',
            text: `${event.payload.tool} 执行遇到异常`,
            activeTaskId: null,
          });
        }
      } else if (event.type === 'ops.shell_output') {
        activeStreamTasksRef.current.add(event.payload.task_id);
        setLiveActivity({
          kind: 'working',
          text: '正在执行主机命令…',
          activeTaskId: event.payload.task_id,
        });
      } else if (event.type === 'task.status') {
        const { task_id, status, step, summary } = event.payload;
        if (status === 'PENDING') {
          if (!activeStreamTasksRef.current.has(task_id)) {
            setLiveActivity({
              kind: 'thinking',
              text: '抠抠正在思考…',
              activeTaskId: task_id,
            });
          }
        } else if (status === 'RUNNING') {
          if (step === 0 && !activeStreamTasksRef.current.has(task_id)) {
            setLiveActivity({
              kind: 'thinking',
              text: '抠抠正在思考…',
              activeTaskId: task_id,
            });
          } else {
            setLiveActivity({
              kind: 'working',
              text: summary ? `抠抠正在干活 · ${summary}` : '抠抠正在干活…',
              activeTaskId: task_id,
            });
          }
        } else if (status === 'FAILED') {
          activeStreamTasksRef.current.delete(task_id);
          setLiveActivity({
            kind: 'alert',
            text: '任务执行异常，请查看对话详情',
            activeTaskId: null,
          });
        } else if (status === 'WAITING_CONTINUE') {
          activeStreamTasksRef.current.delete(task_id);
          setLiveActivity({
            kind: 'idle',
            text: '已达阶段轮次上限 · 等待点击继续',
            activeTaskId: null,
          });
        } else if (
          status === 'COMPLETED' ||
          status === 'ABORTED' ||
          status === 'WAITING_APPROVAL'
        ) {
          activeStreamTasksRef.current.delete(task_id);
          if (status === 'WAITING_APPROVAL') {
            void refreshPendingCount();
          }
          setLiveActivity({
            kind: 'idle',
            text: '运行正常 · 随时待命',
            activeTaskId: null,
          });
        }
      }
    },
    [markRealActivity, refreshPendingCount]
  );

  const { connected, send, subscribe } = useAgentWebSocket(authed, handleWsEvent);

  const petState: PetAvatarState =
    liveActivity.kind === 'alert'
      ? 'alert'
      : pendingCount > 0
        ? 'waiting_approval'
        : liveActivity.kind === 'working'
          ? 'working'
          : liveActivity.kind === 'thinking'
            ? 'thinking'
            : isSleeping
              ? 'sleeping'
              : 'idle';

  const statusText =
    petState === 'alert'
      ? liveActivity.text
      : petState === 'waiting_approval'
        ? `有 ${pendingCount} 项高危或外发操作待审批`
        : petState === 'working' || petState === 'thinking'
          ? liveActivity.text
          : petState === 'sleeping'
            ? '抠抠正在打盹，发条消息就能叫醒它…'
            : connected
              ? '运行正常 · 随时待命'
              : '正在重连服务端…';

  const statusDotColor =
    petState === 'alert'
      ? 'bg-[var(--danger)]'
      : petState === 'waiting_approval'
        ? 'bg-[var(--warning)]'
        : petState === 'working'
          ? 'bg-[var(--primary)] animate-pulse'
          : petState === 'thinking'
            ? 'bg-[var(--thinking)] animate-pulse'
            : petState === 'sleeping'
              ? 'bg-[var(--sleeping)]'
              : connected
                ? 'bg-[var(--success)]'
                : 'bg-[var(--text-muted)]';

  const handleLogout = async () => {
    await api.logout();
    setAuthed(false);
  };

  const navigateTab = useCallback(
    (next: TabKey, options: { syncUrl?: boolean } = {}) => {
      setFocusApprovalId(null);
      setVisitedTabs((prev) => (prev.includes(next) ? prev : [...prev, next]));
      setTab(next);
      if (next === 'ops') {
        setLastPersonaTheme('ops');
      } else if (next === 'pet') {
        setLastPersonaTheme('pet');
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

  const handleInternalPath = useCallback(
    (path: string) => {
      const parsed = parseDeepLink(path);
      if (parsed.settingsSection) {
        setSettingsSection(parsed.settingsSection);
      }
      if (parsed.petSubTab) {
        setPetSubTab(parsed.petSubTab);
      }
      if (parsed.vaultSubTab) {
        setVaultSubTab(parsed.vaultSubTab);
      }
      if (parsed.sessionId) {
        setActiveChatSessionId(parsed.sessionId);
      }
      if (parsed.opsAnchor) {
        setOpsAnchorReq((prev) => ({ anchor: parsed.opsAnchor ?? null, nonce: prev.nonce + 1 }));
      }
      if (parsed.vaultFilePath) {
        setVaultFileReq((prev) => ({ path: parsed.vaultFilePath ?? null, nonce: prev.nonce + 1 }));
      }
      navigateTab(parsed.tab, { syncUrl: false });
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
    [navigateTab]
  );

  useEffect(() => {
    const onPopState = () => {
      const parsed = parseDeepLink();
      if (parsed.settingsSection) setSettingsSection(parsed.settingsSection);
      if (parsed.petSubTab) setPetSubTab(parsed.petSubTab);
      if (parsed.vaultSubTab) {
        setVaultSubTab(parsed.vaultSubTab);
      }
      if (parsed.sessionId) setActiveChatSessionId(parsed.sessionId);
      if (parsed.opsAnchor) {
        setOpsAnchorReq((prev) => ({ anchor: parsed.opsAnchor ?? null, nonce: prev.nonce + 1 }));
      }
      if (parsed.vaultFilePath) {
        setVaultFileReq((prev) => ({ path: parsed.vaultFilePath ?? null, nonce: prev.nonce + 1 }));
      }
      navigateTab(parsed.tab, { syncUrl: false });
      setFocusApprovalId(parsed.approvalId);
      setFocusPetDraftId(parsed.petDraftId ?? null);
      if (parsed.redirectPath) {
        syncBrowserPath(parsed.redirectPath, 'replace');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [navigateTab]);

  if (checkingAuth) {
    return (
      <div
        data-theme="pet"
        className="min-h-screen muse-login-bg flex flex-col items-center justify-center gap-4 text-sm text-[var(--text-secondary)]"
      >
        <PetAvatar variant="hero" size="lg" state="working" />
        <span>正在唤醒抠抠…</span>
      </div>
    );
  }

  if (!authed) {
    return (
      <LoginGate
        onAuthenticated={() => {
          setAuthed(true);
          setLastActivityAt(Date.now());
          setIsSleeping(false);
        }}
      />
    );
  }

  // Flat 6-item primary navigation — Pet promoted to top-level
  const navItems: Array<{
    key: TabKey;
    label: string;
    shortLabel: string;
    icon: typeof MessageCircle;
    badge?: number;
  }> = [
    { key: 'chat', label: '对话', shortLabel: '对话', icon: MessageCircle },
    { key: 'pet', label: '宠物', shortLabel: '宠物', icon: Sparkles },
    { key: 'approvals', label: '审批', shortLabel: '审批', icon: Inbox, badge: pendingCount },
    { key: 'vault', label: '记忆', shortLabel: '记忆', icon: BookOpen },
    { key: 'ops', label: '主机体检', shortLabel: '体检', icon: Activity },
    { key: 'settings', label: '设置', shortLabel: '设置', icon: Sliders },
  ];

  const activeNavIndex = Math.max(
    0,
    navItems.findIndex((item) => item.key === tab)
  );

  return (
    <div
      data-theme={activeTheme}
      className="app-shell-viewport w-screen muse-canvas-glow text-[var(--text-primary)] flex flex-col md:flex-row overflow-hidden"
    >
      {/* Global Toast Overlay (copy fallback & system notices) */}
      {globalToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[calc(var(--bottom-nav-h)+env(safe-area-inset-bottom,0px)+0.75rem)] md:bottom-6 left-1/2 -translate-x-1/2 z-50 rounded-[var(--radius-pill)] bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] px-4 py-2 text-xs font-medium shadow-lg max-w-[90vw] text-center"
        >
          {globalToast}
        </div>
      )}

      {/* Desktop Flat Sidebar (single component skinned by CSS variables) */}
      <aside className="hidden md:flex w-[224px] shrink-0 flex-col bg-[var(--bg-sidebar)] border-r border-[var(--border)]">
        <div className="px-4 py-4 flex items-center gap-3 border-b border-[var(--border)]">
          <PetAvatar variant="badge" size="sm" state={petState} />
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="text-[16px] font-bold text-[var(--text-primary)] leading-tight">
                抠抠
              </span>
              <span className="text-xs font-mono text-[var(--text-muted)]">
                {activeTheme === 'ops' ? 'OPS' : 'Coco'}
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
              className="nav-indicator pointer-events-none absolute left-0 top-2 w-[3px] h-6 rounded-[var(--radius-pill)] bg-[var(--primary)] z-10"
              style={{ transform: `translateY(${activeNavIndex * 44}px)` }}
            />
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigateTab(item.key)}
                  className={`btn-tactile w-full h-10 flex items-center justify-between px-3.5 rounded-[var(--radius-card)] text-[13.5px] cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold border border-[var(--border-strong)] shadow-[var(--shadow-soft)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon
                      className={`h-4 w-4 ${active ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'}`}
                    />
                    {item.label}
                  </span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="min-w-[20px] h-[20px] px-1.5 rounded-[var(--radius-pill)] bg-[var(--danger)] text-[var(--danger-fg)] text-[11px] font-mono font-bold flex items-center justify-center">
                      {item.badge}
                    </span>
                  )}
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
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Clean Status Bar: Status dot + text on left; Bell ONLY shown when pendingCount > 0 */}
        <header className="h-14 md:h-13 shrink-0 px-4 md:px-6 border-b border-[var(--border)] bg-[var(--bg-header)] backdrop-blur-md flex items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={() => {
              if (pendingCount > 0) navigateTab('approvals');
              else if (liveActivity.kind === 'alert') {
                setLiveActivity({
                  kind: 'idle',
                  text: '运行正常 · 随时待命',
                  activeTaskId: null,
                });
              } else {
                navigateTab('ops');
              }
            }}
            className={`btn-tactile inline-flex items-center gap-2 h-10 md:h-8 px-3 rounded-[var(--radius-pill)] border text-xs font-medium cursor-pointer min-w-0 max-w-full sm:max-w-[75%] ${
              petState === 'alert'
                ? 'bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]'
                : petState === 'waiting_approval'
                  ? 'bg-[var(--warning-soft)] border-[var(--warning-border)] text-[var(--warning)]'
                  : petState === 'thinking'
                    ? 'bg-[var(--thinking-soft)] border-[var(--thinking-border)] text-[var(--thinking)]'
                    : petState === 'sleeping'
                      ? 'bg-[var(--sleeping-soft)] border-[var(--sleeping-border)] text-[var(--sleeping)]'
                      : 'bg-[var(--bg-surface)] border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className={`h-2 w-2 rounded-full shrink-0 ${statusDotColor}`} />
            <span className="truncate">{statusText}</span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="全局搜索"
              title="全局搜索（Ctrl/⌘ + K）"
              className="btn-icon h-10 w-10 md:h-8 md:w-8 border border-[var(--border)] bg-[var(--bg-surface)] cursor-pointer shrink-0"
            >
              <Search className="h-4 w-4" />
            </button>
            {pendingCount > 0 && (
              <button
                type="button"
                onClick={() => navigateTab('approvals')}
                className="btn-danger border border-transparent h-10 md:h-8 px-3 text-xs inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <Bell className="h-3.5 w-3.5" />
                <span>待审批</span>
                <span className="font-mono font-bold tabular-nums">{pendingCount}</span>
              </button>
            )}
          </div>
        </header>

        {/* Persistent Layered Page Stage: smooth 185ms container transitions, zero white flash, zero state loss */}
        <main
          className={`flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-canvas)] ${
            keyboardOpen
              ? 'pb-0'
              : 'pb-[calc(var(--bottom-nav-h)+env(safe-area-inset-bottom,0px))] md:pb-0'
          }`}
        >
          <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden">
            {visitedTabs.includes('chat') && (
            <section
              aria-hidden={tab !== 'chat'}
              className={`page-pane ${tab === 'chat' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <ChatView
                isActive={tab === 'chat'}
                subscribeWs={subscribe}
                activeSessionId={activeChatSessionId}
                onActiveSessionIdChange={setActiveChatSessionId}
                onChatModeChange={handleChatModeChange}
                petState={petState}
                petStatusText={statusText}
                onUserMessageSent={handleUserMessageSent}
                onActiveTaskDetected={handleActiveTaskDetected}
                petBgId={petBgId}
                isPetTheme={activeTheme === 'pet'}
                onMissingPetBg={handleMissingPetBackground}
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
              className={`page-pane ${tab === 'pet' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <PetView
                isActive={tab === 'pet'}
                activeSubTab={petSubTab}
                onSubTabChange={(sub) => {
                  setFocusPetDraftId(null);
                  handlePetSubTabChange(sub);
                }}
                focusDraftId={focusPetDraftId}
                petBgId={petBgId}
                isPetTheme={activeTheme === 'pet'}
                onMissingPetBg={handleMissingPetBackground}
                subscribeWs={subscribe}
                onApprovalCreated={() => {
                  setApprovalSignal((n) => n + 1);
                  void refreshPendingCount();
                }}
                onDraftReviewsChanged={() => setDraftReviewSignal((n) => n + 1)}
                onNavigateSettingsAppearance={() => handleInternalPath('/settings?section=appearance')}
              />
            </section>
          )}
          {visitedTabs.includes('approvals') && (
            <section
              aria-hidden={tab !== 'approvals'}
              className={`page-pane ${tab === 'approvals' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <ApprovalsView
                refreshSignal={approvalSignal}
                focusApprovalId={focusApprovalId}
                onChanged={() => void refreshPendingCount()}
              />
            </section>
          )}
          {visitedTabs.includes('ops') && (
            <section
              aria-hidden={tab !== 'ops'}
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
              className={`page-pane ${tab === 'vault' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <VaultPetView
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
              className={`page-pane ${tab === 'settings' ? 'page-pane-active' : 'page-pane-inactive'}`}
            >
              <SettingsView
                isActive={tab === 'settings'}
                activeSection={settingsSection}
                onSectionChange={handleSettingsSectionChange}
                petBgId={petBgId}
                onPetBgChange={handlePetBgChange}
                onMissingPetBg={handleMissingPetBackground}
                isPetTheme={activeTheme === 'pet'}
              />
            </section>
          )}
          </div>
        </main>
      </div>

      {/* Mobile / Capacitor Persistent Fixed 6-Tab Bottom Bar (z-30; hidden when soft keyboard covers it) */}
      <nav
        aria-label="主导航"
        className={`md:hidden fixed bottom-0 inset-x-0 z-30 px-4 pt-2 bg-[var(--bg-canvas)] ${
          keyboardOpen ? 'hidden' : ''
        }`}
        style={{ paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom))' }}
      >
        <div className="muse-card rounded-[var(--radius-pill)] relative grid grid-cols-6 px-1 py-1.5">
          <span
            aria-hidden="true"
            className="nav-indicator pointer-events-none absolute top-1.5 bottom-1.5 left-1 rounded-[var(--radius-pill)] bg-[var(--primary-soft)] border border-[var(--primary-border)]"
            style={{
              width: 'calc((100% - 8px) / 6)',
              transform: `translateX(${activeNavIndex * 100}%)`,
            }}
          />
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => navigateTab(item.key)}
                className={`btn-tactile relative z-10 min-w-0 min-h-[44px] flex flex-col items-center justify-center px-0.5 py-1 rounded-[var(--radius-pill)] text-[10px] leading-tight cursor-pointer ${
                  active ? 'text-[var(--primary)] font-semibold' : 'text-[var(--text-secondary)]'
                }`}
              >
                <Icon className="h-[18px] w-[18px] mb-0.5 shrink-0" />
                <span className="whitespace-nowrap">{item.shortLabel}</span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="absolute top-0.5 right-1 h-4 min-w-4 px-1 rounded-[var(--radius-pill)] bg-[var(--danger)] text-[var(--danger-fg)] text-[9px] font-mono font-bold flex items-center justify-center">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
      {/* Full-Screen Global Search Overlay (z-50, strictly above z-30 mobile bottom bar) */}
      <GlobalSearchOverlay
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectPath={handleInternalPath}
      />
    </div>
  );
}

export default App;
