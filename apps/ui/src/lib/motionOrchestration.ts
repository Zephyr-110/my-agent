import { useEffect, useState } from 'react';
import { usePrefersReducedMotion } from './mediaHooks';
import type { TabKey } from './routes';
import type { AppTheme } from './theme';

/**
 * Canonical sidebar / bottom-nav order used to compute directional page slides.
 * Moving to a higher index slides in from +8px ('forward'); lower index from -8px ('backward').
 */
export const NAV_TAB_ORDER: readonly TabKey[] = [
  'chat',
  'pet',
  'approvals',
  'vault',
  'ops',
  'settings',
] as const;

export type PageSlideDirection = 'forward' | 'backward' | 'none';

export function computeTabDirection(prev: TabKey, next: TabKey): PageSlideDirection {
  if (prev === next) return 'none';
  const prevIdx = NAV_TAB_ORDER.indexOf(prev);
  const nextIdx = NAV_TAB_ORDER.indexOf(next);
  if (prevIdx === -1 || nextIdx === -1) return 'none';
  return nextIdx > prevIdx ? 'forward' : 'backward';
}

/**
 * Tracks directional page-switch choreography & first-enter stagger window.
 * Clears `enteringTab` once the initial stagger window finishes so in-page
 * polling/mutations never replay page-enter animations.
 */
export function usePageNavigationMotion(tab: TabKey) {
  const reducedMotion = usePrefersReducedMotion();
  const [state, setState] = useState<{
    prevTab: TabKey;
    direction: PageSlideDirection;
    enteringTab: TabKey | null;
    seq: number;
  }>({
    prevTab: tab,
    direction: 'none',
    enteringTab: null,
    seq: 0,
  });

  if (state.prevTab !== tab) {
    const dir = reducedMotion ? 'none' : computeTabDirection(state.prevTab, tab);
    setState({
      prevTab: tab,
      direction: dir,
      enteringTab: reducedMotion ? null : tab,
      seq: state.seq + 1,
    });
  }

  useEffect(() => {
    if (!state.enteringTab) return;
    const timer = window.setTimeout(() => {
      setState((cur) => (cur.enteringTab ? { ...cur, enteringTab: null } : cur));
    }, 480);
    return () => window.clearTimeout(timer);
  }, [state.enteringTab, state.seq]);

  return {
    direction: reducedMotion ? ('none' as const) : state.direction,
    enteringTab: reducedMotion ? null : state.enteringTab,
  };
}

/**
 * Interruptible enter/exit presence hook for drawers and centered modals.
 * Keeps the element mounted during the reverse exit animation and immediately
 * cancels exit if re-opened mid-transition.
 */
export function useAnimatedPresence(open: boolean, exitMs = 240) {
  const reducedMotion = usePrefersReducedMotion();
  const [mounted, setMounted] = useState(open);

  if (open && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    if (open || !mounted) return;
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, reducedMotion ? 0 : exitMs);
    return () => window.clearTimeout(timer);
  }, [exitMs, mounted, open, reducedMotion]);

  return {
    mounted: open || mounted,
    stage: open ? ('enter' as const) : ('exit' as const),
  };
}

/**
 * Coordinates the 300ms Ops <-> Pet persona mode-switch choreography:
 * keeps the outgoing background scene mounted for crossfade, tags the root shell
 * for smooth surface theme transition, and triggers a brand/avatar handover pop.
 */
export function usePersonaSwitchMotion(theme: AppTheme, durationMs = 300) {
  const reducedMotion = usePrefersReducedMotion();
  const [state, setState] = useState<{
    prevTheme: AppTheme;
    switching: boolean;
    outgoingTheme: AppTheme | null;
    switchSeq: number;
  }>({
    prevTheme: theme,
    switching: false,
    outgoingTheme: null,
    switchSeq: 0,
  });

  if (state.prevTheme !== theme) {
    setState({
      prevTheme: theme,
      switching: !reducedMotion,
      outgoingTheme: reducedMotion ? null : state.prevTheme,
      switchSeq: state.switchSeq + 1,
    });
  }

  useEffect(() => {
    if (!state.switching) return;
    const timer = window.setTimeout(() => {
      setState((cur) =>
        cur.switching ? { ...cur, switching: false, outgoingTheme: null } : cur
      );
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [durationMs, state.switching, state.switchSeq]);

  return {
    switching: reducedMotion ? false : state.switching,
    outgoingTheme: reducedMotion ? null : state.outgoingTheme,
    switchSeq: state.switchSeq,
  };
}
