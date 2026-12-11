import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  FileEdit,
  Loader2,
  MessageCircle,
  MessageSquare,
  Moon,
  Palette,
  Send,
  Sparkles,
} from 'lucide-react';
import type {
  OpsDailyNoteResultDto,
  PetDraftReviewDto,
  PetSnippetDto,
  SocialPlatform,
  SocialPostDto,
  UploadDto,
} from '@my-agent/shared';
import { api, type SocialAdapterStatusDto } from '../lib/api';
import {
  extractCustomBgUploadId,
  getPetBackgroundPreset,
  type PetBackgroundId,
} from '../lib/petBackgrounds';
import type { PetSubTab } from '../lib/routes';
import { useOnceSeenStagger } from '../lib/scrollMotion';
import type { WsSubscribeFn } from '../lib/ws';
import { CopyIdTag, CopyIdText } from './CopyIdTag';
import { PageHeader, SegmentedTabs } from './PageHeader';
import { PetBackgroundLayer } from './PetBackgroundLayer';

interface PetViewProps {
  isActive?: boolean;
  activeSubTab?: PetSubTab;
  onSubTabChange?: (tab: PetSubTab) => void;
  focusDraftId?: string | null;
  petBgId?: PetBackgroundId;
  onMissingPetBg?: (missingBgId: PetBackgroundId) => void;
  subscribeWs: WsSubscribeFn;
  onApprovalCreated: () => void;
  onDraftReviewsChanged?: () => void;
  onDraftingChange?: (drafting: boolean) => void;
  onPetDraftApproved?: () => void;
  onNavigateSettingsAppearance: () => void;
}

function mergeDraftQueues(
  allDrafts: PetDraftReviewDto[],
  pendingDrafts: PetDraftReviewDto[]
): PetDraftReviewDto[] {
  const seen = new Set(allDrafts.map((d) => d.id));
  const missingPending = pendingDrafts.filter((d) => !seen.has(d.id));
  return missingPending.length > 0 ? [...missingPending, ...allDrafts] : allDrafts;
}

