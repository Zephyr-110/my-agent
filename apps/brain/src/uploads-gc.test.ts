import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { UploadService } from './media/uploads.js';
import { UPLOADS_GC_JOB_ID, createUploadsGcJob } from './media/uploads-gc-job.js';
import { AgentDatabase } from './memory/db.js';
import { bootstrapBrain, type BrainRuntimeContext } from './index.js';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

const HOUR_MS = 60 * 60 * 1000;

function seedUpload(
  db: AgentDatabase,
  uploadsDir: string,
  opts: {
    id: string;
    purpose: 'chat' | 'pet_background';
    relPath: string;
    createdAt: number;
    content?: string;
  }
) {
  const absPath = path.join(uploadsDir, ...opts.relPath.split('/'));
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const body = opts.content ?? `payload-${opts.id}`;
  fs.writeFileSync(absPath, body, 'utf8');
  const created = db.createUpload({
    id: opts.id,
    purpose: opts.purpose,
    kind: opts.purpose === 'pet_background' ? 'image' : 'file',
    sessionId: opts.purpose === 'chat' ? 'sess_main' : null,
    name: path.basename(opts.relPath),
    mimeType: opts.purpose === 'pet_background' ? 'image/png' : 'text/plain',
    sizeBytes: Buffer.byteLength(body, 'utf8'),
    relPath: opts.relPath,
    sha256: null,
    isAnimated: false,
  });
  db.sqlite.prepare('UPDATE uploads SET created_at = ? WHERE id = ?').run(opts.createdAt, opts.id);
  return { absPath, dto: created };
}

