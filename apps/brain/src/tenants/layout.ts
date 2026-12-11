import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { BrainConfig } from '../config.js';

export const OWNER_ID = 'owner';

export function tenantConfig(config: BrainConfig, userId: string): BrainConfig {
  if (userId !== OWNER_ID && !/^usr_[0-9a-f]{32}$/.test(userId)) {
    throw new Error('Invalid internal user ID');
  }
  const dir = path.join(config.dataDir, 'users', userId);
  return {
    ...config,
    dataDir: dir,
    dbPath: path.join(dir, 'agent.db'),
    memoriesDir: path.join(dir, 'memories'),
    skillsDir: path.join(dir, 'skills'),
    opsSkillsDir: path.join(dir, 'skills', 'ops'),
    petSkillsDir: path.join(dir, 'skills', 'pet'),
    mediaTmpDir: path.join(dir, 'media_tmp'),
    uploadsDir: path.join(dir, 'uploads'),
    outboxDir: path.join(dir, 'outbox'),
  };
}

function isWithin(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

function copyTree(from: string, to: string): void {
  fs.cpSync(from, to, {
    recursive: true,
    force: false,
    errorOnExist: true,
    preserveTimestamps: true,
    verbatimSymlinks: true,
  });
}

function snapshotDatabase(from: string, to: string): void {
  const source = new Database(from, { readonly: true, fileMustExist: true });
  try {
    // VACUUM INTO takes a consistent snapshot including committed WAL content.
    source.prepare('VACUUM INTO ?').run(to);
  } finally {
    source.close();
  }
  const snapshot = new Database(to, { readonly: true, fileMustExist: true });
  try {
    if (snapshot.pragma('integrity_check', { simple: true }) !== 'ok') {
      throw new Error('The legacy SQLite snapshot failed integrity_check');
    }
  } finally {
    snapshot.close();
  }
}

/** Call before serving requests or opening the owner database. */
export function migrateOwnerLayout(root: BrainConfig): BrainConfig {
  const owner = tenantConfig(root, OWNER_ID);
  if (fs.existsSync(owner.dataDir)) {
    if (!fs.statSync(owner.dbPath, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing owner database at ${owner.dbPath}`);
    }
    return owner;
  }
  if (!fs.existsSync(root.dbPath) && fs.existsSync(`${root.dbPath}-wal`)) {
    throw new Error(`Legacy SQLite WAL exists without its database at ${root.dbPath}`);
  }

  const sources = [
    { source: root.dbPath, target: 'agent.db' },
    { source: root.memoriesDir, target: 'memories' },
    { source: root.skillsDir, target: 'skills' },
    { source: root.mediaTmpDir, target: 'media_tmp' },
    { source: root.uploadsDir, target: 'uploads' },
    { source: root.outboxDir, target: 'outbox' },
  ];
  for (const [persona, source] of [['ops', root.opsSkillsDir], ['pet', root.petSkillsDir]]) {
    if (path.relative(path.join(root.skillsDir, persona), source) !== '') {
      sources.push({ source, target: `skills/${persona}` });
    }
  }
  const legacy = sources.filter(({ source }) => fs.existsSync(source));
  const usersDir = path.dirname(owner.dataDir);
  const backupRoot = path.join(root.dataDir, 'legacy-mt1-backups');
  for (const { source } of legacy) {
    const realSource = fs.realpathSync(source);
    if (isWithin(realSource, path.resolve(usersDir)) || isWithin(realSource, path.resolve(backupRoot))) {
      throw new Error(`Legacy source contains migration destination: ${source}`);
    }
  }
  fs.mkdirSync(usersDir, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(usersDir, '.owner-migration-'));
  try {
    if (legacy.length > 0) {
      fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
      const backupStage = fs.mkdtempSync(path.join(backupRoot, '.incomplete-'));
      const backup = path.join(backupRoot, path.basename(backupStage).replace('.incomplete-', 'owner-'));
      // Separate sources in the backup so custom skill roots remain independently restorable.
      const manifest = legacy.map(({ source, target }, index) => ({
        source: path.resolve(source), target, entry: `source-${index}`,
      }));
      try {
        for (const { source, target, entry } of manifest) {
          const dest = path.join(backupStage, entry);
          if (target === 'agent.db') snapshotDatabase(source, dest);
          else copyTree(fs.realpathSync(source), dest);
        }
        fs.writeFileSync(path.join(backupStage, 'layout.json'), JSON.stringify(manifest, null, 2));
        fs.renameSync(backupStage, backup);
      } finally {
        fs.rmSync(backupStage, { force: true, recursive: true });
      }

      for (const { target, entry } of manifest) {
        const dest = path.join(stage, target);
        if (target === 'skills/ops' || target === 'skills/pet') {
          // Keep the entire original skills tree in the backup. The configured
          // override was the authoritative source for this persona.
          fs.rmSync(dest, { recursive: true, force: true });
        }
        copyTree(path.join(backup, entry), dest);
      }
    }

    const stagedDb = path.join(stage, 'agent.db');
    if (!fs.existsSync(stagedDb)) {
      const fresh = new Database(stagedDb);
      fresh.exec('PRAGMA user_version = 0');
      fresh.close();
    }
    fs.renameSync(stage, owner.dataDir);
    return owner;
  } catch (error) {
    throw new Error('Owner layout migration failed. Legacy sources are preserved.', { cause: error });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
