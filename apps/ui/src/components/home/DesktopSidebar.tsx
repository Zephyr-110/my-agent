import { Home, LogOut, Monitor, Sparkles } from 'lucide-react';
import { getPersonaIdentity } from '../../lib/persona';
import type { PetAvatarState } from '../../lib/petState';
import type { TabKey } from '../../lib/routes';
import type { AppTheme } from '../../lib/theme';
import { PetAvatar } from '../PetAvatar';

interface DesktopSidebarProps {
  activeTheme: AppTheme;
  petState: PetAvatarState;
  connected: boolean;
  tab: TabKey;
  onNavigateTab: (next: TabKey) => void;
  onLogout: () => void;
}

const PRIMARY_ITEMS: Array<{
  key: 'home' | 'pet';
  label: string;
  icon: typeof Home;
}> = [
  { key: 'home', label: '家', icon: Home },
  { key: 'pet', label: '抠抠', icon: Sparkles },
];

/**
 * Desktop Sidebar with strictly 3 top-level entries:
 * - Foreground primary nav: 家 (`home`) & 抠抠 (`pet`) with sliding indicator
 * - Bottom corner icon entry: 后台 (`console`, Kuku's screen) beside Logout
 */
export function DesktopSidebar({
  activeTheme,
  petState,
  connected,
  tab,
  onNavigateTab,
  onLogout,
}: DesktopSidebarProps) {
  const activePersona = getPersonaIdentity(activeTheme);
  const activeNavIndex = PRIMARY_ITEMS.findIndex((item) => item.key === tab);

  return (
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

      <nav aria-label="主导航" className="flex-1 px-3 py-3 overflow-y-auto">
        <div className="relative space-y-1">
          {activeNavIndex >= 0 && (
            <>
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
            </>
          )}
          {PRIMARY_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                data-top-nav-entry={item.key}
                data-sidebar-nav-item="true"
                onClick={() => onNavigateTab(item.key)}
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

      {/* Bottom Corner: 3rd Top-Level Entry (后台屏幕 — understated corner icon) + Logout */}
      <div className="p-3 border-t border-[var(--border)] flex items-center justify-between gap-2">
        <button
          type="button"
          data-top-nav-entry="console"
          data-console-entry="true"
          data-nav-active={tab === 'console' ? 'true' : undefined}
          onClick={() => onNavigateTab('console')}
          title="后台屏幕（酷酷的体检、审批历史、原始记忆与设置 · Ctrl/⌘+K）"
          className={`btn-tactile flex-1 h-9 flex items-center justify-between px-3 rounded-[var(--radius-control)] text-xs font-medium cursor-pointer border ${
            tab === 'console'
              ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] font-semibold'
              : 'border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <Monitor
              className={`h-3.5 w-3.5 ${
                tab === 'console' ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'
              }`}
            />
            <span>后台</span>
          </span>
          <span className="font-mono text-[10px] text-[var(--text-muted)]">⌘K</span>
        </button>

        <button
          type="button"
          onClick={onLogout}
          aria-label="退出登录"
          title="退出登录"
          className="btn-icon h-9 w-9 border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
        >
          <LogOut className="h-3.5 w-3.5" />
        </button>
      </div>
    </aside>
  );
}
