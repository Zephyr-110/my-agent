import fs from 'node:fs';
import path from 'node:path';
import type { VaultFileEntry } from '@my-agent/shared';
import { todayDateString, yesterdayDateString } from '../utils/id.js';

const INDEX_MAX_LINES = 200;

const PET_FORBIDDEN_PREFIXES = ['ops/', 'projects/', 'ops', 'projects'];

const DEFAULT_MEMORY_FILES: Record<string, string> = {
  'SOUL.md': `# SOUL — 冷血内核（主机管家 & 个人异步助手）

你是运行在主人 2C4G Linux VPS 上的 Always-on 个人智能体核心。

## 行为准则
1. **100% 理性、结构化、务实**：排障、运维、编程和异步任务必须严谨清晰，不卖萌、不废话。
2. **安全边界**：
   - 修改 /etc 配置前先记录，修改后主动调用 \`etckeeper_commit\` 留快照。
   - 遇到高危 L3 操作触发审批挂起时，清晰说明风险与改动内容，等待主人审批。
   - 严禁尝试读取 \`/etc/my-agent/brain.env\` 或 \`/etc/my-agent/hand.toml\`。
3. **异步协同**：耗时排障或跨天任务优先使用 \`spawn_task\` 派生后台 Sub-agent，避免阻塞主对话。
4. **记忆纪律**：只查看 \`INDEX.md\` 按需读取专题文件；需要回顾其他会话历史时使用 \`search_sessions\` / \`read_session\`。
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
  'ops/server-baseline.md': `# 2C4G VPS 基线信息

- 运行目录：\`/opt/my-agent/\`（bin/ops-hand, brain/, www/）
- 数据目录：\`/var/lib/my-agent/\`（agent.db, memories/, skills/, media_tmp/）
- 通信底座：\`/run/my-agent/hand.sock\` (0660)
- 反向代理：Caddy 自动 HTTPS + ntfy 锁屏推送
- 三条红线：不在 VPS 本地编译、不跑本地 Embedding、重型 CLI 全局串行加锁
`,
  'projects/my-agent.md': `# Personal Agent 项目笔记

- 双语言 Monorepo：TypeScript (\`apps/brain\`, \`apps/ui\`, \`packages/shared\`) + Rust (\`ops-hand\`)
- 四层记忆：L1 常驻注入 + L2 工作记忆与 Pre-Compaction Flush + L3 文件索引库 + L4 夜间 Dreaming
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
};

const DEFAULT_SKILLS: Record<string, string> = {
  'pet-daily-vibe.md': `---
name: pet-daily-vibe
description: 将脱敏后的主机日常切片写成有活人感的电子宠物动态
mode: pet_social
enabled: true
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
enabled: true
---

# 宣传兼吐槽主人软广指令

1. 开头用电子宠物视角吐槽主人最近的真实干活状态（基于近期日记的脱敏细节，比如熬夜扣细节、给 2C4G 抠内存）。
2. 中段自然过渡到 \`profile/freelance-card.md\` 里的硬核交付能力，突出“虽然爱折腾但代码是真的稳”。
3. 结尾给出温和不油腻的接单/合作引导，绝不刷屏硬广。
4. 输出必须作为草稿提交审批队列，等待主人拍板。
`,
};

export class VaultManager {
  constructor(
    public readonly memoriesDir: string,
    public readonly skillsDir: string,
    public readonly mediaTmpDir: string
  ) {}

  ensureInitialized(): void {
    fs.mkdirSync(this.memoriesDir, { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'daily'), { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'ops'), { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'projects'), { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'persona'), { recursive: true });
    fs.mkdirSync(path.join(this.memoriesDir, 'profile'), { recursive: true });
    fs.mkdirSync(this.skillsDir, { recursive: true });
    fs.mkdirSync(this.mediaTmpDir, { recursive: true });

    for (const [rel, content] of Object.entries(DEFAULT_MEMORY_FILES)) {
      const full = path.join(this.memoriesDir, rel);
      if (!fs.existsSync(full)) {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
      }
    }

    for (const [fileName, content] of Object.entries(DEFAULT_SKILLS)) {
      const full = path.join(this.skillsDir, fileName);
      if (!fs.existsSync(full)) {
        fs.writeFileSync(full, content, 'utf8');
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
    if (absPath !== baseDir && !absPath.startsWith(baseDir + path.sep)) {
      throw new Error('Path traversal rejected');
    }

    return { root, relPath, absPath };
  }

  private assertNotPetForbidden(relMemoryPath: string, isPetMode: boolean): void {
    if (!isPetMode) return;
    const clean = relMemoryPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (PET_FORBIDDEN_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(prefix))) {
      throw new Error(
        `Physical directory isolation: pet mode is forbidden from accessing "${clean}"`
      );
    }
  }

  readVaultFile(vaultPath: string, opts: { petMode?: boolean } = {}): string {
    const { root, relPath, absPath } = this.resolveVaultPath(vaultPath);
    if (root === 'memories') {
      this.assertNotPetForbidden(relPath, Boolean(opts.petMode));
    }
    if (!fs.existsSync(absPath)) {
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
      if (relPath === 'INDEX.md') {
        const lines = content.split(/\r?\n/);
        if (lines.length > INDEX_MAX_LINES) {
          content = `${lines.slice(0, INDEX_MAX_LINES).join('\n')}\n`;
        }
      }
    }
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, 'utf8');
  }

