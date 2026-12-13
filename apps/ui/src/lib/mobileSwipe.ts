export const LEFT_EDGE_ZONE_PX = 28;
export const SWIPE_LOCK_START_PX = 12;
export const SWIPE_LOCK_AXIS_RATIO = 1.2;
export const SWIPE_VERTICAL_CANCEL_PX = 16;
export const SWIPE_OPEN_MIN_DX_PX = 48;
export const SWIPE_CLOSE_MIN_DX_PX = 48;

export interface SwipePoint {
  x: number;
  y: number;
}

export type SwipeDirection = 'open' | 'close';
export type SwipeAxisLock = 'undecided' | 'horizontal' | 'vertical';
export type SwipeStepAction = 'none' | 'trigger' | 'cancel';

export interface SwipeTrackerState {
  start: SwipePoint;
  lock: SwipeAxisLock;
}

export function isLeftEdgeSwipeStart(clientX: number): boolean {
  return clientX >= 0 && clientX <= LEFT_EDGE_ZONE_PX;
}

export function createSwipeTracker(point: SwipePoint): SwipeTrackerState {
  return { start: point, lock: 'undecided' };
}

/**
 * Axis-locking horizontal swipe evaluator:
 * 1) Once movement in the target horizontal direction reaches `SWIPE_LOCK_START_PX`
 *    and `|dx| > |dy| * SWIPE_LOCK_AXIS_RATIO`, lock axis to `horizontal` so later
 *    vertical thumb drift never cancels the swipe.
 * 2) Only cancel when vertical movement clearly dominates (`|dy| >= SWIPE_VERTICAL_CANCEL_PX`
 *    and `|dy| > |dx| * SWIPE_LOCK_AXIS_RATIO`), protecting vertical list scrolling.
 * 3) Trigger open/close once locked horizontally and directional distance reaches 48px.
 */
export function advanceHorizontalSwipe(
  state: SwipeTrackerState,
  current: SwipePoint,
  direction: SwipeDirection
): { state: SwipeTrackerState; action: SwipeStepAction } {
  if (state.lock === 'vertical') {
    return { state, action: 'cancel' };
  }

  const rawDx = current.x - state.start.x;
  const absDx = Math.abs(rawDx);
  const absDy = Math.abs(current.y - state.start.y);
  const directionalDx = direction === 'open' ? rawDx : -rawDx;
  const minDx = direction === 'open' ? SWIPE_OPEN_MIN_DX_PX : SWIPE_CLOSE_MIN_DX_PX;

  let nextLock: SwipeAxisLock = state.lock;

  if (nextLock === 'undecided') {
    if (directionalDx >= SWIPE_LOCK_START_PX && absDx > absDy * SWIPE_LOCK_AXIS_RATIO) {
      nextLock = 'horizontal';
    } else if (absDy >= SWIPE_VERTICAL_CANCEL_PX && absDy > absDx * SWIPE_LOCK_AXIS_RATIO) {
      return { state: { ...state, lock: 'vertical' }, action: 'cancel' };
    }
  }

  const nextState: SwipeTrackerState = nextLock === state.lock ? state : { ...state, lock: nextLock };

  if (nextLock === 'horizontal' && directionalDx >= minDx) {
    return { state: nextState, action: 'trigger' };
  }

  return { state: nextState, action: 'none' };
}

/** Progress is visual only. Commit the final axis-locked swipe on release, never mid-drag. */
export function drawerProgress(open: boolean, dx: number, panelWidth: number): number {
  return Math.min(1, Math.max(0, (open ? 1 : 0) + dx / panelWidth));
}

export function edgeStretch(pull: number): number {
  return 36 * Math.tanh(pull / 100);
}
