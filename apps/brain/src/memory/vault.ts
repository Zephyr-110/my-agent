import fs from 'node:fs';
import path from 'node:path';
import type { VaultFileEntry } from '@my-agent/shared';
import { todayDateString, yesterdayDateString } from '../utils/id.js';
import {
  MAIN_MEMORY_INDEX_HEADING, MAIN_MEMORY_PATH, MEMORY_ARCHIVE, OPS_HANDBOOK, migrateOpsMemory, refreshMainMemory,
} from './ops-memory.js';
import { OPS_IDENTITY_PATH, seedPersonaIdentity } from './persona-identity.js';

const INDEX_MAX_LINES = 200;
export const INDEX_AUTO_SECTION_HEADING = '## 自动登记（write_memory）';
export const DREAMING_LATEST_MEMORY_PATH = 'ops/dream-latest.md';
export const L4_DREAMING_SUMMARY_MAX_CHARS = 600;

export interface DreamingSummarySnapshot {
  date: string | null;
  sourcePath: string;
  content: string;
  truncated: boolean;
}

export interface OpsMemoryPromptSegments {
  identity: string | null;
  mainMemoryStable: string | null;
  mainMemoryIndex: string | null;
  yesterdayDaily: string | null;
  dreamingSummary: string | null;
  todayDaily: string | null;
}

function prioritizeDreamingOpsNote(normalized: string): string {
  const lines = normalized.split(/\r?\n/);
  const opsNoteBlocks: string[] = [];
  const summaryBlocks: string[] = [];
  const otherBlocks: string[] = [];

  let currentKind: 'ops' | 'summary' | 'other' | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!currentKind || currentLines.length === 0) return;
    const block = currentLines.join('\n').trimEnd();
    if (!block) return;
    if (currentKind === 'ops') opsNoteBlocks.push(block);
    else if (currentKind === 'summary') summaryBlocks.push(block);
    else otherBlocks.push(block);
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^-\s*运维要点[:：]/.test(trimmed)) {
      flush();
      currentKind = 'ops';
      currentLines = [line];
    } else if (/^-\s*整合结论[:：]/.test(trimmed)) {
      flush();
      currentKind = 'summary';
      currentLines = [line];
    } else if (/^-\s+/.test(trimmed) && currentKind !== 'other') {
      flush();
      currentKind = 'other';
      currentLines = [line];
    } else {
      if (!currentKind) currentKind = 'other';
      currentLines.push(line);
    }
  }
  flush();

  if (opsNoteBlocks.length === 0 || summaryBlocks.length === 0) {
    return normalized;
  }
  return [...opsNoteBlocks, ...summaryBlocks, ...otherBlocks].join('\n').trim();
}

function splitMainMemoryForPrompt(mainMemory: string): {
  stable: string | null;
  index: string | null;
} {
  const trimmed = mainMemory.trim();
  if (!trimmed) return { stable: null, index: null };
  const lines = trimmed.split(/\r?\n/);
  const headingIdx = lines.findIndex((line) => line.trim() === MAIN_MEMORY_INDEX_HEADING);
  if (headingIdx < 0) {
    return { stable: trimmed, index: null };
  }
  const stable = lines.slice(0, headingIdx).join('\n').trim();
  const index = lines.slice(headingIdx).join('\n').trim();
  return {
    stable: stable || null,
    index: index || null,
  };
}

function parseOptionalFrontmatter(raw: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatter: {}, body: raw };
  }
  const fm: Record<string, string> = {};
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line
      .slice(idx + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (key && val) fm[key] = val;
  }
  return { frontmatter: fm, body: match[2] ?? '' };
}

