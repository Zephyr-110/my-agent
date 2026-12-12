import { platform } from '../platform/index.ts';

export type AppTheme = 'pet' | 'ops';

export function applyTheme(theme: AppTheme) {
  const color = theme === 'ops' ? '#0C0B0A' : '#FAF6F0';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  platform.setStatusBarTheme(theme === 'ops' ? 'dark' : 'light', color);
}
