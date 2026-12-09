import type { PetDraftReviewDto, SessionDto, VaultFileEntry } from '@my-agent/shared';
import { describeVaultFile } from './vaultMeta.ts';

export type SearchGroupKey = 'sessions' | 'memories' | 'drafts' | 'settings';

export interface GlobalSearchItem {
  id: string;
  group: SearchGroupKey;
  title: string;
  subtitle: string;
  badge: string;
  path: string;
}

export interface GlobalSearchResultGroups {
  sessions: GlobalSearchItem[];
  memories: GlobalSearchItem[];
  drafts: GlobalSearchItem[];
  settings: GlobalSearchItem[];
  total: number;
}

interface StaticSettingsIndexEntry {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  path: string;
  keywords: string[];
}

export const STATIC_SETTINGS_INDEX: readonly StaticSettingsIndexEntry[] = [
  {
    id: 'settings-providers',
    title: '模型凭证',
    subtitle: '设置 → 模型凭证 · 配置大模型服务商、接口协议与 API Key',
    badge: '设置',
    path: '/settings?section=providers',
    keywords: ['模型凭证', '模型', '凭证', '服务商', 'api key', '密钥', 'deepseek', 'openai', 'providers'],
  },
  {
    id: 'settings-routes',
    title: '角色路由',
    subtitle: '设置 → 角色路由 · 为主对话、后台分身、记忆整理与营业模式分配模型',
    badge: '设置',
    path: '/settings?section=routes',
    keywords: ['角色路由', '路由', '模型分配', '主对话', '视觉能力', '看图', 'routes'],
  },
  {
    id: 'settings-appearance',
    title: '外观',
    subtitle: '设置 → 外观 · 宠物面背景画廊与运维背景（小窝 / 纯黑 / 关闭）',
    badge: '设置',
    path: '/settings?section=appearance',
    keywords: [
      '外观',
      '宠物主题',
      '主题',
      '背景',
      '宠物背景',
      '状态背景',
      '运维背景',
      '小窝',
      '纯黑',
      '酷酷',
      '壁纸',
      '动图',
      '画廊',
      'appearance',
    ],
  },
  {
    id: 'settings-security',
    title: '安全与设备',
    subtitle: '设置 → 安全与设备 · 管理 Passkey 免密登录与已登录设备会话',
    badge: '设置',
    path: '/settings?section=security',
    keywords: ['安全与设备', '安全', '设备', 'passkey', '免密登录', '登录会话', 'security'],
  },
  {
    id: 'cross-pet-background',
    title: '宠物背景',
    subtitle: '跨页入口 · 直达「设置 → 外观」切换或上传宠物面背景图',
    badge: '外观',
    path: '/settings?section=appearance',
    keywords: ['宠物背景', '背景', '壁纸', '自定义背景', '动图', '宠物主题', '外观'],
  },
  {
    id: 'cross-backup-status',
    title: '备份与恢复（备份状态）',
    subtitle: '跨页入口 · 直达「记忆 → 备份与恢复」查看记忆与数据库备份状态及清单',
    badge: '记忆备份',
    path: '/vault?tab=backup',
    keywords: ['备份', '恢复', '备份与恢复', '备份状态', '数据库备份', '内容清单', 'backup', 'restore'],
  },
] as const;

function formatSessionKindLabel(kind: SessionDto['kind']): string {
  switch (kind) {
    case 'pet':
      return '营业模式';
    case 'main':
      return '主对话';
    case 'subagent':
      return '后台分身';
    case 'heartbeat':
      return '巡检';
  }
}

function formatDraftHeading(draft: PetDraftReviewDto): string {
  const platformLabel = draft.platform === 'douyin' ? '抖音' : 'X';
  const typeLabel =
    draft.post_type === 'promo'
      ? '吐槽软广'
      : draft.post_type === 'reply'
        ? '评论回复'
        : '日常日记';
  return `${platformLabel} · ${typeLabel}`;
}

function makeExcerpt(raw: string, maxLen = 96): string {
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen)}…`;
}

function getQueryTokens(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function matchesAllTokens(haystackParts: string[], tokens: string[]): boolean {
  if (tokens.length === 0) return false;
  const combined = haystackParts.join(' ').toLowerCase();
  return tokens.every((tok) => combined.includes(tok));
}

export function buildGlobalSearchResults(input: {
  query: string;
  sessions: SessionDto[];
  vaultFiles: VaultFileEntry[];
  pendingDrafts: PetDraftReviewDto[];
}): GlobalSearchResultGroups {
  const tokens = getQueryTokens(input.query);
  if (tokens.length === 0) {
    return { sessions: [], memories: [], drafts: [], settings: [], total: 0 };
  }

  const sessions: GlobalSearchItem[] = [];
  for (const s of input.sessions) {
    const kindLabel = formatSessionKindLabel(s.kind);
    if (matchesAllTokens([s.title, s.summary ?? '', kindLabel, s.id], tokens)) {
      sessions.push({
        id: s.id,
        group: 'sessions',
        title: s.title,
        subtitle: s.summary ? makeExcerpt(s.summary, 84) : `${kindLabel} · 点击直达该会话`,
        badge: kindLabel,
        path: `/chat?session=${encodeURIComponent(s.id)}`,
      });
    }
  }

  const memories: GlobalSearchItem[] = [];
  for (const f of input.vaultFiles) {
    if (f.kind !== 'file') continue;
    const meta = describeVaultFile(f.path);
    if (matchesAllTokens([meta.title, meta.tag, meta.desc, f.path], tokens)) {
      const targetTab = f.root === 'skills' ? 'skills' : 'vault';
      memories.push({
        id: f.path,
        group: 'memories',
        title: meta.title,
        subtitle: `${meta.desc}（${f.path}）`,
        badge: meta.tag,
        path: `/vault?tab=${targetTab}&file=${encodeURIComponent(f.path)}`,
      });
    }
  }

  const drafts: GlobalSearchItem[] = [];
  for (const d of input.pendingDrafts) {
    const heading = formatDraftHeading(d);
    if (
      matchesAllTokens(
        [heading, d.content, d.post_id, d.boundary_flags.join(' '), '宠物草稿', '待审'],
        tokens
      )
    ) {
      drafts.push({
        id: d.id,
        group: 'drafts',
        title: heading,
        subtitle: makeExcerpt(d.content, 96),
        badge: '待审草稿',
        path: `/pet?tab=reviews&draft=${encodeURIComponent(d.post_id)}`,
      });
    }
  }

  const settings: GlobalSearchItem[] = [];
  for (const entry of STATIC_SETTINGS_INDEX) {
    if (matchesAllTokens([entry.title, entry.subtitle, entry.badge, ...entry.keywords], tokens)) {
      settings.push({
        id: entry.id,
        group: 'settings',
        title: entry.title,
        subtitle: entry.subtitle,
        badge: entry.badge,
        path: entry.path,
      });
    }
  }

  const total = sessions.length + memories.length + drafts.length + settings.length;
  return { sessions, memories, drafts, settings, total };
}

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const tokens = Array.from(new Set(getQueryTokens(query))).sort((a, b) => b.length - a.length);
  if (tokens.length === 0 || !text) {
    return [{ text, hit: false }];
  }
  const pattern = new RegExp(`(${tokens.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(pattern);
  const result: HighlightSegment[] = [];
  for (const part of parts) {
    if (!part) continue;
    const lower = part.toLowerCase();
    const hit = tokens.some((tok) => tok === lower);
    result.push({ text: part, hit });
  }
  return result.length > 0 ? result : [{ text, hit: false }];
}
