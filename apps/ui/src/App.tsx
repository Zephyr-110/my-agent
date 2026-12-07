import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Inbox,
  LogOut,
  MessageCircle,
  MoreHorizontal,
  Sliders,
} from 'lucide-react';
import type { WsServerEvent } from '@my-agent/shared';
import { ApprovalsView } from './components/ApprovalsView';
import { ChatView } from './components/ChatView';
import { LoginGate } from './components/LoginGate';
import { OpsView } from './components/OpsView';
import { PetAvatar, type PetAvatarState } from './components/PetAvatar';
import { SettingsView } from './components/SettingsView';
import { VaultPetView } from './components/VaultPetView';
import { api, getStoredToken } from './lib/api';
import { useAgentWebSocket } from './lib/ws';

type TabKey = 'chat' | 'approvals' | 'ops' | 'vault' | 'settings';

function parseDeepLink(): { tab: TabKey; approvalId: string | null } {
  const path = window.location.pathname;
  const aprMatch = path.match(/^\/approvals\/([^/]+)/);
  if (aprMatch) {
    return { tab: 'approvals', approvalId: decodeURIComponent(aprMatch[1]!) };
  }
  if (path.startsWith('/approvals')) return { tab: 'approvals', approvalId: null };
  if (path.startsWith('/ops')) return { tab: 'ops', approvalId: null };
  if (path.startsWith('/vault')) return { tab: 'vault', approvalId: null };
  if (path.startsWith('/settings')) return { tab: 'settings', approvalId: null };
  return { tab: 'chat', approvalId: null };
}

function formatToolActivity(tool: string): string {
  switch (tool) {
    case 'exec_shell':
      return '抠抠干活中 · 执行主机命令…';
    case 'read_memory':
      return '抠抠干活中 · 翻小本本…';
    case 'write_memory':
      return '抠抠干活中 · 记一笔账…';
    case 'search_sessions':
    case 'read_session':
      return '抠抠干活中 · 回忆往事…';
    case 'etckeeper_commit':
      return '抠抠干活中 · 存配置快照…';
    case 'draft_pet_promo':
    case 'draft_pet_daily':
      return '抠抠干活中 · 攒电费写文案…';
    case 'spawn_task':
      return '抠抠干活中 · 派后台分身…';
    default:
      return `抠抠干活中 · ${tool}…`;
  }
}

