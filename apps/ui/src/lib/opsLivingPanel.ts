import type { AppTheme } from './theme.ts';

export const LIVING_PANEL_COLLAPSED_STORAGE_KEYS: Record<AppTheme, string> = {
  ops: 'coco.livingPanel.collapsed.ops',
  pet: 'coco.livingPanel.collapsed.pet',
};

/**
 * Reads the persisted desktop right living panel collapsed preference for a persona
 * (defaults to `false` = expanded when unset).
 */
export function getStoredLivingPanelCollapsed(persona: AppTheme): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(LIVING_PANEL_COLLAPSED_STORAGE_KEYS[persona]);
    return raw === 'true' || raw === '1';
  } catch {
    return false;
  }
}

export function setStoredLivingPanelCollapsed(persona: AppTheme, collapsed: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      LIVING_PANEL_COLLAPSED_STORAGE_KEYS[persona],
      collapsed ? 'true' : 'false'
    );
  } catch {
    // Ignore storage quota / private mode failures
  }
}
