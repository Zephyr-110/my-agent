import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OPS_IDENTITY_PATH } from './persona-identity.js';

export const MAIN_MEMORY_PATH = 'MEMORY.md';
export const MAIN_MEMORY_LIMIT = 6000;
export const MEMORY_ARCHIVE = '归档/旧记忆/';
export const OPS_HANDBOOK = '运维手册.md';
export const OWNER_PROFILE = '主人档案.md';
export const PROJECT_STATUS = '项目状态.md';
const OVERFLOW = '主记忆补充.md';
export const MAIN_MEMORY_INDEX_HEADING = '## 主题索引';
const INDEX_HEADING = MAIN_MEMORY_INDEX_HEADING;
const MANIFEST = '归档/记忆迁移清单.json';

const MAIN_MEMORY = `# 主记忆

## 主人与偏好
主人是自托管 Linux VPS 的全栈开发者。交流简洁；运维报告给实测数字、命令结果和异常。控制上下文和 2C4G 主机开销。

## 红线与服务器拓扑
- ops-hand 负责特权执行和 L3 审批，agent-brain 负责控制面与 SQLite，Caddy 负责 HTTPS 和反代；Brain 健康检查监听 \`127.0.0.1:8787/healthz\`。
- agent-ops 以非特权账户执行 Shell，不能访问 \`/run/my-agent\`、\`/etc/my-agent\` 或 Brain 密钥。L3 等主人批准，修改 /etc 前后按 etckeeper 流程留痕。
- VPS 上不重编译、不跑本地 Embedding，重型 CLI 串行。租户数据和两个人设的记忆按各自边界访问。

## 项目状态
My Agent 由 TypeScript Brain、React UI 和 Rust ops-hand 组成。当前提供运维对话与独立的宠物陪伴聊天。详细状态见项目档案。

## 查找与更新
对已有事实不确定时，先用 \`memory_search\` 查证。更新先搜索相关条目，找到后原地修改；主记忆留摘要和主题路径。
`;

interface MigrationEntry {
  source: string;
  archive: string;
  topic: string | null;
  title: string;
  keepActive: boolean;
}

const TITLES: Record<string, string> = {
  'SOUL.md': '原运维行为准则',
  'USER.md': '主人的长期偏好',
  'HEARTBEAT.md': '周期巡检与跨天事项',
  'INDEX.md': '原记忆索引',
  'ops/server-baseline.md': '服务器拓扑与权限基线',
  'ops/dream-latest.md': '最近一次记忆整理',
  'projects/my-agent.md': '项目架构与冒烟手册',
  'PET_SOUL.md': '原抠抠人设',
  'persona/voice-notes.md': '原抠抠口癖备忘',
  'profile/freelance-card.md': '对外接单名片',
  'public-memory.md': '公开记忆边界',
};

const RETAINED = new Set([
  'HEARTBEAT.md', 'INDEX.md', 'PET_SOUL.md', 'persona/voice-notes.md',
  'profile/freelance-card.md', 'public-memory.md', 'persona/public-memory.md', 'ops/dream-latest.md',
]);

export function listMarkdown(root: string, prefix = ''): string[] {
  const dir = path.join(root, prefix);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.name.startsWith('.') || rel === '归档') return [];
      if (entry.isDirectory()) return listMarkdown(root, rel);
      return entry.isFile() && rel.endsWith('.md') ? [rel] : [];
    });
}

export function isPetMemory(rel: string): boolean {
  return rel === 'PET_SOUL.md' || rel === 'public-memory.md' ||
    /^(persona|profile|pet-daily|portraits)\//.test(rel);
}

