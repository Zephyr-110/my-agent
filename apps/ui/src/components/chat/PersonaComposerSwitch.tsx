import { Cpu, Sparkles } from 'lucide-react';

const personas = [
  { mode: 'main', name: '酷酷', Icon: Cpu },
  { mode: 'pet', name: '抠抠', Icon: Sparkles },
] as const;

export function PersonaComposerSwitch({ currentMode, onSwitch }: {
  currentMode: 'main' | 'pet';
  onSwitch: (mode: 'main' | 'pet') => Promise<void>;
}) {
  return (
    <div role="group" aria-label="切换对话对象" data-persona-composer-switch="true" title="切换对话对象（Alt + S）" className="ops-chat-pill inline-flex items-center rounded-[var(--radius-pill)] bg-[var(--bg-soft)] border border-[var(--border)] p-0.5 shrink-0">
      {personas.map(({ mode, name, Icon }) => (
        <button
          key={mode} type="button" data-persona-switch={mode} aria-pressed={currentMode === mode}
          onClick={() => void onSwitch(mode)}
          className={`ops-chat-pill h-8 md:h-7 px-2.5 rounded-[var(--radius-pill)] text-[11.5px] inline-flex items-center gap-1 cursor-pointer ${
            currentMode === mode
              ? 'bg-[var(--bg-active-pill)] text-[var(--text-active-pill)] font-semibold'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
          }`}
        >
          <Icon className="h-3 w-3 shrink-0" />
          <span>{name}</span>
        </button>
      ))}
    </div>
  );
}
