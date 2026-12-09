import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapBrain } from './index.js';
import { seedSkillsFromDir } from './ops/seed-skills.js';

const EXPECTED_OPS_SEED_FILES = [
  'ops-hand-connectivity.md',
  'ops-l3-etckeeper.md',
  'ops-release-rollout.md',
];

describe('Item 3: Ops runbook skill templates & non-overwriting startup seeding', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('seeds all 3 ops skill templates into an empty skills directory on startup and preserves Kuku edits on restart', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-seed-skills-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const skillsDir = path.join(tmpDir, 'skills');
    const sharedOverrides = {
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'agent.db'),
      memoriesDir: path.join(tmpDir, 'memories'),
      skillsDir,
      mediaTmpDir: path.join(tmpDir, 'media_tmp'),
      uploadsDir: path.join(tmpDir, 'uploads'),
      backupDir: path.join(tmpDir, 'backups'),
      brainEnvPath: path.join(tmpDir, 'brain.env'),
      masterToken: 'seed-test-token',
      handHmacSecret: 'seed-test-hmac',
    };

    // 1. First boot against empty skills dir -> all 3 ops seeds are written
    const boot1 = bootstrapBrain(sharedOverrides);
    try {
      const filesAfterBoot1 = fs.readdirSync(skillsDir).sort();
      for (const expectedFile of EXPECTED_OPS_SEED_FILES) {
        expect(filesAfterBoot1).toContain(expectedFile);
        const content = fs.readFileSync(path.join(skillsDir, expectedFile), 'utf8');
        expect(content).toContain('mode: ops');
        expect(content).toContain('## 适用场景');
        expect(content).toContain('## 步骤');
        expect(content).toContain('## 验收点');
        expect(content).toContain('## 已知坑');
      }

      const opsSkills = boot1.skills.getEnabledSkills('ops');
      expect(opsSkills.map((s) => s.file_name).sort()).toEqual(EXPECTED_OPS_SEED_FILES);

      // Ops runbooks must NEVER leak into Pet persona system prompt
      const petPrompt = boot1.pet.buildPetSystemPrompt();
      expect(petPrompt).not.toContain('ops-hand-connectivity');
      expect(petPrompt).not.toContain('ops-release-rollout');
      expect(petPrompt).not.toContain('ops-l3-etckeeper');
    } finally {
      boot1.heartbeat.stop();
      boot1.db.close();
    }

    // 2. Simulate Kuku editing one seeded file + removing another file
    const editedFile = path.join(skillsDir, 'ops-hand-connectivity.md');
    const customMarker = '\n<!-- KUKU_CUSTOM_EDIT_2026_12_09 -->\n- 主机实测备注：已确认权限基线。\n';
    const editedContent = `${fs.readFileSync(editedFile, 'utf8')}${customMarker}`;
    fs.writeFileSync(editedFile, editedContent, 'utf8');

    const deletedFile = path.join(skillsDir, 'ops-l3-etckeeper.md');
    fs.unlinkSync(deletedFile);
    expect(fs.existsSync(deletedFile)).toBe(false);

    // 3. Second boot (restart) -> edited file MUST NOT be overwritten; missing file IS re-seeded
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
