import { platform } from '../../platform/index.ts';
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
    <div role="group" aria-label="切换对话对象" data-persona-composer-switch="true" data-mode={currentMode} title="切换对话对象（Alt + S）" className="relative isolate inline-flex items-center rounded-[var(--radius-control)] bg-[var(--bg-soft)] p-1 shrink-0">
      {personas.map(({ mode, name, Icon }) => (
        <button
          key={mode} type="button" data-persona-switch={mode} aria-pressed={currentMode === mode}
          onClick={() => {
            if (currentMode !== mode) platform.selectionFeedback?.();
            void onSwitch(mode);
          }}
          className={`h-8 md:h-7 px-2 rounded-[var(--radius-control)] text-sm inline-flex items-center gap-1 cursor-pointer ${
            currentMode === mode
              ? 'text-[var(--text-active-pill)] font-medium'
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
