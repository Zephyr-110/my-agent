import type { Platform } from './types';

export const web: Platform = {
  kind: 'web',
  isNative: false,
  allowsPasskeys: true,
  get showLocalLoginHint() {
    return typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
  },
  defaultBaseUrl: () => '',
  onBackButton: () => () => {},
  setStatusBarTheme() {},
  exitOrMinimize() {},
};
