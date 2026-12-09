import fs from 'node:fs';
import path from 'node:path';

export interface SeedSkillsResult {
  sourceDir: string | null;
  seeded: string[];
  skipped: string[];
}

/**
 * Seeds built-in ops skill templates from `seedDir` (e.g. repo `seeds/skills/`) into
 * the runtime skills data directory (`targetSkillsDir`) on startup.
 *
 * NON-OVERWRITE INVARIANT:
 * - Only writes a `.md` file when the same filename does NOT already exist in `targetSkillsDir`.
 * - Existing files (including Kuku's or owner's later edits) are NEVER overwritten.
 */
export function seedSkillsFromDir(
  seedDir: string | null | undefined,
  targetSkillsDir: string
): SeedSkillsResult {
  fs.mkdirSync(targetSkillsDir, { recursive: true });

  if (!seedDir || !fs.existsSync(seedDir)) {
    return { sourceDir: null, seeded: [], skipped: [] };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(seedDir);
  } catch {
    return { sourceDir: null, seeded: [], skipped: [] };
  }
  if (!stat.isDirectory()) {
    return { sourceDir: null, seeded: [], skipped: [] };
  }

  const entries = fs
    .readdirSync(seedDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const seeded: string[] = [];
  const skipped: string[] = [];

  for (const entry of entries) {
    const srcAbs = path.join(seedDir, entry.name);
    const destAbs = path.join(targetSkillsDir, entry.name);
    if (fs.existsSync(destAbs)) {
      skipped.push(entry.name);
      continue;
    }
    const content = fs.readFileSync(srcAbs, 'utf8');
    try {
      fs.writeFileSync(destAbs, content, { encoding: 'utf8', flag: 'wx' });
      seeded.push(entry.name);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') {
        skipped.push(entry.name);
      } else {
        throw err;
      }
    }
  }

  return {
    sourceDir: path.resolve(seedDir),
    seeded,
    skipped,
  };
}
