import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  advanceHorizontalSwipe, createSwipeTracker, createVelocityTracker, drawerProgress, edgeStretch,
  isLeftEdgeSwipeStart, settleDrawer, type SwipeTrackerState,
} from './mobileSwipe';

function ownsHorizontalGesture(target: Element) {
  if (target.closest('input, textarea, select, [contenteditable], dialog, [role="slider"]')) return true;
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) {
      return true;
    }
  }
  return false;
}

export function useMobileDrawerDrag(
  open: boolean,
  enabled: boolean,
  onOpenChange: (open: boolean) => void,
  listRef: RefObject<HTMLDivElement | null>
) {
  const layer = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const root = layer.current!;
    let tracker: SwipeTrackerState | null = null;
    let list: HTMLDivElement | null = null;
    let lastY = 0;
    let pull = 0;
    let width = 0;
    let startProgress = 0;
    let sampleVelocity = createVelocityTracker();
    const direction = open ? 'close' : 'open';

    function reset() {
      window.removeEventListener('touchmove', move);
      tracker = null;
      setDragging(false);
      if (list) {
        list.removeAttribute('data-pulling');
        list.style.removeProperty('--pull');
        list = null;
      }
      pull = 0;
    }

    function start(event: TouchEvent) {
      if (event.touches.length !== 1) return reset();
      const touch = event.touches[0]!;
      if (event.defaultPrevented || window.innerWidth >= 768 || !(event.target instanceof Element)) return;
      if (open ? !root.contains(event.target) : !isLeftEdgeSwipeStart(touch.clientX)) return;
      if (!open && event.target.closest('[role="dialog"]')) return;
      if (ownsHorizontalGesture(event.target)) return;
      // Catch a panel mid-settle at its visible edge, including on narrow screens.
      const panel = root.querySelector('.mobile-drawer-panel')?.getBoundingClientRect();
      width = panel?.width || Math.min(292, window.innerWidth * 0.85);
      startProgress = panel ? panel.right / width : Number(open);
      sampleVelocity = createVelocityTracker();
      sampleVelocity(touch.clientX, event.timeStamp);
      tracker = createSwipeTracker({ x: touch.clientX, y: touch.clientY });
      if (open && listRef.current?.contains(event.target)) list = listRef.current;
      lastY = touch.clientY;
      // Only eligible starts need a cancellable listener, and only until release.
      window.addEventListener('touchmove', move, { passive: false });
    }

    function move(event: TouchEvent) {
      if (!tracker || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      const previousLock = tracker.lock;
      tracker = advanceHorizontalSwipe(tracker, { x: touch.clientX, y: touch.clientY }, direction);
      sampleVelocity(touch.clientX, event.timeStamp);
      if (tracker.lock === 'horizontal') {
        if (event.cancelable) event.preventDefault();
        // Write only the compositor inputs while tracking, not the entire session list.
        const progress = drawerProgress(startProgress, touch.clientX - tracker.start.x, width);
        root.style.setProperty('--drag-progress', String(progress));
        if (previousLock !== 'horizontal') setDragging(true);
      } else if (list && tracker.lock === 'vertical') {
        // Leave momentum scrolling native. Stretch only outward motion at a boundary.
        const dy = touch.clientY - lastY;
        const atTop = list.scrollTop <= 0;
        const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
        pull = (atTop && dy > 0) || (atBottom && dy < 0) ? pull + dy : 0;
        list.toggleAttribute('data-pulling', pull !== 0);
        list.style.setProperty('--pull', `${edgeStretch(pull)}px`);
      } else if (tracker.lock === 'vertical') {
        reset();
      }
      lastY = touch.clientY;
    }

    function end(event: TouchEvent) {
      if (tracker?.lock === 'horizontal') {
        if (event.cancelable) event.preventDefault(); // suppress a synthetic tap on the row/backdrop
        const touch = event.changedTouches[0]!;
        const progress = drawerProgress(startProgress, touch.clientX - tracker.start.x, width);
        const next = settleDrawer(progress, sampleVelocity(touch.clientX, event.timeStamp));
        if (next !== open) onOpenChange(next);
      }
      reset();
    }

    window.addEventListener('touchstart', start, { passive: true });
    window.addEventListener('touchend', end, { passive: false });
    window.addEventListener('touchcancel', reset);
    window.addEventListener('blur', reset);
    window.addEventListener('resize', reset);
    return () => {
      reset();
      window.removeEventListener('touchstart', start);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', reset);
      window.removeEventListener('blur', reset);
      window.removeEventListener('resize', reset);
    };
  }, [enabled, listRef, onOpenChange, open]);

  return { layer, dragging };
}
