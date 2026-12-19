// Some WebViews defer :active until touchend. Mirror the primary pointer
// without capturing it or preventing native scrolling, swiping or clicks.
export function installTouchPress() {
  let pressed: Element | null = null;

  function clear() {
    pressed?.removeAttribute('data-touch-pressed');
    pressed = null;
  }

  function start(event: PointerEvent) {
    if (!event.isPrimary || event.pointerType !== 'touch') return;
    clear();
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest(
      'button, [role="button"], [role="switch"], [role="tab"], [data-press-surface], .login-ghost-download-btn'
    );
    if (!target || target.matches(':disabled, [aria-disabled="true"], [data-no-press]')) return;
    pressed = target;
    pressed.setAttribute('data-touch-pressed', '');
  }

  function end(event: PointerEvent) {
    if (event.isPrimary && event.pointerType === 'touch') clear();
  }

  const options = { capture: true, passive: true };
  window.addEventListener('pointerdown', start, options);
  window.addEventListener('pointerup', end, options);
  window.addEventListener('pointercancel', end, options);
  window.addEventListener('blur', clear);
  return () => {
    clear();
    window.removeEventListener('pointerdown', start, options);
    window.removeEventListener('pointerup', end, options);
    window.removeEventListener('pointercancel', end, options);
    window.removeEventListener('blur', clear);
  };
}
