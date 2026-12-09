export const LEFT_EDGE_ZONE_PX = 28;
export const SWIPE_OPEN_MIN_DX_PX = 48;
export const SWIPE_CLOSE_MIN_DX_PX = 48;
export const SWIPE_HORIZONTAL_RATIO = 1.25;
export const SWIPE_VERTICAL_CANCEL_PX = 28;

export interface SwipePoint {
  x: number;
  y: number;
}

export function isLeftEdgeSwipeStart(clientX: number): boolean {
  return clientX >= 0 && clientX <= LEFT_EDGE_ZONE_PX;
}

export function shouldCancelHorizontalSwipe(start: SwipePoint, current: SwipePoint): boolean {
  const dx = Math.abs(current.x - start.x);
  const dy = Math.abs(current.y - start.y);
  return dy > SWIPE_VERTICAL_CANCEL_PX && dy > dx;
}

export function shouldOpenSidebarOnSwipe(start: SwipePoint, current: SwipePoint): boolean {
  const dx = current.x - start.x;
  const dy = Math.abs(current.y - start.y);
  return dx >= SWIPE_OPEN_MIN_DX_PX && dx > dy * SWIPE_HORIZONTAL_RATIO;
}

export function shouldCloseSidebarOnSwipe(start: SwipePoint, current: SwipePoint): boolean {
  const dx = start.x - current.x;
  const dy = Math.abs(current.y - start.y);
  return dx >= SWIPE_CLOSE_MIN_DX_PX && dx > dy * SWIPE_HORIZONTAL_RATIO;
}
