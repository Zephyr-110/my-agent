import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BellRing,
  BookOpen,
  Briefcase,
  Code2,
  Eye,
  FileText,
  Heart,
  Loader2,
  MessageCircle,
  Moon,
  Plus,
  Save,
  Search,
  Sparkles,
  User,
  Wand2,
  X,
} from 'lucide-react';
import type {
  PetSnippetDto,
  SkillMeta,
  SocialPlatform,
  SocialPostDto,
  VaultFileEntry,
} from '@my-agent/shared';
import { api, type SocialAdapterStatusDto } from '../lib/api';
import { getPetBackgroundPreset, type PetBackgroundId } from '../lib/petBackgrounds';
import { MarkdownBody } from './MarkdownBody';
import { PageHeader, SegmentedTabs } from './PageHeader';

export type VaultSubTab = 'vault' | 'skills' | 'pet';

interface VaultPetViewProps {
  onApprovalCreated: () => void;
  activeSubTab?: VaultSubTab;
  onSubTabChange?: (tab: VaultSubTab) => void;
  petBgId?: PetBackgroundId;
  isPetTheme?: boolean;
}

interface FriendlyDocMeta {
  title: string;
  desc: string;
  tag: string;
}

function describeVaultFile(vaultPath: string): FriendlyDocMeta {
  const rel = vaultPath.replace(/^(memories|skills)\//, '');
  const map: Record<string, FriendlyDocMeta> = {
    'SOUL.md': {
      title: '运维核心准则',
      desc: '理性排障原则、配置快照与安全红线',
      tag: '核心',
    },
    'PET_SOUL.md': {
      title: '抠抠 · Coco 灵魂人设',
      desc: '毛绒绒电子宠物的性格特点与社媒表达边界',
      tag: '人设',
    },
    'public-memory.md': {
      title: '公开记忆边界（单一标准）',
      desc: '什么能发、什么打死不发（含抖音红线），脱敏关口唯一依据',
      tag: '红线',
    },
    'USER.md': {
      title: '主人偏好档案',
      desc: '回复风格、技术栈习惯与长期协作偏好',
      tag: '档案',
    },
    'HEARTBEAT.md': {
      title: '巡检与跨天事项',
      desc: '资源告警阈值与需要持续跟进的待办清单',
      tag: '巡检',
    },
    'INDEX.md': {
      title: '长期记忆总索引',
      desc: '常驻注入的 200 行知识索引清单',
      tag: '索引',
    },
    'persona/voice-notes.md': {
      title: '抠抠口癖与梗库',
      desc: '星星金币、抠内存、省电费等常用表达备忘',
      tag: '人设',
    },
    'profile/freelance-card.md': {
      title: '对外接单名片',
      desc: '擅长方向、交付风格与软广合作引导',
      tag: '名片',
    },
    'ops/server-baseline.md': {
      title: '主机架构基线',
      desc: '服务器目录规范、通信底座与资源红线',
      tag: '运维',
    },
    'projects/my-agent.md': {
      title: '项目脉络笔记',
      desc: '架构分层与长期演进上下文',
      tag: '项目',
    },
    'pet-daily-vibe.md': {
      title: '抠抠日常切片技能',
      desc: '把脱敏机房日常写成自然有网感的短动态',
      tag: '技能',
    },
    'pet-promo-roast.md': {
      title: '吐槽兼宣传软广技能',
      desc: '一边抠门吐槽主人一边硬核安利技术能力',
      tag: '技能',
    },
  };
  if (map[rel]) return map[rel]!;
  if (rel.startsWith('daily/')) {
    const day = rel.replace(/^daily\//, '').replace(/\.md$/, '');
    return { title: `${day} 记忆日记`, desc: '当日对话提炼与脱敏工作切片', tag: '日记' };
  }
  const cleanName = rel.split('/').pop()?.replace(/\.md$/, '') || rel;
  return {
    title: cleanName,
    desc: vaultPath.startsWith('skills/') ? '自定义技能指令文档' : '专题知识笔记',
    tag: vaultPath.startsWith('skills/') ? '技能' : '笔记',
  };
}

/**
 * Strips leading YAML frontmatter (`---\n...\n---`) so skill preview renders clean Markdown
 * instead of turning frontmatter dividers into giant headings.
 */
function parseFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k) meta[k] = v;
    }
  }
  return { meta, body: match[2] ?? '' };
}

