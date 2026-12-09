import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Attachment, MessageDto } from '@my-agent/shared';
import { type BrainRuntimeContext, bootstrapBrain } from './index.js';
import { UploadError, sanitizeOutboxDisplayName } from './media/uploads.js';

function createTempBrain(overrides: Record<string, unknown> = {}): {
  ctx: BrainRuntimeContext;
  dir: string;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-outbox-test-'));
  const ctx = bootstrapBrain({
    dataDir: dir,
    dbPath: path.join(dir, 'agent.db'),
    memoriesDir: path.join(dir, 'memories'),
    skillsDir: path.join(dir, 'skills'),
    mediaTmpDir: path.join(dir, 'media_tmp'),
    uploadsDir: path.join(dir, 'uploads'),
    outboxDir: path.join(dir, 'outbox'),
    backupDir: path.join(dir, 'backups'),
    brainEnvPath: path.join(dir, 'brain.env'),
    masterToken: 'outbox-master-token',
    handHmacSecret: 'outbox-hmac-secret',
    ...overrides,
  });
  return {
    ctx,
    dir,
    cleanup: () => {
      ctx.heartbeat.stop();
      ctx.db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Item 4: Outbox artifact delivery channel (deliver_file)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('delivers an outbox file during an ops turn, attaches it to the latest assistant message, and serves exact bytes over authenticated /api/uploads/:id', async () => {
    const { ctx, cleanup } = createTempBrain();
    cleanups.push(cleanup);

    const payloadText = 'Host health report\nCPU: 11.2%\nRAM: 620MB / 3948MB\nStatus: OK\n';
    const expectedSha = crypto.createHash('sha256').update(payloadText, 'utf8').digest('hex');
    const outboxFile = path.join(ctx.config.outboxDir, 'health-report.txt');
    fs.writeFileSync(outboxFile, payloadText, 'utf8');

    let step = 0;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: 'tc_deliver_1',
              toolName: 'deliver_file',
              input: { filename: 'health-report.txt', note: '主机健康体检报告' },
            },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: '已生成并交付主机健康体检报告 `health-report.txt`，请点击附件下载。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const sess = ctx.db.createSession({ kind: 'main', title: '产物交付测试会话' });
    const enq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '把体检报告打包交付给我',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(enq.taskId);

    // 1. Fetch session messages via REST API & verify attachment on latest assistant message
    const msgsRes = await ctx.app.request(`/api/chat/sessions/${sess.id}/messages`, {
      headers: { Authorization: 'Bearer outbox-master-token' },
    });
    expect(msgsRes.status).toBe(200);
    const msgsJson = (await msgsRes.json()) as {
      ok: boolean;
      data: { messages: MessageDto[] };
    };
    expect(msgsJson.ok).toBe(true);
    const assistantMsgs = msgsJson.data.messages.filter((m) => m.role === 'assistant');
    expect(assistantMsgs.length).toBe(1);
    const latestAssistant = assistantMsgs[0]!;
    expect(latestAssistant.attachments.length).toBe(1);

    const att: Attachment = latestAssistant.attachments[0]!;
    expect(att.kind).toBe('file');
    expect(att.name).toBe('health-report.txt');
    expect(att.size_bytes).toBe(Buffer.byteLength(payloadText, 'utf8'));
    expect(att.url).toBe(`/api/uploads/${att.id}`);

    // 2. Unauthenticated download MUST be rejected (401)
    const unauthDownload = await ctx.app.request(att.url);
    expect(unauthDownload.status).toBe(401);

    // 3. Authenticated download returns exact bytes & secure headers
    const dlRes = await ctx.app.request(att.url, {
      headers: { Authorization: 'Bearer outbox-master-token' },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dlRes.headers.get('content-disposition')).toContain('attachment');
    expect(dlRes.headers.get('cache-control')).toContain('private');
    const downloadedBytes = Buffer.from(await dlRes.arrayBuffer());
    const downloadedSha = crypto.createHash('sha256').update(downloadedBytes).digest('hex');
    expect(downloadedSha).toBe(expectedSha);
    expect(downloadedBytes.toString('utf8')).toBe(payloadText);

    // 4. Delivered attachment turn must not leak into pet_snippets
    expect(ctx.db.listPetSnippets(undefined, 20).length).toBe(0);
  });

  it('enforces outbox containment, symlink defense, forbidden extensions, filename sanitization, quota caps, and pet scope isolation', async () => {
    const { ctx, dir, cleanup } = createTempBrain({
      uploadMaxTotalBytes: 2048,
    });
    cleanups.push(cleanup);

    // Prepare secret file outside outbox
    const outsideSecret = path.join(dir, 'brain.env');
    fs.writeFileSync(outsideSecret, 'MASTER_TOKEN=super-secret\n', 'utf8');

    // 1. Path traversal & outside absolute path MUST be rejected
    await expect(
      ctx.uploads.ingestOutboxFile({ filename: '../brain.env', sessionId: 'sess_main' })
    ).rejects.toMatchObject({ name: 'UploadError', code: 'OUTBOX_BOUNDARY_VIOLATION' });

    await expect(
      ctx.uploads.ingestOutboxFile({ filename: outsideSecret, sessionId: 'sess_main' })
    ).rejects.toMatchObject({ name: 'UploadError', code: 'OUTBOX_BOUNDARY_VIOLATION' });

    await expect(
      ctx.uploads.ingestOutboxFile({ filename: '../../etc/passwd', sessionId: 'sess_main' })
    ).rejects.toMatchObject({ name: 'UploadError', code: 'OUTBOX_BOUNDARY_VIOLATION' });

    // 2. Symlink pointing outside outbox MUST be rejected (when OS permits creating symlinks)
    const symlinkPath = path.join(ctx.config.outboxDir, 'escape.txt');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideSecret, symlinkPath);
      symlinkCreated = true;
    } catch {
      // Unprivileged Windows accounts may lack SeCreateSymbolicLinkPrivilege
    }
    if (symlinkCreated) {
      await expect(
        ctx.uploads.ingestOutboxFile({ filename: 'escape.txt', sessionId: 'sess_main' })
      ).rejects.toMatchObject({ name: 'UploadError', code: 'OUTBOX_BOUNDARY_VIOLATION' });
    }

    // 3. Forbidden extensions (.sh, .svg, .exe) & empty files rejected
    fs.writeFileSync(path.join(ctx.config.outboxDir, 'evil.sh'), '#!/bin/sh\necho pwn\n', 'utf8');
    await expect(
      ctx.uploads.ingestOutboxFile({ filename: 'evil.sh', sessionId: 'sess_main' })
    ).rejects.toMatchObject({ status: 415, code: 'FORBIDDEN_FILE_TYPE' });

    fs.writeFileSync(path.join(ctx.config.outboxDir, 'xss.svg'), '<svg></svg>', 'utf8');
    await expect(
      ctx.uploads.ingestOutboxFile({ filename: 'xss.svg', sessionId: 'sess_main' })
    ).rejects.toMatchObject({ status: 415, code: 'FORBIDDEN_FILE_TYPE' });

    fs.writeFileSync(path.join(ctx.config.outboxDir, 'empty.txt'), '', 'utf8');
    await expect(
      ctx.uploads.ingestOutboxFile({ filename: 'empty.txt', sessionId: 'sess_main' })
    ).rejects.toMatchObject({ status: 400, code: 'EMPTY_FILE' });

    // 4. Oversized file exceeding upload quota rejected (413)
    fs.writeFileSync(path.join(ctx.config.outboxDir, 'too-big.txt'), 'X'.repeat(4096), 'utf8');
    await expect(
      ctx.uploads.ingestOutboxFile({ filename: 'too-big.txt', sessionId: 'sess_main' })
    ).rejects.toThrow(UploadError);
    await expect(
      ctx.uploads.ingestOutboxFile({ filename: 'too-big.txt', sessionId: 'sess_main' })
    ).rejects.toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });

    // 5. Filename sanitization strips directory traversal and caps overly long names while keeping extension
    expect(sanitizeOutboxDisplayName('../../evil\\name\r\n.txt')).toBe('name.txt');
    const longSanitized = sanitizeOutboxDisplayName(`${'a'.repeat(160)}.json`);
    expect(longSanitized.length).toBeLessThanOrEqual(120);
    expect(longSanitized.endsWith('.json')).toBe(true);

    // 6. Nested subdir inside outbox is accepted and sanitized to clean display basename; standalone tool attaches to existing assistant message
    const nestedDir = path.join(ctx.config.outboxDir, 'reports', '2026');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, 'summary.md'), '# Summary\nAll good.\n', 'utf8');

    const sess = ctx.db.createSession({ kind: 'main', title: '独立附加验证' });
    const existingAssistant = ctx.db.addMessage({
      sessionId: sess.id,
      role: 'assistant',
      content: '这是最新一条助手消息。',
    });

    const opsTaskRec = ctx.db.createTask({
      sessionId: sess.id,
      mode: 'ops',
      goal: 'deliver nested file',
      maxSteps: 5,
      status: 'PENDING',
    });
    const petTaskRec = ctx.db.createTask({
      sessionId: 'sess_pet',
      mode: 'pet_social',
      goal: 'chat',
      maxSteps: 5,
      status: 'PENDING',
    });

    const runtimeAny = ctx.runtime as unknown as {
      buildToolsForTask: (
        task: typeof opsTaskRec,
        isPetMode: boolean
      ) => {
        tools: Record<string, unknown>;
        executors: Record<string, (input: Record<string, unknown>, id: string) => Promise<unknown>>;
      };
    };

    const opsBuilt = runtimeAny.buildToolsForTask(opsTaskRec, false);
    const petBuilt = runtimeAny.buildToolsForTask(petTaskRec, true);
    expect(opsBuilt.tools).toHaveProperty('deliver_file');
    expect(petBuilt.tools).not.toHaveProperty('deliver_file');

    const deliverOut = (await opsBuilt.executors.deliver_file!(
      { filename: 'reports/2026/summary.md', note: '汇总报告' },
      'tc_standalone'
    )) as { ok: boolean; attachment: Attachment; attached_to: string };
    expect(deliverOut.ok).toBe(true);
    expect(deliverOut.attachment.name).toBe('summary.md');
    expect(deliverOut.attached_to).toBe(existingAssistant.id);

    const refreshed = ctx.db.getMessage(existingAssistant.id)!;
    expect(refreshed.attachments.map((a) => a.id)).toContain(deliverOut.attachment.id);
  });
});
