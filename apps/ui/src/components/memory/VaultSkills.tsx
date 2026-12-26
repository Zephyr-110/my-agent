import { useState } from 'react';
import { Eye } from 'lucide-react';
import type { SkillMeta } from '@my-agent/shared';
import { describeVaultFile } from '../../lib/vaultMeta';
import { ErrorDetails } from '../ErrorDetails';

function SkillRow({ skill, open, toggle }: {
  skill: SkillMeta;
  open: (path: string) => void;
  toggle: (skill: SkillMeta) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const meta = describeVaultFile(skill.path);
  const hasChineseTitle = /\p{Script=Han}/u.test(meta.title);
  const title = hasChineseTitle ? meta.title : skill.name || meta.title;

  async function changeEnabled() {
    if (pending) return;
    setError(null);
    setPending(true);
    try {
      await toggle(skill);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <div data-skill-enabled={skill.enabled} className="muse-card p-[var(--density-card-pad)] space-y-3">
      <div className="group flex flex-wrap items-center justify-between gap-4">
        <div className={`min-w-0 flex-1 basis-40 ${skill.enabled ? '' : 'opacity-50 group-focus-within:opacity-100'}`}>
          <h4 className="text-sm font-semibold text-[var(--text-primary)] break-words">{title}</h4>
          <p className="mt-1 text-sm text-[var(--text-secondary)] break-words">
            {hasChineseTitle ? meta.desc : skill.description}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button type="button" onClick={() => open(skill.path)}
            className={`btn-secondary h-10 md:h-8 px-4 text-sm inline-flex items-center gap-1 cursor-pointer ${skill.enabled ? '' : 'opacity-50 hover:opacity-100 focus-visible:opacity-100'}`}>
            <Eye className="h-3.5 w-3.5" />查看指令
          </button>
          <button type="button" role="switch" aria-checked={skill.enabled} aria-label={`启用技能 ${title}`}
            disabled={pending} aria-busy={pending} onClick={() => void changeEnabled()}
            className="btn-tactile min-h-10 px-1 cursor-pointer disabled:cursor-wait disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]">
            <span aria-hidden="true" className={`relative block h-7 w-12 rounded-full border transition-colors ${
              skill.enabled ? 'border-transparent bg-[var(--text-primary)]' : 'border-[var(--text-secondary)] bg-[var(--bg-soft)]'
            }`}>
              <span data-switch-thumb="" className={`absolute left-1 top-1/2 h-5 w-5 -translate-y-1/2 rounded-full transition-transform motion-reduce:transition-none ${
                skill.enabled ? 'translate-x-5 bg-[var(--bg-canvas)]' : 'bg-[var(--text-secondary)]'
              }`} />
            </span>
          </button>
        </div>
      </div>
      {error !== null && <ErrorDetails key={error} raw={error} fallback="未能切换技能，请稍后重试。" />}
    </div>
  );
}

export function VaultSkills({ skills, loading, open, toggle }: {
  skills: SkillMeta[];
  loading: boolean;
  open: (path: string) => void;
  toggle: (skill: SkillMeta) => Promise<void>;
}) {
  if (loading) return <div className="space-y-3" aria-label="正在加载技能">
    <div className="skeleton h-20 rounded-[var(--radius-card)]" />
    <div className="skeleton h-20 rounded-[var(--radius-card)]" />
  </div>;

  return (
    <div data-mobile-solid-list="true" className="space-y-4">
      {(['ops', 'pet'] as const).map((persona) => {
        const items = skills.filter((skill) => skill.path.startsWith(`skills/${persona}/`));
        if (!items.length) return null;
        return (
          <section key={persona} className="space-y-3">
            <h3 className="text-base font-bold text-[var(--text-primary)]">{persona === 'ops' ? '酷酷' : '抠抠'}</h3>
            {items.map((skill) => <SkillRow key={skill.path} skill={skill} open={open} toggle={toggle} />)}
          </section>
        );
      })}
    </div>
  );
}
