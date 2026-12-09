import fs from 'node:fs';
import path from 'node:path';

export interface OpsSkillCatalogItem {
  file_name: string;
  path: string;
  title: string;
}

function parseOpsSkillCatalogEntry(
  raw: string,
  fileName: string
): { enabled: boolean; title: string } {
  const fallbackTitle = fileName.replace(/\.md$/i, '');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  let enabled = true;
  let fmTitle: string | undefined;
  let body = raw;

  if (match) {
    body = match[2] ?? '';
    for (const line of (match[1] ?? '').split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      const val = line
        .slice(idx + 1)
        .trim()
        .replace(/^['"]|['"]$/g, '');
      if (key === 'enabled') enabled = val.toLowerCase() === 'true';
      if (key === 'title' && val) fmTitle = val;
    }
  }

  let headingTitle: string | undefined;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const h = trimmed.replace(/^#+\s*/, '').trim();
      if (h) headingTitle = h.slice(0, 100);
    }
    break;
  }

  return {
    enabled,
    title: fmTitle || headingTitle || fallbackTitle,
  };
}

/**
 * Reads ONLY the Ops-side skills directory (`skills/ops/*.md`) and returns a lightweight
 * filename + title catalog (strictly NO skill body content) for Ops/Main system prompt injection.
 */
export function listEnabledOpsSkillCatalog(opsSkillsDir: string): OpsSkillCatalogItem[] {
  if (!opsSkillsDir || !fs.existsSync(opsSkillsDir)) return [];
  const entries = fs
    .readdirSync(opsSkillsDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));

  const out: OpsSkillCatalogItem[] = [];
  for (const entry of entries) {
    try {
      const raw = fs.readFileSync(path.join(opsSkillsDir, entry.name), 'utf8');
      const parsed = parseOpsSkillCatalogEntry(raw, entry.name);
      if (!parsed.enabled) continue;
      out.push({
        file_name: entry.name,
        path: `skills/ops/${entry.name}`,
        title: parsed.title,
      });
    } catch {
      // ignore unreadable entry
    }
  }
  return out;
}

export function formatOpsSkillsCatalogPrompt(items: readonly OpsSkillCatalogItem[]): string | null {
  if (items.length === 0) return null;
  const lines = items.map((item) => `- \`${item.path}\` — ${item.title}`);
  return [
    '## Ops Skills 清单（仅列文件名与标题；按需用 `read_memory` 读取正文）',
    ...lines,
  ].join('\n');
}
