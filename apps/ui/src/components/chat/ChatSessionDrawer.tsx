import { type CSSProperties, useMemo, useRef } from 'react';
import { Plus, X } from 'lucide-react';
import type { SessionDto } from '@my-agent/shared';
import { useAnimatedPresence } from '../../lib/motionOrchestration';
import { useOnceSeenStagger, useScrollEdgeFade } from '../../lib/scrollMotion';
import { type ChatPersonaMode, filterSessionsForChatMode } from '../../lib/sessionIsolation';

interface ChatSessionDrawerProps {
  open: boolean;
  loading: boolean;
  chatMode: ChatPersonaMode;
  sessions: SessionDto[];
  activeId: string;
  onSelect: (id: string) => void;
  onCreate: (kind: 'main' | 'pet') => void;
  onClose: () => void;
}

/**
 * Desktop collapsible session list drawer extracted from ChatView:
 * - Unified 260ms left slide-in/out motion (`drawer-left-enter` / `drawer-left-exit`)
 * - Anti-replay list stagger on first mount & newly created sessions (capped at 10)
 * - Subtle top/bottom scroll edge fade when session list overflows
 */
export function ChatSessionDrawer({
  open,
  loading,
  chatMode,
  sessions,
  activeId,
  onSelect,
  onCreate,
  onClose,
}: ChatSessionDrawerProps) {
  const presence = useAnimatedPresence(open, 260);
  const listRef = useRef<HTMLDivElement>(null);
  const visibleSessions = useMemo(
    () => filterSessionsForChatMode(sessions, chatMode),
    [sessions, chatMode]
  );
  const sessionIds = useMemo(() => visibleSessions.map((s) => s.id), [visibleSessions]);
  const stagger = useOnceSeenStagger(sessionIds, presence.mounted && !loading);
  const scrollFade = useScrollEdgeFade(listRef, `${visibleSessions.length}:${presence.mounted}`);

  if (!presence.mounted) return null;

  return (
    <aside
      role="dialog"
      aria-label="全部会话"
      data-overlay-stage={presence.stage}
      className={`drawer-left-${presence.stage} hidden md:flex w-[272px] shrink-0 border-r border-[var(--border)] app-sidebar-surface flex-col ${
        presence.stage === 'exit' ? 'pointer-events-none' : ''
      }`}
    >
      <div className="h-12 px-3 border-b border-[var(--border)] flex items-center justify-between gap-1.5">
        <span className="text-xs font-semibold text-[var(--text-primary)] truncate">全部会话</span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onCreate('main')}
            className="btn-secondary h-10 md:h-7 px-2.5 text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
          >
            <Plus className="h-3 w-3" />
            运维
          </button>
          <button
            type="button"
            onClick={() => onCreate('pet')}
            className="btn-secondary h-10 md:h-7 px-2.5 text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
          >
            <Plus className="h-3 w-3" />
            营业
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭会话列表"
            className="btn-icon h-8 w-8 text-[var(--text-secondary)] cursor-pointer shrink-0"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <div
        ref={listRef}
        data-mobile-solid-list="true"
        data-scroll-fade={scrollFade}
        data-session-drawer-mode={chatMode}
        className="flex-1 overflow-y-auto p-2.5 space-y-1"
      >
        {visibleSessions.length === 0 && !loading ? (
          <div className="px-2 py-4 text-center text-xs text-[var(--text-muted)]">
            暂无会话，点击上方新建
          </div>
        ) : (
          visibleSessions.map((s) => {
            const active = s.id === activeId;
            const staggerIdx = stagger.get(s.id);
            return (
              <button
                key={s.id}
                type="button"
                data-press-surface="row"
                data-session-item-id={s.id}
                data-session-kind={s.kind}
                data-stagger-item={staggerIdx !== undefined ? 'true' : undefined}
                style={
                  staggerIdx !== undefined ? ({ '--stagger-idx': staggerIdx } as CSSProperties) : undefined
                }
                onClick={() => {
                  onSelect(s.id);
                  onClose();
                }}
                className={`btn-tactile w-full min-h-[42px] md:min-h-[36px] text-left px-3 py-2 rounded-[var(--radius-control)] border cursor-pointer ${
                  staggerIdx !== undefined ? 'list-item-stagger' : ''
                } ${
                  active
                    ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)] shadow-sm font-semibold'
                    : 'border-transparent hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs truncate">{s.title}</span>
                  <span className="text-[10px] px-1.5 py-0.2 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                    {s.kind === 'pet' ? '营业' : s.kind === 'subagent' ? '后台' : '运维'}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
