/**
 * Ops-persona animated state background configuration.
 * This is the ONLY file referencing the Ops persona's asset paths; the player
 * component (`StateBackgroundPlayer`) and queue reducer remain 100% persona-agnostic.
 */
export const OPS_STATE_BG_MANIFEST_URL = '/backgrounds/kuku/manifest.json';

/** Cozy nook panoramic backdrop image for the Ops persona */
export const OPS_STATE_BG_SCENE_URL = '/backgrounds/kuku/scene.webp';

export type OpsBackgroundMode = 'nook' | 'pure-black' | 'off';

export interface OpsBackgroundOption {
  id: OpsBackgroundMode;
  name: string;
  description: string;
}

export const OPS_BACKGROUND_OPTIONS: readonly OpsBackgroundOption[] = [
  {
    id: 'nook',
    name: '小窝（默认）',
    description: '温馨小窝全景 + 状态动画（台灯与显示器自然光效）',
  },
  {
    id: 'pure-black',
    name: '纯黑',
    description: '纯黑基底 + 极淡静态环境辉光 + 状态动画（无房间场景）',
  },
  {
    id: 'off',
    name: '关闭',
    description: '关闭状态动画与背景，纯黑静止画布（零视频解码）',
  },
] as const;

const OPS_BG_MODE_STORAGE_KEY = 'my_agent_ops_bg_mode';
const LEGACY_OPS_STATE_BG_STORAGE_KEY = 'my_agent_ops_state_bg_enabled';

const VALID_OPS_BG_MODES = new Set<string>(['nook', 'pure-black', 'off']);

export function isValidOpsBgMode(raw: string | null | undefined): raw is OpsBackgroundMode {
  return Boolean(raw && VALID_OPS_BG_MODES.has(raw));
}

/**
 * Reads the persisted Ops background mode (defaults to `'nook'`).
 * Migrates seamlessly from legacy boolean `my_agent_ops_state_bg_enabled` (`'false'` -> `'off'`).
 * Note: Per zero-backend batch freeze, persistence uses localStorage with a dedicated helper seam
 * ready for future server-side `/api/settings/appearance` sync.
 */
export function getStoredOpsBgMode(): OpsBackgroundMode {
  try {
    const raw = window.localStorage.getItem(OPS_BG_MODE_STORAGE_KEY);
    if (isValidOpsBgMode(raw)) return raw;
    const legacy = window.localStorage.getItem(LEGACY_OPS_STATE_BG_STORAGE_KEY);
    if (legacy === 'false' || legacy === '0') return 'off';
    return 'nook';
  } catch {
    return 'nook';
  }
}

export function setStoredOpsBgMode(mode: OpsBackgroundMode): void {
  try {
    window.localStorage.setItem(OPS_BG_MODE_STORAGE_KEY, mode);
    window.localStorage.setItem(LEGACY_OPS_STATE_BG_STORAGE_KEY, mode === 'off' ? 'false' : 'true');
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function getOpsBackgroundOption(mode: OpsBackgroundMode): OpsBackgroundOption {
  return OPS_BACKGROUND_OPTIONS.find((opt) => opt.id === mode) ?? OPS_BACKGROUND_OPTIONS[0]!;
}
