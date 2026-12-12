import { App } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { Platform } from './types';

export const android: Platform = {
  kind: 'android',
  isNative: true,
  allowsPasskeys: false,
  allowsAutoFocus: false,
  showLocalLoginHint: false,
  defaultBaseUrl: () => import.meta.env?.VITE_DEFAULT_BASE_URL?.trim().replace(/\/+$/, '') || 'https://coco.zephyr110.com',
  onBackButton(handler) {
    let active = true;
    const listener = App.addListener('backButton', () => { if (active) handler(); });
    return () => {
      active = false;
      void listener.then(handle => handle.remove());
    };
  },
  setStatusBarTheme(theme, color) {
    document.documentElement.style.setProperty('--app-status-color', color);
    void StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light });
    void StatusBar.setBackgroundColor({ color });
  },
  exitOrMinimize() { void App.minimizeApp(); },
};
