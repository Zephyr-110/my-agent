import fs from 'node:fs';
import path from 'node:path';
import type { SkillMeta } from '@my-agent/shared';

export interface LoadedSkill extends SkillMeta {
  body: string;
}

function parseFrontmatter(raw: string, fileName: string): {
  meta: Omit<SkillMeta, 'file_name' | 'path'>;
  body: string;
} {
  const fallbackName = fileName.replace(/\.md$/i, '');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return {
      meta: {
        name: fallbackName,
        description: '',
        mode: 'pet_social',
        enabled: true,
      },
      body: raw.trim(),
    };
  }

  const fmBlock = match[1] ?? '';
  const body = (match[2] ?? '').trim();
  const map: Record<string, string> = {};
  for (const line of fmBlock.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line
      .slice(idx + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    map[k] = v;
  }

  return {
    meta: {
      name: map.name || fallbackName,
      description: map.description || '',
      mode: map.mode || 'pet_social',
      enabled: map.enabled === undefined ? true : map.enabled.toLowerCase() === 'true',
    },
    body,
  };
}

export class SkillRegistry {
  constructor(private readonly skillsDir: string) {}

  listSkills(): SkillMeta[] {
    return this.loadAll().map(({ body: _b, ...meta }) => meta);
  }

  loadAll(): LoadedSkill[] {
    if (!fs.existsSync(this.skillsDir)) return [];
    const entries = fs
      .readdirSync(this.skillsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name));

    const out: LoadedSkill[] = [];
    for (const entry of entries) {
      const abs = path.join(this.skillsDir, entry.name);
      const raw = fs.readFileSync(abs, 'utf8');
      const { meta, body } = parseFrontmatter(raw, entry.name);
      out.push({
        file_name: entry.name,
        path: `skills/${entry.name}`,
        ...meta,
        body,
      });
    }
    return out;
  }

  getEnabledSkills(mode?: string): LoadedSkill[] {
    return this.loadAll().filter((s) => s.enabled && (!mode || s.mode === mode || s.mode === 'all'));
  }

  setSkillEnabled(nameOrFile: string, enabled: boolean): SkillMeta {
    const skills = this.loadAll();
    const target = skills.find(
      (s) =>
        s.name === nameOrFile ||
        s.file_name === nameOrFile ||
        s.file_name === `${nameOrFile}.md`
    );
    if (!target) {
      throw new Error(`Skill "${nameOrFile}" not found`);
    }

    const abs = path.join(this.skillsDir, target.file_name);
    const raw = fs.readFileSync(abs, 'utf8');
    let updated: string;

    if (/^---\r?\n[\s\S]*?\r?\n---/.test(raw)) {
      if (/^enabled\s*:/m.test(raw)) {
        updated = raw.replace(/^enabled\s*:.*$/m, `enabled: ${enabled}`);
      } else {
        updated = raw.replace(/^---\r?\n/, `---\nenabled: ${enabled}\n`);
      }
    } else {
      updated = `---\nname: ${target.name}\ndescription: ${target.description}\nmode: ${target.mode}\nenabled: ${enabled}\n---\n\n${raw}`;
    }

    fs.writeFileSync(abs, updated, 'utf8');
    const reloaded = this.loadAll().find((s) => s.file_name === target.file_name)!;
    const { body: _b, ...meta } = reloaded;
    return meta;
  }
}
