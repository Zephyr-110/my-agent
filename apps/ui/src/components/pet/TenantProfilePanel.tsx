import { type FormEvent, useEffect, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { api } from '../../lib/api';
import type { PetProfile, PetTemplate } from '../../lib/tenant';
import { PetAvatar } from '../PetAvatar';

export interface TenantProfilePanelProps {
  profile: PetProfile;
  onSaved: (profile: PetProfile) => void;
}

export function TenantProfilePanel({ profile, onSaved }: TenantProfilePanelProps) {
  const [templates, setTemplates] = useState<PetTemplate[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [templateError, setTemplateError] = useState(false);

  const [name, setName] = useState(profile.name);
  const [choice, setChoice] = useState<string>(() =>
    profile.custom_personality ? 'custom' : profile.template_id ?? ''
  );
  const [personality, setPersonality] = useState(profile.custom_personality ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);

  const custom = choice === 'custom';
  const canSave = Boolean(name.trim() && (custom ? personality.trim() : choice));

  useEffect(() => {
    let active = true;
    void api
      .getPetTemplates()
      .then((items) => {
        if (active) setTemplates(items);
      })
      .catch(() => {
        if (active) setTemplateError(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    setError('');
    setSavedNotice(false);
    const nextProfile: PetProfile = custom
      ? { name: name.trim(), custom_personality: personality.trim() }
      : { name: name.trim(), template_id: choice };
    try {
      const saved = await api.savePetProfile(nextProfile);
      onSaved(saved);
      setSavedNotice(true);
    } catch {
      setError('猫咪档案保存失败，请检查连接后重试。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="宠物档案设置">
      <form onSubmit={(e) => void handleSubmit(e)} className="muse-card p-5 md:p-7 space-y-5">
        <div className="flex items-center gap-4">
          <PetAvatar name={name.trim() || undefined} variant="badge" size="lg" />
          <div className="min-w-0">
            <h2 className="pet-display-title text-xl font-bold text-[var(--text-primary)]">
              宠物档案
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
              修改猫咪名字与性格设定，保存后立即在对话中生效。
            </p>
          </div>
        </div>

        <fieldset disabled={saving} className="space-y-5">
          <label className="grid gap-1.5 text-sm font-medium text-[var(--text-primary)]">
            <span>猫咪名字</span>
            <input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setSavedNotice(false);
              }}
              required
              maxLength={40}
              placeholder="例如：奶盖"
              className="w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2.5 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--primary)]"
            />
          </label>

          <fieldset>
            <legend className="mb-2 text-sm font-medium text-[var(--text-primary)]">
              猫咪性格
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(templates ?? []).map((template) => (
                <label
                  key={template.id}
                  className="flex cursor-pointer items-start gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-surface)] p-3 has-checked:border-[var(--primary)]"
                >
                  <input
                    type="radio"
                    name="tenant-personality"
                    value={template.id}
                    checked={choice === template.id}
                    onChange={() => {
                      setChoice(template.id);
                      setSavedNotice(false);
                    }}
                    className="mt-1 accent-[var(--primary)]"
                  />
                  <span className="grid gap-1 text-sm">
                    <span className="font-medium text-[var(--text-primary)]">{template.label}</span>
                    <span className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      {template.prompt}
                    </span>
                  </span>
                </label>
              ))}
              <label className="flex cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-surface)] p-3 text-sm has-checked:border-[var(--primary)] sm:col-span-2">
                <input
                  type="radio"
                  name="tenant-personality"
                  value="custom"
                  checked={custom}
                  onChange={() => {
                    setChoice('custom');
                    setSavedNotice(false);
                  }}
                  className="accent-[var(--primary)]"
                />
                <span>自定义性格</span>
              </label>
            </div>

            {!templates && !templateError && (
              <p role="status" className="mt-2 text-xs text-[var(--text-secondary)]">
                正在加载性格模板…
              </p>
            )}
            {templateError && (
              <div className="mt-2 flex items-center gap-3 text-xs">
                <p role="alert" className="text-[var(--warning)]">
                  性格模板加载失败。
                </p>
                <button
                  type="button"
                  className="btn-secondary px-3 py-1 cursor-pointer"
                  onClick={() => {
                    setTemplateError(false);
                    setAttempt((n) => n + 1);
                  }}
                >
                  重试
                </button>
              </div>
            )}

            {custom && (
              <label className="mt-3 grid gap-1.5 text-sm text-[var(--text-primary)]">
                <span>描述你想要的性格</span>
                <textarea
                  required
                  maxLength={2000}
                  rows={3}
                  value={personality}
                  onChange={(event) => {
                    setPersonality(event.target.value);
                    setSavedNotice(false);
                  }}
                  placeholder="例如：温柔体贴、偶尔讲冷笑话，喜欢提醒我按时吃饭喝水。"
                  className="rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--primary)]"
                />
              </label>
            )}
          </fieldset>

          {error && (
            <p role="alert" className="text-xs text-[var(--danger)]">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="min-h-[1.25rem]">
              {savedNotice && (
                <span
                  role="status"
                  className="inline-flex items-center gap-1 text-xs text-[var(--success)]"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>已保存宠物档案</span>
                </span>
              )}
            </div>
            <button
              type="submit"
              disabled={!canSave || saving}
              className="btn-primary h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{saving ? '正在保存…' : '保存修改'}</span>
            </button>
          </div>
        </fieldset>
      </form>
    </section>
  );
}
