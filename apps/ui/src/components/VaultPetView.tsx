import { useBackOverlay } from '../lib/appBack';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BellRing,
  BookOpen,
  Code2,
  Eye,
  FileText,
  HardDrive,
  Heart,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  User,
  Wand2,
  X,
} from 'lucide-react';
import type { BackupStatusDto, SkillMeta, VaultFileEntry } from '@my-agent/shared';
import { api } from '../lib/api';
import { describeBackupStatus } from '../lib/backupStatus';
import { formatDateTime24, truncatePathBySegments } from '../lib/formatDisplay';
import { useAnimatedPresence } from '../lib/motionOrchestration';
import { getPersonaIdentity } from '../lib/persona';
import type { AppTheme } from '../lib/theme';
import { describeVaultFile } from '../lib/vaultMeta';
import { ErrorDetails } from './ErrorDetails';
import { MarkdownBody } from './MarkdownBody';
import { VaultSkills } from './memory/VaultSkills';
import { PageHeader, SegmentedTabs } from './PageHeader';
import { PersonaPortrait } from './pet/PersonaPortrait';

export type VaultSubTab = 'vault' | 'skills' | 'backup';

interface VaultPetViewProps {
  activeTheme?: AppTheme;
  isActive?: boolean;
  activeSubTab?: VaultSubTab;
  onSubTabChange?: (tab: VaultSubTab) => void;
  focusFilePath?: string | null;
  focusFileNonce?: number;
  onBackupChanged?: () => void;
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
    path: 'memories/persona/抠抠身份.md',
    icon: Heart,
    iconBg: 'bg-[var(--primary-soft)] text-[var(--primary)]',
  },
  {
    path: 'memories/主人档案.md',
    icon: User,
    iconBg: 'bg-[var(--neutral-bg)] text-[var(--text-primary)]',
  },
  {
    path: 'memories/MEMORY.md',
    icon: BookOpen,
    iconBg: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)]',
  },
  {
    path: 'memories/HEARTBEAT.md',
    icon: BellRing,
    iconBg: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)]',
  },
];

