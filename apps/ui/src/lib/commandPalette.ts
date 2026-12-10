import type { SessionDto } from '@my-agent/shared';

export type CommandIconKey =
  | 'ops'
  | 'approvals'
  | 'vault'
  | 'skills'
  | 'backup'
  | 'providers'
  | 'routes'
  | 'appearance'
  | 'security'
  | 'home'
  | 'pet'
  | 'memory'
  | 'session';

export interface CommandPaletteEntry {
  id: string;
  group: '后台屏幕' | '前台入口' | '历史会话';
  title: string;
  subtitle: string;
  path: string;
  keywords: readonly string[];
  iconKey: CommandIconKey;
}

export const STATIC_COMMAND_ENTRIES: readonly CommandPaletteEntry[] = [
  {
    id: 'console-ops',
    group: '后台屏幕',
    title: '主机体检',
    subtitle: '后台 · 健康状态、/etc 配置快照与 Shell 审计',
    path: '/ops',
    keywords: ['后台', '体检', '主机体检', 'ops', 'health', '快照', '审计', 'console'],
    iconKey: 'ops',
  },
  {
    id: 'console-approvals',
    group: '后台屏幕',
    title: '审批历史',
    subtitle: '后台 · 全部待审与历史审批流水',
    path: '/approvals',
    keywords: ['后台', '审批', '审批历史', 'approvals', '历史', 'l3', 'l2'],
    iconKey: 'approvals',
  },
  {
    id: 'console-vault',
    group: '后台屏幕',
    title: 'Vault 原始记忆',
    subtitle: '后台 · 查看与编辑原始 Markdown 记忆档案',
    path: '/vault?tab=vault',
    keywords: ['后台', '原始记忆', 'vault', '记忆档案', '文件', 'markdown'],
    iconKey: 'vault',
  },
  {
    id: 'console-skills',
    group: '后台屏幕',
    title: '技能管理',
    subtitle: '后台 · Skill 插槽与扩展说明',
    path: '/vault?tab=skills',
    keywords: ['后台', '技能', 'skill', 'skills', '插槽'],
    iconKey: 'skills',
  },
  {
    id: 'console-backup',
    group: '后台屏幕',
    title: '备份与恢复',
    subtitle: '后台 · 数据库与记忆备份状态和恢复演练',
    path: '/vault?tab=backup',
    keywords: ['后台', '备份', '恢复', 'backup', 'restore'],
    iconKey: 'backup',
  },
  {
    id: 'console-settings-providers',
    group: '后台屏幕',
    title: '模型凭证',
    subtitle: '后台设置 · 配置服务商与 API Key',
    path: '/settings?section=providers',
    keywords: ['后台', '设置', '模型', '凭证', 'api', 'providers', 'settings'],
    iconKey: 'providers',
  },
  {
    id: 'console-settings-routes',
    group: '后台屏幕',
    title: '角色路由',
    subtitle: '后台设置 · 分配主对话、后台与营业模型',
    path: '/settings?section=routes',
    keywords: ['后台', '设置', '路由', '角色路由', 'routes'],
    iconKey: 'routes',
  },
  {
    id: 'console-settings-appearance',
    group: '后台屏幕',
    title: '外观与背景',
    subtitle: '后台设置 · 宠物背景画廊与运维状态背景',
    path: '/settings?section=appearance',
    keywords: ['后台', '设置', '外观', '背景', '主题', '小窝', 'appearance'],
    iconKey: 'appearance',
  },
  {
    id: 'console-settings-security',
    group: '后台屏幕',
    title: '安全与设备',
    subtitle: '后台设置 · Passkey 与设备会话管理',
    path: '/settings?section=security',
    keywords: ['后台', '设置', '安全', '设备', 'passkey', 'security'],
    iconKey: 'security',
  },
  {
    id: 'front-home',
    group: '前台入口',
    title: '家',
    subtitle: '前台 · 递交卡与酷酷 / 抠抠对话区',
    path: '/',
    keywords: ['家', '首页', '对话', 'home', 'chat', '酷酷', '递交'],
    iconKey: 'home',
  },
  {
    id: 'front-pet',
    group: '前台入口',
    title: '抠抠',
    subtitle: '前台 · 抠抠的社媒营业台与草稿审核',
    path: '/pet',
    keywords: ['抠抠', '宠物', '社媒', '草稿', 'pet', 'coco'],
    iconKey: 'pet',
  },
  {
    id: 'front-memory',
    group: '前台入口',
    title: '我对你的了解',
    subtitle: '前台 · 只读记忆散文快照',
    path: '/memory',
    keywords: ['我对你的了解', '记忆', '散文', 'memory', 'prose'],
    iconKey: 'memory',
  },
] as const;

export function filterCommandPaletteEntries(
  query: string,
  sessions: readonly SessionDto[]
): CommandPaletteEntry[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) {
    return [...STATIC_COMMAND_ENTRIES];
  }

  const baseMatches = STATIC_COMMAND_ENTRIES.filter((item) => {
    const haystack = `${item.group} ${item.title} ${item.subtitle} ${item.keywords.join(' ')}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });

  const sessionMatches: CommandPaletteEntry[] = sessions
    .filter((s) => {
      const haystack = `${s.title} ${s.summary ?? ''} ${s.kind}`.toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    })
    .slice(0, 6)
    .map((s) => ({
      id: `session-${s.id}`,
      group: '历史会话',
      title: s.title,
      subtitle: s.kind === 'pet' ? '抠抠会话 · 点击直达' : '酷酷会话 · 点击直达',
      path: `/chat?session=${encodeURIComponent(s.id)}`,
      keywords: [],
      iconKey: 'session',
    }));

  return [...baseMatches, ...sessionMatches];
}
