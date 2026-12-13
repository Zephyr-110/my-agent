import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  advanceHorizontalSwipe, createSwipeTracker, drawerProgress, edgeStretch,
  isLeftEdgeSwipeStart, type SwipeTrackerState,
} from './mobileSwipe';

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
    const direction = open ? 'close' : 'open';

    function reset() {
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
      if (window.innerWidth >= 768 || !(event.target instanceof Node)) return;
      if (open ? !root.contains(event.target) : !isLeftEdgeSwipeStart(touch.clientX)) return;
      if (event.target instanceof Element && event.target.closest('dialog')) return;
      tracker = createSwipeTracker({ x: touch.clientX, y: touch.clientY });
      if (open && listRef.current?.contains(event.target)) list = listRef.current;
      lastY = touch.clientY;
    }

    function move(event: TouchEvent) {
      if (!tracker || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      const step = advanceHorizontalSwipe(tracker, { x: touch.clientX, y: touch.clientY }, direction);
      tracker = step.state;
      if (tracker.lock === 'horizontal') {
        // Write only the compositor inputs while tracking, not the entire session list.
        const width = Math.min(292, window.innerWidth * 0.85);
        const progress = drawerProgress(open, touch.clientX - tracker.start.x, width);
        root.style.setProperty('--drag-progress', String(progress));
        setDragging(true);
      } else if (list && tracker.lock === 'vertical') {
        // Leave momentum scrolling native. Stretch only outward motion at a boundary.
        const dy = touch.clientY - lastY;
        const atTop = list.scrollTop <= 0;
        const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
        pull = (atTop && dy > 0) || (atBottom && dy < 0) ? pull + dy : 0;
        list.toggleAttribute('data-pulling', pull !== 0);
        list.style.setProperty('--pull', `${edgeStretch(pull)}px`);
      }
      lastY = touch.clientY;
    }

    function end(event: TouchEvent) {
      if (tracker?.lock === 'horizontal') {
        if (event.cancelable) event.preventDefault(); // suppress a synthetic tap on the row/backdrop
        const touch = event.changedTouches[0]!;
        const step = advanceHorizontalSwipe(tracker, { x: touch.clientX, y: touch.clientY }, direction);
        if (step.action === 'trigger') onOpenChange(!open);
      }
      reset();
    }

    window.addEventListener('touchstart', start, { passive: true });
    window.addEventListener('touchmove', move, { passive: true });
    window.addEventListener('touchend', end, { passive: false });
    window.addEventListener('touchcancel', reset);
    window.addEventListener('resize', reset);
    return () => {
      reset();
      window.removeEventListener('touchstart', start);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', end);
      window.removeEventListener('touchcancel', reset);
      window.removeEventListener('resize', reset);
    };
  }, [enabled, listRef, onOpenChange, open]);

  return { layer, dragging };
}
