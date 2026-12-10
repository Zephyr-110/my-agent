import { type CSSProperties, useEffect, useMemo, useRef } from 'react';
import { BookOpen, Cpu, LogOut, Monitor, Plus, Sparkles, X } from 'lucide-react';
import type { SessionDto } from '@my-agent/shared';
import type { AppTheme } from '../lib/theme';
import {
  advanceHorizontalSwipe,
  createSwipeTracker,
  type SwipeTrackerState,
} from '../lib/mobileSwipe';
import { useAnimatedPresence } from '../lib/motionOrchestration';
import { getPersonaIdentity } from '../lib/persona';
import type { PetAvatarState } from '../lib/petState';
import type { TabKey } from '../lib/routes';
import { useOnceSeenStagger, useScrollEdgeFade } from '../lib/scrollMotion';
import { filterSessionsForChatMode } from '../lib/sessionIsolation';
import { PetAvatar } from './PetAvatar';

export interface MobileNavItem {
  key: TabKey;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface MobileSidebarDrawerProps {
  open: boolean;
  onClose: () => void;
  navItems: MobileNavItem[];
  activeTab: TabKey;
  onNavigateTab: (tab: TabKey) => void;
  onOpenConsole: () => void;
  onOpenMemoryProse: () => void;
  chatMode: 'main' | 'pet';
  onSwitchMode: (mode: 'main' | 'pet') => void;
  sessions: SessionDto[];
  loadingSessions?: boolean;
  activeSessionId: string;
  onSelectSession: (sessionId: string) => void;
  onCreateSession: (kind: 'main' | 'pet') => void;
  petState: PetAvatarState;
  activeTheme: AppTheme;
  connected: boolean;
  onLogout: () => void;
}

/**
 * Mobile-only (<768px) left navigation drawer containing:
 * 1) Strictly 3 top-level entries: 家 / 抠抠 + corner 后台
 * 2) Explicit persona toggle (酷酷 / 抠抠)
 * 3) Kuku's session list (hidden in Koukou mode, which is a single continuous thread)
 * Preserves axis-locked left-swipe close on BOTH panel and backdrop.
 */
export function MobileSidebarDrawer({
  open,
  onClose,
  navItems,
  activeTab,
  onNavigateTab,
  onOpenConsole,
  onOpenMemoryProse,
  chatMode,
  onSwitchMode,
  sessions,
  loadingSessions = false,
  activeSessionId,
  onSelectSession,
  onCreateSession,
  petState,
  activeTheme,
  connected,
  onLogout,
}: MobileSidebarDrawerProps) {
  const swipeTrackerRef = useRef<SwipeTrackerState | null>(null);

  const handleSwipeTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0]!;
    swipeTrackerRef.current = createSwipeTracker({ x: t.clientX, y: t.clientY });
  };

  const handleSwipeTouchMove = (e: React.TouchEvent) => {
    const tracker = swipeTrackerRef.current;
    if (!tracker || e.touches.length !== 1) return;
    const t = e.touches[0]!;
    const step = advanceHorizontalSwipe(tracker, { x: t.clientX, y: t.clientY }, 'close');
    swipeTrackerRef.current = step.state;
    if (step.action === 'cancel') {
      swipeTrackerRef.current = null;
      return;
    }
    if (step.action === 'trigger') {
      swipeTrackerRef.current = null;
      onClose();
    }
  };

  const handleSwipeTouchReset = () => {
    swipeTrackerRef.current = null;
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const activePersona = getPersonaIdentity(activeTheme);
  const drawer = useAnimatedPresence(open, 260);
  const sessionListRef = useRef<HTMLDivElement>(null);
  const visibleSessions = useMemo(
    () => filterSessionsForChatMode(sessions, chatMode),
    [sessions, chatMode]
  );
  const sessionIds = useMemo(() => visibleSessions.map((s) => s.id), [visibleSessions]);
  const sessionStagger = useOnceSeenStagger(sessionIds, drawer.mounted && !loadingSessions);
  const sessionFade = useScrollEdgeFade(sessionListRef, `${visibleSessions.length}:${drawer.mounted}`);

  if (!drawer.mounted) return null;

  return (
    <>
      <div
        aria-hidden="true"
        data-overlay-stage={drawer.stage}
        data-mobile-drawer-backdrop="true"
        onClick={onClose}
        onTouchStart={handleSwipeTouchStart}
        onTouchMove={handleSwipeTouchMove}
        onTouchEnd={handleSwipeTouchReset}
        onTouchCancel={handleSwipeTouchReset}
        className={`overlay-backdrop-${drawer.stage} md:hidden fixed inset-0 z-40 bg-[var(--bg-overlay)] ${
          drawer.stage === 'exit' ? 'pointer-events-none' : ''
        }`}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="主导航与会话边栏"
        data-overlay-stage={drawer.stage}
        onTouchStart={handleSwipeTouchStart}
        onTouchMove={handleSwipeTouchMove}
        onTouchEnd={handleSwipeTouchReset}
        onTouchCancel={handleSwipeTouchReset}
        className={`drawer-left-${drawer.stage} md:hidden fixed inset-y-0 left-0 z-50 w-[292px] max-w-[85vw] bg-[var(--bg-sidebar)] border-r border-[var(--border)] flex flex-col shadow-2xl ${
          drawer.stage === 'exit' ? 'pointer-events-none' : ''
        }`}
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        {/* Header: Brand + Live Pet Avatar + Close */}
        <div
          data-ops-gold-divider="sidebar-brand"
          className="px-4 py-3.5 flex items-center justify-between gap-2 border-b border-[var(--border)] shrink-0"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <PetAvatar persona={activeTheme} variant="badge" size="sm" state={petState} />
            <div className="min-w-0">
              <div data-ops-display-spot="brand" className="flex items-baseline gap-1.5">
                <span
                  data-persona-brand-name="mobile"
                  className="pet-display-title ops-display-brand text-[15px] font-bold text-[var(--text-primary)] leading-tight"
                >
                  {activePersona.name}
                </span>
                <span className="ops-display-kicker text-[11px] font-mono text-[var(--text-muted)]">
                  {activePersona.badgeTag}
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5 text-[11px] text-[var(--text-secondary)]">
                <span
                  className={`h-2 w-2 rounded-full ${
                    connected ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]'
                  }`}
                />
                <span>{connected ? '已连接' : '重连中'}</span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="关闭边栏"
            className="btn-icon h-10 w-10 text-[var(--text-secondary)] cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Section 1: Two Foreground Entries (家 / 抠抠); 3rd top-level entry (后台) lives in bottom corner */}
        <nav aria-label="主导航" className="px-3 pt-3 pb-2.5 border-b border-[var(--border)] shrink-0">
          <div className="grid grid-cols-2 gap-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  data-mobile-top-nav-entry={item.key}
                  data-nav-active={active ? 'true' : undefined}
                  onClick={() => {
                    onNavigateTab(item.key);
                    onClose();
                  }}
                  className={`btn-tactile relative min-h-[42px] px-3 rounded-[var(--radius-card)] flex items-center justify-between gap-1.5 text-[13px] cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold border border-[var(--border-strong)] shadow-[var(--shadow-soft)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'
                      }`}
                    />
                    <span className="truncate">{item.shortLabel}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Quiet foreground link to read-only Memory Prose (not a 4th top-level nav tab) */}
          <button
            type="button"
            onClick={() => {
              onOpenMemoryProse();
              onClose();
            }}
            className={`btn-tactile mt-1.5 w-full min-h-[36px] px-3 rounded-[var(--radius-control)] flex items-center gap-2 text-xs cursor-pointer border ${
              activeTab === 'memory'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold border-[var(--border-strong)]'
                : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="truncate">我对你的了解</span>
          </button>
        </nav>

        {/* Section 2: Explicit Persona Switch (酷酷 / 抠抠) — true sliding indicator */}
        <div className="px-3 py-2.5 border-b border-[var(--border)] shrink-0 space-y-1.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)] px-1">和谁说话</div>
          <div className="relative grid grid-cols-2 rounded-[var(--radius-pill)] bg-[var(--bg-soft)] border border-[var(--border)] p-1 gap-1">
            <span
              aria-hidden="true"
              data-tab-slider="true"
              data-slider-ready="true"
              className="segmented-tab-slider pointer-events-none absolute top-1 bottom-1 left-1 z-0 w-[calc(50%-6px)] rounded-[var(--radius-pill)] bg-[var(--bg-active-pill)] shadow-sm"
              style={{
                transform:
                  chatMode === 'pet'
                    ? 'translate3d(calc(100% + 4px), 0, 0)'
                    : 'translate3d(0, 0, 0)',
              }}
            />
            {(
              [
                { key: 'main', label: '酷酷', Icon: Cpu },
                { key: 'pet', label: '抠抠', Icon: Sparkles },
              ] as const
            ).map(({ key, label, Icon }) => {
              const active = chatMode === key;
              return (
                <button
                  key={key}
                  type="button"
                  data-segmented-tab="true"
                  data-active-tab={active ? 'true' : undefined}
                  onClick={() => {
                    onSwitchMode(key);
                    onClose();
                  }}
                  className={`btn-tactile relative z-10 min-h-[40px] rounded-[var(--radius-pill)] inline-flex items-center justify-center gap-1.5 text-xs cursor-pointer bg-transparent ${
                    active
                      ? 'text-[var(--text-active-pill)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Section 3: Kuku Session List (hidden in Koukou mode — Koukou uses a single continuous thread) */}
        <div className="flex-1 min-h-0 flex flex-col">
          {chatMode === 'main' ? (
            <>
              <div className="px-3.5 py-2 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
                <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                  酷酷会话
                  <span className="ml-1.5 font-mono text-[10.5px] font-normal text-[var(--text-muted)] tabular-nums">
                    {loadingSessions ? '…' : visibleSessions.length}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onCreateSession('main');
                    onClose();
                  }}
                  className="btn-secondary h-8 px-2.5 text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
                  style={{ minHeight: '32px' }}
                >
                  <Plus className="h-3 w-3" />
                  新建
                </button>
              </div>

              <div
                ref={sessionListRef}
                data-mobile-solid-list="true"
                data-scroll-fade={sessionFade}
                data-session-drawer-mode={chatMode}
                className="flex-1 overflow-y-auto p-2.5 space-y-1"
              >
                {visibleSessions.length === 0 && !loadingSessions ? (
                  <div className="px-2 py-4 text-center text-xs text-[var(--text-muted)]">
                    暂无酷酷会话，点击上方新建
                  </div>
                ) : (
                  visibleSessions.map((s) => {
                    const active = s.id === activeSessionId;
                    const staggerIdx = sessionStagger.get(s.id);
                    return (
                      <button
                        key={s.id}
                        type="button"
                        data-press-surface="row"
                        data-session-item-id={s.id}
                        data-session-kind={s.kind}
                        data-stagger-item={staggerIdx !== undefined ? 'true' : undefined}
                        style={
                          staggerIdx !== undefined
                            ? ({ '--stagger-idx': staggerIdx } as CSSProperties)
                            : undefined
                        }
                        onClick={() => {
                          onSelectSession(s.id);
                          onClose();
                        }}
                        className={`btn-tactile w-full min-h-[42px] text-left px-3 py-2 rounded-[var(--radius-control)] border cursor-pointer ${
                          staggerIdx !== undefined ? 'list-item-stagger' : ''
                        } ${
                          active
                            ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] shadow-sm font-semibold'
                            : 'border-transparent hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs truncate">{s.title}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                            {s.kind === 'subagent' ? '后台' : '酷酷'}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </>
          ) : (
            <div
              data-koukou-single-thread-note="true"
              className="flex-1 px-4 py-6 text-xs text-[var(--text-muted)] leading-relaxed"
            >
              抠抠这边只保留一条持续对话流，无需切换会话。
            </div>
          )}
        </div>

        {/* Footer Corner: 3rd Top-Level Entry (后台屏幕) + Logout */}
        <div className="p-3 border-t border-[var(--border)] shrink-0 flex items-center justify-between gap-2">
          <button
            type="button"
            data-mobile-top-nav-entry="console"
            data-nav-active={activeTab === 'console' ? 'true' : undefined}
            onClick={() => {
              onOpenConsole();
              onClose();
            }}
            className={`btn-tactile flex-1 min-h-[40px] flex items-center gap-2 px-3 rounded-[var(--radius-control)] text-xs font-medium cursor-pointer border ${
              activeTab === 'console'
                ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] font-semibold'
                : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Monitor
              className={`h-3.5 w-3.5 shrink-0 ${
                activeTab === 'console' ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'
              }`}
            />
            <span>后台</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              onLogout();
            }}
            aria-label="退出登录"
            title="退出登录"
            className="btn-icon h-10 w-10 border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] cursor-pointer shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" />
          </button>
        </div>
      </aside>
    </>
  );
}
