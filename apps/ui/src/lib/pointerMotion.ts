// Only decorative surfaces opt in. Never move a confirmation or destructive action.
const targets = [
  '[data-chat-composer] button[type="submit"]:enabled',
  '[data-quick-greeting]:enabled',
  '[data-press-surface="card"]:not([data-approval-card-tone="danger"])',
  '[data-host-resource]',
].join(',');

export function pointerOffset(client: number, origin: number, length: number) {
  const ratio = length > 0 ? (client - origin) / length : 0.5;
  return Math.max(-1, Math.min(1, ratio * 2 - 1));
}

export function installPointerMotion() {
  const media = window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  let target: HTMLElement | null = null;
  let frame = 0;
  let x = 0;
  let y = 0;

  function clear() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    target?.removeAttribute('data-pointer-lit');
    target?.style.removeProperty('--pointer-x');
    target?.style.removeProperty('--pointer-y');
    target = null;
  }

  function paint() {
    frame = 0;
    if (!target?.isConnected || !target.matches(targets)) return clear();
    const box = target.getBoundingClientRect();
    target.style.setProperty('--pointer-x', pointerOffset(x, box.left, box.width).toFixed(3));
    target.style.setProperty('--pointer-y', pointerOffset(y, box.top, box.height).toFixed(3));
    target.setAttribute('data-pointer-lit', '');
  }

  function move(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || event.buttons || !(event.target instanceof Element)) return clear();
    const next = event.target.closest<HTMLElement>(targets);
    if (target !== next) clear();
    if (!next) return;
    target = next;
    x = event.clientX;
    y = event.clientY;
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function leave(event: PointerEvent) {
    if (target && (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget))) clear();
  }

  function disconnect() {
    clear();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerout', leave);
    window.removeEventListener('pointerdown', clear, true);
    window.removeEventListener('blur', clear);
  }
  function sync() {
    disconnect();
    if (!media.matches) return;
    window.addEventListener('pointermove', move, { passive: true });
    window.addEventListener('pointerout', leave);
    window.addEventListener('pointerdown', clear, true);
    window.addEventListener('blur', clear);
  }
  media.addEventListener('change', sync);
  sync();
  return () => {
    media.removeEventListener('change', sync);
    disconnect();
  };
}
