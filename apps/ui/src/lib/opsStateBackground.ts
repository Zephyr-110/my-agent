/**
 * Ops-persona animated state background configuration.
 * This is the ONLY file referencing the Ops persona's manifest path; the player
 * component (`StateBackgroundPlayer`) and queue reducer remain 100% persona-agnostic.
 */
export const OPS_STATE_BG_MANIFEST_URL = '/backgrounds/kuku/manifest.json';

/** Dark readability scrim matching Ops `--bg-canvas` (#0b0f14) without altering theme tokens */
export const OPS_STATE_BG_SCRIM_COLOR = 'rgba(11, 15, 20, 0.54)';

const OPS_STATE_BG_STORAGE_KEY = 'my_agent_ops_state_bg_enabled';

/**
 * Reads the persisted Ops state background toggle (defaults to `true`).
 * Note: Per batch freeze (`apps/brain` and `packages/shared` zero changes), persistence
 * currently uses `localStorage` with a dedicated helper seam ready for future server-side
 * `/api/settings/appearance` (`ops_state_bg_enabled`) sync.
 */
export function getStoredOpsStateBgEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(OPS_STATE_BG_STORAGE_KEY);
    if (raw === 'false' || raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function setStoredOpsStateBgEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(OPS_STATE_BG_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota / private mode failures
  }
}
