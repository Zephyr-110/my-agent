import { type FormEvent, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { PetProfile, PetTemplate } from '../../lib/tenant';
import { PetAvatar } from '../PetAvatar';

export function PetAdoption({ onAdopted, onLogout }: {
  onAdopted: (profile: PetProfile) => void;
  onLogout: () => void;
}) {
  const [templates, setTemplates] = useState<PetTemplate[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [templateError, setTemplateError] = useState(false);
  const [name, setName] = useState('');
  const [choice, setChoice] = useState('');
  const [personality, setPersonality] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const custom = choice === 'custom';
  const canSave = Boolean(name.trim() && (custom ? personality.trim() : choice));

  useEffect(() => {
    let active = true;
    void api.getPetTemplates().then((items) => {
      if (active) setTemplates(items);
    }).catch(() => {
      if (active) setTemplateError(true);
    });
    return () => { active = false; };
  }, [attempt]);

  async function adopt(event: FormEvent) {
    event.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    setError('');
    const profile = custom
      ? { name: name.trim(), custom_personality: personality.trim() }
      : { name: name.trim(), template_id: choice };
    try {
      onAdopted(await api.savePetProfile(profile));
    } catch {
      setError('猫咪档案保存失败，请检查连接后重试。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="relative z-10 m-auto w-full max-w-[42rem] px-4 py-6 md:py-10">
      <form onSubmit={adopt} className="muse-card p-5 md:p-8">
        <div className="flex items-center gap-4 mb-6">
          <PetAvatar name={name.trim() || undefined} variant="badge" size="lg" />
          <div>
            <h1 className="pet-display-title text-3xl font-bold">领养你的猫咪</h1>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">给它起个名字，再选一种你喜欢的性格。</p>
          </div>
        </div>
        <fieldset disabled={saving} className="space-y-5">
          <label className="grid gap-1.5 text-sm font-medium">
            猫咪名字
            <input
              value={name} onChange={(event) => setName(event.target.value)} required maxLength={40}
              placeholder="例如：奶盖" className="w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2.5"
            />
          </label>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">猫咪性格</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(templates ?? []).map((template) => (
                <label key={template.id} className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-surface)] p-3 has-checked:border-[var(--primary)]">
                  <input type="radio" name="personality" value={template.id} checked={choice === template.id} onChange={() => setChoice(template.id)} className="mt-1 accent-[var(--primary)]" />
                  <span className="grid gap-1 text-sm">
                    <span className="font-medium">{template.label}</span>
                    <span className="text-xs leading-relaxed text-[var(--text-secondary)]">{template.prompt}</span>
                  </span>
                </label>
              ))}
              <label className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-surface)] p-3 text-sm has-checked:border-[var(--primary)] sm:col-span-2">
                <input type="radio" name="personality" value="custom" checked={custom} onChange={() => setChoice('custom')} className="accent-[var(--primary)]" />
                自定义性格
              </label>
            </div>
            {!templates && !templateError && <p role="status" className="mt-2 text-xs text-[var(--text-secondary)]">正在加载性格模板…</p>}
            {templateError && (
              <div className="mt-2 flex items-center gap-3 text-xs">
                <p role="alert">性格模板加载失败。</p>
                <button type="button" className="btn-secondary px-3 py-1" onClick={() => { setTemplateError(false); setAttempt((n) => n + 1); }}>重试</button>
              </div>
            )}
            {custom && (
              <label className="mt-3 grid gap-1.5 text-sm">
                描述你想要的性格
                <textarea required maxLength={2000} rows={3} value={personality} onChange={(event) => setPersonality(event.target.value)} className="rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2" />
              </label>
            )}
          </fieldset>
          {error && <p role="alert" className="text-sm text-[var(--warning)]">{error}</p>}
          <div className="flex items-center justify-between gap-3">
            <button type="button" onClick={onLogout} className="btn-secondary px-4 py-2.5 text-sm">退出登录</button>
            <button type="submit" disabled={!canSave || saving} className="btn-primary px-4 py-2.5 text-sm">{saving ? '正在保存…' : '领养并开始聊天'}</button>
          </div>
        </fieldset>
      </form>
    </main>
  );
}