export function VaultPetView({
  activeTheme = 'pet',
  isActive = true,
  activeSubTab,
  onSubTabChange,
  focusFilePath = null,
  focusFileNonce = 0,
  onBackupChanged,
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
  const [statusMsg, setStatusMsg] = useState('');

  // Backup & Recovery state (9a card migrated verbatim from OpsView)
  const [backupStatus, setBackupStatus] = useState<BackupStatusDto | null>(null);
  const [runningBackup, setRunningBackup] = useState(false);
  const [showManifest, setShowManifest] = useState(false);
  const [backupNotice, setBackupNotice] = useState('');
  const [backupError, setBackupError] = useState<string | null>(null);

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

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.listVaultFiles(), api.getBackupStatus().catch(() => null)])
      .then(([vaultData, backup]) => {
        if (cancelled) return;
        setFiles(vaultData.files.filter((f) => f.kind === 'file'));
        setSkills(vaultData.skills);
        if (backup) setBackupStatus(backup);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh backup status whenever entering the Backup & Recovery sub-tab
  useEffect(() => {
    if (!isActive || subTab !== 'backup') return;
    let cancelled = false;
    api
      .getBackupStatus()
      .then((backup) => {
        if (!cancelled) setBackupStatus(backup);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isActive, subTab]);

  // Open specific memory/skill document when navigated via deep link or global search (once per request nonce)
  const lastHandledFileNonceRef = useRef(0);
  useEffect(() => {
    if (!isActive || !focusFilePath || focusFileNonce === lastHandledFileNonceRef.current) return;
    lastHandledFileNonceRef.current = focusFileNonce;
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (cancelled) return;
        setDrawerPath(focusFilePath);
        setDrawerMode('preview');
        setLoadingDoc(true);
        setContent('');
        return api.readVaultFile(focusFilePath);
      })
      .then((data) => {
        if (!cancelled && data) {
          setContent(data.content);
        }
      })
      .catch(() => {
        if (!cancelled) setContent('（读取文档失败）');
      })
      .finally(() => {
        if (!cancelled) setLoadingDoc(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, focusFilePath, focusFileNonce]);

  // Escape closes top-most overlay (Create Memory modal or Document Detail drawer)
  useEffect(() => {
    if (!isActive || (!newModalOpen && !drawerPath)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (newModalOpen) setNewModalOpen(false);
      else if (drawerPath) setDrawerPath(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, newModalOpen, drawerPath]);

  const handleRunBackup = async () => {
    setRunningBackup(true);
    setBackupNotice('');
    setBackupError(null);
    try {
      const next = await api.runBackupNow();
      setBackupStatus(next);
      setBackupNotice(
        `备份完成（${next.last_manifest?.files.length ?? 0} 个文件，密钥自证通过${next.last_manifest?.git_pushed ? '，已推送私有仓库' : '，本地快照已提交'}）`
      );
      onBackupChanged?.();
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : String(err));
      const latest = await api.getBackupStatus().catch(() => null);
      if (latest) setBackupStatus(latest);
      onBackupChanged?.();
    } finally {
      setRunningBackup(false);
    }
  };

  const refreshVault = async () => {
    const data = await api.listVaultFiles();
    setFiles(data.files.filter((f) => f.kind === 'file'));
    setSkills(data.skills);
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
    const updated = await api.toggleSkill(skill.path, !skill.enabled);
    setSkills((current) => current.map((item) => item.path === skill.path ? { ...item, enabled: updated.enabled } : item));
  };

  const memoryFiles = useMemo(() => files.filter((f) => f.root === 'memories' && f.path.endsWith('.md')), [files]);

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

  const lineCount = content.split(/\r?\n/).length;
  const activeDocMeta = drawerPath ? describeVaultFile(drawerPath) : null;
  useBackOverlay(isActive && Boolean(drawerPath), () => setDrawerPath(null));
  useBackOverlay(isActive && newModalOpen, () => setNewModalOpen(false));
  const docDrawer = useAnimatedPresence(Boolean(drawerPath));
  const newMemoryModal = useAnimatedPresence(newModalOpen);
  const [renderedDrawerPath, setRenderedDrawerPath] = useState<string | null>(drawerPath);
  if (drawerPath && renderedDrawerPath !== drawerPath) {
    setRenderedDrawerPath(drawerPath);
  }
  const displayDrawerPath = drawerPath ?? renderedDrawerPath;
  const displayDocMeta = displayDrawerPath ? describeVaultFile(displayDrawerPath) : activeDocMeta;
  const parsedDoc = useMemo(() => parseFrontmatter(content), [content]);
  const hasFrontmatter = Object.keys(parsedDoc.meta).length > 0;
  const backupBadge = describeBackupStatus(backupStatus);
  const drawerSkill = skills.find((skill) => skill.path === displayDrawerPath);
  const heading = {
    vault: { title: '记忆档案', description: `查看与编辑${getPersonaIdentity(activeTheme).name}的长期记忆档案` },
    skills: { title: '技能插槽', description: '查看技能指令并启用或停用技能' },
    backup: { title: '备份与恢复', description: '查看记忆与数据库的备份状态和恢复信息' },
  }[subTab];

  return (
    <div className="relative h-full overflow-hidden">
      <div className="relative z-10 h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]">
        <div data-page-stagger-root="true" className="max-w-4xl mx-auto space-y-6">
        <PageHeader
          {...heading}
          actions={subTab === 'vault' && (
            <button
              type="button"
              onClick={() => setNewModalOpen(true)}
              className="btn-primary h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 shadow-sm cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              新增记忆
            </button>
          )}
          tabs={activeSubTab === undefined ? (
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
                  key: 'backup',
                  label: '备份与恢复',
                  badge: backupBadge.isAlert ? '告警' : undefined,
                  badgeAlert: backupBadge.isAlert,
                  icon: <HardDrive className="h-3.5 w-3.5" />,
                },
              ]}
            />
          ) : undefined}
        />

        {statusMsg && (
          <div className="rounded-[var(--radius-card)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-secondary)] font-medium">
            {statusMsg}
          </div>
        )}

        {/* Sub-tab 1: Core Summary Cards + Search + Expanded Lists */}
        {subTab === 'vault' && (
          <div className="space-y-6">
            {/* 4 Featured Cards with distinct icons, neutral tags, hover lift & clear CTA */}
            {loading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="muse-card p-[var(--density-card-pad)] space-y-3">
                    <div className="skeleton h-5 w-36 rounded-[var(--radius-pill)]" />
                    <div className="skeleton h-4 w-56 rounded-[var(--radius-pill)]" />
                  </div>
                ))}
              </div>
            ) : (
              <div data-mobile-solid-list="true" className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
                              <span className="text-sm font-medium text-[var(--text-primary)] truncate">
                                {meta.title}
                              </span>
                              <span className="px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] text-xs font-medium shrink-0">
                                {meta.tag}
                              </span>
                            </div>
                            <p className="text-sm text-[var(--text-secondary)] mt-1 leading-relaxed">
                              {meta.desc}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-end text-sm font-medium text-[var(--text-muted)] group-hover:text-[var(--primary)] transition">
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
                className="w-full h-10 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] border border-[var(--border-strong)] pl-8 pr-4 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--primary)] transition"
              />
            </div>

            {/* Expanded Memory Archive List */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="pet-display-title text-sm font-bold text-[var(--text-primary)]">全部记忆档案</h3>
                <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                  {loading ? '…' : `${filteredMemoryFiles.length} 份`}
                </span>
              </div>

              <div
                data-mobile-solid-list="true"
                className="muse-card p-[var(--density-card-pad)] grid grid-cols-1 sm:grid-cols-2 gap-3"
              >
                {loading ? (
                  <>
                    <div className="skeleton h-14 rounded-[var(--radius-control)]" />
                    <div className="skeleton h-14 rounded-[var(--radius-control)]" />
                  </>
                ) : filteredMemoryFiles.length === 0 ? (
                  <div className="sm:col-span-2 py-8 text-center text-sm text-[var(--text-secondary)]">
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
                        className="btn-tactile w-full min-w-0 min-h-[44px] rounded-[var(--radius-control)] bg-[var(--bg-soft)] hover:bg-[var(--bg-surface)] hover:shadow-sm px-4 py-3 text-left flex items-center justify-between gap-2 cursor-pointer group"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <FileText className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--primary)] shrink-0 transition" />
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-[var(--text-primary)] truncate">
                              {meta.title}
                            </div>
                            <div className="text-sm text-[var(--text-secondary)] truncate">
                              {meta.desc}
                            </div>
                          </div>
                        </div>
                        <span className="text-xs px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
                          {meta.tag}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>

          </div>
        )}

        {subTab === 'skills' && (
          <VaultSkills skills={skills} loading={loading} open={(path) => void openDocument(path)} toggle={handleToggleSkill} />
        )}

        {/* Sub-tab 3: Backup & Recovery (9a status card migrated verbatim from OpsView) */}
        {subTab === 'backup' && (
          <div className="muse-card p-[var(--density-card-pad)] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)] flex-wrap">
                  <HardDrive
                    className={`h-4 w-4 ${
                      backupBadge.isAlert ? 'text-[var(--danger)]' : 'text-[var(--primary)]'
                    }`}
                  />
                  <span>记忆与数据库备份</span>
                  {backupStatus && (
                    <span
                      className={`inline-flex items-center gap-2 px-2 py-1 rounded-[var(--radius-pill)] text-xs font-medium ${backupBadge.toneClass}`}
                    >
                      {backupBadge.showSuccessDot && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />}
                      {backupBadge.text}
                    </span>
                  )}
                </div>
                <p className="text-sm text-[var(--text-secondary)] mt-1 break-words [overflow-wrap:anywhere]">
                  最后一次成功时间：
                  <span className="font-mono font-medium text-[var(--text-primary)] ml-1 tabular-nums">
                    {backupStatus?.last_success_at
                      ? formatDateTime24(backupStatus.last_success_at)
                      : '暂无成功记录'}
                  </span>
                  {backupStatus?.remote_label && (
                    <span className="ml-2 text-[var(--text-muted)] font-mono">
                      · 私有远端：{backupStatus.remote_label}
                    </span>
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {backupStatus?.last_manifest && (
                  <button
                    type="button"
                    onClick={() => setShowManifest((v) => !v)}
                    className="btn-secondary h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
                  >
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    {showManifest ? '收起清单' : '内容清单与自证'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={runningBackup}
                  data-loading={runningBackup ? 'true' : undefined}
                  onClick={() => void handleRunBackup()}
                  className="btn-primary h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${runningBackup ? 'animate-spin' : ''}`} />
                  {runningBackup ? '正在备份…' : '立即备份'}
                </button>
              </div>
            </div>

            {backupStatus?.last_status === 'failed' && backupStatus.last_error && (
              <div className="rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-secondary)]">
                <strong>备份失败告警：</strong>
                <ErrorDetails key={backupStatus.last_error} raw={backupStatus.last_error} fallback="最近一次备份未完成，请查看原始信息。" />
              </div>
            )}

            {backupError !== null && backupError !== backupStatus?.last_error && (
              <ErrorDetails key={backupError} raw={backupError} fallback="未能完成备份，请查看原始信息。" />
            )}

            {backupNotice && (
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-4 py-2 text-sm text-[var(--text-primary)]">
                {backupNotice}
              </div>
            )}

            {backupStatus?.last_manifest && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
                <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2 min-w-0">
                  <div className="text-sm text-[var(--text-muted)]">记忆 / 索引</div>
                  <div className="font-mono font-medium text-[var(--text-primary)] mt-0.5 tabular-nums">
                    {backupStatus.last_manifest.counts.memory_files} 份 · INDEX{' '}
                    {backupStatus.last_manifest.counts.index_lines} 行
                  </div>
                </div>
                <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2 min-w-0">
                  <div className="text-sm text-[var(--text-muted)]">宠物素材 / 会话</div>
                  <div className="font-mono font-medium text-[var(--text-primary)] mt-0.5 tabular-nums">
                    {backupStatus.last_manifest.counts.pet_snippets} 条 ·{' '}
                    {backupStatus.last_manifest.counts.sessions} 会话
                  </div>
                </div>
                <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2 min-w-0">
                  <div className="text-sm text-[var(--text-muted)]">无密钥自证</div>
                  <div className="font-mono font-medium text-[var(--text-primary)] mt-0.5 inline-flex items-center gap-2">
                    {backupStatus.last_manifest.secret_audit.passed && (
                      <span className="h-1.5 w-1.5 rounded-full bg-[var(--text-secondary)] shrink-0" aria-hidden="true" />
                    )}
                    {backupStatus.last_manifest.secret_audit.passed ? '通过（0 泄露）' : '未通过'}
                  </div>
                </div>
                <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2 min-w-0">
                  <div className="text-sm text-[var(--text-muted)]">快照耗时 / 加密</div>
                  <div className="font-mono font-medium text-[var(--text-primary)] mt-0.5 tabular-nums">
                    {backupStatus.last_manifest.duration_ms}ms ·{' '}
                    {backupStatus.last_manifest.db_encrypted ? 'DB 已加密' : '私有库明文'}
                  </div>
                </div>
              </div>
            )}

            {showManifest && backupStatus?.last_manifest && (
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] p-4 space-y-2 text-sm">
                <div className="text-[var(--text-secondary)] break-words [overflow-wrap:anywhere]">
                  <strong>严格排除项：</strong>
                  <span className="font-mono">
                    {backupStatus.last_manifest.excluded_paths.join(' · ')}
                  </span>
                </div>
                <div className="text-[var(--text-secondary)]">
                  <strong>已备份文件清单（{backupStatus.last_manifest.files.length} 项）：</strong>
                </div>
                <div className="max-h-44 overflow-y-auto rounded-[var(--radius-control)] bg-[var(--bg-surface)] divide-y divide-[var(--border)] font-mono text-sm">
                  {backupStatus.last_manifest.files.map((f) => (
                    <div key={f.path} className="px-3 py-2 flex items-center justify-between gap-2 min-w-0">
                      <span title={f.path} className="truncate min-w-0 text-[var(--text-primary)]">
                        {truncatePathBySegments(f.path)}
                      </span>
                      <span className="text-[var(--text-muted)] shrink-0 tabular-nums">
                        {f.size_bytes} B · {f.sha256.slice(0, 10)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        </div>
      </div>

      {/* Slide-over Document Drawer (Frontmatter stripped into clean 1-line metadata bar in preview) */}
      {docDrawer.mounted && displayDrawerPath && (
        <div
          data-overlay-stage={docDrawer.stage}
          className={`overlay-backdrop-${docDrawer.stage} fixed inset-0 z-50 flex justify-end bg-[var(--bg-overlay)] backdrop-blur-[2px] ${
            docDrawer.stage === 'exit' ? 'pointer-events-none' : ''
          }`}
          onClick={() => setDrawerPath(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={displayDocMeta?.title ?? '记忆文档详情'}
            onAnimationEnd={docDrawer.onAnimationEnd}
            className={`drawer-right-${docDrawer.stage} w-full max-w-2xl h-full bg-[var(--bg-card)] border-l border-[var(--border)] shadow-2xl flex flex-col`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-[var(--text-primary)] truncate">
                    {displayDocMeta?.title}
                  </h3>
                  {displayDocMeta && (
                    <span className="px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] text-xs font-medium shrink-0">
                      {displayDocMeta.tag}
                    </span>
                  )}
                </div>
                {drawerMode === 'edit' && (
                  <div
                    title={displayDrawerPath}
                    className="text-sm font-mono text-[var(--text-muted)] mt-0.5 truncate"
                  >
                    {truncatePathBySegments(displayDrawerPath)}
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
                    className="btn-primary h-10 md:h-8 px-4 text-sm inline-flex items-center gap-1 cursor-pointer"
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
            {drawerMode === 'preview' && (hasFrontmatter || drawerSkill) && !loadingDoc && (
              <div className="px-6 py-3 bg-[var(--bg-soft)] border-b border-[var(--border)] flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[var(--text-secondary)]">
                {(drawerSkill?.name || parsedDoc.meta.name) && (
                  <span>
                    {drawerSkill ? '技能标识' : '名称'}：<code className="text-[var(--text-primary)]">{drawerSkill?.name ?? parsedDoc.meta.name}</code>
                  </span>
                )}
                {parsedDoc.meta.mode && (
                  <span>
                    适用模式：
                    <strong className="text-[var(--text-primary)]">
                      {parsedDoc.meta.mode === 'pet_social' ? '陪伴聊天' : parsedDoc.meta.mode}
                    </strong>
                  </span>
                )}
                {parsedDoc.meta.enabled && (
                  <span>
                    状态：
                    <strong
                      className={
                        parsedDoc.meta.enabled === 'true'
                          ? 'text-[var(--text-secondary)]'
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
              <div className="px-6 py-2 bg-[var(--bg-soft)] border-b border-[var(--border)] flex items-center justify-between text-sm font-mono">
                <span className="text-[var(--text-secondary)]">常驻索引硬上限</span>
                <span className={`tabular-nums ${lineCount > 200 ? 'text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'}`}>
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
                <div className="px-6 py-6">
                  {displayDrawerPath === 'memories/酷酷身份.md' && <PersonaPortrait persona="ops" />}
                  {displayDrawerPath === 'memories/persona/抠抠身份.md' && <PersonaPortrait persona="pet" />}
                  <MarkdownBody content={parsedDoc.body.replace(/^!\[[^\]]+定妆图\]\((?:\.\.\/)?portraits\/[^)]+\)\s*$/m, '')} />
                </div>
              ) : (
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  spellCheck={false}
                  className="w-full h-full bg-[var(--bg-card)] px-6 py-6 font-mono text-sm text-[var(--text-primary)] leading-[var(--leading-copy)] focus:outline-none resize-none"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create New Memory Modal */}
      {newMemoryModal.mounted && (
        <div
          data-overlay-stage={newMemoryModal.stage}
          className={`overlay-backdrop-${newMemoryModal.stage} fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] backdrop-blur-[2px] p-4 ${
            newMemoryModal.stage === 'exit' ? 'pointer-events-none' : ''
          }`}
          onClick={() => setNewModalOpen(false)}
        >
          <form
            onSubmit={handleCreateMemory}
            onClick={(e) => e.stopPropagation()}
            onAnimationEnd={newMemoryModal.onAnimationEnd}
            className={`modal-panel-${newMemoryModal.stage} w-full max-w-md muse-card p-6 space-y-4`}
          >
            <div className="flex items-center justify-between">
              <h3 className="pet-display-title text-base font-bold text-[var(--text-primary)]">新增记忆档案</h3>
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
                  className="w-full h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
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
                    className="w-full h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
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
                    className="w-full h-10 rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-sm font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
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
                  placeholder={`写下希望${getPersonaIdentity(activeTheme).name}长期记住的内容…`}
                  className="w-full rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] p-3 text-sm text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewModalOpen(false)}
                className="btn-secondary h-10 md:h-9 px-4 text-sm cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={creating || !newSlug.trim()}
                data-loading={creating ? 'true' : undefined}
                className="btn-primary h-10 md:h-9 px-6 text-sm inline-flex items-center gap-2 cursor-pointer"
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
