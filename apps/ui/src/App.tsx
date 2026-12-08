import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  Inbox,
  LogOut,
  MessageCircle,
  Sliders,
} from 'lucide-react';
import type { WsServerEvent } from '@my-agent/shared';
import { ApprovalsView } from './components/ApprovalsView';
import { ChatView } from './components/ChatView';
import { LoginGate } from './components/LoginGate';
import { OpsView } from './components/OpsView';
import { PetAvatar, type PetAvatarState } from './components/PetAvatar';
import { type SettingsSection, SettingsView } from './components/SettingsView';
import { VaultPetView } from './components/VaultPetView';
import { api, getStoredToken } from './lib/api';
import { useAgentWebSocket } from './lib/ws';

export type TabKey = 'chat' | 'approvals' | 'vault' | 'ops' | 'settings';

function parseDeepLink(rawPath = window.location.pathname + window.location.search): {
  tab: TabKey;
  approvalId: string | null;
  settingsSection?: SettingsSection;
} {
  const [pathname, search = ''] = rawPath.split('?');
  const params = new URLSearchParams(search);
  const aprMatch = pathname?.match(/^\/approvals\/([^/]+)/);
  if (aprMatch) {
    return { tab: 'approvals', approvalId: decodeURIComponent(aprMatch[1]!) };
  }
  if (pathname?.startsWith('/approvals')) return { tab: 'approvals', approvalId: null };
  if (pathname?.startsWith('/ops')) return { tab: 'ops', approvalId: null };
  if (pathname?.startsWith('/vault')) return { tab: 'vault', approvalId: null };
  if (pathname?.startsWith('/settings')) {
    const sec = params.get('section');
    const settingsSection: SettingsSection | undefined =
      sec === 'providers' || sec === 'routes' || sec === 'security' ? sec : undefined;
    return { tab: 'settings', approvalId: null, settingsSection };
  }
  return { tab: 'chat', approvalId: null };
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
  const [focusApprovalId, setFocusApprovalId] = useState<string | null>(initialRoute.approvalId);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(
    initialRoute.settingsSection ?? 'providers'
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [approvalSignal, setApprovalSignal] = useState(0);
  const [liveActivity, setLiveActivity] = useState<{
    kind: 'idle' | 'working' | 'alert';
    text: string;
  }>({ kind: 'idle', text: '运行正常 · 随时待命' });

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
            text: event.payload.summary ? `执行中 · ${event.payload.summary}` : '正在处理任务…',
          });
        } else if (event.payload.status === 'FAILED') {
          setLiveActivity({ kind: 'alert', text: '任务执行异常，请查看对话详情' });
        } else if (event.payload.status === 'WAITING_CONTINUE') {
          setLiveActivity({ kind: 'idle', text: '已达阶段轮次上限 · 等待点击继续' });
        } else if (
          event.payload.status === 'COMPLETED' ||
          event.payload.status === 'ABORTED' ||
          event.payload.status === 'WAITING_APPROVAL'
        ) {
          setLiveActivity({ kind: 'idle', text: '运行正常 · 随时待命' });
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
        ? `有 ${pendingCount} 项高危或外发操作待审批`
        : liveActivity.kind === 'working'
          ? liveActivity.text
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
          : connected
            ? 'bg-[var(--success)]'
            : 'bg-[var(--text-muted)]';

  const handleLogout = async () => {
    await api.logout();
    setAuthed(false);
  };

  const navigateTab = useCallback((next: TabKey) => {
    setFocusApprovalId(null);
    setTab(next);
  }, []);

  const handleInternalPath = useCallback((path: string) => {
    const parsed = parseDeepLink(path);
    setFocusApprovalId(parsed.approvalId);
    if (parsed.settingsSection) {
      setSettingsSection(parsed.settingsSection);
    }
    setTab(parsed.tab);
  }, []);

  if (checkingAuth) {
    return (
      <div className="min-h-screen muse-login-bg flex flex-col items-center justify-center gap-4 text-sm text-[var(--text-secondary)]">
        <PetAvatar variant="hero" size="lg" state="working" />
        <span>正在唤醒抠抠…</span>
      </div>
    );
  }

  if (!authed) {
    return <LoginGate onAuthenticated={() => setAuthed(true)} />;
  }

  // Flat 5-item primary navigation — zero hidden submenus
  const navItems: Array<{
    key: TabKey;
    label: string;
    shortLabel: string;
    icon: typeof MessageCircle;
    badge?: number;
  }> = [
    { key: 'chat', label: '对话', shortLabel: '对话', icon: MessageCircle },
    { key: 'approvals', label: '审批', shortLabel: '审批', icon: Inbox, badge: pendingCount },
    { key: 'vault', label: '记忆与技能', shortLabel: '记忆', icon: BookOpen },
    { key: 'ops', label: '主机体检', shortLabel: '体检', icon: Activity },
    { key: 'settings', label: '设置', shortLabel: '设置', icon: Sliders },
  ];

  return (
    <div className="h-screen w-screen muse-canvas-glow text-[var(--text-primary)] flex flex-col md:flex-row overflow-hidden">
      {/* Desktop Flat Sidebar (All 5 top-level destinations visible in 1 click) */}
      <aside className="hidden md:flex w-[224px] shrink-0 flex-col bg-[var(--bg-sidebar)] border-r border-[var(--border)]">
        <div className="px-4 py-4 flex items-center gap-3 border-b border-[var(--border)]/70">
          <PetAvatar variant="badge" size="sm" state={petState} />
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="text-[16px] font-bold text-[var(--text-primary)] leading-tight">
                抠抠
              </span>
              <span className="text-xs font-mono text-[var(--text-muted)]">Coco</span>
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

        <nav className="flex-1 px-3 py-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => navigateTab(item.key)}
                className={`w-full h-10 flex items-center justify-between px-3.5 rounded-2xl text-[13.5px] transition cursor-pointer ${
                  active
                    ? 'bg-white text-[var(--text-primary)] font-semibold border border-[var(--border-strong)]/60 shadow-[0_2px_10px_rgba(84,58,38,0.06)]'
                    : 'text-[var(--text-secondary)] hover:bg-white/60 hover:text-[var(--text-primary)] border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className={`h-4 w-4 ${active ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'}`}
                  />
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="min-w-[20px] h-[20px] px-1.5 rounded-full bg-[var(--danger)] text-white text-[11px] font-mono font-bold flex items-center justify-center">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--border)] space-y-1">
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full h-9 flex items-center gap-2.5 px-3.5 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:bg-white/70 hover:text-[var(--text-primary)] transition cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            退出登录
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Clean Status Bar: Status dot + text on left; Bell ONLY shown when pendingCount > 0 */}
        <header className="h-13 shrink-0 px-4 md:px-6 border-b border-[var(--border)] bg-[var(--bg-canvas)]/85 backdrop-blur-md flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              if (pendingCount > 0) navigateTab('approvals');
              else if (liveActivity.kind === 'alert') {
                setLiveActivity({ kind: 'idle', text: '运行正常 · 随时待命' });
              } else {
                navigateTab('ops');
              }
            }}
            className={`inline-flex items-center gap-2 h-8 px-3 rounded-full border text-xs font-medium transition cursor-pointer max-w-[75%] ${
              petState === 'alert'
                ? 'bg-[var(--danger-soft)] border-[var(--danger-border)] text-[var(--danger)]'
                : petState === 'waiting_approval'
                  ? 'bg-[var(--warning-soft)] border-[var(--warning-border)] text-[var(--warning)]'
                  : 'bg-white border-[var(--border)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className={`h-2 w-2 rounded-full shrink-0 ${statusDotColor}`} />
            <span className="truncate">{statusText}</span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            {pendingCount > 0 && (
              <button
                type="button"
                onClick={() => navigateTab('approvals')}
                className="btn-danger h-8 px-3 rounded-full text-xs inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <Bell className="h-3.5 w-3.5" />
                <span>待审批</span>
                <span className="font-mono font-bold tabular-nums">{pendingCount}</span>
              </button>
            )}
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
              onNavigatePath={handleInternalPath}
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
          {tab === 'settings' && (
            <SettingsView
              activeSection={settingsSection}
              onSectionChange={setSettingsSection}
            />
          )}
        </main>
      </div>

      {/* Mobile / Capacitor Flat 5-Tab Bottom Bar */}
      <nav
        className="md:hidden shrink-0 px-3 pt-2 bg-transparent"
        style={{ paddingBottom: 'max(0.65rem, env(safe-area-inset-bottom))' }}
      >
        <div className="muse-card rounded-full grid grid-cols-5 px-1 py-1.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => navigateTab(item.key)}
                className={`relative flex flex-col items-center justify-center py-1 rounded-full text-[10px] transition ${
                  active
                    ? 'bg-[var(--primary-soft)] text-[var(--primary)] font-semibold'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <Icon className="h-[18px] w-[18px] mb-0.5" />
                <span>{item.shortLabel}</span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="absolute top-0 right-2 h-4 min-w-4 px-1 rounded-full bg-[var(--danger)] text-white text-[9px] font-mono font-bold flex items-center justify-center">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

export default App;