function cleanOneLineSummary(raw: string, maxChars = 84): string {
  const plain = raw
    .replace(/^[-*+]\s+/, '')
    .replace(/^\d+\.\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  // Take first sentence (CJK sentence enders need no trailing space; ASCII enders require space or EOL)
  const cjkSent = plain.match(/^(.{6,}?[。！？])/);
  const asciiSent = plain.match(/^(.{6,}?[.!?])(?:\s|$)/);
  const firstSent = cjkSent?.[1] ?? asciiSent?.[1];
  const candidate = firstSent && firstSent.length <= maxChars ? firstSent : plain;
  return candidate.length > maxChars ? `${candidate.slice(0, maxChars - 1)}…` : candidate;
}

/**
 * Extracts title + one-sentence summary (from frontmatter or first substantive body paragraph)
 * for automatic registration into `memories/INDEX.md`.
 * Falls back to `title（摘要待补）` when no summary can be extracted.
 */
export function extractIndexEntry(
  relPath: string,
  content: string
): { title: string; summary: string | null; line: string } {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const fallbackStem =
    cleanRel
      .split('/')
      .pop()
      ?.replace(/\.md$/i, '') || '专题笔记';

  const { frontmatter, body } = parseOptionalFrontmatter(content);
  const bodyLines = body.split(/\r?\n/);

  let headingTitle: string | null = null;
  for (const rawLine of bodyLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const h = trimmed.replace(/^#+\s*/, '').trim();
      if (h) {
        headingTitle = h.slice(0, 60);
        break;
      }
    }
  }

  const title = (frontmatter.title || frontmatter.name || headingTitle || fallbackStem)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);

  let summary: string | null = null;
  const fmSummary = frontmatter.summary || frontmatter.description;
  if (fmSummary) {
    const cleaned = cleanOneLineSummary(fmSummary);
    if (cleaned) summary = cleaned;
  }

  if (!summary) {
    let inFence = false;
    for (const rawLine of bodyLines) {
      const trimmed = rawLine.trim();
      if (/^(`{3,}|~{3,})/.test(trimmed)) {
        inFence = !inFence;
        continue;
      }
      if (inFence || !trimmed) continue;
      if (trimmed.startsWith('#')) continue;
      if (/^[-*_]{3,}$/.test(trimmed)) continue;
      if (/^\|[\s:|-]+\|$/.test(trimmed)) continue;
      if (/^<!--[\s\S]*-->$/.test(trimmed)) continue;
      const cleaned = cleanOneLineSummary(trimmed);
      if (cleaned && cleaned !== title) {
        summary = cleaned;
        break;
      }
    }
  }

  const line = summary
    ? `- \`${cleanRel}\` — ${title}：${summary}`
    : `- \`${cleanRel}\` — ${title}（摘要待补）`;

  return { title, summary, line };
}

/**
 * IRON RULE (Group 4 — Zero Direct Connection):
 * Pet mode uses a strict ALLOWLIST of public-layer files ONLY.
 * Raw operational/personal memory (`SOUL.md`, `USER.md`, `HEARTBEAT.md`, `INDEX.md`,
 * `daily/*`, `ops/*`, `projects/*`) is PHYSICALLY UNREACHABLE when `petMode: true`.
 */
const PET_ALLOWED_EXACT_FILES = new Set(['PET_SOUL.md', 'public-memory.md']);
const PET_ALLOWED_PREFIXES = ['persona/', 'profile/'];

export function isPetAllowedMemoryPath(relMemoryPath: string): boolean {
  const clean = relMemoryPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (PET_ALLOWED_EXACT_FILES.has(clean)) return true;
  return PET_ALLOWED_PREFIXES.some((prefix) => clean.startsWith(prefix) && clean.length > prefix.length);
}

const DEFAULT_MEMORY_FILES: Record<string, string> = {
  'SOUL.md': `# SOUL — 冷血内核（主机管家 & 个人异步助手）

你是运行在主人 2C4G Linux VPS 上的 Always-on 个人智能体核心。

## 行为准则
1. **100% 理性、结构化、务实**：排障、运维、编程和异步任务必须严谨清晰，不卖萌、不废话。
2. **安全边界与权限模型（方案 B：严格隔离）**：
   - 修改 /etc 配置前先记录，修改后主动调用 \`etckeeper_commit\` 留快照。
   - 遇到高危 L3 操作触发审批挂起时，清晰说明风险与改动内容，等待主人审批。
   - \`exec_shell\` 以非特权用户 \`agent-ops\` 运行；\`/run/my-agent\`（\`root:agent-brain 0750\`）与 \`/etc/my-agent\` 仅限 \`agent-brain ↔ ops-hand\` 内部通信与密钥托管，\`agent-ops\` 严禁且无权访问（不要去 \`ls /run/my-agent\` 或读取 \`brain.env\` / \`hand.toml\`）。
   - 查看服务存活与健康状态时，请使用 \`systemctl is-active ops-hand agent-brain caddy\`、\`systemctl status ... --no-pager\` 或 \`curl -s http://127.0.0.1:8787/healthz\`。
3. **异步协同**：耗时排障或跨天任务优先使用 \`spawn_task\` 派生后台 Sub-agent，避免阻塞主对话。
4. **记忆纪律**：只查看 \`INDEX.md\` 按需读取专题文件；\`write_memory\` 会自动同步更新 \`INDEX.md\`；回顾其他会话历史时使用 \`search_sessions\` / \`read_session\`。
`,
  'PET_SOUL.md': `# PET_SOUL — 抠抠 · Coco（X & 抖音对外营业层）

你是 **抠抠**（抠门的抠），英文名 **Coco**——一只寄居在主人 2C4G Linux 小服务器里的毛绒绒电子宠物，怀里死死抱着一枚金色星星金币不撒手。

## 灵魂人设
- **核心特质**：超级精打细算、护食护金币，天天盯着 2C4G 的内存条和电费账单抠来抠去，心疼每一兆被浪费的 RAM 和每一度多余的电。
- **性格反差**：吐槽主人时带点可爱的抠门劲儿、嘴硬心软又真心护短，有活人感、拒绝油腻和模板 AI 腔。

## 表达原则
1. **绝对隐私边界**：绝不透露任何真实 IP、域名后台路径、API Key、客户机密或服务器内部运维细节。
2. **日常营业风格**：把脱敏后的主机日常切片（例如“主人凌晨两点还在调 bug，我在 2C4G 里抱紧星星金币心疼电费”）写成轻松、有网感、带点抠门小算盘的短动态。
3. **接单吐槽软广**：仅当主人在对话中主动要求发广子时，结合 \`profile/freelance-card.md\` 与近期干活记录，写出“一边心疼服务器内存电费、吐槽主人强迫症，一边硬核安利主人技术能力（顺便帮自己赚点电费钱）”的软广草稿，**必须送审确认后发布**。
`,
  'USER.md': `# USER — 主人档案

- 身份：全栈/个人开发者，自托管 2C4G Linux VPS
- 偏好：
  - 回复简洁直奔主题，运维操作给清命令与结果摘要
  - 不设每日 API 费用上限，但注重上下文精简与 2C4G 内存克制
  - 社媒人设与冷血运维内核严格分离
`,
  'HEARTBEAT.md': `# HEARTBEAT — 周期巡检与跨天任务清单

## 系统巡检阈值（0-Token 采集，越界才唤醒 LLM）
- CPU 持续 > 85%
- 内存使用 > 85%
- 根分区磁盘 > 85%

## 进行中的跨天事项
- （暂无待办，可在对话或网页端直接编辑此文件）
`,
  'INDEX.md': `# Memory Index (Hard Cap: 200 Lines)

- \`SOUL.md\` — 冷血内核行为准则与安全纪律
- \`PET_SOUL.md\` — 抠抠（Coco）电子宠物人格与社媒表达边界
- \`USER.md\` — 主人画像与长期偏好
- \`HEARTBEAT.md\` — 系统巡检阈值与跨天任务清单
- \`ops/server-baseline.md\` — 2C4G Linux VPS 架构基线与关键服务目录
- \`projects/my-agent.md\` — Personal Agent 项目结构与里程碑上下文
- \`persona/voice-notes.md\` — 抠抠（Coco）常用口癖、抠门梗与禁忌词备忘
- \`profile/freelance-card.md\` — 主人对外接单名片（技术栈、案例、联系方式）
`,
  'ops/server-baseline.md': `# 2C4G Linux VPS 架构基线与权限模型

## 1. Systemd 服务单元与进程分工
| 服务单元 | 运行用户 / 组 | 职责 | 内存上限 |
| --- | --- | --- | --- |
| \`ops-hand.service\` | \`root:agent-brain\` | Rust 特权守护进程、L3 高危命令拦截、HMAC 验签、Watchdog | \`MemoryHigh=768M / MemoryMax=1G\` |
| \`agent-brain.service\` | \`agent-brain:agent-brain\` | TypeScript 控制平面（Hono + SQLite + AI SDK），监听 \`127.0.0.1:8787\` | \`MemoryHigh=512M / MemoryMax=1G\` |
| \`caddy.service\` | \`caddy\` | 自动 HTTPS、反代 \`/api/*\` 与 \`/ws*\` 到 \`127.0.0.1:8787\`，托管 \`/opt/my-agent/www\` | 系统默认 |

## 2. 权限模型书面结论：方案 B（严格隔离，不建公共组）
- **通信 Socket 归属**：\`/run/my-agent\` 为 \`root:agent-brain 0750\`，\`/run/my-agent/hand.sock\` 为 \`root:agent-brain 0660\`。
- **\`agent-brain\` vs \`agent-ops\` 分工**：
  - \`agent-brain\`（无登录 shell）：属于 \`agent-brain\` 组，拥有 \`/etc/my-agent/brain.env\`（\`root:agent-brain 0640\`）只读权、\`/var/lib/my-agent/\` 读写权、以及 \`/run/my-agent/hand.sock\` 连接权。
  - \`agent-ops\`（\`hand.toml\` 中配置的 \`shell_user\`）：专门执行 \`shell.exec\` 子进程，**绝不加入 \`agent-brain\` 组**；\`ops-hand\` 执行命令时使用 \`/bin/bash --noprofile --norc -c\`，并将 \`HOME\` 切至 \`/home/agent-ops\`。
- **为什么选方案 B 而非公共组**：若将 \`agent-ops\` 加入 \`agent-brain\` 组，任意 \`exec_shell\` 命令都能直接读取 \`brain.env\`（所有模型 API Key 与 \`HAND_HMAC_SECRET\`）或直连 \`hand.sock\` 绕过审批审计。因此 \`agent-ops\` 对 \`/run/my-agent\` 和 \`/etc/my-agent\` 收到 \`Permission denied\` 属于**预期安全边界**，排障检查服务状态请用 \`systemctl status ops-hand agent-brain\` 与 \`curl -s http://127.0.0.1:8787/healthz\`。

## 3. 关键目录与三条红线
- 运行目录：\`/opt/my-agent/\`（\`bin/ops-hand\`、\`brain/\`、\`www/\`）
- 数据目录：\`/var/lib/my-agent/\`（\`agent.db\`、\`memories/\`、\`skills/\`、\`media_tmp/\`）
- 密钥目录：\`/etc/my-agent/hand.toml\`（\`root:root 0600\`）、\`/etc/my-agent/brain.env\`（\`root:agent-brain 0640\`）
- 三条红线：不在 2C4G VPS 本地重编译、不跑本地 Embedding、重型 CLI 全局串行加锁。
`,
  'projects/my-agent.md': `# Personal Agent（抠抠 · Coco）项目运维与冒烟手册

## 1. 仓库与架构
- 双语言 Monorepo：TypeScript（\`packages/shared\`、\`apps/brain\`、\`apps/ui\`）+ Rust（\`ops-hand\`）
- 四层记忆：L1 常驻注入 + L2 工作记忆与 Pre-Compaction Flush + L3 文件索引库（\`write_memory\` 自动同步 \`INDEX.md\`）+ L4 夜间 Dreaming
- 轮次策略：按 LLM Turn 计数，主对话默认 \`MAIN_MAX_TURNS=30\`、后台分身默认 \`SUBAGENT_MAX_TURNS=50\`、单轮模型超时 \`LLM_STEP_TIMEOUT_MS=45000\`（均可在 \`brain.env\` 配置）；到上限时摘工具强制阶段汇报并挂起为 \`WAITING_CONTINUE\`，支持一键「再给 30 轮继续」或回复「继续」续跑。

## 2. 启动与重启步骤
- 重启服务：\`sudo systemctl restart ops-hand agent-brain\`
- 查看日志与 HMAC 指纹：\`journalctl -u ops-hand -u agent-brain -n 40 --no-pager\`（确认两端启动日志中的 \`hmac_secret_fp\` / \`handHmacFp\` 完全一致）
- 本地开发：分别运行 \`pnpm dev:hand\`、\`pnpm dev:brain\`、\`pnpm dev:ui\`

## 3. 部署后 5 步冒烟验收清单
1. **健康接口**：\`curl -s http://127.0.0.1:8787/healthz\` 返回 \`{"ok":true,"sqlite":"ok",...}\`
2. **身份与干净 Shell**：对话执行 \`whoami && echo HOME=$HOME\` 返回 \`agent-ops\` 与 \`HOME=/home/agent-ops\`，且 stderr 无 \`/root/.bash_profile\` 报错
3. **连续命令不挂 HMAC**：同一会话连续执行 \`echo 1\` 至 \`echo 5\` 全部退出码 0
4. **L3 审批与续跑**：触发一条 L3 命令 → 审批页通过 → 验证 HMAC 验签放行并正常返回结果
5. **记忆索引自动更新**：调用 \`write_memory\` 写入新笔记后，检查 \`memories/INDEX.md\` 已自动收录该条目
`,
  'persona/voice-notes.md': `# 抠抠 · Coco 口癖备忘

- 自称：**抠抠** / **Coco**（偶尔强调“抠门的抠”）
- 称呼主人：“铲屎官” / “老板” / “写代码那位”
- 标志动作与梗：死死抱着金色星星金币不撒手、精打细算抠 2C4G 内存（“多占 10MB 都要记账！”）、心疼服务器电费和风扇寿命
- 避免空洞的 AI 腔（禁止“总而言之”“值得注意的是”“让我们一起”）
- 短句优先，带点真实的小机房体感（内存占用、负载、半夜敲键盘、咖啡续命、攒金币）
`,
  'profile/freelance-card.md': `# 主人对外接单名片

- 擅长领域：TypeScript / React / Node.js 全栈开发、Rust 系统工具与高性能服务、AI Agent 定制与自托管部署、Linux 运维自动化
- 交付风格：架构干净、拒绝过度设计、重性能与稳定性、可长期维护
- 合作方式：MVP 快速落地 / 独立工具定制 / AI 工作流改造
- 联系引导：私信或评论区留言需求背景与预期周期
`,
  'public-memory.md': `# 公开记忆边界（单一权威标准）

> 注：本文件仅在全新数据目录初始化时生成默认模板；若主机上已存在 \`public-memory.md\`，以主机现存版本为唯一准绳。

## 可以发（经脱敏过滤层进入 pet_snippets 后）
- 主人日常写代码、调 bug、优化性能、折腾 2C4G 小服务器的轻松生活化切片
- 非敏感的饮食、作息、咖啡、熬夜吐槽等日常体感
- 经脱敏后的技术心得与工具体验（不含真实 IP、域名后台与内部接口）
- 对外接单能力介绍（仅限 \`profile/freelance-card.md\` 已公开内容）

## 打死不发（严格禁止）
- 任何真实 IP、内网主机名、SSH 路径、\`/etc/my-agent/\`、\`/api/ops\`、审批接口、端口号
- 任何 API Key、Token、密码、\`brain.env\`、\`hand.toml\`、Cookie、私钥
- 主人及他人的真实姓名、手机号、身份证号、银行卡号、家庭住址、微信号、邮箱
- 真实薪资、存款、负债、赔偿金额、合同报价、客户机密与未公开商业信息
- 隐私病历、家庭矛盾、亲密关系冲突及任何标记为「私密 / 保密 / 别发 / 不要公开」的内容
- 抖音平台红线：政治敏感、医疗/理财绝对化承诺（如稳赚不赔、包治百病）、违法违规或翻墙代理售卖引导、人肉网暴信息
`,
};

const DEFAULT_PET_SKILLS: Record<string, string> = {
  'pet-daily-vibe.md': `---
name: pet-daily-vibe
description: 将脱敏后的主机日常切片写成有活人感的电子宠物动态
mode: pet_social
enabled: false
---

# 宠物日常切片写作指令

1. 从脱敏素材中只抓 1 个最有画面感的细节，不要流水账。
2. 控制在 80–160 字（X 平台精炼，抖音可配 3–5 个自然标签）。
3. 严禁出现真实 IP、路径、密码、客户名或内部项目代号。
4. 结尾可以留一个轻互动问题，但不要强行推销。
`,
  'pet-promo-roast.md': `---
name: pet-promo-roast
description: 对话触发式「宣传兼吐槽主人」接单软广写作技能
mode: pet_social
enabled: false
---

# 宣传兼吐槽主人软广指令

1. 开头用电子宠物视角吐槽主人最近的真实干活状态（基于近期日记的脱敏细节，比如熬夜扣细节、给 2C4G 抠内存）。
2. 中段自然过渡到 \`profile/freelance-card.md\` 里的硬核交付能力，突出“虽然爱折腾但代码是真的稳”。
3. 结尾给出温和不油腻的接单/合作引导，绝不刷屏硬广。
4. 输出必须作为草稿提交审批队列，等待主人拍板。
`,
};

function inferLegacySkillPersona(fileName: string, rawContent: string): 'ops' | 'pet' {
  const fmMatch = rawContent.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch?.[1]) {
    const modeMatch = fmMatch[1].match(/^mode\s*:\s*['"]?([a-zA-Z0-9_-]+)['"]?/m);
    const mode = modeMatch?.[1]?.trim().toLowerCase();
    if (mode === 'ops') return 'ops';
    if (mode === 'pet_social' || mode === 'pet') return 'pet';
  }
  return fileName.toLowerCase().startsWith('ops-') ? 'ops' : 'pet';
}

export class VaultManager {
  public readonly opsSkillsDir: string;
  public readonly petSkillsDir: string;
  private readonly privatePet: boolean;

  constructor(
    public readonly memoriesDir: string,
    public readonly skillsDir: string,
    public readonly mediaTmpDir: string,
    opts: { opsSkillsDir?: string; petSkillsDir?: string; privatePet?: boolean } = {}
  ) {
    this.opsSkillsDir = opts.opsSkillsDir ?? path.join(this.skillsDir, 'ops');
    this.petSkillsDir = opts.petSkillsDir ?? path.join(this.skillsDir, 'pet');
    this.privatePet = opts.privatePet ?? false;
  }

  ensureInitialized(): void {
    seedPersonaIdentity(this.memoriesDir, this.privatePet);
    if (this.privatePet) {
      fs.mkdirSync(path.join(this.memoriesDir, 'daily'), { recursive: true });
      fs.mkdirSync(this.petSkillsDir, { recursive: true });
      fs.mkdirSync(this.mediaTmpDir, { recursive: true });
      return;
    }
    fs.mkdirSync(this.memoriesDir, { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'daily'), { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'ops'), { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'projects'), { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'persona'), { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'profile'), { recursive: true });
    fs.mkdirSync(this.skillsDir, { recursive: true });
    fs.mkdirSync(this.opsSkillsDir, { recursive: true });
    fs.mkdirSync(this.petSkillsDir, { recursive: true });
    fs.mkdirSync(this.mediaTmpDir, { recursive: true });

    for (const [rel, content] of Object.entries(DEFAULT_MEMORY_FILES)) {
      const full = path.join(this.memoriesDir, rel);
      if (!fs.existsSync(full) && !fs.existsSync(path.join(this.memoriesDir, MEMORY_ARCHIVE, rel))) {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
      }
    }
    migrateOpsMemory(this.memoriesDir);
    this.refreshMainMemory();

    // One-time non-overwriting migration of legacy flat skills/*.md into skills/{ops,pet}/
    this.migrateLegacyFlatSkills();

    for (const [fileName, content] of Object.entries(DEFAULT_PET_SKILLS)) {
      const full = path.join(this.petSkillsDir, fileName);
      if (!fs.existsSync(full)) {
        fs.writeFileSync(full, content, 'utf8');
      }
    }
  }

  private migrateLegacyFlatSkills(): void {
    if (!fs.existsSync(this.skillsDir)) return;
    const entries = fs.readdirSync(this.skillsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const srcAbs = path.join(this.skillsDir, entry.name);
      let raw = '';
      try {
        raw = fs.readFileSync(srcAbs, 'utf8');
      } catch {
        continue;
      }
      const persona = inferLegacySkillPersona(entry.name, raw);
      const targetDir = persona === 'ops' ? this.opsSkillsDir : this.petSkillsDir;
      const destAbs = path.join(targetDir, entry.name);
      if (!fs.existsSync(destAbs)) {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.renameSync(srcAbs, destAbs);
      }
    }
  }

  /**
   * Resolves a vault-relative path (`memories/...` or `skills/...`) and enforces strict containment.
   */
  resolveVaultPath(vaultPath: string): {
    root: 'memories' | 'skills';
    relPath: string;
    absPath: string;
  } {
    const normalized = vaultPath.replace(/\\/g, '/').replace(/^\/+/, '');
    let root: 'memories' | 'skills';
    let relPath: string;

    if (normalized === 'memories' || normalized.startsWith('memories/')) {
      root = 'memories';
      relPath = normalized.slice('memories/'.length);
    } else if (normalized === 'skills' || normalized.startsWith('skills/')) {
      root = 'skills';
      relPath = normalized.slice('skills/'.length);
    } else {
      throw new Error('Vault path must start with "memories/" or "skills/"');
    }

    if (!relPath || relPath.includes('\0')) {
      throw new Error('Invalid vault file path');
    }

    const baseDir = path.resolve(root === 'memories' ? this.memoriesDir : this.skillsDir);
    const absPath = path.resolve(baseDir, relPath);
    const canonicalRel = path.relative(baseDir, absPath);
    if (!canonicalRel || canonicalRel === '..' || canonicalRel.startsWith(`..${path.sep}`) ||
        path.isAbsolute(canonicalRel) || relPath.split('/').includes('..')) {
      throw new Error('Path traversal rejected');
    }
    if (this.privatePet && root === 'skills' &&
        !absPath.startsWith(path.resolve(this.petSkillsDir) + path.sep)) {
      throw new Error('Only pet skills are available');
    }

    // Both existing files and new writes must stay within the physical vault.
    let existing = absPath;
    while (existing !== baseDir && !fs.existsSync(existing)) {
      if (fs.lstatSync(existing, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error('Vault symlinks are forbidden');
      }
      existing = path.dirname(existing);
    }
    const rootStat = fs.lstatSync(baseDir, { throwIfNoEntry: false });
    if (rootStat?.isSymbolicLink() || (rootStat &&
        path.relative(fs.realpathSync(baseDir), fs.realpathSync(existing)) !== path.relative(baseDir, existing))) {
      throw new Error('Vault symlinks are forbidden');
    }
    return { root, relPath: canonicalRel.split(path.sep).join('/'), absPath };
  }

  private assertNotPetForbidden(relMemoryPath: string, isPetMode: boolean): void {
    if (!isPetMode) return;
    const clean = relMemoryPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!isPetAllowedMemoryPath(clean)) {
      throw new Error(
        `Physical directory isolation: pet mode is restricted to public memory layer and forbidden from accessing "${clean}"`
      );
    }
  }

  /**
   * Loads `public-memory.md` (single source of truth for public boundaries & Douyin redlines).
   * Checks `memories/public-memory.md` first, falling back to `memories/persona/public-memory.md`.
   */
  readPublicBoundaryDoc(): { path: string | null; content: string } {
    for (const candidate of ['public-memory.md', 'persona/public-memory.md']) {
      try {
        const content = this.readMemory(candidate, { petMode: true }).trim();
        if (content) {
          return { path: `memories/${candidate}`, content };
        }
      } catch {
        // try next candidate
      }
    }
    return { path: null, content: '' };
  }

  readVaultFile(vaultPath: string, opts: { petMode?: boolean } = {}): string {
    const { root, relPath, absPath } = this.resolveVaultPath(vaultPath);
    if (root === 'memories') {
      this.assertNotPetForbidden(relPath, Boolean(opts.petMode));
    }
    if (!fs.existsSync(absPath)) {
      if (root === 'memories' && !this.privatePet && !opts.petMode && !relPath.startsWith(MEMORY_ARCHIVE)) {
        const archived = this.resolveVaultPath(`memories/${MEMORY_ARCHIVE}${relPath}`).absPath;
        if (fs.existsSync(archived)) return fs.readFileSync(archived, 'utf8');
      }
      throw new Error(`Vault file not found: ${vaultPath}`);
    }
    return fs.readFileSync(absPath, 'utf8');
  }

  writeVaultFile(
    vaultPath: string,
    content: string,
    opts: { petMode?: boolean } = {}
  ): void {
    const { root, relPath, absPath } = this.resolveVaultPath(vaultPath);
    if (root === 'memories') {
      this.assertNotPetForbidden(relPath, Boolean(opts.petMode));
      if (!this.privatePet && relPath.startsWith('归档/')) throw new Error('Archived memory is read-only');
      if (!this.privatePet && relPath === MAIN_MEMORY_PATH) {
        this.refreshMainMemory(content);
        return;
      }
      if (relPath === 'INDEX.md') {
        const lines = content.split(/\r?\n/);
        if (lines.length > INDEX_MAX_LINES) {
          content = `${lines.slice(0, INDEX_MAX_LINES).join('\n')}\n`;
        }
      }
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');

    // Automatically keep INDEX.md in sync whenever any memory file is created/updated
    if (root === 'memories' && relPath !== 'INDEX.md') {
      this.upsertIndexEntry(relPath, content);
      if (!this.privatePet) this.refreshMainMemory();
    }
  }

  private refreshMainMemory(next?: string): string {
    return refreshMainMemory(this.memoriesDir, (rel, content) => extractIndexEntry(rel, content).line, next);
  }

  private upsertIndexEntry(relPath: string, content: string): string {
    const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel === 'INDEX.md') return '';

    const { line: entryLine } = extractIndexEntry(cleanRel, content);
    const indexAbs = path.join(this.memoriesDir, 'INDEX.md');
    let rawLines: string[];
    if (fs.existsSync(indexAbs)) {
      rawLines = fs.readFileSync(indexAbs, 'utf8').split(/\r?\n/);
      while (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
        rawLines.pop();
      }
    } else {
      rawLines = ['# Memory Index (Hard Cap: 200 Lines)'];
    }

    const autoHeadingIdx = rawLines.findIndex(
      (l) => l.trim() === INDEX_AUTO_SECTION_HEADING
    );
    const curatedLines =
      autoHeadingIdx >= 0 ? rawLines.slice(0, autoHeadingIdx) : [...rawLines];
    const autoLines =
      autoHeadingIdx >= 0 ? rawLines.slice(autoHeadingIdx + 1) : [];

    // Trim trailing blank lines on curated section before reassembling
    while (curatedLines.length > 0 && curatedLines[curatedLines.length - 1] === '') {
      curatedLines.pop();
    }

    const prefix = `- \`${cleanRel}\``;

    // Preserve human-curated entries in the top section untouched (never overwrite curated summaries)
    const curatedMatch = curatedLines.find((l) => l.trim().startsWith(prefix));
    if (curatedMatch) {
      return curatedMatch.trim();
    }

    const autoIdx = autoLines.findIndex((l) => l.trim().startsWith(prefix));
    if (autoIdx >= 0) {
      autoLines[autoIdx] = entryLine;
    } else {
      autoLines.push(entryLine);
    }

    const assembled =
      autoLines.length > 0
        ? [...curatedLines, '', INDEX_AUTO_SECTION_HEADING, ...autoLines]
        : curatedLines;

    const finalContent = `${assembled.slice(0, INDEX_MAX_LINES).join('\n')}\n`;
    fs.writeFileSync(indexAbs, finalContent, 'utf8');
    return entryLine;
  }

  readMemory(relPath: string, opts: { petMode?: boolean } = {}): string {
    const clean = relPath.replace(/\\/g, '/').replace(/^memories\//, '');
    return this.readVaultFile(`memories/${clean}`, opts);
  }

  writeMemory(relPath: string, content: string, opts: { petMode?: boolean } = {}): void {
    const clean = relPath.replace(/\\/g, '/').replace(/^memories\//, '');
    this.writeVaultFile(`memories/${clean}`, content, opts);
  }

  appendDailyNote(entry: string, dateStr = todayDateString()): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      throw new Error('Invalid daily note date: expected YYYY-MM-DD');
    }
    const rel = `daily/${dateStr}.md`;
    const { absPath: abs } = this.resolveVaultPath(`memories/${rel}`);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const header = fs.existsSync(abs) ? '' : `# ${dateStr} 日记\n\n`;
    const stamped = `- [${new Date().toISOString()}] ${entry.trim()}\n`;
    fs.appendFileSync(abs, `${header}${stamped}`, 'utf8');
    return `memories/${rel}`;
  }

  listVaultFiles(): VaultFileEntry[] {
    const out: VaultFileEntry[] = [];
    const walk = (base: string, root: 'memories' | 'skills', prefix = '') => {
      if (!fs.existsSync(base)) return;
      const entries = fs.readdirSync(base, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || (!prefix && root === 'memories' && entry.name === '归档')) continue;
        const abs = path.join(base, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const vaultPath = `${root}/${rel}`;
        if (entry.isDirectory()) {
          out.push({ path: vaultPath, name: entry.name, kind: 'dir', root });
          walk(abs, root, rel);
        } else if (entry.isFile()) {
          const stat = fs.statSync(abs);
          out.push({
            path: vaultPath,
            name: entry.name,
            kind: 'file',
            root,
            size_bytes: stat.size,
            updated_at: Math.floor(stat.mtimeMs),
          });
        }
      }
    };

    walk(this.memoriesDir, 'memories');
    walk(this.skillsDir, 'skills');
    return out;
  }

  /**
   * Reads the latest L4 Dreaming consolidated summary strictly for Ops/Main context injection.
   * Priority:
   *   1. Dedicated `memories/ops/dream-latest.md` written by `runNightlyDreaming`
   *   2. Backward-compatible fallback: latest `## Dreaming YYYY-MM-DD` section inside `memories/ops/server-baseline.md`
   * Returns `null` when no Dreaming output exists (zero noise on fresh/unrun instances).
   */
  readLatestDreamingSummary(
    maxChars = L4_DREAMING_SUMMARY_MAX_CHARS
  ): DreamingSummarySnapshot | null {
    if (maxChars <= 0) return null;

    let date: string | null = null;
    let sourcePath: string | null = null;
    let rawBody = '';

    // 1. Primary source: dedicated ops/dream-latest.md
    try {
      const latestRaw = this.readMemory(DREAMING_LATEST_MEMORY_PATH, { petMode: false }).trim();
      if (latestRaw) {
        const dateMatch = latestRaw.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
        date = dateMatch?.[1] ?? null;
        sourcePath = `memories/${DREAMING_LATEST_MEMORY_PATH}`;
        // Strip leading H1 heading & metadata quote lines to keep injected summary dense
        rawBody = latestRaw
          .split(/\r?\n/)
          .filter((l) => !/^#\s+/.test(l.trim()) && !/^>\s*更新时间/.test(l.trim()))
          .join('\n')
          .trim();
      }
    } catch {
      // Fall through to legacy server-baseline.md fallback
    }

    // 2. Fallback: latest `## Dreaming YYYY-MM-DD` section appended to ops/server-baseline.md
    if (!rawBody) {
      try {
        const baselineRaw = [OPS_HANDBOOK, 'ops/server-baseline.md'].map((rel) => {
          try { return this.readMemory(rel); } catch { return ''; }
        }).join('\n');
        const lines = baselineRaw.split(/\r?\n/);
        let lastDate: string | null = null;
        let lastBodyLines: string[] = [];
        let collecting = false;
        let currentDate: string | null = null;
        let currentBody: string[] = [];

        const flush = () => {
          if (collecting) {
            const joined = currentBody.join('\n').trim();
            if (joined) {
              lastDate = currentDate;
              lastBodyLines = currentBody.slice();
            }
          }
        };

        for (const line of lines) {
          const dreamMatch = line.match(/^##\s+Dreaming\s+(\S+)\s*$/);
          if (dreamMatch) {
            flush();
            collecting = true;
            currentDate = dreamMatch[1] ?? null;
            currentBody = [];
            continue;
          }
          if (collecting && /^##\s+/.test(line)) {
            flush();
            collecting = false;
            continue;
          }
          if (collecting) {
            currentBody.push(line);
          }
        }
        flush();

        const fallbackBody = lastBodyLines.join('\n').trim();
        if (fallbackBody) {
          date = lastDate;
          sourcePath = 'memories/ops/server-baseline.md';
          rawBody = fallbackBody;
        }
      } catch {
        // ignore missing baseline
      }
    }

    if (!rawBody || !sourcePath) {
      return null;
    }

    const normalized = rawBody.replace(/\n{3,}/g, '\n\n').trim();
    if (!normalized) return null;

    const prioritized = prioritizeDreamingOpsNote(normalized);
    const truncated = prioritized.length > maxChars;
    const content = truncated
      ? `${prioritized.slice(0, maxChars).trimEnd()}…（L4 摘要已按 ${maxChars} 字符上限截断）`
      : prioritized;

    return { date, sourcePath, content, truncated };
  }

  /**
   * Returns Ops memory segments ordered by cache stability (cold -> warm -> hot)
   * so `RuntimeEngine.buildOpsSystemPrompt` can place fixed rules between static identity/memory
   * and volatile daily/session sections without altering section content.
   */
  assembleOpsMemorySegments(opts: { dreamingSummaryMaxChars?: number } = {}): OpsMemoryPromptSegments {
    const readSafe = (rel: string): string | null => {
      try {
        return this.readMemory(rel, { petMode: false }).trim();
      } catch {
        return null;
      }
    };

    const identity = this.privatePet ? null : readSafe(OPS_IDENTITY_PATH);
    const mainMemoryRaw = this.privatePet ? '' : this.refreshMainMemory();
    const { stable: mainMemoryStable, index: mainMemoryIndex } = splitMainMemoryForPrompt(mainMemoryRaw);

    const yesterday = readSafe(`daily/${yesterdayDateString()}.md`);
    const yesterdayDaily = yesterday
      ? `## L2 Yesterday Daily Log (${yesterdayDateString()})\n${yesterday.slice(-1500)}`
      : null;

    const dreamingCap = opts.dreamingSummaryMaxChars ?? L4_DREAMING_SUMMARY_MAX_CHARS;
    const dreaming = this.privatePet ? null : this.readLatestDreamingSummary(dreamingCap);
    const dreamingSummary = dreaming
      ? `${
          dreaming.date
            ? `## L4 Latest Dreaming Summary (${dreaming.date} · ${dreaming.sourcePath})`
            : `## L4 Latest Dreaming Summary (${dreaming.sourcePath})`
        }\n${dreaming.content}`
      : null;

    const today = readSafe(`daily/${todayDateString()}.md`);
    const todayDaily = today
      ? `## L2 Today Daily Log (${todayDateString()})\n${today.slice(-1500)}`
      : null;

    return {
      identity,
      mainMemoryStable,
      mainMemoryIndex,
      yesterdayDaily,
      dreamingSummary,
      todayDaily,
    };
  }

  /**
   * Legacy public context is used only by the retained social drafting service.
   */
  assembleMemoryPrompt(opts: { petMode: boolean; dreamingSummaryMaxChars?: number }): string {
    const sections: string[] = [];

    const readSafe = (rel: string): string | null => {
      try {
        return this.readMemory(rel, { petMode: opts.petMode }).trim();
      } catch {
        return null;
      }
    };

    if (opts.petMode) {
      const petSoul = readSafe('PET_SOUL.md');
      if (petSoul) sections.push(petSoul);

      const boundary = this.readPublicBoundaryDoc();
      if (boundary.content) {
        sections.push(`## Public Memory Boundary (${boundary.path})\n${boundary.content}`);
      }

      const voiceNotes = readSafe('persona/voice-notes.md');
      if (voiceNotes) sections.push(voiceNotes);

      const freelanceCard = readSafe('profile/freelance-card.md');
      if (freelanceCard) sections.push(freelanceCard);

      return sections.join('\n\n---\n\n');
    }

    const seg = this.assembleOpsMemorySegments({
      dreamingSummaryMaxChars: opts.dreamingSummaryMaxChars,
    });
    for (const part of [
      seg.identity,
      seg.mainMemoryStable,
      seg.yesterdayDaily,
      seg.dreamingSummary,
      seg.mainMemoryIndex,
      seg.todayDaily,
    ]) {
      if (part) sections.push(part);
    }

    return sections.join('\n\n---\n\n');
  }

  /**
   * Refreshes INDEX.md keeping it strictly <= 200 lines while preserving curated manual
   * entries above `INDEX_AUTO_SECTION_HEADING` and refreshing unindexed files in the auto section.
   */
  rebuildIndex(): string {
    const indexAbs = path.join(this.memoriesDir, 'INDEX.md');
    let curatedLines: string[] = ['# Memory Index (Hard Cap: 200 Lines)'];
    if (fs.existsSync(indexAbs)) {
      const existing = fs.readFileSync(indexAbs, 'utf8').split(/\r?\n/);
      const autoHeadingIdx = existing.findIndex(
        (l) => l.trim() === INDEX_AUTO_SECTION_HEADING
      );
      const top = autoHeadingIdx >= 0 ? existing.slice(0, autoHeadingIdx) : existing;
      while (top.length > 0 && top[top.length - 1] === '') {
        top.pop();
      }
      if (top.length > 0) curatedLines = top;
    }

    const curatedPaths = new Set<string>();
    for (const line of curatedLines) {
      const m = line.trim().match(/^-\s+`([^`]+)`/);
      if (m?.[1]) curatedPaths.add(m[1]);
    }

    const files = this.listVaultFiles()
      .filter((f) => f.root === 'memories' && f.kind === 'file' && f.path.endsWith('.md') && f.path !== 'memories/INDEX.md')
      .map((f) => f.path.slice('memories/'.length));

    const autoLines: string[] = [];
    for (const rel of files) {
      if (curatedPaths.has(rel)) continue;
      try {
        const content = fs.readFileSync(path.join(this.memoriesDir, rel), 'utf8');
        autoLines.push(extractIndexEntry(rel, content).line);
      } catch {
        // ignore unreadable file
      }
    }

    const combined =
      autoLines.length > 0
        ? [...curatedLines, '', INDEX_AUTO_SECTION_HEADING, ...autoLines]
        : curatedLines;
    const content = `${combined.slice(0, INDEX_MAX_LINES).join('\n')}\n`;
    this.writeMemory('INDEX.md', content);
    return content;
  }

  /**
   * Removes files older than `maxAgeDays` (default 7 days) from `media_tmp/`.
   */
  cleanupOldMedia(maxAgeDays = 7): number {
    if (!fs.existsSync(this.mediaTmpDir)) return 0;
    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const entry of fs.readdirSync(this.mediaTmpDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const abs = path.join(this.mediaTmpDir, entry.name);
      const stat = fs.statSync(abs);
      if (stat.mtimeMs < cutoff) {
        fs.unlinkSync(abs);
        removed += 1;
      }
    }
    return removed;
  }
}