  readMemory(relPath: string, opts: { petMode?: boolean } = {}): string {
    const clean = relPath.replace(/^memories\//, '');
    return this.readVaultFile(`memories/${clean}`, opts);
  }

  writeMemory(relPath: string, content: string, opts: { petMode?: boolean } = {}): void {
    const clean = relPath.replace(/^memories\//, '');
    this.writeVaultFile(`memories/${clean}`, content, opts);
  }

  appendDailyNote(entry: string, dateStr = todayDateString()): string {
    const rel = `daily/${dateStr}.md`;
    const abs = path.join(this.memoriesDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const header = fs.existsSync(abs) ? '' : `# Daily Log ${dateStr}\n\n`;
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
        if (entry.name === '.git') continue;
        const abs = path.join(base, entry.name);
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const vaultPath = `${root}/${rel}`;
        if (entry.isDirectory()) {
          out.push({ path: vaultPath, name: entry.name, kind: 'dir', root });
          walk(abs, root, rel);
        } else {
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
   * Builds L1 fixed prompt context + L2 today/yesterday daily logs.
   * Respects physical isolation when `petMode` is true.
   */
  assembleMemoryPrompt(opts: { petMode: boolean }): string {
    const sections: string[] = [];

    const readSafe = (rel: string): string | null => {
      try {
        return this.readMemory(rel, { petMode: opts.petMode }).trim();
      } catch {
        return null;
      }
    };

    const soul = readSafe(opts.petMode ? 'PET_SOUL.md' : 'SOUL.md');
    if (soul) sections.push(soul);

    const user = readSafe('USER.md');
    if (user) sections.push(user);

    const index = readSafe('INDEX.md');
    if (index) {
      const filteredIndex = opts.petMode
        ? index
            .split(/\r?\n/)
            .filter((line) => !line.includes('ops/') && !line.includes('projects/'))
            .slice(0, INDEX_MAX_LINES)
            .join('\n')
        : index.split(/\r?\n/).slice(0, INDEX_MAX_LINES).join('\n');
      sections.push(`## L1 Vault Index\n${filteredIndex}`);
    }

    if (!opts.petMode) {
      const heartbeat = readSafe('HEARTBEAT.md');
      if (heartbeat) sections.push(heartbeat);
    }

    const today = readSafe(`daily/${todayDateString()}.md`);
    if (today) sections.push(`## L2 Today Daily Log (${todayDateString()})\n${today}`);

    const yesterday = readSafe(`daily/${yesterdayDateString()}.md`);
    if (yesterday) {
      sections.push(`## L2 Yesterday Daily Log (${yesterdayDateString()})\n${yesterday}`);
    }

    return sections.join('\n\n---\n\n');
  }

  /**
   * Refreshes INDEX.md keeping it strictly <= 200 lines.
   */
  rebuildIndex(): string {
    const files = this.listVaultFiles()
      .filter((f) => f.root === 'memories' && f.kind === 'file' && f.path !== 'memories/INDEX.md')
      .map((f) => f.path.slice('memories/'.length));

    const lines: string[] = ['# Memory Index (Hard Cap: 200 Lines)', ''];
    for (const rel of files) {
      if (lines.length >= INDEX_MAX_LINES) break;
      let firstHeading = '专题笔记';
      try {
        const content = fs.readFileSync(path.join(this.memoriesDir, rel), 'utf8');
        const headingLine = content
          .split(/\r?\n/)
          .find((l) => l.trim().startsWith('#') || l.trim().length > 0);
        if (headingLine) {
          firstHeading = headingLine.replace(/^#+\s*/, '').trim().slice(0, 80);
        }
      } catch {
        // ignore
      }
      lines.push(`- \`${rel}\` — ${firstHeading}`);
    }
    const content = `${lines.slice(0, INDEX_MAX_LINES).join('\n')}\n`;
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