export function PetView({
  isActive = true,
  activeSubTab,
  onSubTabChange,
  focusDraftId,
  petBgId = 'default',
  onMissingPetBg,
  subscribeWs,
  onApprovalCreated,
  onDraftReviewsChanged,
  onDraftingChange,
  onPetDraftApproved,
  onNavigateSettingsAppearance,
}: PetViewProps) {
  const [internalSubTab, setInternalSubTab] = useState<PetSubTab>(activeSubTab ?? 'social');
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: PetSubTab) => {
    setInternalSubTab(next);
    onSubTabChange?.(next);
  };

  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Coco Social Deck state (migrated verbatim from VaultPetView)
  const [loading, setLoading] = useState(true);
  const [snippets, setSnippets] = useState<PetSnippetDto[]>([]);
  const [posts, setPosts] = useState<SocialPostDto[]>([]);
  const [adapterStatus, setAdapterStatus] = useState<SocialAdapterStatusDto | null>(null);
  const [customBgs, setCustomBgs] = useState<UploadDto[]>([]);
  const [platform, setPlatform] = useState<SocialPlatform>('x');
  const [hint, setHint] = useState('');
  const [mentionAuthor, setMentionAuthor] = useState('dev_friend');
  const [mentionText, setMentionText] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [triggeringDaily, setTriggeringDaily] = useState(false);
  const [draftingReply, setDraftingReply] = useState(false);
  useEffect(() => {
    onDraftingChange?.(triggeringDaily || draftingReply);
  }, [draftingReply, onDraftingChange, triggeringDaily]);
  const [triggeringDream, setTriggeringDream] = useState(false);

  // Group 4 Ops <-> Pet Governance Channel state (migrated verbatim from OpsView)
  const [petDrafts, setPetDrafts] = useState<PetDraftReviewDto[]>([]);
  const [reviewComments, setReviewComments] = useState<Record<string, string>>({});
  const [reviewBusyId, setReviewBusyId] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState('');
  const [dailyNoteText, setDailyNoteText] = useState('');
  const [dailySensitivity, setDailySensitivity] = useState<'auto' | 'private'>('auto');
  const [submittingNote, setSubmittingNote] = useState(false);
  const [lastGateResult, setLastGateResult] = useState<OpsDailyNoteResultDto | null>(null);

  const refreshDrafts = useCallback(async () => {
    const [allDrafts, pendingDrafts] = await Promise.all([
      api.listOpsPetDrafts().catch(() => []),
      api.listOpsPetDrafts('PENDING_OPS_REVIEW').catch(() => []),
    ]);
    setPetDrafts(mergeDraftQueues(allDrafts, pendingDrafts));
  }, []);

  const refreshPet = useCallback(async () => {
    const [snips, psts, socialSt, allDrafts, pendingDrafts] = await Promise.all([
      api.listPetSnippets(),
      api.listPetPosts(),
      api.getPetStatus(),
      api.listOpsPetDrafts().catch(() => []),
      api.listOpsPetDrafts('PENDING_OPS_REVIEW').catch(() => []),
    ]);
    setSnippets(snips);
    setPosts(psts);
    setAdapterStatus(socialSt);
    setPetDrafts(mergeDraftQueues(allDrafts, pendingDrafts));
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.listPetSnippets(),
      api.listPetPosts(),
      api.getPetStatus(),
      api.listOpsPetDrafts().catch(() => []),
      api.listOpsPetDrafts('PENDING_OPS_REVIEW').catch(() => []),
    ])
      .then(([snips, psts, socialSt, allDrafts, pendingDrafts]) => {
        if (cancelled) return;
        setSnippets(snips);
        setPosts(psts);
        setAdapterStatus(socialSt);
        setPetDrafts(mergeDraftQueues(allDrafts, pendingDrafts));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh drafts whenever the Pet tab becomes active so queue matches OpsView summary
  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    Promise.all([
      api.listOpsPetDrafts().catch(() => []),
      api.listOpsPetDrafts('PENDING_OPS_REVIEW').catch(() => []),
    ])
      .then(([allDrafts, pendingDrafts]) => {
        if (!cancelled) {
          setPetDrafts(mergeDraftQueues(allDrafts, pendingDrafts));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isActive]);

  // Live WS subscription for newly submitted pet drafts
  useEffect(() => {
    return subscribeWs((event) => {
      if (event.type === 'pet.draft_submitted') {
        void refreshDrafts();
      }
    });
  }, [refreshDrafts, subscribeWs]);

  // Instant scroll to focused draft when deep-linked (e.g. from global search; zero smooth animation)
  useEffect(() => {
    if (!isActive || subTab !== 'reviews' || !focusDraftId) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-draft-post-id="${CSS.escape(focusDraftId)}"]`
    );
    if (!target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    container.scrollTop = Math.max(
      0,
      container.scrollTop + (targetRect.top - containerRect.top) - 16
    );
  }, [isActive, subTab, focusDraftId, petDrafts]);

  // Load custom background filename only when a custom background is active
  const customUploadId = extractCustomBgUploadId(petBgId);
  useEffect(() => {
    if (!customUploadId || !isActive) return;
    let cancelled = false;
    api
      .listUploads('pet_background', 20)
      .then((list) => {
        if (!cancelled) setCustomBgs(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [customUploadId, isActive]);

  const handleTriggerDaily = async () => {
    setTriggeringDaily(true);
    setStatusMsg('');
    try {
      const res = await api.triggerPetDaily({
        platform,
        auto_publish: false,
        hint: hint.trim() || undefined,
      });
      setHint('');
      setStatusMsg(`抠抠已起草 ${platform.toUpperCase()} 动态并送审（${res.approval?.id ?? res.post.id}）`);
      await refreshPet();
      onApprovalCreated();
      onDraftReviewsChanged?.();
    } finally {
      setTriggeringDaily(false);
    }
  };

  const handleDraftReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mentionText.trim()) return;
    setDraftingReply(true);
    setStatusMsg('');
    try {
      const res = await api.draftPetReply({
        platform,
        author: mentionAuthor.trim() || 'guest',
        text: mentionText.trim(),
      });
      setMentionText('');
      setStatusMsg(`已生成安全回复草稿并送审（${res.approval.id}）`);
      await refreshPet();
      onApprovalCreated();
      onDraftReviewsChanged?.();
    } finally {
      setDraftingReply(false);
    }
  };

  const handleTriggerDream = async () => {
    setTriggeringDream(true);
    setStatusMsg('');
    try {
      const res = await api.triggerDream();
      setStatusMsg(
        `夜间整理完成：新增脱敏切片 ${res.snippetsCreated} 条，清理临时媒体 ${res.mediaCleaned} 个`
      );
      await refreshPet();
    } finally {
      setTriggeringDream(false);
    }
  };

  const handleSubmitDailyNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dailyNoteText.trim()) return;
    setSubmittingNote(true);
    try {
      const res = await api.recordOpsDailyNote({
        content: dailyNoteText.trim(),
        sensitivity: dailySensitivity,
        share_to_pet: true,
      });
      setLastGateResult(res);
      setDailyNoteText('');
      if (res.snippet) {
        void api.listPetSnippets().then(setSnippets).catch(() => {});
      }
    } finally {
      setSubmittingNote(false);
    }
  };

  const handleReviewPetDraft = async (
    postId: string,
    status: 'OPS_APPROVED' | 'OPS_NEEDS_REVISION' | 'OPS_REJECTED'
  ) => {
    const comment =
      reviewComments[postId]?.trim() ||
      (status === 'OPS_APPROVED'
        ? '运维初审通过：符合公开记忆边界，交主人终审（不自动发布）。'
        : status === 'OPS_NEEDS_REVISION'
          ? '运维建议修改：请调整措辞后再提交。'
          : '运维拦截：内容触碰公开记忆边界，禁止外发。');
    setReviewBusyId(postId);
    setReviewNotice('');
    try {
      const updated = await api.reviewPetDraft(postId, { status, comment });
      setPetDrafts((prev) => prev.map((d) => (d.post_id === postId ? updated : d)));
      setReviewNotice(`已完成对草稿 ${postId} 的运维点评（状态：${status}，不自动发布）`);
      onDraftReviewsChanged?.();
      if (status === 'OPS_APPROVED') onPetDraftApproved?.();
    } finally {
      setReviewBusyId(null);
    }
  };

  const handleAiReviewPetDraft = async (postId: string) => {
    setReviewBusyId(postId);
    setReviewNotice('');
    try {
      const updated = await api.aiReviewPetDraft(postId);
      setPetDrafts((prev) => prev.map((d) => (d.post_id === postId ? updated : d)));
      setReviewNotice(`运维冷静人格已完成点评（${updated.review_status}，不自动发布）`);
      onDraftReviewsChanged?.();
    } finally {
      setReviewBusyId(null);
    }
  };

  const pendingDraftCount = petDrafts.filter(
    (d) => d.review_status === 'PENDING_OPS_REVIEW'
  ).length;

  const activeCustomBg = customUploadId
    ? customBgs.find((b) => b.id === customUploadId) ?? null
    : null;
  const activeBgPreset = getPetBackgroundPreset(petBgId);
  const currentBgName = customUploadId ? activeCustomBg?.name ?? '自定义背景' : activeBgPreset.name;
  const currentBgDesc = customUploadId
    ? activeCustomBg?.is_animated
      ? '已启用自定义动图背景（切后台或运维面自动冻结省电）'
      : '已启用自定义静态背景图（多端自动同步）'
    : activeBgPreset.description;

  const draftIds = useMemo(() => petDrafts.map((d) => d.id), [petDrafts]);
  const draftStagger = useOnceSeenStagger(draftIds, !loading && subTab === 'reviews');

  return (
    <div className="relative h-full overflow-hidden">
      <div
        ref={scrollContainerRef}
        className="relative z-10 h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]"
      >
        <div data-page-stagger-root="true" className="max-w-4xl mx-auto space-y-5">
          <PageHeader
            title="宠物"
            description="管理抠抠的社媒营业动态、草稿审核通道与宠物面外观背景"
            tabs={
              <SegmentedTabs
                activeKey={subTab}
                onChange={setSubTab}
                items={[
                  {
                    key: 'social',
                    label: '状态与社交',
                    icon: <Sparkles className="h-3.5 w-3.5" />,
                  },
                  {
                    key: 'reviews',
                    label: '草稿审核',
                    badge: pendingDraftCount > 0 ? pendingDraftCount : undefined,
                    icon: <MessageSquare className="h-3.5 w-3.5" />,
                  },
                  {
                    key: 'appearance',
                    label: '背景与外观',
                    icon: <Palette className="h-3.5 w-3.5" />,
                  },
                ]}
              />
            }
          />

          {statusMsg && (
            <div className="rounded-[var(--radius-card)] bg-[var(--success-soft)] border border-[var(--success-border)] px-4 py-2.5 text-xs text-[var(--success)] font-medium flex items-center gap-1 flex-wrap">
              <CopyIdText text={statusMsg} />
            </div>
          )}

          {/* Segment 1: 状态与社交 (Coco Social Deck verbatim) */}
          {subTab === 'social' && (
            <div className="space-y-5">
              {adapterStatus && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] border border-[var(--border)] text-[var(--text-secondary)]">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        adapterStatus.x.configured ? 'bg-[var(--success)]' : 'bg-[var(--text-muted)]'
                      }`}
                    />
                    X 平台：{adapterStatus.x.configured ? '已配置' : '模拟草稿模式'}
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] border border-[var(--border)] text-[var(--text-secondary)]">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        adapterStatus.douyin.configured
                          ? 'bg-[var(--success)]'
                          : 'bg-[var(--text-muted)]'
                      }`}
                    />
                    抖音：{adapterStatus.douyin.configured ? '已配置' : '模拟草稿模式'}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="muse-card p-[var(--density-card-pad)] space-y-3 min-w-0">
                  <div className="pet-display-title text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-[var(--primary)]" />
                    起草抠抠日常
                  </div>
                  <SegmentedTabs
                    size="sm"
                    activeKey={platform}
                    onChange={setPlatform}
                    items={[
                      { key: 'x', label: 'X' },
                      { key: 'douyin', label: '抖音' },
                    ]}
                  />
                  <input
                    type="text"
                    value={hint}
                    onChange={(e) => setHint(e.target.value)}
                    placeholder="可选主题（留空自动抽素材）"
                    className="w-full min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                  />
                  <button
                    type="button"
                    disabled={triggeringDaily}
                    data-loading={triggeringDaily ? 'true' : undefined}
                    onClick={() => void handleTriggerDaily()}
                    className="btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {triggeringDaily && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {triggeringDaily ? '生成中…' : '生成草稿并送审'}
                  </button>
                </div>

                <form
                  onSubmit={handleDraftReply}
                  className="muse-card p-[var(--density-card-pad)] space-y-2.5 min-w-0"
                >
                  <div className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <MessageCircle className="h-4 w-4 text-[var(--primary)]" />
                    外网评论安全回复
                  </div>
                  <input
                    type="text"
                    value={mentionAuthor}
                    onChange={(e) => setMentionAuthor(e.target.value)}
                    placeholder="评论者昵称"
                    className="w-full min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                  />
                  <input
                    type="text"
                    value={mentionText}
                    onChange={(e) => setMentionText(e.target.value)}
                    placeholder="粘贴外网评论内容（物理隔离主机权限）"
                    className="w-full min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                  />
                  <button
                    type="submit"
                    disabled={!mentionText.trim() || draftingReply}
                    data-loading={draftingReply ? 'true' : undefined}
                    className="btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {draftingReply && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {draftingReply ? '生成中…' : '生成回复草稿'}
                  </button>
                </form>

                <div className="muse-card p-[var(--density-card-pad)] flex flex-col justify-between gap-3 min-w-0">
                  <div>
                    <div className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                      <Moon className="h-4 w-4 text-[var(--text-secondary)]" />
                      夜间记忆整理
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-2 leading-relaxed">
                      归并当日日记、刷新记忆总索引、提取脱敏生活切片并清理 7 天前临时媒体。
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={triggeringDream}
                    data-loading={triggeringDream ? 'true' : undefined}
                    onClick={() => void handleTriggerDream()}
                    className="btn-secondary self-start h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {triggeringDream && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {triggeringDream ? '整理中…' : '立即整理一次'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2 min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-secondary)]">
                    脱敏素材池（{loading ? '…' : snippets.length}）
                  </div>
                  <div data-mobile-solid-list="true" className="muse-card divide-y divide-[var(--border)] overflow-hidden">
                    {snippets.length === 0 ? (
                      <div className="p-7 text-center text-xs text-[var(--text-secondary)]">
                        暂无素材切片
                      </div>
                    ) : (
                      snippets.map((sn) => (
                        <div key={sn.id} className="p-4 text-xs space-y-1.5">
                          <p className="text-[var(--text-primary)] leading-relaxed break-words [overflow-wrap:anywhere]">{sn.content}</p>
                          <div className="text-[11px] text-[var(--text-muted)] flex justify-between">
                            <span className="font-mono">{sn.source_ref || 'auto'}</span>
                            <span>{sn.is_used ? '已使用' : '待使用'}</span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="space-y-2 min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-secondary)]">
                    发帖记录（{loading ? '…' : posts.length}）
                  </div>
                  <div data-mobile-solid-list="true" className="muse-card divide-y divide-[var(--border)] overflow-hidden">
                    {posts.length === 0 ? (
                      <div className="p-7 text-center text-xs text-[var(--text-secondary)]">
                        暂无发帖记录
                      </div>
                    ) : (
                      posts.map((p) => (
                        <div key={p.id} className="p-4 text-xs space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] font-medium">
                              {p.platform === 'douyin' ? '抖音' : 'X'} ·{' '}
                              {p.post_type === 'promo'
                                ? '吐槽软广'
                                : p.post_type === 'reply'
                                  ? '评论回复'
                                  : '日常'}
                            </span>
                            <span className="text-[var(--text-muted)] font-mono">{p.status}</span>
                          </div>
                          <p className="text-[var(--text-primary)] whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed">
                            {p.content}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Segment 2: 草稿审核 (Group 4: Ops <-> Pet Governance Channel migrated verbatim from OpsView) */}
          {subTab === 'reviews' && (
            <div data-mobile-solid-list="true" className="muse-card p-[var(--density-card-pad)] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)]">
                    <MessageSquare className="h-4 w-4 text-[var(--primary)]" />
                    <span>运维 ↔ 宠物治理通道（脱敏关口 & 草稿过审台）</span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    遵循 <code className="font-mono">public-memory.md</code> 边界，不开直连；运维侧先过审点评，公开发布仍需主人终审（不自动发布）
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums px-2.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
                  待运维点评 {pendingDraftCount} / {petDrafts.length}
                </span>
              </div>

              {/* Ops -> Pet: Daily Note through Sanitization Gate */}
              <form
                onSubmit={handleSubmitDailyNote}
                className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] p-3.5 space-y-2.5"
              >
                <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <FileEdit className="h-3.5 w-3.5 text-[var(--primary)]" />
                  运维记事 → 脱敏关口（写入当日日记，仅脱敏安全版本进入 pet_snippets）
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={dailyNoteText}
                    onChange={(e) => setDailyNoteText(e.target.value)}
                    placeholder="记录主人今天发生的事（如：重构完博客喝了杯冰美式；私密内容会被关口自动拦截）"
                    className="flex-1 min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input-focus)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--primary)]"
                  />
                  <select
                    value={dailySensitivity}
                    onChange={(e) => setDailySensitivity(e.target.value as 'auto' | 'private')}
                    aria-label="记事敏感级别"
                    className="h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input-focus)] border border-[var(--border-strong)] px-2.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="auto">自动脱敏过关口</option>
                    <option value="private">仅运维私密（拦截）</option>
                  </select>
                  <button
                    type="submit"
                    disabled={submittingNote || !dailyNoteText.trim()}
                    data-loading={submittingNote ? 'true' : undefined}
                    className="btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    {submittingNote ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Send className="h-3.5 w-3.5" />
                    )}
                    {submittingNote ? '处理中…' : '记下'}
                  </button>
                </div>
                {lastGateResult && (
                  <div
                    className={`rounded-[var(--radius-control)] px-3 py-2 text-xs border ${
                      lastGateResult.pet_gate_action === 'blocked'
                        ? 'bg-[var(--warning-soft)] border-[var(--warning-border)] text-[var(--warning)]'
                        : 'bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]'
                    }`}
                  >
                    <div>
                      <strong>关口结果（{lastGateResult.pet_gate_action}）：</strong>
                      {lastGateResult.reason}
                    </div>
                    {lastGateResult.snippet && (
                      <div className="mt-1 text-[var(--text-primary)]">
                        入池素材：{lastGateResult.snippet.content}
                      </div>
                    )}
                  </div>
                )}
              </form>

              {reviewNotice && (
                <div className="rounded-[var(--radius-control)] bg-[var(--success-soft)] border border-[var(--success-border)] px-3.5 py-2 text-xs text-[var(--success)]">
                  {reviewNotice}
                </div>
              )}

              {/* Pet -> Ops: Draft Review Queue */}
              <div className="space-y-2.5">
                {petDrafts.length === 0 ? (
                  <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] py-7 text-center text-xs text-[var(--text-secondary)]">
                    暂无宠物待过审草稿（在「状态与社交」生成草稿后会实时出现在这里）
                  </div>
                ) : (
                  petDrafts.map((draft) => {
                    const isPending = draft.review_status === 'PENDING_OPS_REVIEW';
                    const isFocused = focusDraftId === draft.post_id;
                    const probeClean = draft.boundary_flags.length === 0;
                    const statusBadge =
                      draft.review_status === 'OPS_APPROVED'
                        ? {
                            text: '运维已过审（待主人终审）',
                            cls: 'bg-[var(--success-soft)] text-[var(--success)]',
                          }
                        : draft.review_status === 'OPS_REJECTED'
                          ? { text: '运维已拦截', cls: 'bg-[var(--danger-soft)] text-[var(--danger)]' }
                          : draft.review_status === 'OPS_NEEDS_REVISION'
                            ? {
                                text: '打回修改',
                                cls: 'bg-[var(--warning-soft)] text-[var(--warning)]',
                              }
                            : {
                                text: '待运维点评',
                                cls: 'bg-[var(--warning-soft)] text-[var(--warning)]',
                              };

                    const staggerIdx = draftStagger.get(draft.id);
                    return (
                      <div
                        key={draft.id}
                        data-draft-post-id={draft.post_id}
                        data-stagger-item={staggerIdx !== undefined ? 'true' : undefined}
                        style={staggerIdx !== undefined ? ({ '--stagger-idx': staggerIdx } as CSSProperties) : undefined}
                        className={`rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] p-4 space-y-2.5 ${
                          staggerIdx !== undefined ? 'list-item-stagger' : ''
                        } ${isFocused ? 'ring-2 ring-[var(--primary)]' : ''}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] border border-[var(--border)] font-medium text-[var(--text-primary)]">
                              {draft.platform === 'douyin' ? '抖音' : 'X'} ·{' '}
                              {draft.post_type === 'promo'
                                ? '吐槽软广'
                                : draft.post_type === 'reply'
                                  ? '评论回复'
                                  : '日常日记'}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-[var(--radius-pill)] font-medium ${statusBadge.cls}`}
                            >
                              {statusBadge.text}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-[var(--radius-pill)] font-mono text-[11px] ${
                                probeClean
                                  ? 'bg-[var(--success-soft)] text-[var(--success)]'
                                  : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                              }`}
                            >
                              {probeClean
                                ? '客观探针：通过'
                                : `客观探针告警：${draft.boundary_flags.join(', ')}`}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-[var(--text-muted)] inline-flex items-center gap-1.5 flex-wrap">
                            <CopyIdTag id={draft.post_id} />
                            <span>· {draft.post_status}</span>
                          </span>
                        </div>

                        <p className="rounded-[var(--radius-control)] bg-[var(--bg-surface)] border border-[var(--border)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed">
                          {draft.content}
                        </p>

                        {draft.ops_comment && (
                          <div className="rounded-[var(--radius-control)] bg-[var(--bg-surface)] border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-secondary)] break-words [overflow-wrap:anywhere]">
                            <strong className="text-[var(--text-primary)]">
                              运维点评（{draft.reviewer}）：
                            </strong>
                            {draft.ops_comment}
                          </div>
                        )}

                        <div className="flex flex-col sm:flex-row gap-2 pt-0.5">
                          <input
                            type="text"
                            value={reviewComments[draft.post_id] ?? ''}
                            onChange={(e) =>
                              setReviewComments((prev) => ({
                                ...prev,
                                [draft.post_id]: e.target.value,
                              }))
                            }
                            placeholder={
                              isPending
                                ? '写下运维点评（脱敏、口吻、红线把关意见）…'
                                : '补充或更新运维点评…'
                            }
                            className="flex-1 min-w-0 h-10 md:h-8 rounded-[var(--radius-control)] bg-[var(--bg-input-focus)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--primary)]"
                          />
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={reviewBusyId === draft.post_id}
                              data-loading={reviewBusyId === draft.post_id ? 'true' : undefined}
                              onClick={() => void handleAiReviewPetDraft(draft.post_id)}
                              className="btn-secondary h-10 md:h-8 px-3 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            >
                              {reviewBusyId === draft.post_id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Sparkles className="h-3 w-3" />
                              )}
                              AI 冷静点评
                            </button>
                            <button
                              type="button"
                              disabled={reviewBusyId === draft.post_id}
                              data-loading={reviewBusyId === draft.post_id ? 'true' : undefined}
                              onClick={() => void handleReviewPetDraft(draft.post_id, 'OPS_APPROVED')}
                              className="btn-approve h-10 md:h-8 px-3 text-[11px] cursor-pointer"
                            >
                              初审通过
                            </button>
                            <button
                              type="button"
                              disabled={reviewBusyId === draft.post_id}
                              data-loading={reviewBusyId === draft.post_id ? 'true' : undefined}
                              onClick={() =>
                                void handleReviewPetDraft(draft.post_id, 'OPS_NEEDS_REVISION')
                              }
                              className="btn-secondary h-10 md:h-8 px-3 text-[11px] cursor-pointer"
                            >
                              打回修改
                            </button>
                            <button
                              type="button"
                              disabled={reviewBusyId === draft.post_id}
                              data-loading={reviewBusyId === draft.post_id ? 'true' : undefined}
                              onClick={() => void handleReviewPetDraft(draft.post_id, 'OPS_REJECTED')}
                              className="btn-danger-outline h-10 md:h-8 px-3 text-[11px] cursor-pointer"
                            >
                              拦截
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* Segment 3: 背景与外观 (Single entry card with live current-background thumbnail -> Settings -> 宠物主题) */}
          {subTab === 'appearance' && (
            <button
              type="button"
              onClick={onNavigateSettingsAppearance}
              className="btn-tactile muse-card w-full p-[var(--density-card-pad)] text-left flex flex-col sm:flex-row sm:items-center gap-4 hover:border-[var(--border-strong)] group cursor-pointer"
            >
              <div className="relative h-28 sm:h-24 w-full sm:w-44 shrink-0 rounded-[var(--radius-control)] border border-[var(--border)] overflow-hidden bg-[#faf6f0]">
                <div
                  data-theme="pet"
                  data-pet-bg-preview="true"
                  className="relative h-full w-full bg-[#faf6f0]"
                >
                  <PetBackgroundLayer
                    bgId={petBgId}
                    isPetTheme
                    forcePetPreview
                    isActiveSurface={isActive && subTab === 'appearance'}
                    onMissingBackground={onMissingPetBg}
                  />
                  <div className="relative z-10 h-full p-2.5 flex flex-col justify-between pointer-events-none">
                    <div className="self-end h-3.5 w-16 rounded-full bg-[#FBEAE7] border border-[#F1CCC6]" />
                    <div className="self-start h-5 w-24 rounded-xl bg-white/95 border border-[#E8DDD0] shadow-xs" />
                  </div>
                </div>
              </div>

              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <Palette className="h-4 w-4 text-[var(--primary)] shrink-0" />
                  <span className="text-[15px] font-bold text-[var(--text-primary)]">
                    宠物面内容区背景
                  </span>
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
                    当前：{currentBgName}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {currentBgDesc}
                </p>
                <div className="pt-1 text-xs font-semibold text-[var(--primary)] inline-flex items-center gap-1">
                  <span>前往「设置 → 外观」更换或上传背景</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </div>
              </div>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
