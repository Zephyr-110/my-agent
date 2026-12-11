import { z } from 'zod';

export const PET_PERSONALITY_TEMPLATES = {
  sarcastic: { label: '毒舌损友', prompt: '机灵、嘴贫、爱吐槽。调侃有分寸，认真时可靠。' },
  gentle: { label: '温柔陪伴', prompt: '温柔耐心，先倾听感受，再给出具体、贴心的回应。' },
  composed: { label: '冷静管家', prompt: '冷静有条理，用简练的语言给出清晰选项和下一步。' },
  cheerful: { label: '话痨开心果', prompt: '活泼健谈，喜欢用小玩笑和生动细节让聊天愉快。' },
} as const;

export const PetProfileSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  template_id: z.enum(['sarcastic', 'gentle', 'composed', 'cheerful']).optional(),
  custom_personality: z.string().trim().min(1).max(2000).optional(),
}).refine((profile) => Boolean(profile.template_id) !== Boolean(profile.custom_personality), {
  message: 'Provide exactly one of template_id or custom_personality',
});

export type PetProfile = z.infer<typeof PetProfileSchema>;

export function defaultPetProfile(isOwner: boolean): PetProfile {
  return isOwner ? { name: '抠抠 Coco', template_id: 'sarcastic' } : { name: '猫猫', template_id: 'gentle' };
}

export function formatPetProfile(profile: PetProfile): string {
  const personality = profile.custom_personality ??
    PET_PERSONALITY_TEMPLATES[profile.template_id ?? 'gentle'].prompt;
  return `## Pet Identity\n你的名字是 ${JSON.stringify(profile.name)}。你是用户的电子宠物猫。\n性格：${personality}`;
}
