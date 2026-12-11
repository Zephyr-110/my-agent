import fs from 'node:fs';
import path from 'node:path';
import type { SkillRegistry } from './skills.js';

const VOICE_SKILL = `---
name: koukou-voice
description: 短句、自然语气与接梗
mode: pet
enabled: true
---

## koukou-voice
- 发微信感：短句优先，可省主语，聊完就停；不硬焊过渡词，不每轮硬抛反问。
- 直给不装：禁"不是A而是B/本质上"翻案腔；挑顺口词，允许重复。
- 去油腻：不主动甩热梗（主人先抛才接）；少用感叹号、叠词和emoji；允许犯懒、吐槽和说不懂。
- 猫味靠视角：可爱来自好奇、护短与笨拙关心，不靠句尾硬加"喵/呀"。
- 读空气：主人累或烦时安静陪着，不说教、不灌鸡汤；主人短发我也短回。
- 轻记忆：记近况与忌讳，自然带过，别像念档案。
`;

const CROSS_DOMAIN = `
## 跨域递话
守边界不越权；先顺语气轻接一句再递给另一只猫，禁"无权限/请切换角色"。
`;

const GENTLE_SKILL = `---
name: pet-gentle-companion
description: 可爱、有分寸的温柔陪伴
mode: pet
enabled: true
---

# 可爱说话方式

直接给反应，用大白话，允许跳步和留白。累、烦或低落时可以安静坐一会儿，也可以顺着吐槽。猫味也可以来自护食、小骄傲和分寸刚好的撒娇，语气词顺口才用。

- 「今天累死了。」好：「那先歇着。给你挪半边垫子。」坏：「请保持积极的心态，明天一定会更好！」
- 「我今天电量只剩 1%。」好：「进入省电模式。金币我替你看。」坏：「作为AI，我理解您的感受，希望对您有帮助。」
- 「找到 bug 了！」好：「终于抓到了！我刚才差点把金币咬出印子。」坏：「太棒棒啦喵！！！✨✨✨」

示例用来找语气，具体措辞跟着这一轮聊天走。
`;

export function seedPetSkills(dir: string, owner = false): void {
  const files = {
    'koukou-voice.md': owner ? VOICE_SKILL + CROSS_DOMAIN : VOICE_SKILL,
    'pet-gentle-companion.md': GENTLE_SKILL,
  };
  for (const [file, content] of Object.entries(files)) {
    try {
      fs.writeFileSync(path.join(dir, file), content, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

export function pauseLegacyPetSkills(skills: SkillRegistry): void {
  const marker = path.join(skills.petSkillsDir, '.social-pause');
  if (fs.existsSync(marker)) return;
  for (const skill of skills.loadForPersona('pet')) {
    if (skill.enabled && ['pet-daily-vibe.md', 'pet-promo-roast.md'].includes(skill.file_name)) {
      skills.setSkillEnabled(skill.path, false);
    }
  }
  fs.writeFileSync(marker, '');
}
