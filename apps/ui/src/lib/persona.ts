import type { AppTheme } from './theme';

export interface PersonaIdentity {
  id: AppTheme;
  name: string;
  badgeTag: string;
  fullLabel: string;
  pageTitle: string;
  readyHeadline: string;
  sleepingStatus: string;
  newSessionTitle: string;
  composerPlaceholder: string;
  quotes: readonly string[];
}

const PERSONA_IDENTITIES: Record<AppTheme, PersonaIdentity> = {
  ops: {
    id: 'ops',
    name: '酷酷',
    badgeTag: 'OPS',
    fullLabel: '酷酷 OPS',
    pageTitle: '酷酷 · OPS',
    readyHeadline: '酷酷已就绪，随时听你差遣',
    sleepingStatus: '酷酷正在打盹，发条消息就能叫醒它…',
    newSessionTitle: '酷酷 · 运维对话',
    composerPlaceholder: '向酷酷发消息或输入 /shell…',
    quotes: [
      '2C4G 内存别乱飙。',
      '高危命令先过审再跑。',
      '日志都盯着呢，有事直说。',
      '配置快照在手，放心折腾。',
      '先看指标，再动服务。',
    ],
  },
  pet: {
    id: 'pet',
    name: '抠抠',
    badgeTag: 'Coco',
    fullLabel: '抠抠 Coco',
    pageTitle: '抠抠 · Coco',
    readyHeadline: '营业模式已就绪，今天想写什么动态？',
    sleepingStatus: '抠抠正在打盹，发条消息就能叫醒它…',
    newSessionTitle: '抠抠 · 营业对话',
    composerPlaceholder: '和抠抠聊点什么…',
    quotes: [
      '内存还够，别乱花！',
      '星星金币看好咯 ✨',
      '2C4G 省着点用嘛~',
      '电费挺贵的，少开个进程吧',
      '这枚金币绝对不借！',
      '摸一下不收费，两下要扣金币！',
    ],
  },
};

export function getPersonaIdentity(theme: AppTheme): PersonaIdentity {
  return PERSONA_IDENTITIES[theme];
}

export function formatTurnSummaryForPersona(summaryText: string, persona: AppTheme): string {
  if (persona === 'ops' && summaryText.startsWith('抠抠')) {
    return `酷酷${summaryText.slice(2)}`;
  }
  return summaryText;
}
