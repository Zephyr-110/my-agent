import { type RefObject, useEffect, useState } from 'react';
import { usePrefersReducedMotion } from './mediaHooks';
import { LIST_STEP_MS, PANEL_MS } from './motionTimings';

const EMPTY_SLOTS = new Map<string, number>();

/**
 * Strict anti-replay list stagger tracker keyed by stable item IDs.
 * - First mount / newly arrived items get stagger slot 0..(cap - 1).
 * - Items already rendered once are recorded in `seen` and never animate again
 *   during 30s polling refreshes, approval signals, or filter re-sorts.
 */
export function useOnceSeenStagger(
  ids: readonly string[],
  enabled = true,
  cap = 6
): Map<string, number> {
  const reducedMotion = usePrefersReducedMotion();
  const idsKey = enabled ? ids.join('\u001f') : '';
  const [tracker, setTracker] = useState<{
    lastKey: string;
    seen: Set<string>;
    freshSlots: Map<string, number>;
    batchSeq: number;
  }>(() => ({
    lastKey: '',
    seen: new Set(),
    freshSlots: EMPTY_SLOTS,
    batchSeq: 0,
  }));

  if (enabled && tracker.lastKey !== idsKey) {
    const nextSeen = new Set(tracker.seen);
    const nextFresh = new Map<string, number>();
    let slot = 0;
    for (const id of ids) {
      if (!nextSeen.has(id)) {
        nextSeen.add(id);
        if (!reducedMotion && slot < cap) {
          nextFresh.set(id, slot);
        }
        slot += 1;
      }
    }
    setTracker({
      lastKey: idsKey,
      seen: nextSeen,
      freshSlots: nextFresh.size > 0 ? nextFresh : EMPTY_SLOTS,
      batchSeq: tracker.batchSeq + 1,
    });
  }

  useEffect(() => {
    if (tracker.freshSlots.size === 0) return;
    const clearMs = (tracker.freshSlots.size - 1) * LIST_STEP_MS + PANEL_MS;
    const timer = window.setTimeout(() => {
      setTracker((cur) => (cur.freshSlots.size > 0 ? { ...cur, freshSlots: EMPTY_SLOTS } : cur));
    }, clearMs);
    return () => window.clearTimeout(timer);
  }, [tracker.batchSeq, tracker.freshSlots.size]);

  return enabled && !reducedMotion && cap > 0 ? tracker.freshSlots : EMPTY_SLOTS;
}

export type ScrollFadeEdges = 'none' | 'top' | 'bottom' | 'both';

/**
 * Measures overflow on scrollable list panes and sets subtle edge-fade state
 * only when content actually extends past the top and/or bottom viewport edge.
 */
export function useScrollEdgeFade(
  ref: RefObject<HTMLElement | null>,
  depsKey: string | number = 0
): ScrollFadeEdges {
  const [edges, setEdges] = useState<ScrollFadeEdges>('none');

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const compute = () => {
      const overflowY = el.scrollHeight - el.clientHeight;
      if (overflowY <= 8) {
        setEdges((prev) => (prev === 'none' ? prev : 'none'));
        return;
      }
      const hasTop = el.scrollTop > 4;
      const hasBottom = overflowY - el.scrollTop > 4;
      const next: ScrollFadeEdges =
        hasTop && hasBottom ? 'both' : hasTop ? 'top' : hasBottom ? 'bottom' : 'none';
      setEdges((prev) => (prev === next ? prev : next));
    };

    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    el.addEventListener('scroll', compute, { passive: true });
    window.addEventListener('resize', compute);
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', compute);
      window.removeEventListener('resize', compute);
    };
  }, [depsKey, ref]);

  return edges;
}

/**
 * Frame-by-frame smooth bottom follower for live streaming replies.
 * Uses requestAnimationFrame `scrollTop` interpolation (zero `scrollIntoView` / `behavior: smooth`)
 * so streaming growth glides cleanly without stealing scroll when the user scrolls up.
 */
export function createSmoothBottomFollower() {
  let rafId: number | null = null;

  const cancel = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const chase = (getContainer: () => HTMLElement | null, shouldContinue: () => boolean) => {
    if (rafId !== null) return;
    const step = () => {
      rafId = null;
      const el = getContainer();
      if (!el || !shouldContinue()) return;
      const target = Math.max(0, el.scrollHeight - el.clientHeight);
      const diff = target - el.scrollTop;
      if (diff <= 1.5) {
        el.scrollTop = target;
        return;
      }
      // Exponential ease-out chase: crisp ~28% per frame with 1.5px minimum progress
      el.scrollTop += Math.max(1.5, diff * 0.28);
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
  };

  return { chase, cancel };
}
