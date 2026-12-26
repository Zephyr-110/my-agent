import { CONTROL_MS, PANEL_EXIT_MS, PANEL_MS } from './motionTimings.ts';

export const SYSTEM_BACK_EDGE_PX = 24;
export const SWIPE_LOCK_START_PX = 8;
export const SWIPE_LOCK_AXIS_RATIO = 1.2;
export const SWIPE_VERTICAL_CANCEL_PX = 12;
export const FLICK_SPEED_PX_MS = 0.5;

export interface SwipePoint {
  x: number;
  y: number;
}

export type SwipeDirection = 'open' | 'close';
export type SwipeAxisLock = 'undecided' | 'horizontal' | 'vertical';

export interface SwipeTrackerState {
  start: SwipePoint;
  lock: SwipeAxisLock;
  lockOrigin: SwipePoint | null;
}

/** Full-screen right-swipe open, reserving the leftmost 24px for OS back gestures. */
export function isDrawerOpenSwipeStart(clientX: number): boolean {
  return clientX >= SYSTEM_BACK_EDGE_PX;
}

export function createSwipeTracker(point: SwipePoint): SwipeTrackerState {
  return { start: point, lock: 'undecided', lockOrigin: null };
}

/**
 * Axis-locking horizontal swipe evaluator:
 * 1) Once movement in the target horizontal direction reaches `SWIPE_LOCK_START_PX`
 *    and `|dx| > |dy| * SWIPE_LOCK_AXIS_RATIO`, lock axis to `horizontal` and anchor
 *    `lockOrigin` at the lock point so subsequent displacement starts smoothly from 0
 *    without an 8px dead-zone jump. Later vertical thumb drift never cancels the swipe.
 * 2) Only cancel when vertical movement clearly dominates (`|dy| >= SWIPE_VERTICAL_CANCEL_PX`
 *    and `|dy| > |dx| * SWIPE_LOCK_AXIS_RATIO`), protecting vertical list scrolling.
 * 3) Locking only starts tracking. The release position and speed decide where to settle.
 */
export function advanceHorizontalSwipe(
  state: SwipeTrackerState,
  current: SwipePoint,
  direction: SwipeDirection
): SwipeTrackerState {
  if (state.lock !== 'undecided') return state;

  const rawDx = current.x - state.start.x;
  const absDx = Math.abs(rawDx);
  const absDy = Math.abs(current.y - state.start.y);
  const directionalDx = direction === 'open' ? rawDx : -rawDx;
  if (directionalDx >= SWIPE_LOCK_START_PX && absDx > absDy * SWIPE_LOCK_AXIS_RATIO) {
    return { ...state, lock: 'horizontal', lockOrigin: current };
  }
  if (absDy >= SWIPE_VERTICAL_CANCEL_PX && absDy > absDx * SWIPE_LOCK_AXIS_RATIO) {
    return { ...state, lock: 'vertical' };
  }
  return state;
}

/** Horizontal displacement measured from the lock point so locking produces 0px visual jump. */
export function swipeDisplacementX(state: SwipeTrackerState, currentX: number): number {
  if (state.lock !== 'horizontal' || !state.lockOrigin) return 0;
  return currentX - state.lockOrigin.x;
}

export function drawerProgress(startProgress: number, dx: number, panelWidth: number): number {
  return Math.min(1, Math.max(0, startProgress + dx / panelWidth));
}

export function settleDrawer(progress: number, velocity: number): boolean {
  return Math.abs(velocity) >= FLICK_SPEED_PX_MS ? velocity > 0 : progress >= 0.5;
}

/** Only the remaining travel is animated. Never extend the drawer's exit lifetime. */
export function drawerSettleMs(progress: number, opening: boolean, velocity: number) {
  const distance = opening ? 1 - progress : progress;
  const limit = opening ? PANEL_MS : PANEL_EXIT_MS;
  const speed = Math.min(1, Math.abs(velocity));
  return Math.round(CONTROL_MS + (limit - CONTROL_MS) * Math.sqrt(distance) * (1 - speed * 0.75));
}

// Use the last part of the gesture so a reversal wins and a pause cancels a flick.
export function createVelocityTracker() {
  const samples: { x: number; time: number }[] = [];
  let velocity = 0;
  return (x: number, time: number) => {
    // touchend repeats the final position, sometimes several frames later.
    const last = samples.at(-1);
    if (last && last.x === x) return time - last.time < 100 ? velocity : 0;
    while (samples.length && time - samples[0]!.time > 100) samples.shift();
    samples.push({ x, time });
    const first = samples[0]!;
    velocity = (x - first.x) / Math.max(16, time - first.time);
    return velocity;
  };
}

export function edgeStretch(pull: number): number {
  return 36 * Math.tanh(pull / 100);
}
