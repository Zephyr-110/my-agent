import { CapacitorHttp, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import type { Platform } from './types';

const feedback = registerPlugin<{ tick(): Promise<void> }>('SelectionFeedback');
const updater = registerPlugin<Pick<Platform, 'downloadApk' | 'installApk'>>('ApkInstaller');

export const android: Platform = {
  kind: 'android',
  isNative: true,
  allowsPasskeys: false,
  allowsAutoFocus: false,
  showLocalLoginHint: false,
  async getAppVersion() {
    const { build, version } = await App.getInfo();
    const versionCode = Number(build);
    if (!Number.isSafeInteger(versionCode) || versionCode < 1) return null;
    return { versionCode, versionName: version };
  },
  async getUpdateManifest() {
    // Native HTTP: the static download host need not allow the WebView's localhost origin.
    const response = await CapacitorHttp.get({
      url: `https://coco.zephyr110.com/downloads/version.json?t=${Date.now()}`,
      headers: { 'Cache-Control': 'no-cache' },
      connectTimeout: 8000,
      readTimeout: 10000,
      disableRedirects: true,
      responseType: 'json',
    });
    if (response.status !== 200) throw new Error('Update manifest unavailable');
    return response.data;
  },
  downloadApk: ({ apkUrl, versionCode, sha256 }) => updater.downloadApk({ apkUrl, versionCode, sha256 }),
  installApk: () => updater.installApk(),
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
  selectionFeedback() {
    void feedback.tick().catch(() => { /* Older native shells have no haptic bridge. */ });
  },
  exitOrMinimize() { void App.minimizeApp(); },
};
