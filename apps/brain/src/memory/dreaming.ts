import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { OPS_HANDBOOK, OWNER_PROFILE, PROJECT_STATUS } from './ops-memory.js';
import path from 'node:path';
import { promisify } from 'node:util';
import type { MemoryProseSnapshotDto } from '@my-agent/shared';
import { crossPetSanitizationGate, hasPrivateSourceLeak } from '../boundary/pet-boundary.js';
import type { BackupService } from './backup.js';
import type { AgentDatabase } from './db.js';
import { DREAMING_LATEST_MEMORY_PATH, type VaultManager } from './vault.js';
import type { LlmRouter } from '../adapters/llm.js';
import { todayDateString, yesterdayDateString } from '../utils/id.js';

const execFileAsync = promisify(execFile);

export const ABOUT_YOU_SNAPSHOT_TITLE = '我对你的了解';
const inFlightProseByPath = new Map<string, Promise<MemoryProseSnapshotDto>>();

export interface DreamingResult {
  date: string;
  snippetsCreated: number;
  mediaCleaned: number;
  indexUpdated: boolean;
  proseUpdated?: boolean;
  gitCommitted: boolean;
  backupOk?: boolean;
  backupError?: string | null;
  summary: string;
}

/**
 * Derived read-only prose snapshot path stored OUTSIDE `memories/` (Vault):
 * - Physically prevents write-back into Vault files or `INDEX.md`
 * - Unreachable by `PUT /api/vault/file` and Pet mode allowlist
 */
export function getAboutYouSnapshotPath(vault: VaultManager): string {
  return path.join(path.dirname(vault.memoriesDir), 'snapshots', 'about-you.json');
}

export function readAboutYouProseSnapshot(vault: VaultManager): MemoryProseSnapshotDto | null {
  const filePath = getAboutYouSnapshotPath(vault);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<MemoryProseSnapshotDto>;
    if (
      typeof raw.title === 'string' &&
      typeof raw.content === 'string' &&
      raw.content.trim().length > 0 &&
      typeof raw.updated_at === 'number' &&
      (raw.source === 'dreaming' || raw.source === 'on_demand') &&
      (raw.generated_by === 'llm' || raw.generated_by === 'fallback')
    ) {
      return raw as MemoryProseSnapshotDto;
    }
    return null;
  } catch {
    return null;
  }
}

