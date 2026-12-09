const OPS_LIVING_PANEL_COLLAPSED_KEY = 'my_agent_ops_living_panel_collapsed';

/**
 * Reads the persisted desktop Ops right living panel collapsed preference (defaults to `false` = expanded).
 * Mirrors `opsStateBackground.ts` localStorage persistence pattern.
 */
export function getStoredOpsLivingPanelCollapsed(): boolean {
  try {
    const raw = window.localStorage.getItem(OPS_LIVING_PANEL_COLLAPSED_KEY);
    return raw === 'true' || raw === '1';
  } catch {
    return false;
  }
}

export function setStoredOpsLivingPanelCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(OPS_LIVING_PANEL_COLLAPSED_KEY, collapsed ? 'true' : 'false');
  } catch {
    // Ignore storage quota / private mode failures
  }
}
