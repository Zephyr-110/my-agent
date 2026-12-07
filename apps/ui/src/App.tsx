import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BookOpen,
  LogOut,
  MessageSquare,
  ShieldAlert,
  Sliders,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { WsServerEvent } from '@my-agent/shared';
import { ApprovalsView } from './components/ApprovalsView';
import { ChatView } from './components/ChatView';
import { LoginGate } from './components/LoginGate';
import { OpsView } from './components/OpsView';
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

export function App() {
  const initialRoute = parseDeepLink();
  const [authed, setAuthed] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [tab, setTab] = useState<TabKey>(initialRoute.tab);
  const [focusApprovalId, setFocusApprovalId] = useState<string | null>(initialRoute.approvalId);
  const [pendingCount, setPendingCount] = useState(0);
  const [approvalSignal, setApprovalSignal] = useState(0);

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
      }
    },
    [refreshPendingCount]
  );

  const { connected, send, subscribe } = useAgentWebSocket(authed, handleWsEvent);

  const handleLogout = async () => {
    await api.logout();
    setAuthed(false);
  };

  if (checkingAuth) {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center text-xs text-zinc-500">
        正在连接主脑...
      </div>
    );
  }

  if (!authed) {
    return <LoginGate onAuthenticated={() => setAuthed(true)} />;
  }

  const navItems: Array<{
    key: TabKey;
    label: string;
    icon: typeof MessageSquare;
    badge?: number;
  }> = [
    { key: 'chat', label: '主对话', icon: MessageSquare },
    { key: 'approvals', label: '审批箱', icon: ShieldAlert, badge: pendingCount },
    { key: 'ops', label: '机器体检', icon: Activity },
    { key: 'vault', label: '记忆与宠物', icon: BookOpen },
    { key: 'settings', label: '模型配置', icon: Sliders },
  ];

  return (
    <div className="h-screen w-screen bg-zinc-950 text-zinc-100 flex flex-col md:flex-row overflow-hidden">
      {/* Desktop Left Sidebar */}
      <aside className="hidden md:flex md:w-56 shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/50">
        <div className="p-4 border-b border-zinc-800/80">
          <div className="flex items-center justify-between">
            <span className="font-bold tracking-tight text-sm text-zinc-100">My Agent</span>
            <span
              className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full border ${
                connected
                  ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                  : 'bg-zinc-800 border-zinc-700 text-zinc-400'
              }`}
            >
              {connected ? <Wifi className="h-2.5 w-2.5" /> : <WifiOff className="h-2.5 w-2.5" />}
              {connected ? 'LIVE' : 'OFF'}
            </span>
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">2C4G VPS Personal AI</div>
        </div>

        <nav className="flex-1 p-2.5 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                onClick={() => {
                  setFocusApprovalId(null);
                  setTab(item.key);
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-200 border border-emerald-500/30'
                    : 'text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-red-500 text-white text-[10px] font-bold">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-zinc-800/80">
          <button
            onClick={() => void handleLogout()}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
            退出登录
          </button>
        </div>
      </aside>

      {/* Main Content */}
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
            onJumpApprovals={() => setTab('approvals')}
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

      {/* Mobile / Capacitor Bottom Navigation */}
      <nav className="md:hidden shrink-0 border-t border-zinc-800/80 bg-zinc-900/95 backdrop-blur grid grid-cols-5 px-1 py-1.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              onClick={() => {
                setFocusApprovalId(null);
                setTab(item.key);
              }}
              className={`relative flex flex-col items-center justify-center py-1 rounded-lg text-[10px] ${
                active ? 'text-emerald-300' : 'text-zinc-400'
              }`}
            >
              <Icon className="h-4 w-4 mb-0.5" />
              <span>{item.label}</span>
              {item.badge !== undefined && item.badge > 0 && (
                <span className="absolute top-0 right-2.5 h-4 min-w-4 px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default App;
