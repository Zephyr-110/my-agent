import { CONTROL_MS } from './motionTimings';

/** Measure at natural height, then animate only genuine line-count changes. */
export function resizeComposer(el: HTMLTextAreaElement, reduced: boolean) {
  const previous = parseFloat(el.style.height);
  const running = el.getAnimations().find(animation => animation.id === 'composer-resize');
  const current = running ? el.offsetHeight : previous;
  // Temporarily override interpolation for measurement without detaching the running effect.
  el.style.setProperty('height', 'auto', 'important');
  const height = Math.min(el.scrollHeight, 136);
  el.style.setProperty('height', `${height}px`);
  if (running && previous === height && !reduced && el.value) return;
  running?.cancel();
  if (!previous || reduced || !height || !el.value || el !== document.activeElement || current === height) return;
  // Keep the caret visible while a touch keyboard is resizing the visual viewport.
  if (window.matchMedia('(pointer: coarse), (max-width: 767px)').matches) return;
  el.animate([{ height: `${current}px` }, { height: `${height}px` }], {
    id: 'composer-resize',
    duration: CONTROL_MS,
    easing: getComputedStyle(el).getPropertyValue('--motion-ease-glide').trim() || 'ease-out',
  });
}