const FEATURED_CARDS = [
  {
    path: 'memories/PET_SOUL.md',
    icon: Heart,
    iconBg: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  },
  {
    path: 'memories/USER.md',
    icon: User,
    iconBg: 'bg-[var(--neutral-bg)] text-[var(--text-primary)]',
  },
  {
    path: 'memories/profile/freelance-card.md',
    icon: Briefcase,
    iconBg: 'bg-[var(--success-soft)] text-[var(--success)]',
  },
  {
    path: 'memories/HEARTBEAT.md',
    icon: BellRing,
    iconBg: 'bg-[var(--warning-soft)] text-[var(--warning)]',
  },
];

export function VaultPetView({
  onApprovalCreated,
  activeSubTab,
  onSubTabChange,
  petBgId = 'default',
  isPetTheme = true,
}: VaultPetViewProps) {
  const [internalSubTab, setInternalSubTab] = useState<VaultSubTab>(activeSubTab ?? 'vault');
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: VaultSubTab) => {
    setInternalSubTab(next);
    onSubTabChange?.(next);
  };
  const [files, setFiles] = useState<VaultFileEntry[]>([]);
  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // Slide-over Preview / Edit Drawer
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const [drawerMode, setDrawerMode] = useState<'preview' | 'edit'>('preview');
  const [content, setContent] = useState('');
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [saving, setSaving] = useState(false);

  // Create New Memory Modal
  const [newModalOpen, setNewModalOpen] = useState(false);
  const [newFolder, setNewFolder] = useState<'projects' | 'ops' | 'persona' | 'daily'>('projects');
  const [newSlug, setNewSlug] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [creating, setCreating] = useState(false);

  // Pet social deck state
  const [snippets, setSnippets] = useState<PetSnippetDto[]>([]);
  const [posts, setPosts] = useState<SocialPostDto[]>([]);
  const [adapterStatus, setAdapterStatus] = useState<SocialAdapterStatusDto | null>(null);
  const [platform, setPlatform] = useState<SocialPlatform>('x');
  const [hint, setHint] = useState('');
  const [mentionAuthor, setMentionAuthor] = useState('dev_friend');
  const [mentionText, setMentionText] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [triggeringDaily, setTriggeringDaily] = useState(false);
  const [draftingReply, setDraftingReply] = useState(false);
  const [triggeringDream, setTriggeringDream] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.listVaultFiles(),
      api.listPetSnippets(),
      api.listPetPosts(),
      api.getPetStatus(),
    ])
      .then(([vaultData, snips, psts, socialSt]) => {
        if (cancelled) return;
        setFiles(vaultData.files.filter((f) => f.kind === 'file'));
        setSkills(vaultData.skills);
        setSnippets(snips);
        setPosts(psts);
        setAdapterStatus(socialSt);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshVault = async () => {
    const data = await api.listVaultFiles();
    setFiles(data.files.filter((f) => f.kind === 'file'));
    setSkills(data.skills);
  };

  const refreshPet = async () => {
    const [snips, psts, socialSt] = await Promise.all([
      api.listPetSnippets(),
      api.listPetPosts(),
      api.getPetStatus(),
    ]);
    setSnippets(snips);
    setPosts(psts);
    setAdapterStatus(socialSt);
  };

  const openDocument = async (vaultPath: string) => {
    setDrawerPath(vaultPath);
    setDrawerMode('preview');
    setLoadingDoc(true);
    setContent('');
    try {
      const data = await api.readVaultFile(vaultPath);
      setContent(data.content);
    } catch {
      setContent('（读取文档失败）');
    } finally {
      setLoadingDoc(false);
    }
  };

  const handleSave = async () => {
    if (!drawerPath) return;
    setSaving(true);
    setStatusMsg('');
    try {
      await api.saveVaultFile(drawerPath, content);
      setStatusMsg(`已保存「${describeVaultFile(drawerPath).title}」`);
      setDrawerMode('preview');
      await refreshVault();
    } finally {
      setSaving(false);
    }
  };

  const handleCreateMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const safeSlug = newSlug
      .trim()
      .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!safeSlug) return;
    const targetPath = `memories/${newFolder}/${safeSlug.endsWith('.md') ? safeSlug : `${safeSlug}.md`}`;
    const docTitle = newTitle.trim() || safeSlug;
    const initialContent = `# ${docTitle}\n\n${newBody.trim() || '在此记录需要长期记住的偏好、架构或工作笔记。'}\n`;
    setCreating(true);
    setStatusMsg('');
    try {
      await api.saveVaultFile(targetPath, initialContent);
      await refreshVault();
      setNewModalOpen(false);
      setNewSlug('');
      setNewTitle('');
      setNewBody('');
      setStatusMsg(`已新建记忆「${docTitle}」`);
      await openDocument(targetPath);
    } finally {
      setCreating(false);
    }
  };

  const handleToggleSkill = async (skill: SkillMeta) => {
    await api.toggleSkill(skill.name, !skill.enabled);
    await refreshVault();
  };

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
      await Promise.all([refreshVault(), refreshPet()]);
    } finally {
      setTriggeringDream(false);
    }
  };

  const memoryFiles = useMemo(() => files.filter((f) => f.root === 'memories'), [files]);
  const skillFiles = useMemo(() => files.filter((f) => f.root === 'skills'), [files]);

  const query = searchQuery.trim().toLowerCase();
  const filteredMemoryFiles = useMemo(() => {
    if (!query) return memoryFiles;
    return memoryFiles.filter((f) => {
      const meta = describeVaultFile(f.path);
      return (
        meta.title.toLowerCase().includes(query) ||
        meta.desc.toLowerCase().includes(query) ||
        meta.tag.toLowerCase().includes(query) ||
        f.path.toLowerCase().includes(query)
      );
    });
  }, [memoryFiles, query]);

  const filteredSkillFiles = useMemo(() => {
    if (!query) return skillFiles;
    return skillFiles.filter((f) => {
      const meta = describeVaultFile(f.path);
      return (
        meta.title.toLowerCase().includes(query) ||
        meta.desc.toLowerCase().includes(query) ||
        f.path.toLowerCase().includes(query)
      );
    });
  }, [skillFiles, query]);

  const lineCount = content.split(/\r?\n/).length;
  const activeDocMeta = drawerPath ? describeVaultFile(drawerPath) : null;
  const parsedDoc = useMemo(() => parseFrontmatter(content), [content]);
  const hasFrontmatter = Object.keys(parsedDoc.meta).length > 0;

  const petBgPreset = getPetBackgroundPreset(petBgId);
  const showPetBackground = isPetTheme && subTab === 'pet' && petBgId !== 'default';

  return (
    <div className="relative h-full overflow-hidden">
      {showPetBackground && (
        <div
          aria-hidden="true"
          className={`pet-bg-layer pointer-events-none absolute inset-0 z-0 ${petBgPreset.className}`}
        >
          <div className="pet-bg-scrim absolute inset-0" />
        </div>
      )}

      <div className="relative z-10 h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]">
        <div className="max-w-4xl mx-auto space-y-5">
        <PageHeader
          title="记忆与技能"
          description="查看与编辑抠抠的长期记忆档案、技能指令开关以及社媒日常内容"
          actions={
            <button
              type="button"
              onClick={() => setNewModalOpen(true)}
              className="btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新增记忆
            </button>
          }
          tabs={
            <SegmentedTabs
              activeKey={subTab}
              onChange={setSubTab}
              items={[
                {
                  key: 'vault',
                  label: '记忆档案',
                  badge: loading ? '…' : memoryFiles.length,
                  icon: <BookOpen className="h-3.5 w-3.5" />,
                },
                {
                  key: 'skills',
                  label: '技能插槽',
                  badge: loading ? '…' : skills.length,
                  icon: <Wand2 className="h-3.5 w-3.5" />,
                },
                {
                  key: 'pet',
                  label: '抠抠营业台',
                  icon: <Sparkles className="h-3.5 w-3.5" />,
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

        {/* Sub-tab 1: Core Summary Cards + Search + Expanded Lists */}
        {subTab === 'vault' && (
          <div className="space-y-5">
            {/* 4 Featured Cards with distinct icons, neutral tags, hover lift & clear CTA */}
            {loading ? (
              <div className="grid sm:grid-cols-2 gap-3.5">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="muse-card p-[var(--density-card-pad)] space-y-2.5">
                    <div className="skeleton h-5 w-36 rounded-[var(--radius-pill)]" />
                    <div className="skeleton h-4 w-56 rounded-[var(--radius-pill)]" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3.5">
                {FEATURED_CARDS.filter((c) => memoryFiles.some((f) => f.path === c.path)).map(
                  (card) => {
                    const meta = describeVaultFile(card.path);
                    const Icon = card.icon;
                    return (
                      <button
                        key={card.path}
                        type="button"
                        onClick={() => void openDocument(card.path)}
                        className="btn-tactile muse-card p-[var(--density-card-pad)] text-left hover:-translate-y-0.5 hover:shadow-md hover:border-[var(--border-strong)] group cursor-pointer flex flex-col justify-between gap-3 min-w-0"
                      >
                        <div className="flex items-start gap-3">
                          <span
                            className={`h-9 w-9 rounded-[var(--radius-control)] flex items-center justify-center shrink-0 ${card.iconBg}`}
                          >
                            <Icon className="h-4 w-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="text-[14.5px] font-bold text-[var(--text-primary)] truncate">
                                {meta.title}
                              </span>
                              <span className="px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] text-[10.5px] font-medium shrink-0">
                                {meta.tag}
                              </span>
                            </div>
                            <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                              {meta.desc}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-end text-xs font-medium text-[var(--text-muted)] group-hover:text-[var(--primary)] transition">
                          <span className="inline-flex items-center gap-1">
                            点击查看 / 编辑
                            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                          </span>
                        </div>
                      </button>
                    );
                  }
                )}
              </div>
            )}

            {/* Search bar above expanded lists */}
            <div className="relative">
              <Search className="h-4 w-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索记忆标题、说明或分类…"
                className="w-full h-10 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] border border-[var(--border-strong)] pl-10 pr-4 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--primary)] transition"
              />
            </div>

            {/* Expanded Memory Archive List */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[var(--text-primary)]">全部记忆档案</h3>
                <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                  {loading ? '…' : `${filteredMemoryFiles.length} 份`}
                </span>
              </div>

              <div className="muse-card p-[var(--density-card-pad)] grid sm:grid-cols-2 gap-2.5">
                {loading ? (
                  <>
                    <div className="skeleton h-14 rounded-[var(--radius-control)]" />
                    <div className="skeleton h-14 rounded-[var(--radius-control)]" />
                  </>
                ) : filteredMemoryFiles.length === 0 ? (
                  <div className="sm:col-span-2 py-8 text-center text-xs text-[var(--text-secondary)]">
                    没有匹配的记忆档案
                  </div>
                ) : (
                  filteredMemoryFiles.map((f) => {
                    const meta = describeVaultFile(f.path);
                    return (
                      <button
                        key={f.path}
                        type="button"
                        onClick={() => void openDocument(f.path)}
                        className="btn-tactile min-h-[44px] rounded-[var(--radius-control)] bg-[var(--bg-soft)] hover:bg-[var(--bg-surface)] hover:shadow-sm border border-[var(--border)] hover:border-[var(--border-strong)] px-3.5 py-2.5 text-left flex items-center justify-between gap-2 cursor-pointer group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileText className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--primary)] shrink-0 transition" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {meta.title}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)] truncate">
                              {meta.desc}
                            </div>
                          </div>
                        </div>
                        <span className="text-[10.5px] px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                          {meta.tag}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>

            {/* Expanded Skill Instruction Templates */}
            {filteredSkillFiles.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[var(--text-primary)]">技能指令文档</h3>
                  <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                    {filteredSkillFiles.length} 份
                  </span>
                </div>

                <div className="muse-card p-[var(--density-card-pad)] grid sm:grid-cols-2 gap-2.5">
                  {filteredSkillFiles.map((f) => {
                    const meta = describeVaultFile(f.path);
                    return (
                      <button
                        key={f.path}
                        type="button"
                        onClick={() => void openDocument(f.path)}
                        className="btn-tactile min-h-[44px] rounded-[var(--radius-control)] bg-[var(--bg-soft)] hover:bg-[var(--bg-surface)] hover:shadow-sm border border-[var(--border)] hover:border-[var(--border-strong)] px-3.5 py-2.5 text-left flex items-center justify-between gap-2 cursor-pointer group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Wand2 className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--primary)] shrink-0 transition" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {meta.title}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)] truncate">
                              {meta.desc}
                            </div>
                          </div>
                        </div>
                        <span className="text-[10.5px] px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                          查看
                        </span>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}

        {/* Sub-tab 2: Skills Toggle Cards */}
        {subTab === 'skills' && (
          <div className="space-y-3">
            {loading ? (
              <div className="space-y-3">
                <div className="skeleton h-20 rounded-[var(--radius-card)]" />
                <div className="skeleton h-20 rounded-[var(--radius-card)]" />
              </div>
            ) : (
              skills.map((s) => (
                <div
                  key={s.file_name}
                  className="muse-card p-[var(--density-card-pad)] flex items-center justify-between gap-4"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[15px] font-bold text-[var(--text-primary)]">
                        {describeVaultFile(s.path).title}
                      </span>
                      <span className="text-[11px] px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] font-medium">
                        {s.mode === 'pet_social' ? '营业模式' : s.mode}
                      </span>
                      <span className="text-[11px] font-mono text-[var(--text-muted)]">
                        {s.name}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-1">{s.description}</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void openDocument(s.path)}
                      className="btn-secondary h-10 md:h-8 px-3.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      查看指令
                    </button>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={s.enabled}
                      aria-label={`切换技能 ${s.name}`}
                      onClick={() => void handleToggleSkill(s)}
                      className="btn-tactile min-h-[40px] px-1 inline-flex items-center justify-center cursor-pointer"
                    >
                      <span
                        className={`relative h-7 w-12 shrink-0 rounded-[var(--radius-pill)] border transition flex items-center ${
                          s.enabled
                            ? 'bg-[var(--primary)] border-[var(--primary)]'
                            : 'bg-[var(--neutral-bg)] border-[var(--border-strong)]'
                        }`}
                      >
                        <span
                          className={`block h-5 w-5 rounded-[var(--radius-pill)] bg-white shadow-sm transition-transform ${
                            s.enabled ? 'translate-x-5.5' : 'translate-x-0.5'
                          }`}
                        />
                      </span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Sub-tab 3: Coco Social Deck */}
        {subTab === 'pet' && (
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

              <form onSubmit={handleDraftReply} className="muse-card p-[var(--density-card-pad)] space-y-2.5 min-w-0">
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
        </div>
      </div>

      {/* Slide-over Document Drawer (Frontmatter stripped into clean 1-line metadata bar in preview) */}
      {drawerPath && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[var(--bg-overlay)] backdrop-blur-[2px]"
          onClick={() => setDrawerPath(null)}
        >
          <div
            className="w-full max-w-2xl h-full bg-[var(--bg-card)] border-l border-[var(--border)] shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-[15px] font-bold text-[var(--text-primary)] truncate">
                    {activeDocMeta?.title}
                  </h3>
                  {activeDocMeta && (
                    <span className="px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] text-[11px] font-medium shrink-0">
                      {activeDocMeta.tag}
                    </span>
                  )}
                </div>
                {drawerMode === 'edit' && (
                  <div className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5 truncate">
                    {drawerPath}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <SegmentedTabs
                  size="sm"
                  activeKey={drawerMode}
                  onChange={setDrawerMode}
                  items={[
                    { key: 'preview', label: '预览', icon: <Eye className="h-3 w-3" /> },
                    { key: 'edit', label: '编辑源码', icon: <Code2 className="h-3 w-3" /> },
                  ]}
                />

                {drawerMode === 'edit' && (
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={saving}
                    data-loading={saving ? 'true' : undefined}
                    className="btn-primary h-10 md:h-8 px-3.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    {saving ? '保存中…' : '保存'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setDrawerPath(null)}
                  aria-label="关闭"
                  className="btn-icon h-10 w-10 md:h-8 md:w-8 bg-[var(--bg-soft)] cursor-pointer shrink-0"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Clean 1-line frontmatter metadata strip in preview mode */}
            {drawerMode === 'preview' && hasFrontmatter && !loadingDoc && (
              <div className="px-6 py-2.5 bg-[var(--bg-soft)] border-b border-[var(--border)] flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
                {parsedDoc.meta.name && (
                  <span>
                    名称：<strong className="text-[var(--text-primary)]">{parsedDoc.meta.name}</strong>
                  </span>
                )}
                {parsedDoc.meta.mode && (
                  <span>
                    适用模式：
                    <strong className="text-[var(--text-primary)]">
                      {parsedDoc.meta.mode === 'pet_social' ? '营业模式' : parsedDoc.meta.mode}
                    </strong>
                  </span>
                )}
                {parsedDoc.meta.enabled && (
                  <span>
                    状态：
                    <strong
                      className={
                        parsedDoc.meta.enabled === 'true'
                          ? 'text-[var(--success)]'
                          : 'text-[var(--text-muted)]'
                      }
                    >
                      {parsedDoc.meta.enabled === 'true' ? '已启用' : '已停用'}
                    </strong>
                  </span>
                )}
              </div>
            )}

            {drawerPath === 'memories/INDEX.md' && drawerMode === 'edit' && (
              <div className="px-5 py-1.5 bg-[var(--bg-soft)] border-b border-[var(--border)] flex items-center justify-between text-[11px] font-mono">
                <span className="text-[var(--text-secondary)]">常驻索引硬上限</span>
                <span className={lineCount > 200 ? 'text-[var(--danger)]' : 'text-[var(--text-muted)]'}>
                  {lineCount} / 200 lines
                </span>
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto">
              {loadingDoc ? (
                <div className="p-6 space-y-3">
                  <div className="skeleton h-6 w-48 rounded-[var(--radius-pill)]" />
                  <div className="skeleton h-4 w-full rounded-[var(--radius-pill)]" />
                  <div className="skeleton h-4 w-5/6 rounded-[var(--radius-pill)]" />
                </div>
              ) : drawerMode === 'preview' ? (
                <div className="px-6 py-5">
                  <MarkdownBody content={parsedDoc.body} />
                </div>
              ) : (
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  spellCheck={false}
                  className="w-full h-full bg-[var(--bg-card)] px-6 py-5 font-mono text-[13px] text-[var(--text-primary)] leading-[1.8] focus:outline-none resize-none"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create New Memory Modal */}
      {newModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] backdrop-blur-[2px] p-4"
          onClick={() => setNewModalOpen(false)}
        >
          <form
            onSubmit={handleCreateMemory}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md muse-card p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[var(--text-primary)]">新增记忆档案</h3>
              <button
                type="button"
                onClick={() => setNewModalOpen(false)}
                aria-label="关闭"
                className="btn-icon h-10 w-10 md:h-8 md:w-8 cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  记忆标题
                </label>
                <input
                  value={newTitle}
                  onChange={(e) => {
                    setNewTitle(e.target.value);
                    if (!newSlug) setNewSlug(e.target.value);
                  }}
                  placeholder="例如：数据库备份习惯"
                  required
                  className="w-full h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    所属分类
                  </label>
                  <select
                    value={newFolder}
                    onChange={(e) =>
                      setNewFolder(e.target.value as 'projects' | 'ops' | 'persona' | 'daily')
                    }
                    className="w-full h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                  >
                    <option value="projects">项目笔记</option>
                    <option value="ops">运维记录</option>
                    <option value="persona">人设与表达</option>
                    <option value="daily">日记</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    英文或短文件名
                  </label>
                  <input
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value)}
                    placeholder="db-backup"
                    required
                    className="w-full h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  记忆内容（支持 Markdown）
                </label>
                <textarea
                  rows={4}
                  value={newBody}
                  onChange={(e) => setNewBody(e.target.value)}
                  placeholder="写下希望抠抠长期记住的内容…"
                  className="w-full rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] p-3 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewModalOpen(false)}
                className="btn-secondary h-10 md:h-9 px-4 text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={creating || !newSlug.trim()}
                data-loading={creating ? 'true' : undefined}
                className="btn-primary h-10 md:h-9 px-5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {creating ? '创建中…' : '创建并打开'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
