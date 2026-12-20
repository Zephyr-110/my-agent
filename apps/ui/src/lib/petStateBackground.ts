import type { ChatPersonaMode } from './sessionIsolation.ts';

/**
 * Pet-persona (Koukou) animated state background & default persona configuration.
 * This is the ONLY file in apps/ui/src referencing `/backgrounds/koukou/...`; the player
 * component (`StateBackgroundPlayer`) and queue reducer remain 100% persona-agnostic.
 */
export const PET_STATE_BG_MANIFEST_URL = '/backgrounds/koukou/manifest.json';
export const PET_STATE_BG_POSTER_URL = '/backgrounds/koukou/idle-poster.webp';

export type PetStateBackgroundMode = 'animated' | 'off';

export interface PetStateBackgroundOption {
  id: PetStateBackgroundMode;
  name: string;
  description: string;
}

export const PET_STATE_BACKGROUND_OPTIONS: readonly PetStateBackgroundOption[] = [
  {
    id: 'animated',
    name: '动态场景（默认）',
    description: '沙发特写跟随真实状态无缝切换（省流量或减弱动效时自动回退静态）',
  },
  {
    id: 'off',
    name: '静态背景',
    description: '关闭抠抠状态动画，保留奶油色与自定义画廊背景（零视频解码）',
  },
] as const;

export type DefaultPersonaMode = ChatPersonaMode;

export interface DefaultPersonaOption {
  id: DefaultPersonaMode;
  name: string;
  badge: string;
  description: string;
}

export const DEFAULT_PERSONA_OPTIONS: readonly DefaultPersonaOption[] = [
  {
    id: 'main',
    name: '酷酷（默认）',
    badge: '运维人格',
    description: '登录后默认进入酷酷的主机运维场景与对话',
  },
  {
    id: 'pet',
    name: '抠抠',
    badge: '宠物人格',
    description: '登录后默认进入抠抠的沙发动态场景与日常对话',
  },
] as const;

const PET_STATE_BG_MODE_STORAGE_KEY = 'my_agent_pet_state_bg_mode';
const DEFAULT_PERSONA_STORAGE_KEY = 'my_agent_default_persona_v1';

const VALID_PET_STATE_BG_MODES = new Set<string>(['animated', 'off']);

export function isValidPetStateBgMode(
  raw: string | null | undefined
): raw is PetStateBackgroundMode {
  return Boolean(raw && VALID_PET_STATE_BG_MODES.has(raw));
}

export function getStoredPetStateBgMode(): PetStateBackgroundMode {
  try {
    const raw = window.localStorage.getItem(PET_STATE_BG_MODE_STORAGE_KEY);
    if (isValidPetStateBgMode(raw)) return raw;
  } catch {
    // Ignore storage failures in restricted WebViews
  }
  return 'animated';
}

export function setStoredPetStateBgMode(mode: PetStateBackgroundMode): void {
  try {
    window.localStorage.setItem(PET_STATE_BG_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function isValidDefaultPersona(raw: string | null | undefined): raw is DefaultPersonaMode {
  return raw === 'main' || raw === 'pet';
}

export function getExplicitDefaultPersona(): DefaultPersonaMode | null {
  try {
    const raw = window.localStorage.getItem(DEFAULT_PERSONA_STORAGE_KEY);
    if (isValidDefaultPersona(raw)) return raw;
  } catch {
    // Ignore storage failures
  }
  return null;
}

/**
 * Reads the persisted default persona for login entry into Home.
 * Defaults strictly to `'main'` (酷酷) when no stored value exists.
 */
export function getStoredDefaultPersona(): DefaultPersonaMode {
  return getExplicitDefaultPersona() ?? 'main';
}

export function setStoredDefaultPersona(mode: DefaultPersonaMode): void {
  try {
    window.localStorage.setItem(DEFAULT_PERSONA_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function clearStoredDefaultPersona(): void {
  try {
    window.localStorage.removeItem(DEFAULT_PERSONA_STORAGE_KEY);
  } catch {
    // Ignore storage failures
  }
}

export function getPetStateBackgroundOption(
  mode: PetStateBackgroundMode
): PetStateBackgroundOption {
  return (
    PET_STATE_BACKGROUND_OPTIONS.find((opt) => opt.id === mode) ?? PET_STATE_BACKGROUND_OPTIONS[0]!
  );
}

interface NetworkInformationLike {
  saveData?: boolean;
}

/**
 * Detects browser / mobile Save-Data preference (`navigator.connection.saveData === true`)
 * so animated background videos gracefully degrade to static fallback on metered connections.
 */
export function isSaveDataEnabled(): boolean {
  try {
    if (typeof navigator === 'undefined') return false;
    const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
    return conn?.saveData === true;
  } catch {
    return false;
  }
}
