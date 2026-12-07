import { useEffect, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  FileText,
  FolderClosed,
  MessageCircle,
  Moon,
  Save,
  Sparkles,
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
import { MarkdownBody } from './MarkdownBody';

interface VaultPetViewProps {
  onApprovalCreated: () => void;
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
      desc: '2C4G 毛绒绒电子宠物的抠门性格与表达边界',
      tag: '人设',
    },
    'USER.md': {
      title: '主人偏好档案',
      desc: '回复风格、技术栈习惯与长期协作偏好',
      tag: '档案',
    },
    'HEARTBEAT.md': {
      title: '巡检与跨天事项',
      desc: '资源越界告警阈值与跨天跟进待办',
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
      desc: '2C4G 目录规范、通信底座与资源红线',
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

const FEATURED_MEMORY_PATHS = [
  'memories/PET_SOUL.md',
  'memories/USER.md',
  'memories/profile/freelance-card.md',
  'memories/HEARTBEAT.md',
];

export function VaultPetView({ onApprovalCreated }: VaultPetViewProps) {
  const [subTab, setSubTab] = useState<'vault' | 'skills' | 'pet'>('vault');
  const [files, setFiles] = useState<VaultFileEntry[]>([]);
  const [skills, setSkills] = useState<SkillMeta[]>([]);

  // Directories strictly collapsed by default (progressive disclosure)
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  const [skillsDirOpen, setSkillsDirOpen] = useState(false);

  // Encapsulated preview / edit drawer state
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const [drawerMode, setDrawerMode] = useState<'preview' | 'edit'>('preview');
  const [content, setContent] = useState('');
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [saving, setSaving] = useState(false);

  // Pet social deck state
  const [snippets, setSnippets] = useState<PetSnippetDto[]>([]);
  const [posts, setPosts] = useState<SocialPostDto[]>([]);
  const [adapterStatus, setAdapterStatus] = useState<SocialAdapterStatusDto | null>(null);
  const [platform, setPlatform] = useState<SocialPlatform>('x');
  const [hint, setHint] = useState('');
  const [mentionAuthor, setMentionAuthor] = useState('dev_friend');
  const [mentionText, setMentionText] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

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
      .catch(() => {});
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

  const handleToggleSkill = async (skill: SkillMeta) => {
    await api.toggleSkill(skill.name, !skill.enabled);
    await refreshVault();
  };

  const handleTriggerDaily = async () => {
    setStatusMsg('');
    const res = await api.triggerPetDaily({
      platform,
      auto_publish: false,
      hint: hint.trim() || undefined,
    });
    setHint('');
    setStatusMsg(`抠抠已起草 ${platform.toUpperCase()} 动态并送审 (${res.approval?.id ?? res.post.id})`);
    await refreshPet();
    onApprovalCreated();
  };

  const handleDraftReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mentionText.trim()) return;
    setStatusMsg('');
    const res = await api.draftPetReply({
      platform,
      author: mentionAuthor.trim() || 'guest',
      text: mentionText.trim(),
    });
    setMentionText('');
    setStatusMsg(`已生成安全回复草稿并送审 (${res.approval.id})`);
    await refreshPet();
    onApprovalCreated();
  };

  const handleTriggerDream = async () => {
    setStatusMsg('');
    const res = await api.triggerDream();
    setStatusMsg(
      `L4 夜间整理完成：新增切片 ${res.snippetsCreated} 条，清理媒体 ${res.mediaCleaned} 个`
    );
    await Promise.all([refreshVault(), refreshPet()]);
  };

  const lineCount = content.split(/\r?\n/).length;
  const memoryFiles = files.filter((f) => f.root === 'memories');
  const skillFiles = files.filter((f) => f.root === 'skills');
  const featuredDocs = FEATURED_MEMORY_PATHS.filter((p) =>
    memoryFiles.some((f) => f.path === p)
  );
  const activeDocMeta = drawerPath ? describeVaultFile(drawerPath) : null;

  return (
    <div className="h-full flex flex-col overflow-hidden relative">
      {/* Warm Apricot Segmented Bar */}
      <div className="px-4 md:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="inline-flex rounded-full bg-[var(--bg-sidebar)] border border-[var(--border)] p-1 text-xs">
          <button
            type="button"
            onClick={() => setSubTab('vault')}
            className={`px-3.5 py-1.5 rounded-full inline-flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'vault'
                ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5 text-[var(--coral)]" />
            记忆摘要
          </button>
          <button
            type="button"
            onClick={() => setSubTab('skills')}
            className={`px-3.5 py-1.5 rounded-full inline-flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'skills'
                ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Wand2 className="h-3.5 w-3.5 text-[var(--gold-deep)]" />
            技能插槽
            <span className="font-mono text-[10px] text-[var(--text-muted)]">{skills.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('pet')}
            className={`px-3.5 py-1.5 rounded-full inline-flex items-center gap-1.5 transition cursor-pointer ${
              subTab === 'pet'
                ? 'bg-white text-[var(--coral)] font-semibold shadow-sm'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            抠抠营业台
          </button>
        </div>

        {statusMsg && (
          <span className="px-3 py-1 rounded-full bg-[var(--mint-soft)] border border-[var(--mint-border)] text-xs text-[var(--mint)] font-medium truncate max-w-[320px]">
            {statusMsg}
          </span>
        )}
      </div>

      {/* Sub-tab 1: Encapsulated Summary Cards + Collapsed Directories */}
      {subTab === 'vault' && (
        <div className="flex-1 overflow-y-auto px-4 md:px-8 pb-6">
          <div className="max-w-4xl mx-auto space-y-5">
            {/* Core Highlight Summary Cards (no raw file paths shown) */}
            <div className="grid sm:grid-cols-2 gap-3.5">
              {featuredDocs.map((p) => {
                const meta = describeVaultFile(p);
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => void openDocument(p)}
                    className="muse-card rounded-[22px] p-5 text-left hover:border-[var(--coral-border)] transition group cursor-pointer flex items-start justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-full bg-[var(--gold-soft)] border border-[var(--gold-border)] text-[10px] font-semibold text-[var(--gold-deep)]">
                          {meta.tag}
                        </span>
                        <span className="text-[14.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--coral)] transition truncate">
                          {meta.title}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        {meta.desc}
                      </p>
                    </div>
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--coral)] shrink-0 mt-1 transition" />
                  </button>
                );
              })}
            </div>

            {/* Collapsed Underlying Vault Directories (hidden until user clicks to expand) */}
            <div className="space-y-3">
              {/* Memories Directory Accordion */}
              <div className="muse-card rounded-[22px] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setMemoriesOpen((v) => !v)}
                  className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-soft)]/70 transition cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="h-9 w-9 rounded-2xl bg-[var(--coral-soft)] border border-[var(--coral-border)] text-[var(--coral)] flex items-center justify-center shrink-0">
                      <FolderClosed className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[var(--text-primary)]">
                        全部记忆档案
                      </div>
                      <div className="text-xs text-[var(--text-muted)]">
                        共 {memoryFiles.length} 份已封装档案 · 默认收起，点开后可预览或编辑
                      </div>
                    </div>
                  </div>
                  {memoriesOpen ? (
                    <ChevronDown className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                  )}
                </button>

                {memoriesOpen && (
                  <div className="border-t border-[var(--border)] p-3 grid sm:grid-cols-2 gap-2 bg-[var(--bg-soft)]/45">
                    {memoryFiles.map((f) => {
                      const meta = describeVaultFile(f.path);
                      return (
                        <button
                          key={f.path}
                          type="button"
                          onClick={() => void openDocument(f.path)}
                          className="rounded-2xl bg-white hover:border-[var(--coral-border)] border border-[var(--border)] px-3.5 py-2.5 text-left flex items-center justify-between gap-2 transition cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="h-3.5 w-3.5 text-[var(--coral)] shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {meta.title}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)] truncate">
                                {meta.desc}
                              </div>
                            </div>
                          </div>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-sidebar)] text-[var(--text-secondary)] shrink-0">
                            {meta.tag}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Skills Directory Accordion */}
              <div className="muse-card rounded-[22px] overflow-hidden">
                <button
                  type="button"
                  onClick={() => setSkillsDirOpen((v) => !v)}
                  className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left hover:bg-[var(--bg-soft)]/70 transition cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="h-9 w-9 rounded-2xl bg-[var(--gold-soft)] border border-[var(--gold-border)] text-[var(--gold-deep)] flex items-center justify-center shrink-0">
                      <Wand2 className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[var(--text-primary)]">
                        技能指令源码库
                      </div>
                      <div className="text-xs text-[var(--text-muted)]">
                        共 {skillFiles.length} 份技能模板 · 默认收起，按需展开查看
                      </div>
                    </div>
                  </div>
                  {skillsDirOpen ? (
                    <ChevronDown className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                  )}
                </button>

                {skillsDirOpen && (
                  <div className="border-t border-[var(--border)] p-3 grid sm:grid-cols-2 gap-2 bg-[var(--bg-soft)]/45">
                    {skillFiles.map((f) => {
                      const meta = describeVaultFile(f.path);
                      return (
                        <button
                          key={f.path}
                          type="button"
                          onClick={() => void openDocument(f.path)}
                          className="rounded-2xl bg-white hover:border-[var(--gold-border)] border border-[var(--border)] px-3.5 py-2.5 text-left flex items-center justify-between gap-2 transition cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <FileText className="h-3.5 w-3.5 text-[var(--gold-deep)] shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                {meta.title}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)] truncate">
                                {meta.desc}
                              </div>
                            </div>
                          </div>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--gold-soft)] text-[var(--gold-deep)] shrink-0">
                            预览
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sub-tab 2: Skills Toggle Cards */}
      {subTab === 'skills' && (
        <div className="flex-1 overflow-y-auto px-4 md:px-8 pb-6">
          <div className="max-w-3xl mx-auto space-y-3">
            {skills.map((s) => (
              <div
                key={s.file_name}
                className="muse-card rounded-[22px] px-5 py-4 flex items-center justify-between gap-4"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                      {s.name}
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--gold-soft)] border border-[var(--gold-border)] text-[var(--gold-deep)] font-mono">
                      {s.mode}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">{s.description}</p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={() => void openDocument(s.path)}
                    className="h-8 px-3 rounded-full bg-[var(--bg-soft)] hover:bg-[var(--bg-hover)] border border-[var(--border)] text-xs text-[var(--text-secondary)] inline-flex items-center gap-1 transition cursor-pointer"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    查看
                  </button>

                  <button
                    type="button"
                    role="switch"
                    aria-checked={s.enabled}
                    onClick={() => void handleToggleSkill(s)}
                    className={`relative h-7 w-12 shrink-0 rounded-full border transition cursor-pointer ${
                      s.enabled
                        ? 'bg-[var(--coral)] border-[var(--coral)]'
                        : 'bg-[var(--bg-sidebar)] border-[var(--border-strong)]'
                    }`}
                  >
                    <span
                      className={`block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                        s.enabled ? 'translate-x-5.5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Sub-tab 3: Coco Social Deck */}
      {subTab === 'pet' && (
        <div className="flex-1 overflow-y-auto px-4 md:px-8 pb-6">
          <div className="max-w-4xl mx-auto space-y-5">
            {adapterStatus && (
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-[var(--border)] shadow-sm text-[var(--text-secondary)]">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      adapterStatus.x.configured ? 'bg-[var(--mint)]' : 'bg-[var(--gold)]'
                    }`}
                  />
                  X: {adapterStatus.x.mode.toUpperCase()}
                </span>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-[var(--border)] shadow-sm text-[var(--text-secondary)]">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      adapterStatus.douyin.configured ? 'bg-[var(--mint)]' : 'bg-[var(--gold)]'
                    }`}
                  />
                  Douyin: {adapterStatus.douyin.mode.toUpperCase()} ·{' '}
                  {adapterStatus.douyin.busy ? 'LOCKED' : 'IDLE'}
                </span>
              </div>
            )}

            <div className="grid md:grid-cols-3 gap-4">
              {/* Trigger daily */}
              <div className="muse-card rounded-[22px] p-5 space-y-3">
                <div className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4 text-[var(--coral)]" />
                  起草抠抠日常
                </div>
                <div className="inline-flex rounded-full bg-[var(--bg-sidebar)] border border-[var(--border)] p-0.5 text-[11px]">
                  {(['x', 'douyin'] as const).map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setPlatform(p)}
                      className={`px-3 py-1 rounded-full transition cursor-pointer ${
                        platform === p
                          ? 'bg-white text-[var(--coral)] font-semibold shadow-sm'
                          : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {p === 'x' ? 'X' : '抖音'}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={hint}
                  onChange={(e) => setHint(e.target.value)}
                  placeholder="可选提示（留空抽素材池）"
                  className="w-full h-9 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                />
                <button
                  type="button"
                  onClick={() => void handleTriggerDaily()}
                  className="h-9 px-4 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] text-white font-semibold text-xs shadow-sm transition cursor-pointer"
                >
                  生成草稿并送审
                </button>
              </div>

              {/* Isolated mention reply */}
              <form
                onSubmit={handleDraftReply}
                className="muse-card rounded-[22px] p-5 space-y-2.5"
              >
                <div className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <MessageCircle className="h-4 w-4 text-[var(--gold-deep)]" />
                  外网评论隔离回复
                </div>
                <input
                  type="text"
                  value={mentionAuthor}
                  onChange={(e) => setMentionAuthor(e.target.value)}
                  placeholder="评论者昵称"
                  className="w-full h-9 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                />
                <input
                  type="text"
                  value={mentionText}
                  onChange={(e) => setMentionText(e.target.value)}
                  placeholder="粘贴外网评论（物理无 Shell 权限）"
                  className="w-full h-9 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
                />
                <button
                  type="submit"
                  disabled={!mentionText.trim()}
                  className="h-9 px-4 rounded-full bg-[var(--gold-soft)] hover:opacity-90 disabled:opacity-45 border border-[var(--gold-border)] text-[var(--gold-deep)] font-semibold text-xs transition cursor-pointer"
                >
                  生成安全回复
                </button>
              </form>

              {/* L4 Dreaming */}
              <div className="muse-card rounded-[22px] p-5 flex flex-col justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Moon className="h-4 w-4 text-[var(--gold-deep)]" />
                    L4 夜间整理
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-2 leading-relaxed">
                    归并当日日记、刷新 200 行记忆索引、提取脱敏生活切片并清理 7 天前临时媒体。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleTriggerDream()}
                  className="self-start h-9 px-4 rounded-full bg-[var(--bg-sidebar)] hover:bg-[var(--bg-hover)] border border-[var(--border)] text-[var(--text-primary)] font-semibold text-xs transition cursor-pointer"
                >
                  立即运行 Dreaming
                </button>
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--text-secondary)] px-1">
                  脱敏素材池 ({snippets.length})
                </div>
                <div className="muse-card rounded-[22px] divide-y divide-[var(--border)] overflow-hidden">
                  {snippets.length === 0 ? (
                    <div className="p-7 text-center text-xs text-[var(--text-muted)]">
                      暂无素材切片
                    </div>
                  ) : (
                    snippets.map((sn) => (
                      <div key={sn.id} className="p-4 text-xs space-y-1.5">
                        <p className="text-[var(--text-primary)] leading-relaxed">{sn.content}</p>
                        <div className="text-[10px] font-mono text-[var(--text-muted)] flex justify-between">
                          <span>{sn.source_ref || 'auto'}</span>
                          <span>{sn.is_used ? '已使用' : '待用'}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-[var(--text-secondary)] px-1">
                  抠抠发帖记录 ({posts.length})
                </div>
                <div className="muse-card rounded-[22px] divide-y divide-[var(--border)] overflow-hidden">
                  {posts.length === 0 ? (
                    <div className="p-7 text-center text-xs text-[var(--text-muted)]">
                      暂无发帖记录
                    </div>
                  ) : (
                    posts.map((p) => (
                      <div key={p.id} className="p-4 text-xs space-y-1.5">
                        <div className="flex items-center justify-between font-mono text-[10px]">
                          <span className="px-2 py-0.5 rounded-full bg-[var(--coral-soft)] text-[var(--coral)] font-semibold">
                            {p.platform.toUpperCase()} · {p.post_type}
                          </span>
                          <span className="text-[var(--text-muted)]">{p.status}</span>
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
        </div>
      )}

      {/* Slide-over Document Drawer (Preview with MarkdownBody by default, toggle to Edit Source) */}
      {drawerPath && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#2B211B]/25 backdrop-blur-[2px]"
          onClick={() => setDrawerPath(null)}
        >
          <div
            className="w-full max-w-2xl h-full bg-white border-l border-[var(--border)] shadow-2xl flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-[15px] font-bold text-[var(--text-primary)] truncate">
                    {activeDocMeta?.title}
                  </h3>
                  {activeDocMeta && (
                    <span className="px-2 py-0.5 rounded-full bg-[var(--gold-soft)] text-[var(--gold-deep)] text-[10px] font-semibold shrink-0">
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
                <div className="inline-flex rounded-full bg-[var(--bg-sidebar)] border border-[var(--border)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setDrawerMode('preview')}
                    className={`px-2.5 py-1 rounded-full inline-flex items-center gap-1 transition cursor-pointer ${
                      drawerMode === 'preview'
                        ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <Eye className="h-3 w-3" />
                    预览
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerMode('edit')}
                    className={`px-2.5 py-1 rounded-full inline-flex items-center gap-1 transition cursor-pointer ${
                      drawerMode === 'edit'
                        ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <Code2 className="h-3 w-3" />
                    编辑源码
                  </button>
                </div>

                {drawerMode === 'edit' && (
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={saving}
                    className="h-8 px-3.5 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] text-white font-semibold text-xs inline-flex items-center gap-1 transition cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? '保存中…' : '保存'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setDrawerPath(null)}
                  aria-label="关闭"
                  className="h-8 w-8 rounded-full bg-[var(--bg-soft)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] flex items-center justify-center transition cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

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
                <div className="p-8 text-center text-xs text-[var(--text-muted)]">正在加载…</div>
              ) : drawerMode === 'preview' ? (
                <div className="px-6 py-5">
                  <MarkdownBody content={content} />
                </div>
              ) : (
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  spellCheck={false}
                  className="w-full h-full bg-white px-6 py-5 font-mono text-[13px] text-[var(--text-primary)] leading-[1.8] focus:outline-none resize-none"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
