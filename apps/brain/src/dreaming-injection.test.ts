import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapBrain } from './index.js';
import { runNightlyDreaming } from './memory/dreaming.js';
import {
  DREAMING_LATEST_MEMORY_PATH,
  L4_DREAMING_SUMMARY_MAX_CHARS,
} from './memory/vault.js';

describe('Prescription 3: Bounded L4 Dreaming summary persistence & Ops context injection', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('injects nothing when no Dreaming artifact exists, then injects bounded L4 summary into new Ops sessions after Dreaming runs (never into Pet)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-dream-inject-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const ctx = bootstrapBrain({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'agent.db'),
      memoriesDir: path.join(tmpDir, 'memories'),
      skillsDir: path.join(tmpDir, 'skills'),
      mediaTmpDir: path.join(tmpDir, 'media_tmp'),
      uploadsDir: path.join(tmpDir, 'uploads'),
      outboxDir: path.join(tmpDir, 'outbox'),
      backupDir: path.join(tmpDir, 'backups'),
      brainEnvPath: path.join(tmpDir, 'brain.env'),
      masterToken: 'dream-test-token',
      handHmacSecret: 'dream-test-hmac',
    });
    cleanups.push(() => {
      ctx.heartbeat.stop();
      ctx.db.close();
    });

    // 1. Fresh instance without Dreaming artifacts -> interface returns null & injects zero L4 noise
    expect(ctx.vault.readLatestDreamingSummary()).toBeNull();
    const initialOpsPrompt = ctx.vault.assembleMemoryPrompt({ petMode: false });
    expect(initialOpsPrompt).not.toContain('L4 Latest Dreaming Summary');

    // 2. Seed a daily log and run Nightly Dreaming with mocked memory_dream output
    ctx.vault.appendDailyNote('完成了 SQLite WAL 调优，把 agent-brain 峰值内存从 240MB 压到 165MB。');
    ctx.llm.hasConfiguredRole = (role) => role === 'memory_dream' || role === 'main_ops';
    ctx.llm.generateTextForRole = async () => ({
      text: JSON.stringify({
        summary: '昨夜整合结论：SQLite WAL 与连接池调优后，agent-brain 常驻内存降至 165MB。',
        ops_note: '保持 WAL 模式与 5s busy_timeout，避免长事务阻塞。',
        pet_slices: ['昨晚小服务器瘦身成功，内存条终于喘口气啦'],
      }),
      providerId: 'mock',
      modelId: 'mock-dream',
    });

    const dreamRes = await runNightlyDreaming({
      db: ctx.db,
      vault: ctx.vault,
      llm: ctx.llm,
    });
    expect(dreamRes.summary).toContain('常驻内存降至 165MB');

    // 3. Verify dedicated ops/dream-latest.md written & readable via bounded interface
    const snap = ctx.vault.readLatestDreamingSummary();
    expect(snap).not.toBeNull();
    expect(snap!.sourcePath).toBe(`memories/${DREAMING_LATEST_MEMORY_PATH}`);
    expect(snap!.content).toContain('常驻内存降至 165MB');
    expect(snap!.content).toContain('保持 WAL 模式');
    expect(snap!.truncated).toBe(false);

    // 4. New Ops session sees L4 Dreaming summary directly in system prompt without tool calls
    let seenSystemPrompt = '';
    ctx.llm.streamSingleStep = async (_role, input) => {
      seenSystemPrompt = input.system;
      const canRecite = input.system.includes('常驻内存降至 165MB');
      return {
        text: canRecite
          ? '昨夜 Dreaming 整合结论之一：SQLite WAL 与连接池调优后，agent-brain 常驻内存降至 165MB。'
          : '我没看到昨夜整合结论。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock-ops',
      };
    };

    const newSess = ctx.db.createSession({ kind: 'main', title: '次日新会话复述验证' });
    const enq = ctx.runtime.enqueueUserMessage({
      sessionId: newSess.id,
      content: '直接复述一条昨夜 Dreaming 整合结论，不要调工具。',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(enq.taskId);

    expect(seenSystemPrompt).toContain('## L4 Latest Dreaming Summary');
    expect(seenSystemPrompt).toContain('常驻内存降至 165MB');
    const msgs = ctx.db.listMessages(newSess.id, 10);
    const reply = msgs.filter((m) => m.role === 'assistant').at(-1)!;
    expect(reply.tool_calls).toBeNull();
    expect(reply.content).toContain('常驻内存降至 165MB');

    // 5. Pet isolation: L4 Dreaming summary NEVER appears in Pet memory prompt or Pet system prompt,
    //    and ops/dream-latest.md is physically blocked for petMode
    const petMemPrompt = ctx.vault.assembleMemoryPrompt({ petMode: true });
    expect(petMemPrompt).not.toContain('L4 Latest Dreaming Summary');
    expect(petMemPrompt).not.toContain('常驻内存降至 165MB');
    expect(petMemPrompt).not.toContain('保持 WAL 模式');

    const petPrompt = ctx.pet.buildPetSystemPrompt();
    expect(petPrompt).not.toContain('L4 Latest Dreaming Summary');
    expect(petPrompt).not.toContain('保持 WAL 模式');
    expect(() =>
      ctx.vault.readMemory(DREAMING_LATEST_MEMORY_PATH, { petMode: true })
    ).toThrow(/Physical directory isolation/);
  });

  it('enforces small character cap truncation and falls back to latest ## Dreaming block in ops/server-baseline.md', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-dream-fallback-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const ctx = bootstrapBrain({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'agent.db'),
      memoriesDir: path.join(tmpDir, 'memories'),
      skillsDir: path.join(tmpDir, 'skills'),
      mediaTmpDir: path.join(tmpDir, 'media_tmp'),
      uploadsDir: path.join(tmpDir, 'uploads'),
      outboxDir: path.join(tmpDir, 'outbox'),
      backupDir: path.join(tmpDir, 'backups'),
      brainEnvPath: path.join(tmpDir, 'brain.env'),
      masterToken: 'dream-fb-token',
      handHmacSecret: 'dream-fb-hmac',
    });
    cleanups.push(() => {
      ctx.heartbeat.stop();
      ctx.db.close();
    });

    // Legacy VPS fallback: no ops/dream-latest.md, only historical ## Dreaming blocks in server-baseline.md
    const base = ctx.vault.readMemory('ops/server-baseline.md');
    ctx.vault.writeMemory(
      'ops/server-baseline.md',
      `${base.trimEnd()}\n\n## Dreaming 2026-12-08\n较早的旧结论。\n\n## Dreaming 2026-12-09\n最新回退结论：Caddy 自动 TLS 续期正常。\n`
    );

    const fb = ctx.vault.readLatestDreamingSummary();
    expect(fb).not.toBeNull();
    expect(fb!.sourcePath).toBe('memories/ops/server-baseline.md');
    expect(fb!.date).toBe('2026-12-09');
    expect(fb!.content).toContain('Caddy 自动 TLS 续期正常');
    expect(fb!.content).not.toContain('较早的旧结论');

    // Enforce hard char cap (`L4_DREAMING_SUMMARY_MAX_CHARS = 600`)
    const veryLongBody = '这是一条超长的夜间整合记录用于验证截断保护。'.repeat(60);
    ctx.vault.writeMemory(
      DREAMING_LATEST_MEMORY_PATH,
      `# L4 Latest Dreaming Summary (2026-12-09)\n\n${veryLongBody}\n`
    );
    const capped = ctx.vault.readLatestDreamingSummary(L4_DREAMING_SUMMARY_MAX_CHARS);
    expect(capped).not.toBeNull();
    expect(capped!.truncated).toBe(true);
    expect(capped!.content.length).toBeLessThanOrEqual(L4_DREAMING_SUMMARY_MAX_CHARS + 40);
    expect(capped!.content).toContain('截断');
  });
});
