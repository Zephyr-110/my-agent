import { useRef, useState, type PointerEvent } from 'react';
import { ArrowLeftRight, Check, ChevronDown, Layers } from 'lucide-react';
import { usePrefersReducedMotion } from '../../lib/mediaHooks';
import { getSwitchStyle, resolveMotion, saveSwitchStyle, SWITCH_MOTIONS, type SwitchStyle } from '../../lib/switchMotion';
import { useSwitchMotion } from '../../lib/useSwitchMotion';
import { platform } from '../../platform/index.ts';
import { PetAvatar } from '../PetAvatar';

export function SwitchMotionSettings() {
  const [style, setStyle] = useState(getSwitchStyle);
  const [pet, setPet] = useState(false);
  const preview = useRef<HTMLSpanElement>(null);
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const reduced = usePrefersReducedMotion();
  const selected = resolveMotion(style);
  useSwitchMotion(preview, pet ? 'pet' : 'ops', Number(pet), true, style);

  function play(next: SwitchStyle) {
    if (next !== style) {
      saveSwitchStyle(next);
      setStyle(next);
    }
    platform.selectionFeedback?.();
    setPet(value => !value);
  }

  function endSwipe(event: PointerEvent<HTMLButtonElement>) {
    const origin = start.current;
    if (!origin || origin.id !== event.pointerId) return;
    start.current = null;
    const dx = Math.abs(event.clientX - origin.x);
    if (dx < 24 || dx < Math.abs(event.clientY - origin.y) * 1.3) return;
    swiped.current = true;
    play(style);
  }

  return (
    <details className="muse-card group p-[var(--density-card-pad)]" data-motion-settings="">
      <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm">
        <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
          <Layers className="h-4 w-4 text-[var(--primary)]" />切换动效
        </span>
        <span className="inline-flex items-center gap-2 text-[var(--text-secondary)]">
          <span aria-live="polite">{selected.label} · {reduced ? '已减少动态' : selected.ms + ' ms'}</span>
          <ChevronDown className="h-4 w-4 group-open:rotate-180 motion-safe:transition-transform" />
        </span>
      </summary>

      <div className="pt-3 space-y-3">
        <button
          type="button"
          data-motion-preview=""
          data-no-press=""
          aria-label="点击或左右滑动，预览酷酷与抠抠切换"
          className="block w-full touch-pan-y select-none cursor-pointer overflow-hidden rounded-[var(--radius-card)] bg-[var(--bg-soft)]"
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return;
            swiped.current = false;
            start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerCancel={() => { start.current = null; }}
          onPointerUp={endSwipe}
          onClick={event => {
            if (event.detail === 0 || !swiped.current) play(style);
            swiped.current = false;
          }}
        >
          <span
            ref={preview}
            data-theme={pet ? 'pet' : 'ops'}
            className="flex items-center gap-3 px-4 py-3 text-left bg-[var(--bg-card)] text-[var(--text-primary)] pointer-events-none"
          >
            <PetAvatar persona={pet ? 'pet' : 'ops'} variant="badge" size="md" interactive={false} animated={false} />
            <span className="flex-1 min-w-0 text-sm">
              <span className="block font-medium">{pet ? '抠抠' : '酷酷'}</span>
              <span className="text-xs text-[var(--text-secondary)]">{pet ? '今天过得怎么样？' : '随时待命，准备巡检。'}</span>
            </span>
            <ArrowLeftRight aria-hidden="true" className="h-4 w-4 shrink-0" />
          </span>
        </button>
        <div role="group" aria-label="切换动效样式" className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
          {SWITCH_MOTIONS.map(choice => {
            const active = choice.id === style;
            return (
              <button
                key={choice.id}
                type="button"
                data-motion-choice={choice.id}
                aria-pressed={active}
                onClick={() => play(choice.id)}
                className={`btn-tactile min-h-11 md:min-h-9 rounded-[var(--radius-control)] cursor-pointer inline-flex items-center justify-center gap-1 text-sm border ${
                  active ? 'border-[var(--primary-border)] bg-[var(--bg-active-pill)] text-[var(--text-active-pill)]'
                    : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
                }`}
              >
                {active && <Check aria-hidden="true" className="h-3 w-3" />}
                {choice.label}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-[var(--text-secondary)]">
          {reduced ? '系统已开启减少动态效果。选择会保留，关闭后生效。'
            : '点按或左右滑动上方预览。选择会保存在本机，用于会话、后台栏目和登录方式切换。'}
        </p>
      </div>
    </details>
  );
}
