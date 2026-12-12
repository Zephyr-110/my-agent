import { useCallback, useEffect, useReducer, useState } from 'react';
import { BookOpen, CalendarClock, LogOut, Menu, MessageSquare, Sparkles, X } from 'lucide-react';
import type { SessionDto, TaskDto, WsServerEvent } from '@my-agent/shared';
import { api } from '../../lib/api';
import { PET_STATE_LABELS, SLEEP_IDLE_THRESHOLD_MS } from '../../lib/petState';
import type { AccountQuota, PetProfile } from '../../lib/tenant';
import { deriveAvatarState, deriveSessionTurnAvatarState, INITIAL_TURN_MACHINE_STATE, reduceTurnState } from '../../lib/turnStateMachine';
import { usePetBackgroundSignals } from '../../lib/usePetBackgroundSignals';
import type { AgentConnection } from '../../lib/ws';
import { ChatView } from '../ChatView';
import { MemoryProseView } from '../memory/MemoryProseView';
import { PetAvatar } from '../PetAvatar';
import { RootSceneStage } from '../RootSceneStage';
import { ScheduledTasksPanel } from '../ScheduledTasksPanel';
import { TenantProfilePanel } from './TenantProfilePanel';

const tokenNumber = new Intl.NumberFormat('zh-CN');

