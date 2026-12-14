import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapBrain } from './index.js';
import { seedSkillsFromDir } from './ops/seed-skills.js';

const CORE_OPS_RUNBOOK_FILES = [
  'ops-hand-connectivity.md',
  'ops-l3-etckeeper.md',
  'ops-release-rollout.md',
];

const PET_COMPANION_FILES = ['koukou-voice.md', 'pet-gentle-companion.md'];
const PET_SOCIAL_FILES = ['pet-daily-vibe.md', 'pet-promo-roast.md'];

describe('Skills persona split (skills/ops vs skills/pet) & non-overwriting startup seeding', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('splits skills physically into skills/ops and skills/pet, seeds ops only into ops/, preserves edits on restart, and passes pet daily draft regression', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-seed-skills-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const sharedOverrides = {
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'agent.db'),
      memoriesDir: path.join(tmpDir, 'memories'),
      skillsDir: path.join(tmpDir, 'skills'),
      mediaTmpDir: path.join(tmpDir, 'media_tmp'),
      uploadsDir: path.join(tmpDir, 'uploads'),
      outboxDir: path.join(tmpDir, 'outbox'),
      backupDir: path.join(tmpDir, 'backups'),
      brainEnvPath: path.join(tmpDir, 'brain.env'),
      masterToken: 'seed-test-token',
      handHmacSecret: 'seed-test-hmac',
    };

    // 1. First boot against empty skills dir -> ops seeds strictly under skills/ops/, pet skills strictly under skills/pet/
    const boot1 = bootstrapBrain(sharedOverrides);
    const { skillsDir, opsSkillsDir, petSkillsDir } = boot1.config;
    try {
      // Flat skillsDir root must contain NO .md files (only ops/ and pet/ subdirs)
      const rootMdFiles = fs
        .readdirSync(skillsDir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.md'));
      expect(rootMdFiles).toEqual([]);

      const expectedOpsSeedFiles = fs
        .readdirSync(boot1.config.seedSkillsDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        .map((entry) => entry.name)
        .sort();
      expect(expectedOpsSeedFiles.length).toBeGreaterThan(0);

      const opsFiles = fs.readdirSync(opsSkillsDir).sort();
      const petFiles = fs.readdirSync(petSkillsDir).filter((file) => file.endsWith('.md')).sort();
      expect(opsFiles).toEqual(expectedOpsSeedFiles);
      expect(petFiles).toEqual([...PET_COMPANION_FILES, ...PET_SOCIAL_FILES].sort());

      for (const opsFile of opsFiles) {
        const content = fs.readFileSync(path.join(opsSkillsDir, opsFile), 'utf8');
        expect(content).toContain('mode: ops');
      }

      for (const expectedFile of CORE_OPS_RUNBOOK_FILES) {
        expect(opsFiles).toContain(expectedFile);
        const content = fs.readFileSync(path.join(opsSkillsDir, expectedFile), 'utf8');
        expect(content).toContain('mode: ops');
        expect(content).toContain('## 适用场景');
        expect(content).toContain('## 步骤');
        expect(content).toContain('## 验收点');
        expect(content).toContain('## 已知坑');
      }

      // Pet skills content migrated verbatim into skills/pet/
      const vibeRaw = fs.readFileSync(path.join(petSkillsDir, 'pet-daily-vibe.md'), 'utf8');
      expect(vibeRaw).toContain('# 宠物日常切片写作指令');
      expect(vibeRaw).toContain('mode: pet_social');
      expect(vibeRaw).toContain('enabled: false');
      const promoRaw = fs.readFileSync(path.join(petSkillsDir, 'pet-promo-roast.md'), 'utf8');
      expect(promoRaw).toContain('# 宣传兼吐槽主人软广指令');
      expect(promoRaw).toContain('mode: pet_social');
      expect(promoRaw).toContain('enabled: false');

      // SkillRegistry persona isolation
      const opsSkills = boot1.skills.getEnabledSkillsForPersona('ops');
      const petSkills = boot1.skills.getEnabledSkillsForPersona('pet');
      expect(opsSkills.map((s) => s.file_name).sort()).toEqual(opsFiles);
      expect(opsSkills.every((s) => s.path.startsWith('skills/ops/'))).toBe(true);
      expect(petSkills.map((s) => s.file_name).sort()).toEqual(PET_COMPANION_FILES);
      expect(petSkills.every((s) => s.path.startsWith('skills/pet/'))).toBe(true);

      // Pet prompt sees ONLY pet skills, NEVER ops runbook/seed names
      const petPrompt = boot1.pet.buildCompanionSystemPrompt();
      expect(petPrompt).toContain('## koukou-voice');
      expect(petPrompt).not.toContain('pet-daily-vibe');
      expect(petPrompt).not.toContain('pet-promo-roast');
      for (const opsFile of opsFiles) {
        expect(petPrompt).not.toContain(opsFile.replace(/\.md$/, ''));
      }

      // Pet daily draft regression check
      boot1.db.addPetSnippet({
        sourceRef: 'test:regression',
        content: '今天服务器稳如老狗，铲屎官早早收工喝了杯热美式。',
      });
      const draft = await boot1.pet.draftDailyPost({ platform: 'x', autoPublish: false });
      expect(draft.post.status).toBe('DRAFT');
      expect(draft.post.content.length).toBeGreaterThan(10);
      expect(draft.review.review_status).toBe('PENDING_OPS_REVIEW');
      expect(draft.approval?.risk_level).toBe('L2');
    } finally {
      boot1.heartbeat.stop();
      boot1.db.close();
    }

    // 2. Simulate Kuku editing one ops skill + removing another
    const editedFile = path.join(opsSkillsDir, 'ops-hand-connectivity.md');
    const customMarker = '\n<!-- KUKU_CUSTOM_EDIT_2026_12_09 -->\n- 主机实测备注：已确认权限基线。\n';
    const editedContent = `${fs.readFileSync(editedFile, 'utf8')}${customMarker}`;
    fs.writeFileSync(editedFile, editedContent, 'utf8');

    const deletedFile = path.join(opsSkillsDir, 'ops-l3-etckeeper.md');
    fs.unlinkSync(deletedFile);
    expect(fs.existsSync(deletedFile)).toBe(false);

    // 3. Restart -> edited file preserved verbatim; missing ops file re-seeded into skills/ops/
    const boot2 = bootstrapBrain(sharedOverrides);
    try {
      expect(fs.readFileSync(editedFile, 'utf8')).toBe(editedContent);
      expect(fs.existsSync(deletedFile)).toBe(true);
      expect(fs.readFileSync(deletedFile, 'utf8')).toContain('etckeeper_commit');
    } finally {
      boot2.heartbeat.stop();
      boot2.db.close();
    }
  });

  it('migrates legacy flat skills/*.md into skills/ops and skills/pet on startup without overwriting custom edits', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-legacy-skills-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const skillsDir = path.join(tmpDir, 'skills');
    fs.mkdirSync(skillsDir, { recursive: true });

    const customPet = `---\nname: pet-daily-vibe\ndescription: 自定义宠物文案\nmode: pet_social\nenabled: true\n---\n\n# 自定义宠物口癖\n保留这段自定义改写。\n`;
    const customOps = `---\nname: ops-hand-connectivity\ndescription: 自定义运维笔记\nmode: ops\nenabled: true\n---\n\n# 自定义连通笔记\n保留酷酷主机备注。\n`;
    fs.writeFileSync(path.join(skillsDir, 'pet-daily-vibe.md'), customPet, 'utf8');
    fs.writeFileSync(path.join(skillsDir, 'ops-hand-connectivity.md'), customOps, 'utf8');

    const ctx = bootstrapBrain({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'agent.db'),
      memoriesDir: path.join(tmpDir, 'memories'),
      skillsDir,
      mediaTmpDir: path.join(tmpDir, 'media_tmp'),
      uploadsDir: path.join(tmpDir, 'uploads'),
      outboxDir: path.join(tmpDir, 'outbox'),
      backupDir: path.join(tmpDir, 'backups'),
      brainEnvPath: path.join(tmpDir, 'brain.env'),
      masterToken: 'mig-token',
      handHmacSecret: 'mig-hmac',
    });
    try {
      // Legacy flat files migrated to persona subdirs with edits intact
      const activeSkillsDir = ctx.config.skillsDir;
      expect(fs.existsSync(path.join(activeSkillsDir, 'pet-daily-vibe.md'))).toBe(false);
      expect(fs.existsSync(path.join(activeSkillsDir, 'ops-hand-connectivity.md'))).toBe(false);
      expect(fs.readFileSync(path.join(activeSkillsDir, 'pet', 'pet-daily-vibe.md'), 'utf8')).toBe(
        customPet.replace('enabled: true', 'enabled: false')
      );
      expect(
        fs.readFileSync(path.join(activeSkillsDir, 'ops', 'ops-hand-connectivity.md'), 'utf8')
      ).toBe(customOps);
      // Remaining default pet + seeded ops files also present in their respective dirs
      expect(fs.existsSync(path.join(activeSkillsDir, 'pet', 'pet-promo-roast.md'))).toBe(true);
      expect(fs.existsSync(path.join(activeSkillsDir, 'ops', 'ops-release-rollout.md'))).toBe(true);
      expect(fs.existsSync(path.join(activeSkillsDir, 'ops', 'ops-l3-etckeeper.md'))).toBe(true);
    } finally {
      ctx.heartbeat.stop();
      ctx.db.close();
    }
  });

  it('handles missing seed directory gracefully and reports seeded vs skipped counts accurately', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-seed-helper-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const targetDir = path.join(tmpDir, 'target-skills');
    const missingRes = seedSkillsFromDir(path.join(tmpDir, 'nonexistent'), targetDir);
    expect(missingRes.sourceDir).toBeNull();
    expect(missingRes.seeded).toEqual([]);
    expect(missingRes.skipped).toEqual([]);

    const customSeedDir = path.join(tmpDir, 'custom-seeds');
    fs.mkdirSync(customSeedDir, { recursive: true });
    fs.writeFileSync(path.join(customSeedDir, 'a.md'), '# A v1', 'utf8');
    fs.writeFileSync(path.join(customSeedDir, 'ignore.txt'), 'not markdown', 'utf8');

    const run1 = seedSkillsFromDir(customSeedDir, targetDir);
    expect(run1.seeded).toEqual(['a.md']);
    expect(run1.skipped).toEqual([]);

    fs.writeFileSync(path.join(targetDir, 'a.md'), '# A custom edited', 'utf8');
    const run2 = seedSkillsFromDir(customSeedDir, targetDir);
    expect(run2.seeded).toEqual([]);
    expect(run2.skipped).toEqual(['a.md']);
    expect(fs.readFileSync(path.join(targetDir, 'a.md'), 'utf8')).toBe('# A custom edited');
  });
});
