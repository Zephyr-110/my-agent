import { useEffect, useRef } from 'react';
import { Cpu, LogOut, Plus, Sparkles, X } from 'lucide-react';
import type { SessionDto } from '@my-agent/shared';
import type { AppTheme } from '../lib/theme';
import type { ApprovalNavBadge } from '../lib/approvalSummary';
import {
  shouldCancelHorizontalSwipe,
  shouldCloseSidebarOnSwipe,
  type SwipePoint,
} from '../lib/mobileSwipe';
import { getPersonaIdentity } from '../lib/persona';
import type { PetAvatarState } from '../lib/petState';
import type { TabKey } from '../lib/routes';
import { PetAvatar } from './PetAvatar';

export interface MobileNavItem {
  key: TabKey;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  badges?: ApprovalNavBadge[];
}

interface MobileSidebarDrawerProps {
  open: boolean;
  onClose: () => void;
  navItems: MobileNavItem[];
  activeTab: TabKey;
  onNavigateTab: (tab: TabKey) => void;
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
 * 1) 6 primary navigation items (对话 / 宠物 / 审批 / 记忆 / 体检 / 设置)
 * 2) Persona mode switch (运维模式 / 营业模式)
 * 3) Live session list + quick create buttons
 * Uses existing static drawer overlay pattern (motion-frozen, no custom animation curve).
 */
export function MobileSidebarDrawer({
  open,
  onClose,
  navItems,
  activeTab,
  onNavigateTab,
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
  const swipeStartRef = useRef<SwipePoint | null>(null);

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
  if (!open) return null;

  return (
    <>
      <div
        aria-hidden="true"
        onClick={onClose}
        className="md:hidden fixed inset-0 z-40 bg-[var(--bg-overlay)]"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="主导航与会话边栏"
        onTouchStart={(e) => {
          if (e.touches.length !== 1) return;
          const t = e.touches[0]!;
          swipeStartRef.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchMove={(e) => {
          const start = swipeStartRef.current;
          if (!start || e.touches.length !== 1) return;
          const t = e.touches[0]!;
          const pt = { x: t.clientX, y: t.clientY };
          if (shouldCancelHorizontalSwipe(start, pt)) {
            swipeStartRef.current = null;
            return;
          }
          if (shouldCloseSidebarOnSwipe(start, pt)) {
            swipeStartRef.current = null;
            onClose();
          }
        }}
        onTouchEnd={() => {
          swipeStartRef.current = null;
        }}
        onTouchCancel={() => {
          swipeStartRef.current = null;
        }}
        className="md:hidden fixed inset-y-0 left-0 z-50 w-[292px] max-w-[85vw] bg-[var(--bg-sidebar)] border-r border-[var(--border)] flex flex-col shadow-2xl"
        style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
      >
        {/* Header: Brand + Live Pet Avatar + Close */}
        <div className="px-4 py-3.5 flex items-center justify-between gap-2 border-b border-[var(--border)] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <PetAvatar persona={activeTheme} variant="badge" size="sm" state={petState} />
            <div className="min-w-0">
              <div className="flex items-baseline gap-1.5">
                <span
                  data-persona-brand-name="mobile"
                  className="pet-display-title text-[15px] font-bold text-[var(--text-primary)] leading-tight"
                >
                  {activePersona.name}
                </span>
                <span className="text-xs font-mono text-[var(--text-muted)]">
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

        {/* Section 1: 6-Entry Primary Navigation */}
        <nav aria-label="主导航" className="px-3 pt-3 pb-2.5 border-b border-[var(--border)] shrink-0">
          <div className="grid grid-cols-2 gap-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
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
                  {item.badges && item.badges.length > 0 && (
                    <span className="inline-flex items-center gap-1 shrink-0">
                      {item.badges.map((b) => (
                        <span
                          key={b.key}
                          title={b.title}
                          data-approval-badge={b.key}
                          className={`min-w-[18px] h-[18px] px-1 rounded-[var(--radius-pill)] text-[10px] font-mono font-bold tabular-nums flex items-center justify-center shrink-0 ${
                            b.tone === 'danger'
                              ? 'bg-[var(--danger)] text-[var(--danger-fg)]'
                              : 'bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]'
                          }`}
                        >
                          {b.count}
                        </span>
                      ))}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        {/* Section 2: Persona Mode Switch (运维 / 营业) */}
        <div className="px-3 py-2.5 border-b border-[var(--border)] shrink-0 space-y-1.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)] px-1">模式切换</div>
          <div className="grid grid-cols-2 rounded-[var(--radius-pill)] bg-[var(--bg-soft)] border border-[var(--border)] p-1 gap-1">
            {(
              [
                { key: 'main', label: '运维模式', Icon: Cpu },
                { key: 'pet', label: '营业模式', Icon: Sparkles },
              ] as const
            ).map(({ key, label, Icon }) => {
              const active = chatMode === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    onSwitchMode(key);
                    onClose();
                  }}
                  className={`btn-tactile min-h-[40px] rounded-[var(--radius-pill)] inline-flex items-center justify-center gap-1.5 text-xs cursor-pointer ${
                    active
                      ? 'bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] font-semibold shadow-sm'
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

        {/* Section 3: Session List */}
        <div className="flex-1 min-h-0 flex flex-col">
          <div className="px-3.5 py-2 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
            <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
              会话列表
              <span className="ml-1.5 font-mono text-[10.5px] font-normal text-[var(--text-muted)] tabular-nums">
                {loadingSessions ? '…' : sessions.length}
              </span>
            </span>
            <div className="flex items-center gap-1">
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
                运维
              </button>
              <button
                type="button"
                onClick={() => {
                  onCreateSession('pet');
                  onClose();
                }}
                className="btn-secondary h-8 px-2.5 text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
                style={{ minHeight: '32px' }}
              >
                <Plus className="h-3 w-3" />
                营业
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            {sessions.length === 0 && !loadingSessions ? (
              <div className="px-2 py-4 text-center text-xs text-[var(--text-muted)]">
                暂无会话，点击上方新建
              </div>
            ) : (
              sessions.map((s) => {
                const active = s.id === activeSessionId;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      onSelectSession(s.id);
                      onClose();
                    }}
                    className={`btn-tactile w-full min-h-[42px] text-left px-3 py-2 rounded-[var(--radius-control)] border cursor-pointer ${
                      active
                        ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] shadow-sm font-semibold'
                        : 'border-transparent hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs truncate">{s.title}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                        {s.kind === 'pet' ? '营业' : s.kind === 'subagent' ? '后台' : '运维'}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Footer: Logout */}
        <div className="p-3 border-t border-[var(--border)] shrink-0">
          <button
            type="button"
            onClick={() => {
              onClose();
              onLogout();
            }}
            className="btn-tactile w-full min-h-[40px] flex items-center gap-2.5 px-3.5 rounded-[var(--radius-control)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            退出登录
          </button>
        </div>
      </aside>
    </>
  );
}
