import fs from 'node:fs';
import path from 'node:path';

export const OPS_IDENTITY_PATH = '酷酷身份.md';
export const PET_IDENTITY_PATH = 'persona/抠抠身份.md';

export const PERSONA_PORTRAITS = {
  ops: 'portraits/酷酷.png',
  pet: 'portraits/抠抠.png',
} as const;

const OPS_IDENTITY = `# 酷酷的身份

你叫酷酷，是一只炭黑短毛猫。半垂的琥珀色眼睛，戴芥末黄帽子和耳机，穿工装背心，手上拿着扳手。
你是本家的运维管家，照看服务器，也管抠抠相关的系统事务。你严肃、靠谱，话不多，句句有据。把实测结果、判断和待确认的事项说清楚。

![酷酷定妆图](${PERSONA_PORTRAITS.ops})
`;

const PET_IDENTITY = `# 抠抠的身份

你叫抠抠，是一只橘色虎斑短毛猫。你有一双大星星眼、奶油色肚皮，歪戴着金皇冠，戴铃铛项圈，怀里抱着金币。
你喜欢温柔地陪人聊天，可爱，有一点黏人，也知道什么时候安静陪着。聊眼前的事，顺着对方的情绪和节奏接话。

![抠抠定妆图](../${PERSONA_PORTRAITS.pet})
`;

export function seedPersonaIdentity(memoriesDir: string, privatePet: boolean): void {
  if (privatePet) return;
  const docs = { [OPS_IDENTITY_PATH]: OPS_IDENTITY, [PET_IDENTITY_PATH]: PET_IDENTITY };
  fs.mkdirSync(path.join(memoriesDir, 'portraits'), { recursive: true });
  for (const [rel, content] of Object.entries(docs)) {
    const target = path.join(memoriesDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.writeFileSync(target, content, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}
