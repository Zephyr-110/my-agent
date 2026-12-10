import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Loader2,
  MessageCircle,
  MessageSquare,
  Search,
  Sliders,
  X,
} from 'lucide-react';
import type { PetDraftReviewDto, SessionDto, VaultFileEntry } from '@my-agent/shared';
import { api } from '../lib/api';
import {
  buildGlobalSearchResults,
  type GlobalSearchItem,
  type SearchGroupKey,
  splitHighlightSegments,
} from '../lib/globalSearch';
import { useAnimatedPresence } from '../lib/motionOrchestration';

interface GlobalSearchOverlayProps {
  open: boolean;
  onClose: () => void;
  onSelectPath: (path: string) => void;
  onSessionsLoaded?: (sessions: SessionDto[]) => void;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = splitHighlightSegments(text, query);
  return (
    <>
      {segments.map((seg, idx) =>
        seg.hit ? (
          <mark
            key={`${idx}-${seg.text}`}
            className="bg-[var(--primary-soft)] text-[var(--primary)] font-semibold rounded-[2px] px-0.5"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={`${idx}-${seg.text}`}>{seg.text}</span>
        )
      )}
    </>
  );
}

const GROUP_META: Record<
  SearchGroupKey,
  {
    label: string;
    icon: typeof MessageCircle;
  }
> = {
  sessions: { label: '会话', icon: MessageCircle },
  memories: { label: '记忆', icon: BookOpen },
  drafts: { label: '宠物草稿', icon: MessageSquare },
  settings: { label: '设置与功能分区', icon: Sliders },
};

const QUICK_TERMS = ['备份', '背景', '模型凭证', '安全与设备'];

