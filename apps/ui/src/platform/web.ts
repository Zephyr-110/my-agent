import type { Platform } from './types';

function isTouchOrCompactViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth < 768) {
    return true;
  }
  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia('(pointer: coarse)').matches) return true;
    if (window.matchMedia('(any-pointer: coarse)').matches) return true;
    if (window.matchMedia('(hover: none)').matches) return true;
  }
  return false;
}

export const web: Platform = {
  kind: 'web',
  isNative: false,
  allowsPasskeys: true,
  get allowsAutoFocus() {
    return !isTouchOrCompactViewport();
  },
  get showLocalLoginHint() {
    return typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
  },
  getAppVersion: async () => null,
  getUpdateManifest: async () => null,
  async downloadApk() {},
  async installApk() {},
  defaultBaseUrl: () => '',
  onBackButton: () => () => {},
  setStatusBarTheme() {},
  exitOrMinimize() {},
};
