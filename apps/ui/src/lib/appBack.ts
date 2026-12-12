import { useLayoutEffect, useRef } from 'react';
import { platform } from '../platform/index.ts';
import { decideBackNavigation, type HistoryDepthState } from './navigationHistory.ts';

interface BackRoute {
  history: { current: HistoryDepthState };
  atHome: boolean;
  goHome: () => void;
}

let route: BackRoute | undefined;
const overlays = new Set<() => void>();

export function registerBackRoute(current: BackRoute) {
  route = current;
  return () => { if (route === current) route = undefined; };
}

export function registerBackOverlay(close: () => void) {
  overlays.add(close);
  return () => { overlays.delete(close); };
}

export function useBackRoute(history: BackRoute['history'], atHome: boolean, goHome: () => void) {
  useLayoutEffect(() => registerBackRoute({ history, atHome, goHome }), [history, atHome, goHome]);
}

export function useBackOverlay(open: boolean, close: () => void) {
  const callback = useRef(close);
  useLayoutEffect(() => { callback.current = close; });
  useLayoutEffect(() => {
    if (!open) return;
    return registerBackOverlay(() => callback.current());
  }, [open]);
}

export function handleAppBack() {
  const dismiss = Array.from(overlays).at(-1);
  if (dismiss) dismiss();
  else backFromCurrentPage();
}

export function backFromCurrentPage() {
  if (route && decideBackNavigation(route.history.current) === 'history-back') window.history.back();
  else if (route && !route.atHome) route.goHome();
  else platform.exitOrMinimize();
}
