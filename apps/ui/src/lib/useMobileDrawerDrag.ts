import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  advanceHorizontalSwipe, createSwipeTracker, createVelocityTracker, drawerProgress, drawerSettleMs, edgeStretch,
  isDrawerOpenSwipeStart, settleDrawer, swipeDisplacementX, type SwipeTrackerState,
} from './mobileSwipe';

function ownsHorizontalGesture(target: Element) {
  if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role="slider"], [data-motion-preview]')) {
    return true;
  }
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) {
      return true;
    }
  }
  return false;
}

function applyDragVisuals(panelEl: HTMLElement | null, shadeEl: HTMLElement | null, progress: number) {
  if (panelEl) panelEl.style.transform = `translate3d(${(progress - 1) * 100}%, 0, 0)`;
  if (shadeEl) shadeEl.style.opacity = String(progress);
}

function clearDragVisuals(panelEl: HTMLElement | null, shadeEl: HTMLElement | null) {
  panelEl?.style.removeProperty('transform');
  shadeEl?.style.removeProperty('opacity');
}

export function useMobileDrawerDrag(
  open: boolean,
  enabled: boolean,
  onOpenChange: (open: boolean) => void,
  listRef: RefObject<HTMLDivElement | null>
) {
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const activeProgressRef = useRef<number | null>(null);
  const settleMs = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    draggingRef.current = dragging;
    // Consume the gesture duration once. A subsequent tap uses the default transition.
    if (!dragging && settleMs.current !== null) {
      layer.current?.style.setProperty('--drawer-settle', `${settleMs.current}ms`);
      settleMs.current = null;
    } else {
      layer.current?.style.removeProperty('--drawer-settle');
    }
    if (dragging) {
      if (activeProgressRef.current !== null) {
        applyDragVisuals(panel.current, shade.current, activeProgressRef.current);
      }
    } else {
      clearDragVisuals(panel.current, shade.current);
    }
  }, [dragging, open]);

  useEffect(() => {
    if (!enabled) return;
    const root = layer.current!;
    let tracker: SwipeTrackerState | null = null;
    let list: HTMLDivElement | null = null;
    let lastY = 0;
    let pull = 0;
    let width = 0;
    let startProgress = 0;
    let wroteInline = false;
    let sampleVelocity = createVelocityTracker();
    const direction = open ? 'close' : 'open';

    function reset() {
      window.removeEventListener('touchmove', move);
      tracker = null;
      activeProgressRef.current = null;
      if (wroteInline && !draggingRef.current) {
        clearDragVisuals(panel.current, shade.current);
      }
      wroteInline = false;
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
      if (open ? !root.contains(event.target) : !isDrawerOpenSwipeStart(touch.clientX)) return;
      if (!open && event.target.closest('[role="dialog"]')) return;
      if (ownsHorizontalGesture(event.target)) return;
      sampleVelocity = createVelocityTracker();
      sampleVelocity(touch.clientX, event.timeStamp);
      tracker = createSwipeTracker({ x: touch.clientX, y: touch.clientY });
      if (open && listRef.current?.contains(event.target)) list = listRef.current;
      lastY = touch.clientY;
      // Only eligible starts need a cancellable listener, and only until release or vertical lock.
      window.addEventListener('touchmove', move, { passive: false });
    }

    function move(event: TouchEvent) {
      if (!tracker || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      if (!open && tracker.lock === 'undecided' && !event.cancelable) {
        reset();
        return;
      }
      const previousLock = tracker.lock;
      tracker = advanceHorizontalSwipe(tracker, { x: touch.clientX, y: touch.clientY }, direction);
      sampleVelocity(touch.clientX, event.timeStamp);
      if (tracker.lock === 'horizontal') {
        if (event.cancelable) event.preventDefault();
        if (previousLock !== 'horizontal') {
          // Catch a panel mid-settle at its live edge on lock without reading layout on touchstart.
          const panelRect = panel.current?.getBoundingClientRect();
          width = panelRect?.width || Math.min(292, window.innerWidth * 0.85);
          startProgress = panelRect && panelRect.width > 0
            ? Math.min(1, Math.max(0, panelRect.right / panelRect.width))
            : Number(open);
        }
        // Write directly to panel/shade compositor properties so the session list subtree never recalcs style.
        const progress = drawerProgress(startProgress, swipeDisplacementX(tracker, touch.clientX), width);
        activeProgressRef.current = progress;
        applyDragVisuals(panel.current, shade.current, progress);
        wroteInline = true;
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
        const progress = drawerProgress(startProgress, swipeDisplacementX(tracker, touch.clientX), width);
        const velocity = sampleVelocity(touch.clientX, event.timeStamp);
        const next = settleDrawer(progress, velocity);
        settleMs.current = drawerSettleMs(progress, next, velocity);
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

  return { layer, panel, shade, dragging };
}
