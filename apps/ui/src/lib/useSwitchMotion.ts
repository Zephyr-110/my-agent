import { useLayoutEffect, useRef, type RefObject } from 'react';
import { playSwitchMotion, type SwitchStyle } from './switchMotion';
import { usePrefersReducedMotion } from './mediaHooks';

/** Animate the committed destination, never replay on first load, polling or background navigation. */
export function useSwitchMotion(
  target: RefObject<HTMLElement | null>,
  key: string | null,
  order: number,
  enabled: boolean,
  style?: SwitchStyle,
) {
  const reduced = usePrefersReducedMotion();
  const last = useRef<{ key: string; order: number } | null>(null);
  useLayoutEffect(() => {
    // A null key denotes pending content. Keep the last visible position through a loading state.
    if (key === null) return;
    const prev = last.current;
    last.current = { key, order };
    if (!prev || prev.key === key || !enabled || reduced) return;
    const animation = playSwitchMotion(target.current, order < prev.order ? -1 : 1, style);
    return () => {
      if (animation?.playState === 'running') animation.cancel();
    };
  }, [target, key, order, enabled, reduced, style]);
}