function collectProseSourceMaterial(vault: VaultManager): {
  userBullets: string[];
  recentDailyBullets: string[];
  dreamSummary: string;
  rawContext: string;
} {
  const userMd = safeRead(vault, OWNER_PROFILE) || safeRead(vault, 'USER.md');
  const indexMd = safeRead(vault, 'INDEX.md');
  const dreamMd = safeRead(vault, DREAMING_LATEST_MEMORY_PATH);
  const projectMd = safeRead(vault, PROJECT_STATUS) || safeRead(vault, 'projects/my-agent.md');

  const extractBullets = (md: string, max: number): string[] =>
    md
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- '))
      .map((l) =>
        l
          .replace(/^-\s*(\[[^\]]+\]\s*)?/, '')
          .replace(/`([^`]+)`/g, '$1')
          .trim()
      )
      .filter(Boolean)
      .slice(0, max);

  const userBullets = extractBullets(userMd, 8);
  const dailyDir = path.join(vault.memoriesDir, 'daily');
  const recentDailyParts: string[] = [];
  const recentDailyBullets: string[] = [];
  if (fs.existsSync(dailyDir)) {
    const dailyFiles = fs
      .readdirSync(dailyDir)
      .filter((f) => f.endsWith('.md'))
      .sort()
      .slice(-3)
      .reverse();
    for (const f of dailyFiles) {
      const content = safeRead(vault, `daily/${f}`);
      if (content.trim()) {
        recentDailyParts.push(`### ${f.replace(/\.md$/, '')}\n${content.slice(0, 1600)}`);
        recentDailyBullets.push(...extractBullets(content, 4));
      }
    }
  }

  const dreamSummaryMatch = dreamMd.match(/整合结论：(.+)/);
  const dreamSummary = dreamSummaryMatch?.[1]?.trim() ?? '';

  const rawContext = [
    userMd ? `## 主人档案\n${userMd.slice(0, 2000)}` : '',
    dreamMd ? `## 最近整理\n${dreamMd.slice(0, 1200)}` : '',
    recentDailyParts.length > 0 ? `## 近期日记\n${recentDailyParts.join('\n\n')}` : '',
    indexMd ? `## 记忆索引\n${indexMd.slice(0, 1600)}` : '',
    projectMd ? `## 主线项目\n${projectMd.slice(0, 1200)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return {
    userBullets,
    recentDailyBullets: recentDailyBullets.slice(0, 6),
    dreamSummary,
    rawContext,
  };
}

function buildFallbackProse(material: ReturnType<typeof collectProseSourceMaterial>): string {
  const paragraphs: string[] = [];

  if (material.userBullets.length > 0) {
    const profileLine = material.userBullets.slice(0, 4).join('；');
    paragraphs.push(
      `从长期记录来看，你目前的画像与习惯很清晰：${profileLine}。你做事偏重直接落地与可控边界，不喜欢多余的仪式感，更在意结果干净、上下文精简。`
    );
  } else {
    paragraphs.push(
      '你正在自托管一台个人智能体控制台，把日常主机运维与对外互动拆在清晰边界内运转。随着之后的对话与夜间整理，这里会慢慢沉淀出更立体的了解。'
    );
  }

  if (material.dreamSummary || material.recentDailyBullets.length > 0) {
    const recentPieces = [
      material.dreamSummary,
      ...material.recentDailyBullets.slice(0, 3),
    ].filter(Boolean);
    paragraphs.push(
      `最近这段时间，你投入精力的重点围绕着几件具体的事展开：${recentPieces.join('；')}。整体节奏稳定，遇到需要确认的高危变动都会先留快照、再按步推进。`
    );
  } else {
    paragraphs.push(
      '近期还没有积累新的每日日记条目。每晚夜间整理（Dreaming）会安静回顾当天的对话与记录，把值得记住的习惯和进展凝成新的段落更新到这里。'
    );
  }

  paragraphs.push(
    '这份印象快照只供回顾阅读，不会反向改写你的原始记忆档案；如果你想核对或增删底层事实，可以直接穿透到后台的 Vault 原始文件里查看。'
  );

  return paragraphs.join('\n\n');
}

export async function generateAboutYouProseSnapshot(params: {
  vault: VaultManager;
  llm?: LlmRouter;
  source: 'dreaming' | 'on_demand';
}): Promise<MemoryProseSnapshotDto> {
  const material = collectProseSourceMaterial(params.vault);
  let content = '';
  let generatedBy: 'llm' | 'fallback' = 'fallback';

  if (params.llm && params.llm.hasConfiguredRole('memory_dream') && material.rawContext.trim()) {
    try {
      const res = await params.llm.generateTextForRole('memory_dream', {
        system:
          '你是主人的长期私人助理。请根据提供的只读记忆档案，以第二人称「你」写一篇温和、克制、真诚的中文散文《我对你的了解》（3-4 个自然段，约 260-450 字）。严禁使用项目符号列表、严禁编造档案中不存在的事实、严禁出现任何密钥/Token/IP/路径或空洞套话。直接输出散文正文。',
        prompt: material.rawContext.slice(0, 10_000),
      });
      const cleaned = res.text.replace(/^#+\s*我对你的了解\s*\n+/, '').trim();
      if (cleaned.length >= 40) {
        content = cleaned;
        generatedBy = 'llm';
      }
    } catch {
      // Deterministic grounded fallback below
    }
  }

  if (!content) {
    content = buildFallbackProse(material);
    generatedBy = 'fallback';
  }

  const snapshot: MemoryProseSnapshotDto = {
    title: ABOUT_YOU_SNAPSHOT_TITLE,
    content,
    updated_at: Date.now(),
    source: params.source,
    generated_by: generatedBy,
  };

  const targetPath = getAboutYouSnapshotPath(params.vault);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, targetPath);

  return snapshot;
}

export async function getOrCreateAboutYouProseSnapshot(params: {
  vault: VaultManager;
  llm?: LlmRouter;
}): Promise<MemoryProseSnapshotDto> {
  const existing = readAboutYouProseSnapshot(params.vault);
  if (existing) return existing;

  const targetPath = getAboutYouSnapshotPath(params.vault);
  const running = inFlightProseByPath.get(targetPath);
  if (running) return running;

  const promise = generateAboutYouProseSnapshot({
    vault: params.vault,
    llm: params.llm,
    source: 'on_demand',
  }).finally(() => {
    inFlightProseByPath.delete(targetPath);
  });
  inFlightProseByPath.set(targetPath, promise);
  return promise;
}

const DREAMING_DAILY_INPUT_MAX_CHARS = 12_000;
const PRIVATE_DAILY_LINE_RE = /\[PRIVATE\]|\[ATTACHMENT\]/i;

/**
 * Tail-priority slice so when yesterday's log is long, today's early-morning entries
 * (appended after yesterday) are always preserved first.
 */
export function sliceCombinedDailyTail(
  combined: string,
  maxChars = DREAMING_DAILY_INPUT_MAX_CHARS
): string {
  if (combined.length <= maxChars) return combined;
  const tail = combined.slice(-maxChars);
  // If we cut mid-line, advance to the next newline when near the cut boundary
  const cutCharBefore = combined[combined.length - maxChars - 1];
  if (cutCharBefore && cutCharBefore !== '\n') {
    const firstNewline = tail.indexOf('\n');
    if (firstNewline >= 0 && firstNewline < Math.min(200, tail.length - 1)) {
      return tail.slice(firstNewline + 1);
    }
  }
  return tail;
}

/**
 * L4 Nightly Dreaming job:
 * 1. Reads today/yesterday daily logs (tail-priority bounded so today's early-morning notes survive)
 * 2. Consolidates durable insights via `memory_dream` role (or deterministic fallback on failure)
 * 3. Extracts sanitized slices into `pet_snippets` (respects explicit empty `pet_slices: []`)
 * 4. Rebuilds `INDEX.md` (strictly <= 200 lines)
 * 5. Cleans `media_tmp/` files older than 7 days
 * 6. Runs non-disruptive backup (or commits `memories/` git repository if no BackupService provided)
 */
export async function runNightlyDreaming(params: {
  db: AgentDatabase;
  vault: VaultManager;
  llm?: LlmRouter;
  backup?: BackupService;
}): Promise<DreamingResult> {
  const today = todayDateString();
  const yesterday = yesterdayDateString();

  let combinedDaily = '';
  for (const d of [yesterday, today]) {
    try {
      const content = params.vault.readMemory(`daily/${d}.md`);
      if (content.trim()) {
        combinedDaily += `\n### ${d}\n${content}\n`;
      }
    } catch {
      // ignore missing daily log
    }
  }

  let snippetsCreated = 0;
  let summary = 'No new daily logs to consolidate.';
  let opsNote: string | null = null;

  if (combinedDaily.trim()) {
    const publicBoundary = params.vault.readPublicBoundaryDoc().content;
    const existingContents = new Set(
      params.db.listPetSnippets(undefined, 50).map((s) => s.content.trim())
    );
    const allDailyBulletLines = combinedDaily
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- '));
    const privateSourceLines = allDailyBulletLines.filter((l) => PRIVATE_DAILY_LINE_RE.test(l));
    const shareableDailyBulletLines = allDailyBulletLines.filter((l) => !PRIVATE_DAILY_LINE_RE.test(l));
    const hasOnlyPrivateDailyBullets =
      allDailyBulletLines.length > 0 && shareableDailyBulletLines.length === 0;

    let petSlices: string[] = [];
    let llmParsedOk = false;
    let usedFallback = false;

    if (params.llm && params.llm.hasConfiguredRole('memory_dream')) {
      try {
        const res = await params.llm.generateTextForRole('memory_dream', {
          system: `You are the nightly L4 Memory Dreamer. Consolidate daily logs. Output strict JSON: {"summary": string, "ops_note": string|null, "pet_slices": string[]}. Follow public-memory.md strictly; never include private life details, PII, IPs, tokens, secrets, or anything from [PRIVATE]/[ATTACHMENT] lines in pet_slices. If no safe public slices exist, return "pet_slices": [].\n\nPublic Memory Boundary:\n${publicBoundary.slice(0, 2500)}`,
          prompt: sliceCombinedDailyTail(combinedDaily, DREAMING_DAILY_INPUT_MAX_CHARS),
        });
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]) as {
            summary?: unknown;
            ops_note?: unknown;
            pet_slices?: unknown;
          };
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            llmParsedOk = true;
            if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
              summary = parsed.summary.trim();
            }
            if (typeof parsed.ops_note === 'string' && parsed.ops_note.trim()) {
              opsNote = parsed.ops_note.trim();
              const existing = safeRead(params.vault, OPS_HANDBOOK);
              params.vault.writeMemory(
                OPS_HANDBOOK,
                `${existing.trimEnd()}\n\n## Dreaming ${today}\n${opsNote}\n`
              );
            }
            if (Array.isArray(parsed.pet_slices)) {
              petSlices = parsed.pet_slices.filter((s): s is string => typeof s === 'string');
            }
          }
        }
      } catch {
        // fallback below when LLM call or JSON parsing fails
      }
    }

    // Only fall back when LLM was unavailable, errored, or returned unparseable output.
    // An explicit valid `pet_slices: []` from the LLM is respected as an intentional full block.
    if (!llmParsedOk) {
      usedFallback = true;
      const lines = shareableDailyBulletLines.slice(-5);
      for (const l of lines) {
        const cleanLine = l.replace(/^-\s*(\[[^\]]+\]\s*)?/, '').trim();
        if (cleanLine) petSlices.push(cleanLine);
      }
      if (summary === 'No new daily logs to consolidate.') {
        summary = `Consolidated ${allDailyBulletLines.length} daily entries for ${today}.`;
      }
    }

    // Never allow pet_slices when all daily entries are private/attachment-derived.
    if (hasOnlyPrivateDailyBullets) {
      petSlices = [];
    }

    // Persist latest L4 Dreaming summary snapshot under ops/ (strictly unreachable by Pet mode)
    // Put high-value `运维要点` BEFORE `整合结论` so bounded reads preserve actionable ops notes first.
    const dreamLines = [
      `# L4 Latest Dreaming Summary (${today})`,
      '',
      `> 更新时间：${new Date().toISOString()}`,
      '',
    ];
    if (opsNote) {
      dreamLines.push(`- 运维要点：${opsNote}`);
    }
    dreamLines.push(`- 整合结论：${summary}`);
    params.vault.writeMemory(DREAMING_LATEST_MEMORY_PATH, `${dreamLines.join('\n')}\n`);

    const privateSourceCorpus = privateSourceLines.join('\n');
    for (const rawSlice of petSlices) {
      if (
        privateSourceCorpus &&
        hasPrivateSourceLeak(privateSourceCorpus, rawSlice, publicBoundary)
      ) {
        continue;
      }
      const gate = await crossPetSanitizationGate({
        rawText: rawSlice,
        sensitivity: 'auto',
        publicBoundaryDoc: publicBoundary,
        llm: params.llm,
        failClosedOnPersonalSensitive: usedFallback,
      });
      if (gate.snippet && !existingContents.has(gate.snippet.trim())) {
        params.db.addPetSnippet({ sourceRef: `dream:${today}`, content: gate.snippet });
        existingContents.add(gate.snippet.trim());
        snippetsCreated += 1;
      }
    }
  }

  params.vault.rebuildIndex();
  const mediaCleaned = params.vault.cleanupOldMedia(7);

  let proseUpdated = false;
  try {
    await generateAboutYouProseSnapshot({
      vault: params.vault,
      llm: params.llm,
      source: 'dreaming',
    });
    proseUpdated = true;
  } catch {
    // Non-fatal: never block nightly backup or index rebuild
  }

  let gitCommitted = false;
  let backupOk: boolean | undefined;
  let backupError: string | null = null;

  if (params.backup) {
    const backupRes = await params.backup.runBackup({ trigger: 'dream' });
    backupOk = backupRes.ok;
    backupError = backupRes.error ?? null;
    gitCommitted = Boolean(backupRes.ok && backupRes.manifest?.git_commit);
  } else {
    gitCommitted = await tryGitCommitVault(params.vault.memoriesDir, `dream: ${today}`);
  }

  return {
    date: today,
    snippetsCreated,
    mediaCleaned,
    indexUpdated: true,
    proseUpdated,
    gitCommitted,
    ...(backupOk !== undefined ? { backupOk, backupError } : {}),
    summary,
  };
}

function safeRead(vault: VaultManager, rel: string): string {
  try {
    return vault.readMemory(rel);
  } catch {
    return '';
  }
}

async function tryGitCommitVault(memoriesDir: string, message: string): Promise<boolean> {
  if (!fs.existsSync(path.join(memoriesDir, '.git'))) {
    return false;
  }
  try {
    await execFileAsync('git', ['-C', memoriesDir, 'add', '-A']);
    const { stdout } = await execFileAsync('git', ['-C', memoriesDir, 'status', '--porcelain']);
    if (!stdout.trim()) return false;
    await execFileAsync('git', ['-C', memoriesDir, 'commit', '-m', message]);
    return true;
  } catch {
    return false;
  }
}
