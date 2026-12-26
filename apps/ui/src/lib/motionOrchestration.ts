import { useCallback, useEffect, useState, type TransitionEvent } from 'react';
import { usePrefersReducedMotion } from './mediaHooks';
import type { TabKey } from './routes';
import type { AppTheme } from './theme';
import { CONTROL_MS, PANEL_EXIT_MS, PERSONA_SCENE_MS, REDUCED_MOTION_MS, SCENE_MS } from './motionTimings';

// Decide once per navigation. Finishing the camera or clearing approval focus
// must never start a delayed pane entrance.
export function usePageNavigationMotion(tab: TabKey, skipMotion: boolean) {
  const reducedMotion = usePrefersReducedMotion();
  const [state, setState] = useState({ tab, entering: false });
  const canEnter = !skipMotion;
  if (state.tab !== tab || (state.entering && !canEnter)) {
    setState({ tab, entering: canEnter });
  }

  useEffect(() => {
    if (!state.entering) return;
    // The sixth and final block starts 180ms after the 240ms pane entrance begins.
    const timer = window.setTimeout(() => setState({ tab, entering: false }), reducedMotion ? REDUCED_MOTION_MS : SCENE_MS);
    return () => window.clearTimeout(timer);
  }, [reducedMotion, state.entering, tab]);

  return state.entering ? tab : null;
}

/**
 * Interruptible enter/exit presence hook for drawers and centered modals.
 * Keeps the element mounted during the reverse exit animation and immediately
 * cancels exit if re-opened mid-transition.
 */
export function useAnimatedPresence(open: boolean, exitProperty?: string) {
  const reducedMotion = usePrefersReducedMotion();
  const [mounted, setMounted] = useState(open);

  if (open && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    if (open || !mounted) return;
    // A CSS transition may start a frame after this effect, or not run if already at rest.
    const duration = reducedMotion ? REDUCED_MOTION_MS : PANEL_EXIT_MS;
    const fallback = exitProperty && !reducedMotion ? duration + CONTROL_MS : duration;
    const timer = window.setTimeout(() => setMounted(false), fallback);
    return () => window.clearTimeout(timer);
  }, [mounted, open, reducedMotion, exitProperty]);

  function onTransitionEnd(event: TransitionEvent<HTMLElement>) {
    if (!open && event.currentTarget === event.target && event.propertyName === exitProperty) {
      setMounted(false);
    }
  }

  return {
    mounted: open || mounted,
    onTransitionEnd,
    stage: open ? ('enter' as const) : ('exit' as const),
  };
}

/**
 * Coordinates the Ops <-> Pet persona mode-switch choreography:
 * keeps the outgoing background scene mounted for crossfade, tags the root shell
 * for smooth surface theme transition, and triggers a brand/avatar handover pop.
 */
export function usePersonaSwitchMotion(theme: AppTheme, skipMotion: boolean) {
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

  const canSwitch = !skipMotion;
  if (state.prevTheme !== theme || (state.switching && !canSwitch)) {
    setState({
      prevTheme: theme,
      switching: canSwitch,
      outgoingTheme: canSwitch ? state.prevTheme : null,
      switchSeq: state.switchSeq + 1,
    });
  }

  const finish = useCallback(() => {
    setState((cur) => cur.switching && cur.switchSeq === state.switchSeq
      ? { ...cur, switching: false, outgoingTheme: null }
      : cur);
  }, [state.switchSeq]);

  useEffect(() => {
    if (!state.switching) return;
    // The CSS timeline starts at paint. The timer is only a fallback for hidden/cancelled layers.
    const duration = reducedMotion ? REDUCED_MOTION_MS : PERSONA_SCENE_MS;
    const timer = window.setTimeout(finish, duration + SCENE_MS);
    return () => window.clearTimeout(timer);
  }, [reducedMotion, state.switching, finish]);

  return {
    switching: state.switching,
    outgoingTheme: state.outgoingTheme,
    finish,
  };
}
