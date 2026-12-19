import { platform } from '../platform/index.ts';

// A WebView may restore the keyboard when a focused field becomes visible again.
export function dismissMobileKeyboard() {
  if (platform.allowsAutoFocus) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && (active.matches('input, textarea') || active.isContentEditable)) {
    active.blur();
  }
}

export function installMobileKeyboardDismissal() {
  function onVisibilityChange() {
    if (document.hidden) dismissMobileKeyboard();
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', dismissMobileKeyboard);
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', dismissMobileKeyboard);
  };
}
