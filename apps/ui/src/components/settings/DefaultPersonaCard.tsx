import { useState } from 'react';
import { Check, Sparkles, UserCheck } from 'lucide-react';
import {
  clearStoredDefaultPersona,
  DEFAULT_PERSONA_OPTIONS,
  type DefaultPersonaMode,
  getExplicitDefaultPersona,
  getPetStateBackgroundOption,
  PET_STATE_BACKGROUND_OPTIONS,
  type PetStateBackgroundMode,
} from '../../lib/petStateBackground';

interface DefaultPersonaCardProps {
  defaultPersona: DefaultPersonaMode;
  onDefaultPersonaChange: (next: DefaultPersonaMode) => void;
  petStateBgMode: PetStateBackgroundMode;
  onPetStateBgModeChange: (next: PetStateBackgroundMode) => void;
}

/**
 * Settings -> Appearance cards for:
 * 1. Default Persona (`酷酷` / `抠抠`) applied when entering Home after login (localStorage persisted; defaults to `酷酷`).
 * 2. Koukou Animated State Background mode (`动态场景` / `静态背景`, localStorage persisted).
 */
export function DefaultPersonaCard({
  defaultPersona,
  onDefaultPersonaChange,
  petStateBgMode,
  onPetStateBgModeChange,
}: DefaultPersonaCardProps) {
  const [explicitPinned, setExplicitPinned] = useState<DefaultPersonaMode | null>(() =>
    getExplicitDefaultPersona()
  );
  const effectivePinned = explicitPinned ? defaultPersona : null;
  const currentPersonaLabel = effectivePinned
    ? (DEFAULT_PERSONA_OPTIONS.find((opt) => opt.id === effectivePinned)?.name ?? '酷酷（默认）')
    : '跟随上次人格';
  const currentPetBgModeLabel = getPetStateBackgroundOption(petStateBgMode).name;

  return (
    <div className="space-y-4">
      {/* Default Persona Selector (酷酷 / 抠抠) */}
      <div
        data-default-persona-card="true"
        className="muse-card p-[var(--density-card-pad)] space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                <UserCheck className="h-4 w-4 text-[var(--primary)]" />
                默认人格
              </span>
              <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
                登录后落点
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed">
              选择登录后进入主页时固定展示的人格与场景；未指定时默认记住上次使用的人格（首次登录为「酷酷」）。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-mono px-2.5 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
              当前：{currentPersonaLabel}
            </span>
            {effectivePinned && (
              <button
                type="button"
                onClick={() => {
                  clearStoredDefaultPersona();
                  setExplicitPinned(null);
                }}
                className="btn-secondary h-7 px-2.5 text-[11px] cursor-pointer"
              >
                跟随上次
              </button>
            )}
          </div>
        </div>

        <div
          role="radiogroup"
          aria-label="默认人格"
          className="grid grid-cols-1 sm:grid-cols-2 gap-3"
        >
          {DEFAULT_PERSONA_OPTIONS.map((opt) => {
            const active = effectivePinned === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-default-persona-option={opt.id}
                onClick={() => {
                  setExplicitPinned(opt.id);
                  onDefaultPersonaChange(opt.id);
                }}
                className={`btn-tactile text-left rounded-[var(--radius-card)] border p-3 cursor-pointer flex items-start justify-between gap-3 ${
                  active
                    ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/25 bg-[var(--bg-card)]'
                    : 'border-[var(--border)] hover:border-[var(--border-strong)] bg-[var(--bg-soft)]'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-[var(--text-primary)]">
                      {opt.name}
                    </span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
                      {opt.badge}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-snug">
                    {opt.description}
                  </p>
                </div>
                {active && (
                  <span className="h-5 w-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center shrink-0 mt-0.5">
                    <Check className="h-3 w-3" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Koukou Animated State Background Switch */}
      <div
        data-pet-state-bg-card="true"
        className="muse-card p-[var(--density-card-pad)] space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-[var(--primary)]" />
                抠抠动态场景
              </span>
              <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
                宠物归属
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-1.5 leading-relaxed">
              宠物面使用默认背景时，跟随思考、写日记、举稿待审、开心、休眠等真实状态播放抠抠动画；若选择了自定义背景或开启省流量/减弱动效，自动回退静态展示。
            </p>
          </div>
          <span className="text-[11px] font-mono px-2.5 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)] shrink-0">
            当前：{currentPetBgModeLabel}
          </span>
        </div>

        <div
          role="radiogroup"
          aria-label="抠抠动态场景选择"
          className="grid grid-cols-1 sm:grid-cols-2 gap-3"
        >
          {PET_STATE_BACKGROUND_OPTIONS.map((opt) => {
            const active = petStateBgMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-pet-state-bg-option={opt.id}
                onClick={() => onPetStateBgModeChange(opt.id)}
                className={`btn-tactile text-left rounded-[var(--radius-card)] border p-3 cursor-pointer flex items-start justify-between gap-3 ${
                  active
                    ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/25 bg-[var(--bg-card)]'
                    : 'border-[var(--border)] hover:border-[var(--border-strong)] bg-[var(--bg-soft)]'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-bold text-[var(--text-primary)]">{opt.name}</div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-snug">
                    {opt.description}
                  </p>
                </div>
                {active && (
                  <span className="h-5 w-5 rounded-full bg-[var(--primary)] text-[var(--primary-fg)] flex items-center justify-center shrink-0 mt-0.5">
                    <Check className="h-3 w-3" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