function classify(rel: string, raw: string): MigrationEntry {
  const day = rel.match(/(?:^|\/)(\d{4}-\d{2}-\d{2})(?:\D|$)/)?.[1];
  const originalTitle = raw.match(/^#\s+([^\r\n]+)/m)?.[1]?.trim();
  const directory = rel.split('/')[0];
  let topic: string | null;
  if (rel === 'INDEX.md' || isPetMemory(rel)) topic = null;
  else if (rel.startsWith('daily/') || day && /日记|diar|journal/i.test(rel)) {
    topic = day ? `daily/${day}.md` : '日记补记.md';
  } else if (rel === 'USER.md' || /主人|^user[\/_.-]/i.test(rel)) topic = OWNER_PROFILE;
  else if (/^(projects?|roadmap)[\/_.-]|项目/i.test(rel)) topic = PROJECT_STATUS;
  else if (rel === 'SOUL.md' || rel === 'HEARTBEAT.md' || /^(ops|servers?|infra|runbooks?)[\/_.-]|运维/i.test(rel)) {
    topic = OPS_HANDBOOK;
  } else topic = '其他记忆.md';
  const title = TITLES[rel] ?? (day && topic?.startsWith('daily/')
    ? `${day} 日记`
    : originalTitle && /\p{Script=Han}/u.test(originalTitle)
      ? originalTitle.replace(/^[\w-]+\s*[—:：]\s*/, '')
      : `${topic ? path.posix.basename(topic, '.md') : '原陪伴记忆'}（${path.posix.basename(rel, '.md')}）`);
  return {
    source: rel, archive: `${MEMORY_ARCHIVE}${rel}`, title, topic,
    keepActive: RETAINED.has(rel) || rel === topic || (directory === 'persona' || directory === 'profile'),
  };
}

export function writeMemoryAtomically(target: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, content, { flag: 'wx' });
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function read(root: string, rel: string): string {
  const abs = path.join(root, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
}

/** Snapshot all legacy Markdown first, then merge and retire the original paths. */
export function migrateOpsMemory(root: string): void {
  const manifest = path.join(root, MANIFEST);
  const generated = new Set([MAIN_MEMORY_PATH, OPS_IDENTITY_PATH, OPS_HANDBOOK, OWNER_PROFILE,
    PROJECT_STATUS, OVERFLOW, '其他记忆.md', '日记补记.md', 'persona/抠抠身份.md']);
  if (!fs.existsSync(manifest)) {
    const entries = listMarkdown(root).filter((rel) => !generated.has(rel)).map((rel) => {
      const bytes = fs.readFileSync(path.join(root, rel));
      const entry = classify(rel, bytes.toString('utf8'));
      const archive = path.join(root, entry.archive);
      if (!fs.existsSync(archive) || !bytes.equals(fs.readFileSync(archive))) {
        writeMemoryAtomically(archive, bytes);
      }
      return entry;
    });
    // Persist the inventory before writing any merged files so a restart uses the same snapshot.
    writeMemoryAtomically(manifest, JSON.stringify({ entries, completed: false }, null, 2));
  }

  const state = JSON.parse(fs.readFileSync(manifest, 'utf8')) as {
    entries: MigrationEntry[];
    completed: boolean;
  };
  if (!state.completed) {
    const sources = [...state.entries].sort((a, b) =>
      Number(b.source === b.topic) - Number(a.source === a.topic));
    for (const { source, archive, topic, title } of sources) {
      if (!topic) continue;
      const current = read(root, topic);
      const marker = `<!-- 原档：${archive} -->`;
      if (current.includes(marker)) continue;
      const original = read(root, archive).replace(/^\uFEFF/, '');
      const body = original.replace(/^# [^\r\n]+\r?\n/, '').trim();
      const heading = topic.startsWith('daily/') ? `${path.posix.basename(topic, '.md')} 日记`
        : path.posix.basename(topic, '.md');
      const content = source === topic
        ? `# ${heading}\n\n${marker}\n${body}\n`
        : `${current.trimEnd() || `# ${heading}`}\n\n## ${title}\n${marker}\n\n${body}\n`;
      writeMemoryAtomically(path.join(root, topic), content);
    }
    for (const { source, archive, keepActive } of state.entries) {
      const active = path.join(root, source);
      if (!keepActive && fs.existsSync(active) &&
          fs.readFileSync(active).equals(fs.readFileSync(path.join(root, archive)))) {
        fs.unlinkSync(active);
      }
    }
    const originalIndex = read(root, `${MEMORY_ARCHIVE}INDEX.md`);
    const retired = new Map(state.entries.filter(({ keepActive }) => !keepActive).map((entry) => [entry.source, entry]));
    if (originalIndex && read(root, 'INDEX.md') === originalIndex) {
      const currentPaths = new Set<string>();
      const liveIndex = originalIndex.split(/\r?\n/).flatMap((line) => {
        const source = line.match(/^-\s+`([^`]+)`/)?.[1];
        if (!source) return [line];
        const moved = retired.get(source);
        const target = moved ? moved.topic : source;
        if (!target || currentPaths.has(target)) return [];
        currentPaths.add(target);
        return [moved ? `- \`${target}\` — ${path.posix.basename(target, '.md')}` : line];
      }).join('\n');
      writeMemoryAtomically(path.join(root, 'INDEX.md'), liveIndex);
    }
    state.completed = true;
    writeMemoryAtomically(manifest, JSON.stringify(state, null, 2));
  }
  if (!read(root, MAIN_MEMORY_PATH)) {
    const recordedOwner = read(root, `${MEMORY_ARCHIVE}USER.md`).trim()
      .replace(/^# [^\r\n]+\r?\n/, '').trim();
    const ownerSummary = recordedOwner && Math.min(recordedOwner.length, 1000);
    const main = ownerSummary
      ? MAIN_MEMORY.replace('## 红线与服务器拓扑', `主人的既有档案摘要：\n${recordedOwner.slice(0, ownerSummary)}\n\n## 红线与服务器拓扑`)
      : MAIN_MEMORY;
    writeMemoryAtomically(path.join(root, MAIN_MEMORY_PATH), main);
  }
}

export function refreshMainMemory(
  root: string,
  indexEntry: (rel: string, content: string) => string,
  next?: string,
): string {
  const mainPath = path.join(root, MAIN_MEMORY_PATH);
  const current = next ?? read(root, MAIN_MEMORY_PATH);
  if (!current) return '';
  const indexStart = current.split(/\r?\n/).findIndex((line) => line.trim() === INDEX_HEADING);
  const body = (indexStart < 0 ? current : current.split(/\r?\n/).slice(0, indexStart).join('\n')).trimEnd();
  const paths = listMarkdown(root).filter((rel) =>
    rel !== MAIN_MEMORY_PATH && rel !== OPS_IDENTITY_PATH && rel !== 'INDEX.md' && !isPetMemory(rel));
  const priority = [OPS_HANDBOOK, PROJECT_STATUS, OWNER_PROFILE, OVERFLOW, 'HEARTBEAT.md'];
  const ordered = [...priority.filter((rel) => paths.includes(rel)),
    ...paths.filter((rel) => !priority.includes(rel) && !rel.startsWith('daily/')),
    ...paths.filter((rel) => rel.startsWith('daily/')).sort().reverse()];
  const index = (rel: string) => indexEntry(rel, read(root, rel));

  let summary = body;
  const heading = `\n\n${INDEX_HEADING}\n`;
  const topicLines = ordered.map(index);
  const overflowLine = `- \`${OVERFLOW}\` — 从主记忆下沉的完整记录`;
  const searchLine = '- 更多档案和往期日记可用 memory_search 检索。';
  const budget = MAIN_MEMORY_LIMIT - 1 - heading.length - overflowLine.length - searchLine.length - 2;
  if (summary.length > budget || `${summary}${heading}${topicLines.join('\n')}`.length > MAIN_MEMORY_LIMIT && summary.length > 4200) {
    const overflowPath = path.join(root, OVERFLOW);
    const marker = `<!-- ${createHash('sha256').update(body).digest('hex')} -->`;
    const existing = read(root, OVERFLOW);
    if (!existing.includes(marker)) {
      // The full pre-compaction text remains retrievable, including code blocks and tables.
      writeMemoryAtomically(overflowPath,
        `${existing.trimEnd() || '# 主记忆补充'}\n\n${marker}\n\n${body}\n`);
    }
    const maxSummary = Math.min(4200, budget);
    const boundary = summary.lastIndexOf('\n\n', maxSummary);
    summary = summary.slice(0, boundary >= 2000 ? boundary : maxSummary).trimEnd();
  }

  const lines = fs.existsSync(path.join(root, OVERFLOW))
    ? [overflowLine, ...topicLines.filter((line) => !line.startsWith(`- \`${OVERFLOW}\``))]
    : topicLines;
  let content = summary + heading;
  for (const line of lines) {
    if (content.length + line.length + searchLine.length + 2 > MAIN_MEMORY_LIMIT) break;
    content += line + '\n';
  }
  content += searchLine + '\n';
  if (content !== read(root, MAIN_MEMORY_PATH)) writeMemoryAtomically(mainPath, content);
  return content.trimEnd();
}