export function App() {
  const initialRoute = parseDeepLink();
  const [authed, setAuthed] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<TabKey>(initialRoute.tab);
  const [focusApprovalId, setFocusApprovalId] = useState<string | null>(initialRoute.approvalId);
  const [pendingCount, setPendingCount] = useState(0);
  const [approvalSignal, setApprovalSignal] = useState(0);
  const [moreOpen, setMoreOpen] = useState(
    initialRoute.tab === 'vault' || initialRoute.tab === 'ops' || initialRoute.tab === 'settings'
  );
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [liveActivity, setLiveActivity] = useState<{
    kind: 'idle' | 'working' | 'alert';
    text: string;
  }>({ kind: 'idle', text: '抱紧金币省电中 · 机器一切正常' });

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
        if (!cancelled) setAuthed(true);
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

  const handleWsEvent = useCallback(
    (event: WsServerEvent) => {
      if (event.type === 'approval.created') {
        setApprovalSignal((n) => n + 1);
        void refreshPendingCount();
      } else if (event.type === 'chat.tool_call') {
        if (event.payload.status === 'started') {
          setLiveActivity({ kind: 'working', text: formatToolActivity(event.payload.tool) });
        } else if (event.payload.status === 'error') {
          setLiveActivity({ kind: 'alert', text: `${event.payload.tool} 执行遇到异常` });
        }
      } else if (event.type === 'task.status') {
        if (event.payload.status === 'RUNNING' || event.payload.status === 'PENDING') {
          setLiveActivity({
            kind: 'working',
            text: event.payload.summary ? `抠抠干活中 · ${event.payload.summary}` : '抠抠干活中…',
          });
        } else if (event.payload.status === 'FAILED') {
          setLiveActivity({ kind: 'alert', text: '任务异常中止，需要看一眼' });
        } else if (
          event.payload.status === 'COMPLETED' ||
          event.payload.status === 'ABORTED' ||
          event.payload.status === 'WAITING_APPROVAL'
        ) {
          setLiveActivity({ kind: 'idle', text: '抱紧金币省电中 · 机器一切正常' });
        }
      }
    },
    [refreshPendingCount]
  );

  const { connected, send, subscribe } = useAgentWebSocket(authed, handleWsEvent);

  const petState: PetAvatarState =
    liveActivity.kind === 'alert'
      ? 'alert'
      : pendingCount > 0
        ? 'waiting_approval'
        : liveActivity.kind === 'working'
          ? 'working'
          : 'idle';

  const statusText =
    liveActivity.kind === 'alert'
      ? liveActivity.text
      : pendingCount > 0
        ? `等你拍板！有 ${pendingCount} 项待确认`
        : liveActivity.kind === 'working'
          ? liveActivity.text
          : connected
            ? '抱紧金币省电中 · 机器一切正常'
            : '正在连接抠抠…';

  const handleLogout = async () => {
    await api.logout();
    setAuthed(false);
  };

  const navigateTab = (next: TabKey) => {
    setFocusApprovalId(null);
    setTab(next);
    setMobileMoreOpen(false);
    if (next === 'vault' || next === 'ops' || next === 'settings') {
      setMoreOpen(true);
    }
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen muse-login-bg flex flex-col items-center justify-center gap-3 text-xs text-[var(--text-secondary)]">
        <PetAvatar state="working" size="md" interactive={false} />
        <span>正在唤醒抠抠…</span>
      </div>
    );
  }

  if (!authed) {
    return <LoginGate onAuthenticated={() => setAuthed(true)} />;
  }

  const primaryNav: Array<{
    key: TabKey;
    label: string;
    icon: typeof MessageCircle;
    badge?: number;
  }> = [
    { key: 'chat', label: '对话', icon: MessageCircle },
    { key: 'approvals', label: '审批', icon: Inbox, badge: pendingCount },
  ];

  const secondaryNav: Array<{
    key: TabKey;
    label: string;
    icon: typeof BookOpen;
  }> = [
    { key: 'vault', label: '记忆与技能', icon: BookOpen },
    { key: 'ops', label: '主机体检', icon: Activity },
    { key: 'settings', label: '设置', icon: Sliders },
  ];

  const isSecondaryActive = tab === 'vault' || tab === 'ops' || tab === 'settings';

  return (
    <div className="h-screen w-screen muse-canvas-glow text-[var(--text-primary)] flex flex-col md:flex-row overflow-hidden">
      {/* Desktop Warm Apricot Sidebar: Focused on Chat & Approvals, Secondary Collapsed */}
      <aside className="hidden md:flex w-[216px] shrink-0 flex-col bg-[var(--bg-sidebar)] border-r border-[var(--border)]">
        <div className="px-4 py-4 flex items-center gap-3">
          <PetAvatar state={petState} size="sm" bubblePlacement="right" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[15px] font-bold text-[var(--text-primary)] leading-tight">
                抠抠
              </span>
              <span className="text-[10px] font-mono font-semibold px-1.5 py-0.2 rounded-full bg-[var(--gold-soft)] text-[var(--gold-deep)] border border-[var(--gold-border)]">
                Coco
              </span>
            </div>
            <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-[var(--text-secondary)]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  connected ? 'bg-[var(--mint)]' : 'bg-[var(--text-muted)]'
                }`}
              />
              <span>{connected ? '省电待命中' : '重连中'}</span>
            </div>
          </div>
        </div>

        {/* Primary Focus: Chat & Approvals */}
        <nav className="px-3 py-1 space-y-1">
          {primaryNav.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => navigateTab(item.key)}
                className={`w-full h-10 flex items-center justify-between px-3.5 rounded-full text-[13.5px] transition cursor-pointer ${
                  active
                    ? 'bg-white text-[var(--text-primary)] font-semibold border border-[var(--border)] shadow-[0_4px_14px_rgba(140,102,72,0.08)]'
                    : 'text-[var(--text-secondary)] hover:bg-white/60 hover:text-[var(--text-primary)] border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 ${active ? 'text-[var(--coral)]' : 'text-[var(--text-muted)]'}`}
                  />
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="min-w-[20px] h-[20px] px-1.5 rounded-full bg-[var(--coral)] text-white text-[10px] font-mono font-bold flex items-center justify-center">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex-1" />

        {/* Low-key Collapsible Secondary Drawer: Vault, Ops, Settings */}
        <div className="px-3 pb-2 space-y-1">
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            className={`w-full h-8 flex items-center justify-between px-3 rounded-full text-[11.5px] transition cursor-pointer ${
              isSecondaryActive
                ? 'text-[var(--text-primary)] font-medium'
                : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-white/40'
            }`}
          >
            <span className="flex items-center gap-2">
              <MoreHorizontal className="h-3.5 w-3.5" />
              更多工具
            </span>
            {moreOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>

          {moreOpen && (
            <div className="space-y-0.5 pl-1">
              {secondaryNav.map((item) => {
                const Icon = item.icon;
                const active = tab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => navigateTab(item.key)}
                    className={`w-full h-8.5 flex items-center gap-2.5 px-3 rounded-full text-xs transition cursor-pointer ${
                      active
                        ? 'bg-white text-[var(--text-primary)] font-semibold border border-[var(--border)] shadow-sm'
                        : 'text-[var(--text-secondary)] hover:bg-white/55 hover:text-[var(--text-primary)] border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 ${
                        active ? 'text-[var(--coral)]' : 'text-[var(--text-muted)]'
                      }`}
                    />
                    {item.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="p-3 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full h-8.5 flex items-center gap-2.5 px-3.5 rounded-full text-xs text-[var(--text-muted)] hover:bg-white/60 hover:text-[var(--text-primary)] transition cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            退出登录
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Meta Muse Progressive Status Header */}
        <header className="h-14 shrink-0 px-4 md:px-6 border-b border-[var(--border)]/80 bg-[var(--bg-canvas)]/75 backdrop-blur-md flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              if (pendingCount > 0) navigateTab('approvals');
              else if (liveActivity.kind === 'alert') {
                setLiveActivity({ kind: 'idle', text: '抱紧金币省电中 · 机器一切正常' });
              } else {
                navigateTab('ops');
              }
            }}
            className={`inline-flex items-center gap-2 h-9 pl-1.5 pr-3.5 rounded-full border transition shadow-[0_3px_12px_rgba(140,102,72,0.06)] cursor-pointer max-w-[75%] ${
              petState === 'waiting_approval'
                ? 'bg-[var(--coral-soft)] border-[var(--coral-border)] text-[var(--text-primary)]'
                : petState === 'alert'
                  ? 'bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]'
                  : petState === 'working'
                    ? 'bg-[var(--gold-soft)] border-[var(--gold-border)] text-[var(--text-primary)]'
                    : 'bg-white border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
            }`}
          >
            <PetAvatar
              state={petState}
              size="xs"
              showBadge={false}
              interactive={false}
              animated={petState !== 'idle'}
            />
            <span className="text-xs font-medium truncate">{statusText}</span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigateTab('approvals')}
              className={`h-9 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer ${
                pendingCount > 0
                  ? 'bg-[var(--coral)] hover:bg-[var(--coral-hover)] border-[var(--coral)] text-white shadow-[0_4px_14px_rgba(238,126,115,0.28)]'
                  : 'bg-white hover:bg-[var(--bg-soft)] border-[var(--border)] text-[var(--text-secondary)]'
              }`}
            >
              <Bell className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">待拍板</span>
              <span className="font-mono font-bold tabular-nums">{pendingCount}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 min-w-0 min-h-0 overflow-hidden">
          {tab === 'chat' && (
            <ChatView
              subscribeWs={subscribe}
              onJumpApprovals={(approvalId) => {
                setFocusApprovalId(approvalId ?? null);
                setTab('approvals');
              }}
              onApprovalDecided={() => {
                setApprovalSignal((n) => n + 1);
                void refreshPendingCount();
              }}
            />
          )}
          {tab === 'approvals' && (
            <ApprovalsView
              refreshSignal={approvalSignal}
              focusApprovalId={focusApprovalId}
              onChanged={() => void refreshPendingCount()}
            />
          )}
          {tab === 'ops' && (
            <OpsView
              subscribeWs={subscribe}
              sendWs={send}
              onJumpApprovals={() => navigateTab('approvals')}
            />
          )}
          {tab === 'vault' && (
            <VaultPetView
              onApprovalCreated={() => {
                setApprovalSignal((n) => n + 1);
                void refreshPendingCount();
              }}
            />
          )}
          {tab === 'settings' && <SettingsView />}
        </main>
      </div>

      {/* Mobile / Capacitor Floating Rounded Bottom Bar (Chat, Approvals, More sheet) */}
      <div className="md:hidden relative shrink-0">
        {mobileMoreOpen && (
          <div className="absolute bottom-full right-3 mb-2 w-48 muse-card rounded-2xl p-1.5 space-y-0.5 z-40">
            {secondaryNav.map((item) => {
              const Icon = item.icon;
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigateTab(item.key)}
                  className={`w-full h-9 flex items-center gap-2.5 px-3 rounded-xl text-xs transition ${
                    active
                      ? 'bg-[var(--coral-soft)] text-[var(--coral)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-soft)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </button>
              );
            })}
            <div className="my-1 border-t border-[var(--border)]" />
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="w-full h-9 flex items-center gap-2.5 px-3 rounded-xl text-xs text-[var(--text-muted)] hover:bg-[var(--bg-soft)]"
            >
              <LogOut className="h-3.5 w-3.5" />
              退出登录
            </button>
          </div>
        )}

        <nav
          className="px-3 pt-2 bg-transparent"
          style={{ paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom))' }}
        >
          <div className="muse-card rounded-full grid grid-cols-3 px-1.5 py-1.5">
            {primaryNav.map((item) => {
              const Icon = item.icon;
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigateTab(item.key)}
                  className={`relative flex flex-col items-center justify-center py-1 rounded-full text-[10px] transition ${
                    active
                      ? 'bg-[var(--coral-soft)] text-[var(--coral)] font-semibold'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  <Icon className="h-[18px] w-[18px] mb-0.5" />
                  <span>{item.label}</span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="absolute top-0 right-6 h-4 min-w-4 px-1 rounded-full bg-[var(--coral)] text-white text-[9px] font-mono font-bold flex items-center justify-center">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMobileMoreOpen((v) => !v)}
              className={`flex flex-col items-center justify-center py-1 rounded-full text-[10px] transition ${
                isSecondaryActive || mobileMoreOpen
                  ? 'bg-[var(--coral-soft)] text-[var(--coral)] font-semibold'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <MoreHorizontal className="h-[18px] w-[18px] mb-0.5" />
              <span>更多</span>
            </button>
          </div>
        </nav>
      </div>
    </div>
  );
}

export default App;