describe('Orphan chat uploads GC', () => {
  it('cleans only >24h unreferenced chat uploads and stale untracked files while preserving fresh, referenced, and pet_background uploads', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-gc-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const config = loadConfig({ dataDir: dir });
    const db = new AgentDatabase(config.dbPath);
    cleanups.push(() => db.close());
    db.ensureDefaultSessions();
    const uploads = new UploadService(config, db);

    const nowMs = Date.now();
    const oldTs = nowMs - 25 * HOUR_MS;
    const freshTs = nowMs - 2 * HOUR_MS;

    // 1. <24h unreferenced chat upload -> MUST KEEP
    const freshChat = seedUpload(db, config.uploadsDir, {
      id: 'upl_fresh_chat',
      purpose: 'chat',
      relPath: 'chat/2026-12-12/sess_main/upl_fresh_chat.txt',
      createdAt: freshTs,
    });

    // 2. >24h referenced chat upload -> MUST KEEP
    const refChat = seedUpload(db, config.uploadsDir, {
      id: 'upl_ref_chat',
      purpose: 'chat',
      relPath: 'chat/2026-12-10/sess_main/upl_ref_chat.txt',
      createdAt: oldTs,
    });
    db.addMessage({
      sessionId: 'sess_main',
      role: 'user',
      content: 'see attached',
      attachments: [
        {
          id: refChat.dto.id,
          kind: refChat.dto.kind,
          name: refChat.dto.name,
          mime_type: refChat.dto.mime_type,
          size_bytes: refChat.dto.size_bytes,
          path: refChat.dto.path,
          url: refChat.dto.url,
          created_at: oldTs,
        },
      ],
    });

    // 3. >24h unreferenced chat upload -> MUST DELETE
    const orphanChat = seedUpload(db, config.uploadsDir, {
      id: 'upl_orphan_chat',
      purpose: 'chat',
      relPath: 'chat/2026-12-10/sess_main/upl_orphan_chat.txt',
      createdAt: oldTs,
    });

    // 4. >24h pet_background upload -> MUST KEEP
    const petBg = seedUpload(db, config.uploadsDir, {
      id: 'upl_pet_bg',
      purpose: 'pet_background',
      relPath: 'backgrounds/upl_pet_bg.png',
      createdAt: oldTs,
    });

    // 5. Untracked stale file on disk (>24h) -> MUST DELETE; fresh untracked (<24h) -> MUST KEEP
    const staleDiskFile = path.join(config.uploadsDir, 'chat', '2026-12-10', 'stray.part');
    fs.mkdirSync(path.dirname(staleDiskFile), { recursive: true });
    fs.writeFileSync(staleDiskFile, 'abandoned part file', 'utf8');
    const oldDate = new Date(oldTs);
    fs.utimesSync(staleDiskFile, oldDate, oldDate);

    const freshDiskFile = path.join(config.uploadsDir, 'chat', '2026-12-12', 'active.part');
    fs.mkdirSync(path.dirname(freshDiskFile), { recursive: true });
    fs.writeFileSync(freshDiskFile, 'in-flight part', 'utf8');

    // Dry run reports exact counts without deleting anything
    const dryRes = uploads.cleanupOrphanChatUploads({ nowMs, dryRun: true });
    expect(dryRes.dry_run).toBe(true);
    expect(dryRes.deleted_db).toBe(1);
    expect(dryRes.deleted_disk_orphans).toBe(1);
    expect(fs.existsSync(orphanChat.absPath)).toBe(true);
    expect(fs.existsSync(staleDiskFile)).toBe(true);

    // Real GC run
    const res = uploads.cleanupOrphanChatUploads({ nowMs });
    expect(res.dry_run).toBe(false);
    expect(res.deleted_db).toBe(1);
    expect(res.deleted_disk_orphans).toBe(1);
    expect(res.errors).toBe(0);

    // Verify outcomes
    expect(fs.existsSync(freshChat.absPath)).toBe(true);
    expect(db.getUpload(freshChat.dto.id)).not.toBeNull();

    expect(fs.existsSync(refChat.absPath)).toBe(true);
    expect(db.getUpload(refChat.dto.id)).not.toBeNull();

    expect(fs.existsSync(orphanChat.absPath)).toBe(false);
    expect(db.getUpload(orphanChat.dto.id)).toBeNull();

    expect(fs.existsSync(petBg.absPath)).toBe(true);
    expect(db.getUpload(petBg.dto.id)).not.toBeNull();

    expect(fs.existsSync(staleDiskFile)).toBe(false);
    expect(fs.existsSync(freshDiskFile)).toBe(true);
  });

  it('registers daily uploads GC job on both owner and tenant HeartbeatSchedulers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-gc-job-'));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const ctx: BrainRuntimeContext = bootstrapBrain({
      dataDir: dir,
      masterToken: 'gc-master-token',
      brainEnvPath: path.join(dir, 'brain.env'),
      backupGitRemote: null,
      backupPassphrase: null,
    });
    cleanups.push(() => ctx.close());

    const inv = await ctx.app.request('/api/admin/invites', {
      method: 'POST',
      headers: { Authorization: 'Bearer gc-master-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const code = ((await inv.json()) as { data: { code: string } }).data.code;
    const reg = await ctx.app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'gcalice', password: 'strong-password', invite_code: code }),
    });
    expect(reg.status).toBe(201);

    const aliceId = (
      ctx.db.sqlite
        .prepare("SELECT id FROM tenant_accounts WHERE username = 'gcalice'")
        .get() as { id: string }
    ).id;
    const aliceRuntime = ctx.findTenant(aliceId)!;

    // Seed an expired orphan in owner and an expired orphan in tenant
    const oldTs = Date.now() - 26 * HOUR_MS;
    const ownerOrphan = seedUpload(ctx.db, ctx.config.uploadsDir, {
      id: 'upl_owner_orphan',
      purpose: 'chat',
      relPath: 'chat/2026-12-10/sess_main/upl_owner_orphan.txt',
      createdAt: oldTs,
    });
    const tenantOrphan = seedUpload(aliceRuntime.db, aliceRuntime.config.uploadsDir, {
      id: 'upl_tenant_orphan',
      purpose: 'chat',
      relPath: 'chat/2026-12-10/sess_pet/upl_tenant_orphan.txt',
      createdAt: oldTs,
    });

    // Running owner's job cleans ONLY owner's orphan
    expect(await ctx.heartbeat.runJobById(UPLOADS_GC_JOB_ID)).toBe(true);
    expect(fs.existsSync(ownerOrphan.absPath)).toBe(false);
    expect(fs.existsSync(tenantOrphan.absPath)).toBe(true);

    // Running tenant's job cleans tenant's orphan
    expect(await aliceRuntime.heartbeat.runJobById(UPLOADS_GC_JOB_ID)).toBe(true);
    expect(fs.existsSync(tenantOrphan.absPath)).toBe(false);

    // Direct factory smoke check
    const job = createUploadsGcJob(ctx.uploads);
    expect(job.id).toBe(UPLOADS_GC_JOB_ID);
    expect(job.schedule).toEqual({ kind: 'interval', intervalMs: 24 * HOUR_MS });
  });
});
