import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type UploadDto } from '@my-agent/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type BrainRuntimeContext, bootstrapBrain } from './index.js';
import { officePython } from './media/inspect-attachment.js';

describe('inbound attachment previews', () => {
  const auth = { Authorization: 'Bearer inbound-fixtures-token' };
  let fixtures: string;
  let dir: string;
  let ctx: BrainRuntimeContext;

  beforeAll(() => {
    fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-inbound-fixtures-'));
    execFileSync(officePython(), [
      '-I', fileURLToPath(new URL('../test-fixtures/make_inbound_files.py', import.meta.url)), fixtures,
    ]);
  });

  afterAll(() => fs.rmSync(fixtures, { recursive: true, force: true }));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-inbound-'));
    ctx = bootstrapBrain({ dataDir: dir, masterToken: 'inbound-fixtures-token' });
    vi.spyOn(fs, 'statfsSync').mockReturnValue({ blocks: 100, bavail: 90 } as fs.StatsFs);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['docx', 'DOCX fixture paragraph', 'DOCX fixture table'],
    ['xlsx', 'Stock', 'XLSX fixture cell | 42'],
    ['pdf', 'PDF fixture text'],
    ['zip', 'reports/summary.txt', 'ZIP fixture text'],
  ])('uploads, persists, downloads and reads a %s in chat', async (ext, ...expected) => {
    const bytes = fs.readFileSync(path.join(fixtures, `sample.${ext}`));
    const session = ctx.db.createSession({ kind: 'pet', title: 'Attachment preview' });
    const upload = await ctx.app.request(`/api/uploads?filename=sample.${ext}&session_id=${session.id}`, {
      method: 'POST', headers: auth, body: bytes,
    });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const { data: attachment } = await upload.json() as { data: UploadDto };
    const stored = ctx.db.getUpload(attachment.id)!;
    expect(stored.session_id).toBe(session.id);
    expect(fs.readFileSync(path.join(ctx.config.uploadsDir, stored.path))).toEqual(bytes);

    const downloaded = await ctx.app.request(attachment.url, { headers: auth });
    expect(downloaded.status).toBe(200);
    expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(bytes);

    let captured: unknown;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (_, input) => {
      captured = input.messages.findLast((message) => message.role === 'user')?.content;
      return { text: 'Read attachment', toolCalls: [], providerId: 'mock', modelId: 'mock' };
    };
    const sent = await ctx.app.request(`/api/chat/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '', attachments: [attachment] }),
    });
    expect(sent.status).toBe(202);
    const { data: { task_id } } = await sent.json() as { data: { task_id: string } };
    await vi.waitFor(() => expect(ctx.db.getTask(task_id)?.status).toBe('COMPLETED'), { timeout: 4000 });
    for (const text of expected) expect(captured).toContain(text);
  });

  it.each([0, 1, 2, 3])('rejects unsafe ZIP member names before persisting upload %i', async (index) => {
    const rejected = await ctx.app.request('/api/uploads?filename=invalid.zip', {
      method: 'POST', headers: auth, body: fs.readFileSync(path.join(fixtures, `invalid-${index}.zip`)),
    });
    expect(rejected.status).toBe(415);
    expect(await rejected.json()).toMatchObject({
      error: { code: 'INVALID_ARCHIVE', message: 'Archive contains an unsafe member path' },
    });
    expect(ctx.db.listUploads()).toEqual([]);
    expect(fs.readdirSync(ctx.config.uploadsDir)).toEqual(['.tmp']);
    expect(fs.readdirSync(path.join(ctx.config.uploadsDir, '.tmp'))).toEqual([]);
  });
});