export function GlobalSearchOverlay({
  open,
  onClose,
  onSelectPath,
  onSessionsLoaded,
}: GlobalSearchOverlayProps) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [vaultFiles, setVaultFiles] = useState<VaultFileEntry[]>([]);
  const [pendingDrafts, setPendingDrafts] = useState<PetDraftReviewDto[]>([]);
  const [viewportBox, setViewportBox] = useState<{ top: number; height: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Fetch all 3 dynamic client-side sources via existing list APIs whenever search opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) {
        setLoading(true);
        inputRef.current?.focus();
      }
    });
    Promise.all([
      api.listSessions().catch(() => [] as SessionDto[]),
      api.listVaultFiles().catch(() => ({ files: [] as VaultFileEntry[], skills: [] })),
      api.listOpsPetDrafts('PENDING_OPS_REVIEW').catch(() => [] as PetDraftReviewDto[]),
    ])
      .then(([sessionList, vaultData, draftList]) => {
        if (cancelled) return;
        setSessions(sessionList);
        if (sessionList.length > 0) {
          onSessionsLoaded?.(sessionList);
        }
        setVaultFiles(vaultData.files.filter((f) => f.kind === 'file'));
        setPendingDrafts(draftList);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, onSessionsLoaded]);

  // Match ChatView mobile soft-keyboard behavior: track visualViewport so overlay stays above keyboard & bottom nav
  useEffect(() => {
    if (!open) return;
    const vv = window.visualViewport;
    if (!vv) return;

    const syncViewport = () => {
      if (window.innerWidth >= 768) {
        setViewportBox(null);
        return;
      }
      setViewportBox({
        top: Math.max(0, Math.round(vv.offsetTop)),
        height: Math.max(240, Math.round(vv.height)),
      });
    };

    syncViewport();
    vv.addEventListener('resize', syncViewport);
    vv.addEventListener('scroll', syncViewport);
    return () => {
      vv.removeEventListener('resize', syncViewport);
      vv.removeEventListener('scroll', syncViewport);
    };
  }, [open]);

  // Escape key closes overlay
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

  const results = useMemo(
    () =>
      buildGlobalSearchResults({
        query,
        sessions,
        vaultFiles,
        pendingDrafts,
      }),
    [query, sessions, vaultFiles, pendingDrafts]
  );

  const presence = useAnimatedPresence(open, 220);
  if (!presence.mounted) return null;

  const trimmedQuery = query.trim();

  const handleSelect = (path: string) => {
    onSelectPath(path);
    setQuery('');
    onClose();
  };

  const handleClose = () => {
    setQuery('');
    onClose();
  };

  const emptyCategoryLinks: Array<{
    key: SearchGroupKey;
    title: string;
    desc: string;
    meta: string;
    path: string;
  }> = [
    {
      key: 'sessions',
      title: '会话',
      desc: '浏览或搜索全部历史对话',
      meta: loading ? '加载中…' : `${sessions.length} 个会话`,
      path: '/chat',
    },
    {
      key: 'memories',
      title: '记忆',
      desc: '记忆档案、技能插槽与备份与恢复',
      meta: loading ? '加载中…' : `${vaultFiles.length} 份文档`,
      path: '/vault?tab=vault',
    },
    {
      key: 'drafts',
      title: '宠物草稿',
      desc: '查看待审宠物草稿与脱敏关口',
      meta: loading ? '加载中…' : `${pendingDrafts.length} 条待审`,
      path: '/pet?tab=reviews',
    },
    {
      key: 'settings',
      title: '设置分区',
      desc: '模型凭证、角色路由、外观与安全设备',
      meta: '4 个分区 + 2 个跨页入口',
      path: '/settings?section=providers',
    },
  ];

  const groupedOrder: Array<{ key: SearchGroupKey; items: GlobalSearchItem[] }> = [
    { key: 'sessions', items: results.sessions },
    { key: 'memories', items: results.memories },
    { key: 'drafts', items: results.drafts },
    { key: 'settings', items: results.settings },
  ];

  const visibleGroups = groupedOrder.filter((g) => g.items.length > 0);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="全局搜索"
      data-overlay-stage={presence.stage}
      className={`modal-panel-${presence.stage} fixed inset-x-0 z-50 bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col overflow-hidden ${
        presence.stage === 'exit' ? 'pointer-events-none' : ''
      }`}
      style={
        viewportBox
          ? { top: `${viewportBox.top}px`, height: `${viewportBox.height}px` }
          : { top: 0, bottom: 0 }
      }
    >
      {/* Top Search Input Header */}
      <div className="shrink-0 h-14 px-4 md:px-6 border-b border-[var(--border)] bg-[var(--bg-header)] flex items-center gap-2.5">
        <div className="flex-1 min-w-0 relative flex items-center">
          <Search className="h-4 w-4 text-[var(--text-muted)] absolute left-3.5 pointer-events-none" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索会话标题、记忆档案、待审草稿、备份或背景设置…"
            aria-label="搜索关键词"
            autoComplete="off"
            enterKeyHint="search"
            className="w-full h-10 md:h-9 rounded-[var(--radius-pill)] bg-[var(--bg-input-focus)] border border-[var(--border-strong)] pl-10 pr-9 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--primary)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="清空搜索词"
              className="btn-icon h-8 w-8 absolute right-1 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handleClose}
          className="btn-secondary h-10 md:h-9 px-3.5 text-xs shrink-0 cursor-pointer"
        >
          取消
        </button>
      </div>

      {/* Scrollable Body */}
      <div
        className="flex-1 min-h-0 overflow-y-auto px-4 md:px-6 py-4"
        style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}
      >
        <div className="max-w-3xl mx-auto space-y-5">
          {!trimmedQuery ? (
            <>
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">
                    直达四类入口
                  </span>
                  {loading && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      同步索引中…
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {emptyCategoryLinks.map((entry) => {
                    const Icon = GROUP_META[entry.key].icon;
                    return (
                      <button
                        key={entry.key}
                        type="button"
                        onClick={() => handleSelect(entry.path)}
                        className="btn-tactile muse-card p-[var(--density-card-pad)] text-left flex items-center justify-between gap-3 hover:border-[var(--border-strong)] cursor-pointer min-w-0"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <span className="h-9 w-9 rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] text-[var(--primary)] flex items-center justify-center shrink-0">
                            <Icon className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="text-sm font-bold text-[var(--text-primary)]">
                              {entry.title}
                            </div>
                            <div className="text-xs text-[var(--text-secondary)] mt-0.5 truncate">
                              {entry.desc}
                            </div>
                            <div className="text-[11px] font-mono text-[var(--text-muted)] mt-1">
                              {entry.meta}
                            </div>
                          </div>
                        </div>
                        <ArrowRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">常用直搜</div>
                <div className="flex flex-wrap gap-2">
                  {QUICK_TERMS.map((term) => (
                    <button
                      key={term}
                      type="button"
                      onClick={() => {
                        setQuery(term);
                        inputRef.current?.focus();
                      }}
                      className="btn-secondary h-9 md:h-8 px-3 text-xs cursor-pointer"
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : visibleGroups.length === 0 ? (
            loading ? (
              <div className="muse-card p-6 space-y-3">
                <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--primary)]" />
                  <span>正在检索会话、记忆与草稿…</span>
                </div>
                <div className="skeleton h-10 w-full rounded-[var(--radius-control)]" />
                <div className="skeleton h-10 w-5/6 rounded-[var(--radius-control)]" />
              </div>
            ) : (
              <div className="muse-card px-6 py-12 text-center space-y-3">
                <div className="text-base font-bold text-[var(--text-primary)]">没有找到</div>
                <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto leading-relaxed">
                  没有找到与「{trimmedQuery}」匹配的会话、记忆档案、待审宠物草稿或设置分区。请尝试更换关键词，或清空后从四类入口直达。
                </p>
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      inputRef.current?.focus();
                    }}
                    className="btn-secondary h-10 md:h-8 px-4 text-xs cursor-pointer"
                  >
                    清空搜索词
                  </button>
                </div>
              </div>
            )
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>
                  共找到 <strong className="font-mono text-[var(--text-primary)]">{results.total}</strong> 条结果
                </span>
                {loading && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    正在补充动态索引…
                  </span>
                )}
              </div>

              {visibleGroups.map(({ key, items }) => {
                const meta = GROUP_META[key];
                const Icon = meta.icon;
                return (
                  <section key={key} className="space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[var(--text-primary)]">
                        <Icon className="h-3.5 w-3.5 text-[var(--primary)]" />
                        <span>{meta.label}</span>
                      </div>
                      <span className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                        {items.length} 条
                      </span>
                    </div>

                    <div className="muse-card divide-y divide-[var(--border)] overflow-hidden">
                      {items.map((item) => (
                        <button
                          key={`${item.group}-${item.id}`}
                          type="button"
                          onClick={() => handleSelect(item.path)}
                          className="btn-tactile w-full min-h-[48px] px-4 py-3 text-left flex items-center justify-between gap-3 hover:bg-[var(--bg-soft)] cursor-pointer"
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                <HighlightedText text={item.title} query={trimmedQuery} />
                              </span>
                              <span className="px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] text-[10.5px] font-medium shrink-0">
                                <HighlightedText text={item.badge} query={trimmedQuery} />
                              </span>
                            </div>
                            <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                              <HighlightedText text={item.subtitle} query={trimmedQuery} />
                            </div>
                          </div>
                          <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                        </button>
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
