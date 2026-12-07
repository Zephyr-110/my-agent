import { useEffect, useState } from 'react';
import { BookOpen, FileText, MessageCircle, Moon, Save, Sparkles, Wand2 } from 'lucide-react';
import type {
  PetSnippetDto,
  SkillMeta,
  SocialPlatform,
  SocialPostDto,
  VaultFileEntry,
} from '@my-agent/shared';
import { api, type SocialAdapterStatusDto } from '../lib/api';

interface VaultPetViewProps {
  onApprovalCreated: () => void;
}

export function VaultPetView({ onApprovalCreated }: VaultPetViewProps) {
  const [subTab, setSubTab] = useState<'vault' | 'skills' | 'pet'>('vault');
  const [files, setFiles] = useState<VaultFileEntry[]>([]);
  const [skills, setSkills] = useState<SkillMeta[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('memories/INDEX.md');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);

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
      api.readVaultFile('memories/INDEX.md').catch(() => ({ path: 'memories/INDEX.md', content: '' })),
      api.listPetSnippets(),
      api.listPetPosts(),
      api.getPetStatus(),
    ])
      .then(([vaultData, idxFile, snips, psts, socialSt]) => {
        if (cancelled) return;
        setFiles(vaultData.files.filter((f) => f.kind === 'file'));
        setSkills(vaultData.skills);
        setContent(idxFile.content);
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

  const loadFile = async (p: string) => {
    setSelectedPath(p);
    const data = await api.readVaultFile(p);
    setContent(data.content);
  };

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg('');
    try {
      await api.saveVaultFile(selectedPath, content);
      setStatusMsg(`已保存 ${selectedPath}`);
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
    setStatusMsg(
      `已生成 ${platform.toUpperCase()} 日常动态草稿并送审 (${res.approval?.id ?? res.post.id})`
    );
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
    setStatusMsg(`已在防注入隔离层生成外网回复草稿并送审 (${res.approval.id})`);
    await refreshPet();
    onApprovalCreated();
  };

  const handleTriggerDream = async () => {
    setStatusMsg('');
    const res = await api.triggerDream();
    setStatusMsg(
      `L4 Dreaming 完成：新增脱敏素材 ${res.snippetsCreated} 条，清理过期媒体 ${res.mediaCleaned} 个`
    );
    await Promise.all([refreshVault(), refreshPet()]);
  };

  const lineCount = content.split(/\r?\n/).length;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Sub-navigation */}
      <div className="px-4 py-3 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 bg-zinc-900/30">
        <div className="inline-flex rounded-xl bg-zinc-900 border border-zinc-800 p-1 text-xs">
          <button
            onClick={() => setSubTab('vault')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 cursor-pointer ${
              subTab === 'vault' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            Markdown 记忆库
          </button>
          <button
            onClick={() => setSubTab('skills')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 cursor-pointer ${
              subTab === 'skills' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
            }`}
          >
            <Wand2 className="h-3.5 w-3.5" />
            Skills 插槽 ({skills.length})
          </button>
          <button
            onClick={() => setSubTab('pet')}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 cursor-pointer ${
              subTab === 'pet' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-pink-400" />
            电子宠物营业台
          </button>
        </div>

        {statusMsg && <span className="text-xs text-emerald-300">{statusMsg}</span>}
      </div>

      {/* Vault Editor */}
      {subTab === 'vault' && (
        <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
          <div className="w-full md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-zinc-800/80 overflow-y-auto p-2 space-y-1 max-h-44 md:max-h-none">
            {files.map((f) => (
              <button
                key={f.path}
                onClick={() => void loadFile(f.path)}
                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-mono flex items-center gap-2 cursor-pointer ${
                  selectedPath === f.path
                    ? 'bg-emerald-500/15 text-emerald-200 border border-emerald-500/30'
                    : 'text-zinc-400 hover:bg-zinc-800/50'
                }`}
              >
                <FileText className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{f.path}</span>
              </button>
            ))}
          </div>
          <div className="flex-1 flex flex-col min-w-0 p-3 md:p-4 gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-mono text-zinc-300 truncate">{selectedPath}</div>
              <div className="flex items-center gap-3">
                {selectedPath === 'memories/INDEX.md' && (
                  <span
                    className={`text-[11px] font-mono ${
                      lineCount > 200 ? 'text-red-400' : 'text-zinc-500'
                    }`}
                  >
                    {lineCount} / 200 lines
                  </span>
                )}
                <button
                  onClick={() => void handleSave()}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? '保存中...' : '保存'}
                </button>
              </div>
            </div>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="flex-1 w-full rounded-xl bg-zinc-900/70 border border-zinc-800 p-3.5 font-mono text-xs text-zinc-100 leading-relaxed focus:outline-none focus:border-emerald-500/50 resize-none"
            />
          </div>
        </div>
      )}

      {/* Skills Slots */}
      {subTab === 'skills' && (
        <div className="flex-1 overflow-y-auto p-4 md:p-6 max-w-4xl mx-auto w-full space-y-3">
          {skills.map((s) => (
            <div
              key={s.file_name}
              className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4 flex items-center justify-between gap-4"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-zinc-100">{s.name}</span>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-zinc-800 text-zinc-400 font-mono">
                    {s.mode}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-1">{s.description}</p>
                <div className="text-[11px] text-zinc-500 font-mono mt-1">{s.path}</div>
              </div>
              <button
                onClick={() => void handleToggleSkill(s)}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  s.enabled
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-zinc-800 border-zinc-700 text-zinc-400'
                }`}
              >
                {s.enabled ? '已启用' : '已停用'}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Pet Social Deck */}
      {subTab === 'pet' && (
        <div className="flex-1 overflow-y-auto p-4 md:p-6 max-w-5xl mx-auto w-full space-y-6">
          {/* Adapter Status Bar */}
          {adapterStatus && (
            <div className="flex flex-wrap gap-2 text-[11px] font-mono">
              <span
                className={`px-2.5 py-1 rounded-lg border ${
                  adapterStatus.x.configured
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                }`}
              >
                X Adapter: {adapterStatus.x.mode.toUpperCase()}
              </span>
              <span
                className={`px-2.5 py-1 rounded-lg border ${
                  adapterStatus.douyin.configured
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                }`}
              >
                Douyin CLI: {adapterStatus.douyin.mode.toUpperCase()} (
                {adapterStatus.douyin.busy ? 'SERIAL LOCKED' : 'IDLE'})
              </span>
            </div>
          )}

          <div className="grid md:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-pink-500/25 bg-zinc-900/50 p-4 space-y-3">
              <div className="text-sm font-semibold text-pink-200 flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-pink-400" />
                手动触发宠物日常起草
              </div>
              <div className="flex gap-2">
                {(['x', 'douyin'] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setPlatform(p)}
                    className={`px-3 py-1 rounded-lg text-xs border cursor-pointer ${
                      platform === p
                        ? 'bg-pink-500/20 border-pink-500/40 text-pink-200'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                    }`}
                  >
                    {p === 'x' ? 'X (Twitter)' : '抖音'}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={hint}
                onChange={(e) => setHint(e.target.value)}
                placeholder="可选灵感提示（留空自动抽素材池）"
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-2 text-xs text-zinc-100"
              />
              <button
                onClick={() => void handleTriggerDaily()}
                className="px-3.5 py-2 rounded-xl bg-pink-500 hover:bg-pink-400 text-zinc-950 font-semibold text-xs cursor-pointer"
              >
                起草日常并送入审批箱
              </button>
            </div>

            <form
              onSubmit={handleDraftReply}
              className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4 space-y-2.5"
            >
              <div className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
                <MessageCircle className="h-4 w-4 text-sky-400" />
                外网评论隔离回复起草
              </div>
              <input
                type="text"
                value={mentionAuthor}
                onChange={(e) => setMentionAuthor(e.target.value)}
                placeholder="评论者昵称"
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-1.5 text-xs text-zinc-100"
              />
              <input
                type="text"
                value={mentionText}
                onChange={(e) => setMentionText(e.target.value)}
                placeholder="粘贴外网评论（物理隔离无 Shell 权限）"
                className="w-full rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-1.5 text-xs text-zinc-100"
              />
              <button
                type="submit"
                disabled={!mentionText.trim()}
                className="px-3.5 py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 disabled:opacity-40 border border-sky-500/40 text-sky-200 text-xs font-semibold cursor-pointer"
              >
                生成安全回复草稿
              </button>
            </form>

            <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4 flex flex-col justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-zinc-100 flex items-center gap-1.5">
                  <Moon className="h-4 w-4 text-indigo-400" />
                  L4 夜间 Dreaming & 回收
                </div>
                <p className="text-xs text-zinc-400 mt-1">
                  归并今日日记、刷新 200 行 INDEX.md、提取脱敏切片并清理 7 天前临时媒体。
                </p>
              </div>
              <button
                onClick={() => void handleTriggerDream()}
                className="self-start px-3.5 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-indigo-200 text-xs font-semibold cursor-pointer"
              >
                立即运行一次 Dreaming
              </button>
            </div>
          </div>

          <div className="grid md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                脱敏素材池 ({snippets.length})
              </h3>
              {snippets.length === 0 ? (
                <div className="rounded-xl border border-zinc-800 p-4 text-xs text-zinc-500">
                  暂无脱敏素材（完成运维任务或运行 Dreaming 后自动产出）
                </div>
              ) : (
                snippets.map((sn) => (
                  <div
                    key={sn.id}
                    className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 text-xs text-zinc-200 space-y-1"
                  >
                    <div>{sn.content}</div>
                    <div className="text-[11px] text-zinc-500 flex justify-between">
                      <span>{sn.source_ref || 'auto'}</span>
                      <span>{sn.is_used ? '已使用' : '待使用'}</span>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                X / 抖音发帖记录 ({posts.length})
              </h3>
              {posts.length === 0 ? (
                <div className="rounded-xl border border-zinc-800 p-4 text-xs text-zinc-500">
                  暂无发帖记录
                </div>
              ) : (
                posts.map((p) => (
                  <div
                    key={p.id}
                    className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-pink-300">
                        {p.platform.toUpperCase()} · {p.post_type}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 font-mono text-[10px]">
                        {p.status}
                      </span>
                    </div>
                    <p className="text-zinc-200 whitespace-pre-wrap">{p.content}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
