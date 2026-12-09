import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Loader2,
  MessageCircle,
  MessageSquare,
  Moon,
  Palette,
  Sparkles,
} from 'lucide-react';
import type {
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
import { PageHeader, SegmentedTabs } from './PageHeader';
import { PetBackgroundLayer } from './PetBackgroundLayer';

interface PetViewProps {
  isActive?: boolean;
  activeSubTab?: PetSubTab;
  onSubTabChange?: (tab: PetSubTab) => void;
  petBgId?: PetBackgroundId;
  isPetTheme?: boolean;
  onMissingPetBg?: (missingBgId: PetBackgroundId) => void;
  onApprovalCreated: () => void;
  onNavigateSettingsAppearance: () => void;
  onNavigateOpsReviewDesk?: () => void;
}

export function PetView({
  isActive = true,
  activeSubTab,
  onSubTabChange,
  petBgId = 'default',
  isPetTheme = true,
  onMissingPetBg,
  onApprovalCreated,
  onNavigateSettingsAppearance,
  onNavigateOpsReviewDesk,
}: PetViewProps) {
  const [internalSubTab, setInternalSubTab] = useState<PetSubTab>(activeSubTab ?? 'social');
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: PetSubTab) => {
    setInternalSubTab(next);
    onSubTabChange?.(next);
  };

  // Coco Social Deck state (migrated verbatim from VaultPetView)
  const [loading, setLoading] = useState(true);
  const [snippets, setSnippets] = useState<PetSnippetDto[]>([]);
  const [posts, setPosts] = useState<SocialPostDto[]>([]);
  const [adapterStatus, setAdapterStatus] = useState<SocialAdapterStatusDto | null>(null);
  const [petDrafts, setPetDrafts] = useState<PetDraftReviewDto[]>([]);
  const [customBgs, setCustomBgs] = useState<UploadDto[]>([]);
  const [platform, setPlatform] = useState<SocialPlatform>('x');
  const [hint, setHint] = useState('');
  const [mentionAuthor, setMentionAuthor] = useState('dev_friend');
  const [mentionText, setMentionText] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [triggeringDaily, setTriggeringDaily] = useState(false);
  const [draftingReply, setDraftingReply] = useState(false);
  const [triggeringDream, setTriggeringDream] = useState(false);

  const refreshPet = useCallback(async () => {
    const [snips, psts, socialSt, drafts] = await Promise.all([
      api.listPetSnippets(),
      api.listPetPosts(),
      api.getPetStatus(),
      api.listOpsPetDrafts().catch(() => []),
    ]);
    setSnippets(snips);
    setPosts(psts);
    setAdapterStatus(socialSt);
    setPetDrafts(drafts);
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.listPetSnippets(),
      api.listPetPosts(),
      api.getPetStatus(),
      api.listOpsPetDrafts().catch(() => []),
    ])
      .then(([snips, psts, socialSt, drafts]) => {
        if (cancelled) return;
        setSnippets(snips);
        setPosts(psts);
        setAdapterStatus(socialSt);
        setPetDrafts(drafts);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  return (
    <div className="relative h-full overflow-hidden">
      <PetBackgroundLayer
        bgId={petBgId}
        isPetTheme={isPetTheme}
        isActiveSurface={isActive}
        onMissingBackground={onMissingPetBg}
      />

      <div className="relative z-10 h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]">
        <div className="max-w-4xl mx-auto space-y-5">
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
            <div className="rounded-[var(--radius-card)] bg-[var(--success-soft)] border border-[var(--success-border)] px-4 py-2.5 text-xs text-[var(--success)] font-medium">
              {statusMsg}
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

              <div className="grid md:grid-cols-3 gap-4">
                <div className="muse-card p-[var(--density-card-pad)] space-y-3 min-w-0">
                  <div className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-1.5">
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

              <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-2 min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-secondary)]">
                    脱敏素材池（{loading ? '…' : snippets.length}）
                  </div>
                  <div className="muse-card divide-y divide-[var(--border)] overflow-hidden">
                    {snippets.length === 0 ? (
                      <div className="p-7 text-center text-xs text-[var(--text-secondary)]">
                        暂无素材切片
                      </div>
                    ) : (
                      snippets.map((sn) => (
                        <div key={sn.id} className="p-4 text-xs space-y-1.5">
                          <p className="text-[var(--text-primary)] leading-relaxed">{sn.content}</p>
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
                  <div className="muse-card divide-y divide-[var(--border)] overflow-hidden">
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
                          <p className="text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">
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

          {/* Segment 2: 草稿审核 (Entry card; full Ops <-> Pet review desk migrates here in UI6-3) */}
          {subTab === 'reviews' && (
            <div className="muse-card p-[var(--density-card-pad)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)] flex-wrap">
                  <MessageSquare className="h-4 w-4 text-[var(--primary)]" />
                  <span>草稿审核台</span>
                  <span
                    className={`px-2 py-0.5 rounded-[var(--radius-pill)] text-[11px] font-mono ${
                      pendingDraftCount > 0
                        ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                        : 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]'
                    }`}
                  >
                    待审 {pendingDraftCount} 条
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  查看抠抠待过审草稿、客观边界探针与脱敏关口记事投递。
                </p>
              </div>
              {onNavigateOpsReviewDesk && (
                <button
                  type="button"
                  onClick={onNavigateOpsReviewDesk}
                  className="btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <span>进入草稿审核台</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              )}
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
                <PetBackgroundLayer
                  bgId={petBgId}
                  isPetTheme={isPetTheme}
                  forcePetPreview
                  isActiveSurface={isActive && subTab === 'appearance'}
                  onMissingBackground={onMissingPetBg}
                />
                <div className="relative z-10 h-full p-2.5 flex flex-col justify-between pointer-events-none">
                  <div className="self-end h-3.5 w-16 rounded-full bg-[#FBEAE7] border border-[#F1CCC6]" />
                  <div className="self-start h-5 w-24 rounded-xl bg-white/95 border border-[#E8DDD0] shadow-xs" />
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
                  <span>前往「设置 → 宠物主题」更换或上传背景</span>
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
