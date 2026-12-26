import { useBackOverlay } from '../../lib/appBack';
import { platform } from '../../platform/index.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Archive,
  ArrowRight,
  BookOpen,
  History,
  Home,
  MessageCircle,
  Palette,
  Puzzle,
  Search,
  Shield,
  Sliders,
  X,
} from 'lucide-react';
import type { SessionDto } from '@my-agent/shared';
import {
  type CommandIconKey,
  type CommandPaletteEntry,
  filterCommandPaletteEntries,
} from '../../lib/commandPalette';
import { useAnimatedPresence } from '../../lib/motionOrchestration';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelectPath: (path: string) => void;
  sessions: SessionDto[];
}

const ICON_MAP: Record<CommandIconKey, typeof Activity> = {
  ops: Activity,
  approvals: History,
  vault: BookOpen,
  skills: Puzzle,
  backup: Archive,
  providers: Sliders,
  routes: Sliders,
  appearance: Palette,
  security: Shield,
  home: Home,
  memory: BookOpen,
  session: MessageCircle,
};

/**
 * Minimal keyboard-first Command Palette (`Ctrl/⌘ + K`):
 * Instant filter + ArrowUp/ArrowDown + Enter jump straight to Console sections or foreground pages.
 */
export function CommandPalette({
  open,
  onClose,
  onSelectPath,
  sessions,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      if (platform.allowsAutoFocus) inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const filteredItems = useMemo(
    () => filterCommandPaletteEntries(query, sessions),
    [query, sessions]
  );

  const clampedIndex =
    filteredItems.length === 0 ? 0 : Math.min(activeIndex, filteredItems.length - 1);

  useBackOverlay(open, onClose);
  const presence = useAnimatedPresence(open);

  const handleClose = () => {
    setQuery('');
    setActiveIndex(0);
    onClose();
  };

  const handleChoose = (item: CommandPaletteEntry) => {
    onSelectPath(item.path);
    setQuery('');
    setActiveIndex(0);
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setQuery('');
        setActiveIndex(0);
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) =>
          filteredItems.length === 0 ? 0 : (prev + 1) % filteredItems.length
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          filteredItems.length === 0
            ? 0
            : (prev - 1 + filteredItems.length) % filteredItems.length
        );
      } else if (e.key === 'Enter' && filteredItems.length > 0) {
        const chosen = filteredItems[clampedIndex];
        if (chosen) {
          e.preventDefault();
          onSelectPath(chosen.path);
          setQuery('');
          setActiveIndex(0);
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clampedIndex, filteredItems, onClose, onSelectPath, open]);

  if (!presence.mounted) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-8">
      <div
        aria-hidden="true"
        data-overlay-stage={presence.stage}
        onClick={handleClose}
        className={`overlay-backdrop-${presence.stage} fixed inset-0 bg-[var(--bg-overlay)] ${
          presence.stage === 'exit' ? 'pointer-events-none' : ''
        }`}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        data-command-palette="true"
        inert={!open}
        onAnimationEnd={presence.onAnimationEnd}
        data-overlay-stage={presence.stage}
        className={`modal-panel-${presence.stage} relative z-10 w-full max-w-lg muse-card bg-[var(--bg-card)] shadow-2xl overflow-hidden flex flex-col max-h-[70vh] ${
          presence.stage === 'exit' ? 'pointer-events-none' : ''
        }`}
      >
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center gap-3 shrink-0">
          <Search className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="直达后台各页、记忆散文或会话…（回车跳转）"
            aria-label="过滤命令面板"
            autoComplete="off"
            className="flex-1 min-w-0 bg-transparent text-sm md:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none h-8"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveIndex(0);
                if (platform.allowsAutoFocus) inputRef.current?.focus();
              }}
              aria-label="清空关键词"
              className="btn-icon h-7 w-7 text-[var(--text-muted)] cursor-pointer shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
          {filteredItems.length === 0 ? (
            <div className="px-3 py-8 text-center text-sm text-[var(--text-muted)]">
              没有匹配「{query.trim()}」的入口
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const Icon = ICON_MAP[item.iconKey];
              const selected = idx === clampedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-command-item={item.id}
                  data-selected={selected ? 'true' : undefined}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onPointerDown={() => setActiveIndex(idx)}
                  onClick={() => handleChoose(item)}
                  className={`touch-manipulation w-full px-3 py-2 rounded-[var(--radius-control)] text-left flex items-center justify-between gap-3 cursor-pointer border ${
                    selected
                      ? 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)]'
                      : 'border-transparent hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        selected ? 'text-[var(--primary)]' : 'text-[var(--text-muted)]'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-[var(--text-primary)] truncate">
                          {item.title}
                        </span>
                        <span className="text-xs px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                          {item.group}
                        </span>
                      </div>
                      <div className="text-sm text-[var(--text-muted)] truncate">
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-[var(--border)] bg-[var(--bg-sidebar)] flex items-center justify-between text-sm font-mono text-[var(--text-muted)] shrink-0">
          <span>↑↓ 选择 · Enter 跳转</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}
