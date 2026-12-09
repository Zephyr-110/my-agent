import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { crossPetSanitizationGate } from '../boundary/pet-boundary.js';
import type { BackupService } from './backup.js';
import type { AgentDatabase } from './db.js';
import { DREAMING_LATEST_MEMORY_PATH, type VaultManager } from './vault.js';
import type { LlmRouter } from '../adapters/llm.js';
import { todayDateString, yesterdayDateString } from '../utils/id.js';

const execFileAsync = promisify(execFile);

export interface DreamingResult {
  date: string;
  snippetsCreated: number;
  mediaCleaned: number;
  indexUpdated: boolean;
  gitCommitted: boolean;
  backupOk?: boolean;
  backupError?: string | null;
  summary: string;
}

/**
 * L4 Nightly Dreaming job:
 * 1. Reads today/yesterday daily logs
 * 2. Consolidates durable insights via `memory_dream` role (or deterministic fallback)
 * 3. Extracts sanitized slices into `pet_snippets`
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
    let petSlices: string[] = [];
    if (params.llm && params.llm.hasConfiguredRole('memory_dream')) {
      try {
        const res = await params.llm.generateTextForRole('memory_dream', {
          system: `You are the nightly L4 Memory Dreamer. Consolidate daily logs. Output strict JSON: {"summary": string, "ops_note": string|null, "pet_slices": string[]}. Follow public-memory.md strictly; never include private life details, PII, IPs, tokens, or secrets in pet_slices.\n\nPublic Memory Boundary:\n${publicBoundary.slice(0, 2500)}`,
          prompt: combinedDaily.slice(0, 12_000),
        });
        const match = res.text.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]) as {
            summary?: string;
            ops_note?: string | null;
            pet_slices?: string[];
          };
          if (parsed.summary) summary = parsed.summary.trim();
          if (parsed.ops_note && parsed.ops_note.trim()) {
            opsNote = parsed.ops_note.trim();
            const existing = safeRead(params.vault, 'ops/server-baseline.md');
            params.vault.writeMemory(
              'ops/server-baseline.md',
              `${existing.trimEnd()}\n\n## Dreaming ${today}\n${opsNote}\n`
            );
          }
          if (Array.isArray(parsed.pet_slices)) {
            petSlices = parsed.pet_slices.filter((s) => typeof s === 'string');
          }
        }
      } catch {
        // fallback below
      }
    }

    if (petSlices.length === 0) {
      const lines = combinedDaily
        .split(/\r?\n/)
        .filter((l) => l.trim().startsWith('- '))
        .slice(-5);
      for (const l of lines) {
        const cleanLine = l.replace(/^-\s*(\[[^\]]+\]\s*)?/, '').trim();
        if (cleanLine) petSlices.push(cleanLine);
      }
      if (summary === 'No new daily logs to consolidate.') {
        summary = `Consolidated ${lines.length} daily entries for ${today}.`;
      }
    }

    // Persist latest L4 Dreaming summary snapshot under ops/ (strictly unreachable by Pet mode)
    // so Ops/Main sessions can inject a bounded L4 summary on the next turn.
    const dreamLines = [
      `# L4 Latest Dreaming Summary (${today})`,
      '',
      `> 更新时间：${new Date().toISOString()}`,
      '',
      `- 整合结论：${summary}`,
    ];
    if (opsNote) {
      dreamLines.push(`- 运维要点：${opsNote}`);
    }
    params.vault.writeMemory(DREAMING_LATEST_MEMORY_PATH, `${dreamLines.join('\n')}\n`);

    for (const rawSlice of petSlices) {
      const gate = await crossPetSanitizationGate({
        rawText: rawSlice,
        sensitivity: 'auto',
        publicBoundaryDoc: publicBoundary,
        llm: params.llm,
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
