import { backFromCurrentPage, handleAppBack, useBackOverlay, useBackRoute } from '../../lib/appBack';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, CalendarClock, LogOut, Menu, MessageSquare, Sparkles, X } from 'lucide-react';
import type { SessionDto, TaskDto, WsServerEvent } from '@my-agent/shared';
import { api } from '../../lib/api';
import {
  INITIAL_HISTORY_DEPTH,
  parseTenantViewFromHistoryState,
  recordHistoryPop,
  recordHistoryPush,
  type TenantView,
} from '../../lib/navigationHistory';
import { PET_STATE_LABELS, SLEEP_IDLE_THRESHOLD_MS } from '../../lib/petState';
import type { PetProfile } from '../../lib/tenant';
import { deriveAvatarState, deriveSessionTurnAvatarState, INITIAL_TURN_MACHINE_STATE, reduceTurnState } from '../../lib/turnStateMachine';
import { usePetBackgroundSignals } from '../../lib/usePetBackgroundSignals';
import type { AgentConnection } from '../../lib/ws';
import { ChatView } from '../ChatView';
import { MemoryProseView } from '../memory/MemoryProseView';
import { PetAvatar } from '../PetAvatar';
import { RootSceneStage } from '../RootSceneStage';
import { ScheduledTasksPanel } from '../ScheduledTasksPanel';
import { TenantProfilePanel } from './TenantProfilePanel';

const PAUSED_COMPOSER_NOTICE = '这个月先休息一下，下个月再聊';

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
  const [activeView, setActiveView] = useState<TenantView>('chat');
  const activeViewRef = useRef<TenantView>('chat');
  const historyDepthRef = useRef(INITIAL_HISTORY_DEPTH);
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [activeId, setActiveId] = useState('');
  const [turn, dispatch] = useReducer(reduceTurnState, INITIAL_TURN_MACHINE_STATE);
  const [lastActivity, setLastActivity] = useState(Date.now);
  const [isSleeping, setIsSleeping] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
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
      if (active) setIsPaused(value.limit === 0);
    }).catch(() => {});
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

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  // Intercept browser/hardware Back on tenant subviews so phone Back returns to chat first
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      historyDepthRef.current = recordHistoryPop(historyDepthRef.current);
      setActiveView(parseTenantViewFromHistoryState(event.state));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateView = useCallback((nextView: TenantView) => {
    setSidebarOpen(false);
    const currentView = activeViewRef.current;
    if (nextView === currentView) return;

    if (nextView === 'chat') {
      backFromCurrentPage();
      return;
    }

    try {
      if (currentView === 'chat') {
        window.history.pushState({ tenantView: nextView }, '', window.location.href);
        historyDepthRef.current = recordHistoryPush(historyDepthRef.current);
      } else {
        window.history.replaceState({ tenantView: nextView }, '', window.location.href);
      }
    } catch {
      // Ignore history restrictions in embedded WebViews
    }
    setActiveView(nextView);
  }, []);

  useBackRoute(historyDepthRef, activeView === 'chat', () => setActiveView('chat'));
  useBackOverlay(sidebarOpen, () => setSidebarOpen(false));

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
        id="pet-account-sidebar" aria-label="账号导航"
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
            onClick={() => navigateView('chat')}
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
            onClick={() => navigateView('schedules')}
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
            onClick={() => navigateView('memory')}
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
            onClick={() => navigateView('profile')}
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
        <button type="button" onClick={onLogout} className="btn-secondary mt-auto inline-flex items-center gap-2 self-start px-3 py-2 text-sm"><LogOut className="h-4 w-4" />退出登录</button>
      </aside>
      <main className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col" data-surface="chat">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--bg-header)] px-3 backdrop-blur-md md:h-13 md:px-6">
          {activeView !== 'chat' ? (
            <button
              type="button"
              data-tenant-back="true"
              onClick={handleAppBack}
              className="btn-secondary h-9 md:h-8 px-2.5 text-xs inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>返回对话</span>
            </button>
          ) : (
            <button type="button" className="btn-icon h-9 w-9 md:hidden!" onClick={() => setSidebarOpen(true)} aria-label="打开账号侧栏" aria-controls="pet-account-sidebar" aria-expanded={sidebarOpen}><Menu className="h-4 w-4" /></button>
          )}
          <PetAvatar name={profile.name} state={petState} variant="badge" size="xs" />
          <h1 className="pet-display-title min-w-0 truncate font-bold">{profile.name}</h1>
          <span className="ml-auto shrink-0 text-xs text-[var(--text-secondary)]">{connected ? PET_STATE_LABELS[petState] : '正在重连…'}</span>
        </header>
        <div className={activeView === 'chat' ? 'min-h-0 flex-1' : 'hidden'}>
          <ChatView
            isActive={activeView === 'chat'}
            chatMode="pet" petName={profile.name} connected={connected} subscribeWs={subscribe} petState={petState}
            sessionTurnAvatarState={deriveSessionTurnAvatarState(turn, activeId)}
            externalSessions={sessions} onSessionsSync={setSessions} activeSessionId={activeId} onActiveSessionIdChange={setActiveId}
            onNavigatePath={() => {}} onUserMessageSent={markActivity}
            onActiveTaskDetected={onActiveTaskDetected} onQuotaRejected={refreshQuota}
            pausedNotice={isPaused ? PAUSED_COMPOSER_NOTICE : null}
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
              onBackHome={handleAppBack}
              showBackButton={false}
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
