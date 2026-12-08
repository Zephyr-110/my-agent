export type BuiltinPetBackgroundId =
  | 'default'
  | 'peach-cloud'
  | 'warm-dots'
  | 'linen-grid'
  | 'honey-sunset';

export type PetBackgroundId = BuiltinPetBackgroundId | `custom:${string}`;

export interface PetBackgroundPreset {
  id: BuiltinPetBackgroundId;
  name: string;
  description: string;
  /** CSS class applied inside pet content backdrop layer */
  className: string;
}

export const PET_BG_STORAGE_KEY = 'my_agent_pet_bg_id';

export const PET_BACKGROUNDS: readonly PetBackgroundPreset[] = [
  {
    id: 'default',
    name: '默认（无）',
    description: '经典奶油暖底，清爽无纹理',
    className: 'pet-bg-default',
  },
  {
    id: 'peach-cloud',
    name: '蜜桃晨雾',
    description: '柔和杏桃与奶油云雾渐变',
    className: 'pet-bg-peach-cloud',
  },
  {
    id: 'warm-dots',
    name: '焦糖波点',
    description: '轻盈暖糖小圆点手账纹理',
    className: 'pet-bg-warm-dots',
  },
  {
    id: 'linen-grid',
    name: '暖米方格',
    description: '淡雅米白方格便签纸质感',
    className: 'pet-bg-linen-grid',
  },
  {
    id: 'honey-sunset',
    name: '蜂蜜晚霞',
    description: '暖杏与淡粉霞光柔和过渡',
    className: 'pet-bg-honey-sunset',
  },
] as const;

const BUILTIN_IDS = new Set<string>(PET_BACKGROUNDS.map((b) => b.id));

export function isCustomPetBackgroundId(id: string): id is `custom:${string}` {
  return id.startsWith('custom:') && id.length > 'custom:'.length;
}

export function extractCustomBgUploadId(id: PetBackgroundId): string | null {
  return isCustomPetBackgroundId(id) ? id.slice('custom:'.length) : null;
}

export function makeCustomPetBackgroundId(uploadId: string): PetBackgroundId {
  return `custom:${uploadId}`;
}

export function isValidPetBackgroundId(raw: string | null | undefined): raw is PetBackgroundId {
  if (!raw) return false;
  return BUILTIN_IDS.has(raw) || isCustomPetBackgroundId(raw);
}

export function getStoredPetBackgroundId(): PetBackgroundId {
  try {
    const raw = window.localStorage.getItem(PET_BG_STORAGE_KEY);
    if (isValidPetBackgroundId(raw)) {
      return raw;
    }
  } catch {
    // ignore storage access issues
  }
  return 'default';
}

export function setStoredPetBackgroundId(id: PetBackgroundId): void {
  try {
    window.localStorage.setItem(PET_BG_STORAGE_KEY, id);
  } catch {
    // ignore storage access issues
  }
}

export function getPetBackgroundPreset(id: PetBackgroundId): PetBackgroundPreset {
  return PET_BACKGROUNDS.find((b) => b.id === id) ?? PET_BACKGROUNDS[0]!;
}