export function TenantChat({
  connection, profile, onProfileUpdated, onLogout,
}: {
  connection: AgentConnection;
  profile: PetProfile;
  onProfileUpdated: (profile: PetProfile) => void;
  onLogout: () => void;
}) {
  const { connected, subscribe } = connection;
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [activeView, setActiveView] = useState<'chat' | 'schedules' | 'memory' | 'profile'>('chat');
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [activeId, setActiveId] = useState('');
  const [turn, dispatch] = useReducer(reduceTurnState, INITIAL_TURN_MACHINE_STATE);
  const [lastActivity, setLastActivity] = useState(Date.now);
  const [isSleeping, setIsSleeping] = useState(false);
  const [quota, setQuota] = useState<AccountQuota | null>(null);
  const [quotaError, setQuotaError] = useState(false);
  const [quotaRefresh, refreshQuota] = useReducer((version: number) => version + 1, 0);

  const markActivity = useCallback(() => {
    setLastActivity(Date.now());
    setIsSleeping(false);
  }, []);

  const onEvent = useCallback((event: WsServerEvent) => {
    if (event.type === 'pong' || event.type === 'ops.metrics') return;
    markActivity();
    dispatch({ type: 'ws_event', event });
    if (event.type === 'task.status' && ['COMPLETED', 'FAILED', 'ABORTED'].includes(event.payload.status)) refreshQuota();
  }, [markActivity]);

  useEffect(() => subscribe(onEvent), [subscribe, onEvent]);
  const background = usePetBackgroundSignals({
    authed: true, turnState: turn, isSleeping, chatMode: 'pet', sessions, subscribeWs: subscribe,
    pendingPetApprovalCount: 0, petDraftingActive: false, petHappyTriggerCount: 0,
  });
  const petState = deriveAvatarState(turn, { isSleeping, pendingApprovalsCount: 0 });

  useEffect(() => {
    if (turn.phase !== 'idle' || isSleeping) return;
    const timer = window.setTimeout(() => setIsSleeping(true), Math.max(0, SLEEP_IDLE_THRESHOLD_MS - (Date.now() - lastActivity)));
    return () => window.clearTimeout(timer);
  }, [isSleeping, lastActivity, turn.phase]);

  useEffect(() => {
    let active = true;
    void api.getAccountQuota().then((value) => {
      if (active) { setQuota(value); setQuotaError(false); }
    }).catch(() => {
      if (active) setQuotaError(true);
    });
    return () => { active = false; };
  }, [connected, quotaRefresh]);

  useEffect(() => {
    const refreshVisible = () => { if (document.visibilityState === 'visible') refreshQuota(); };
    document.addEventListener('visibilitychange', refreshVisible);
    const timer = window.setInterval(refreshVisible, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', refreshVisible);
      window.clearInterval(timer);
    };
  }, []);

  const onActiveTaskDetected = useCallback((task: TaskDto | null, sessionId: string) => {
    dispatch({ type: 'session_task_synced', task, sessionId });
  }, []);

  return (
    <div data-theme="pet" className="app-shell-viewport relative flex overflow-hidden muse-canvas-glow text-[var(--text-primary)]">
      <RootSceneStage
        activeTheme="pet" outgoingTheme={null} switchSeq={0} authed petBgId="default"
        onMissingPetBackground={() => {}} petStateBgMode="animated" petTargetState={background.targetState}
        petEventPulse={background.eventPulse} isKoukouSleeping={background.isKoukouSleeping}
        opsManifestUrl="" opsSceneUrl="" opsBgMode="off" turnPhase={turn.phase} isSleeping={isSleeping}
        opsSurfaceContext="chat-full" opsStageBounds={null}
      />
      <aside
        id="pet-account-sidebar" aria-label="账号与用量"
        className={`${sidebarOpen ? 'flex' : 'hidden'} absolute inset-y-0 left-0 z-30 w-56 flex-col border-r border-[var(--border)] app-sidebar-surface p-4 md:relative md:z-10 md:flex md:shrink-0`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <PetAvatar name={profile.name} state={petState} variant="badge" size="md" />
            <span className="pet-display-title truncate text-lg font-bold">{profile.name}</span>
          </div>
          <button type="button" className="btn-icon md:hidden!" onClick={() => setSidebarOpen(false)} aria-label="关闭账号侧栏"><X className="h-5 w-5" /></button>
        </div>
        <nav aria-label="宠物功能" className="mt-6 space-y-1">
          <button
            type="button"
            onClick={() => {
              setActiveView('chat');
              setSidebarOpen(false);
            }}
            className={`w-full rounded-[var(--radius-control)] px-3 py-2 text-sm inline-flex items-center gap-2 transition-colors cursor-pointer ${
              activeView === 'chat'
                ? 'bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] font-semibold'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <MessageSquare className="h-4 w-4 shrink-0" />
            <span>对话</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveView('schedules');
              setSidebarOpen(false);
            }}
            className={`w-full rounded-[var(--radius-control)] px-3 py-2 text-sm inline-flex items-center gap-2 transition-colors cursor-pointer ${
              activeView === 'schedules'
                ? 'bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] font-semibold'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <CalendarClock className="h-4 w-4 shrink-0" />
            <span>定时提醒</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveView('memory');
              setSidebarOpen(false);
            }}
            className={`w-full rounded-[var(--radius-control)] px-3 py-2 text-sm inline-flex items-center gap-2 transition-colors cursor-pointer ${
              activeView === 'memory'
                ? 'bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] font-semibold'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <BookOpen className="h-4 w-4 shrink-0" />
            <span>记忆</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveView('profile');
              setSidebarOpen(false);
            }}
            className={`w-full rounded-[var(--radius-control)] px-3 py-2 text-sm inline-flex items-center gap-2 transition-colors cursor-pointer ${
              activeView === 'profile'
                ? 'bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] font-semibold'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Sparkles className="h-4 w-4 shrink-0" />
            <span>宠物档案</span>
          </button>
        </nav>
        <section aria-label="本月聊天用量" className="mt-6 space-y-2 border-t border-[var(--border)] pt-4 text-sm">
          <h2 className="font-medium">本月聊天用量</h2>
          {quota && <>
            <p className="tabular-nums text-[var(--text-secondary)]">{tokenNumber.format(quota.used_tokens)} token</p>
            <p className="text-xs text-[var(--text-muted)]">{quota.month} · UTC 月度 · {quota.limit === 0 ? '已暂停' : '不限额'}</p>
          </>}
          {quotaError ? <button type="button" className="btn-secondary px-3 py-1 text-xs" onClick={refreshQuota}>用量加载失败，重试</button>
            : !quota && <p className="text-xs text-[var(--text-secondary)]">正在读取用量…</p>}
        </section>
        <button type="button" onClick={onLogout} className="btn-secondary mt-auto inline-flex items-center gap-2 self-start px-3 py-2 text-sm"><LogOut className="h-4 w-4" />退出登录</button>
      </aside>
      <main className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col" data-surface="chat">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--bg-header)] px-3 backdrop-blur-md md:h-13 md:px-6">
          <button type="button" className="btn-icon h-9 w-9 md:hidden!" onClick={() => setSidebarOpen(true)} aria-label="打开账号侧栏" aria-controls="pet-account-sidebar" aria-expanded={sidebarOpen}><Menu className="h-4 w-4" /></button>
          <PetAvatar name={profile.name} state={petState} variant="badge" size="xs" />
          <h1 className="pet-display-title min-w-0 truncate font-bold">{profile.name}</h1>
          <span className="ml-auto shrink-0 text-xs text-[var(--text-secondary)]">{connected ? PET_STATE_LABELS[petState] : '正在重连…'}</span>
        </header>
        <div className={activeView === 'chat' ? 'min-h-0 flex-1' : 'hidden'}>
          <ChatView
            chatMode="pet" petName={profile.name} connected={connected} subscribeWs={subscribe} petState={petState}
            sessionTurnAvatarState={deriveSessionTurnAvatarState(turn, activeId)}
            externalSessions={sessions} onSessionsSync={setSessions} activeSessionId={activeId} onActiveSessionIdChange={setActiveId}
            onNavigatePath={() => {}} onUserMessageSent={markActivity}
            onActiveTaskDetected={onActiveTaskDetected} onQuotaRejected={refreshQuota}
          />
        </div>
        {activeView === 'schedules' && (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]">
            <div className="max-w-3xl mx-auto">
              <ScheduledTasksPanel mode="pet" isActive />
            </div>
          </div>
        )}
        {activeView === 'memory' && (
          <div className="min-h-0 flex-1 overflow-hidden">
            <MemoryProseView
              isActive
              onBackHome={() => setActiveView('chat')}
              showRawVaultButton={false}
            />
          </div>
        )}
        {activeView === 'profile' && (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]">
            <div className="max-w-2xl mx-auto">
              <TenantProfilePanel profile={profile} onSaved={onProfileUpdated} />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
