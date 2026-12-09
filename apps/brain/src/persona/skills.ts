import fs from 'node:fs';
import path from 'node:path';
import type { SkillMeta } from '@my-agent/shared';

export type SkillPersona = 'ops' | 'pet';

export interface LoadedSkill extends SkillMeta {
  persona: SkillPersona;
  title: string;
  body: string;
  absPath: string;
}

function extractSkillTitle(body: string, fallbackName: string): string {
  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const heading = trimmed.replace(/^#+\s*/, '').trim();
      if (heading) return heading.slice(0, 100);
    }
    break;
  }
  return fallbackName;
}

function parseFrontmatter(
  raw: string,
  fileName: string,
  defaultMode: string
): {
  meta: Omit<SkillMeta, 'file_name' | 'path'>;
  title: string;
  body: string;
} {
  const fallbackName = fileName.replace(/\.md$/i, '');
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    const body = raw.trim();
    return {
      meta: {
        name: fallbackName,
        description: '',
        mode: defaultMode,
        enabled: true,
      },
      title: extractSkillTitle(body, fallbackName),
      body,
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

  const name = map.name || fallbackName;
  return {
    meta: {
      name,
      description: map.description || '',
      mode: map.mode || defaultMode,
      enabled: map.enabled === undefined ? true : map.enabled.toLowerCase() === 'true',
    },
    title: map.title || extractSkillTitle(body, name),
    body,
  };
}

/**
 * Persona-isolated SkillRegistry backed by physical subdirectories `skills/ops/` and `skills/pet/`.
 * Persona queries (`loadForPersona` / `getEnabledSkillsForPersona`) scan ONLY that persona's directory.
 */
export class SkillRegistry {
  public readonly opsSkillsDir: string;
  public readonly petSkillsDir: string;

  constructor(
    private readonly skillsDir: string,
    opts: { opsSkillsDir?: string; petSkillsDir?: string } = {}
  ) {
    this.opsSkillsDir = opts.opsSkillsDir ?? path.join(this.skillsDir, 'ops');
    this.petSkillsDir = opts.petSkillsDir ?? path.join(this.skillsDir, 'pet');
  }

  getPersonaDir(persona: SkillPersona): string {
    return persona === 'ops' ? this.opsSkillsDir : this.petSkillsDir;
  }

  loadForPersona(persona: SkillPersona): LoadedSkill[] {
    const dir = this.getPersonaDir(persona);
    if (!fs.existsSync(dir)) return [];
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .sort((a, b) => a.name.localeCompare(b.name));

    const defaultMode = persona === 'ops' ? 'ops' : 'pet_social';
    const out: LoadedSkill[] = [];
    for (const entry of entries) {
      const absPath = path.join(dir, entry.name);
      const raw = fs.readFileSync(absPath, 'utf8');
      const { meta, title, body } = parseFrontmatter(raw, entry.name, defaultMode);
      out.push({
        file_name: entry.name,
        path: `skills/${persona}/${entry.name}`,
        persona,
        title,
        ...meta,
        body,
        absPath,
      });
    }
    return out;
  }

  listSkills(persona?: SkillPersona): SkillMeta[] {
    const loaded = persona ? this.loadForPersona(persona) : this.loadAll();
    return loaded.map(({ body: _b, persona: _p, title: _t, absPath: _a, ...meta }) => meta);
  }

  loadAll(): LoadedSkill[] {
    return [...this.loadForPersona('ops'), ...this.loadForPersona('pet')];
  }

  getEnabledSkillsForPersona(persona: SkillPersona): LoadedSkill[] {
    return this.loadForPersona(persona).filter((s) => s.enabled);
  }

  getEnabledSkills(mode?: string): LoadedSkill[] {
    if (mode === 'pet_social' || mode === 'pet') {
      return this.getEnabledSkillsForPersona('pet');
    }
    if (mode === 'ops') {
      return this.getEnabledSkillsForPersona('ops');
    }
    return this.loadAll().filter(
      (s) => s.enabled && (!mode || s.mode === mode || s.mode === 'all')
    );
  }

  setSkillEnabled(nameOrFile: string, enabled: boolean): SkillMeta {
    const skills = this.loadAll();
    const target = skills.find(
      (s) =>
        s.name === nameOrFile ||
        s.file_name === nameOrFile ||
        s.file_name === `${nameOrFile}.md` ||
        s.path === nameOrFile ||
        s.path === `skills/${nameOrFile}`
    );
    if (!target) {
      throw new Error(`Skill "${nameOrFile}" not found`);
    }

    const raw = fs.readFileSync(target.absPath, 'utf8');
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

    fs.writeFileSync(target.absPath, updated, 'utf8');
    const reloaded = this.loadForPersona(target.persona).find(
      (s) => s.file_name === target.file_name
    )!;
    const { body: _b, persona: _p, title: _t, absPath: _a, ...meta } = reloaded;
    return meta;
  }
}
