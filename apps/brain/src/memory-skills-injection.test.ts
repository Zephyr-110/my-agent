import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapBrain } from './index.js';
import { INDEX_AUTO_SECTION_HEADING, extractIndexEntry } from './memory/vault.js';

describe('Prescription 1: write_memory INDEX auto-registration & Ops skills catalog injection', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  it('extracts title + 1-sentence summary from frontmatter or first paragraph, marks 待补 when missing, and protects curated INDEX entries', () => {
    const withBody = extractIndexEntry(
      'ops/caddy-tuning.md',
      '# Caddy 反代调优\n\n记录 HTTP/3 超时参数与 WebSocket 断连排查结论。第二句不重复展开。\n'
    );
    expect(withBody.title).toBe('Caddy 反代调优');
    expect(withBody.summary).toBe('记录 HTTP/3 超时参数与 WebSocket 断连排查结论。');
    expect(withBody.line).toBe(
      '- `ops/caddy-tuning.md` — Caddy 反代调优：记录 HTTP/3 超时参数与 WebSocket 断连排查结论。'
    );

    const withFm = extractIndexEntry(
      'projects/roadmap.md',
      '---\ntitle: Q4 里程碑\nsummary: 梳理记忆闭环与前端挂接计划\n---\n\n# 详细说明\n正文略。\n'
    );
    expect(withFm.title).toBe('Q4 里程碑');
    expect(withFm.summary).toBe('梳理记忆闭环与前端挂接计划');
    expect(withFm.line).toBe('- `projects/roadmap.md` — Q4 里程碑：梳理记忆闭环与前端挂接计划');

    const titleOnly = extractIndexEntry('ops/stub-note.md', '# 临时占位笔记\n\n');
    expect(titleOnly.title).toBe('临时占位笔记');
    expect(titleOnly.summary).toBeNull();
    expect(titleOnly.line).toBe('- `ops/stub-note.md` — 临时占位笔记（摘要待补）');
  });

  it('auto-registers write_memory files into INDEX auto section, makes them visible on next turn without tool calls, and preserves curated entries', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-index-inject-'));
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
      masterToken: 'idx-test-token',
      handHmacSecret: 'idx-test-hmac',
    });
    cleanups.push(() => {
      ctx.heartbeat.stop();
      ctx.db.close();
    });

    // Updating a curated file must NOT overwrite its human-crafted summary in the top section
    const origIndex = ctx.vault.readMemory('INDEX.md');
    expect(origIndex).toContain('`运维手册.md` — 运维手册');
    ctx.vault.writeMemory('运维手册.md', '# 随便改个新标题\n\n补充一条新内容。\n');
    const afterCuratedWrite = ctx.vault.readMemory('INDEX.md');
    expect(afterCuratedWrite).toContain(
      '`运维手册.md` — 运维手册'
    );
    expect(afterCuratedWrite).not.toContain('随便改个新标题');

    // Turn 1: Kuku calls write_memory to create a brand-new note + a title-only note
    const observedSystemPrompts: string[] = [];
    let turn = 0;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (_role, input) => {
      observedSystemPrompts.push(input.system);
      turn += 1;
      if (turn === 1) {
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: 'tc_wm_1',
              toolName: 'write_memory',
              input: {
                path: 'ops/redis-oom-postmortem.md',
                content:
                  '# Redis OOM 复盘笔记\n\n定位为 maxmemory 未设上限导致 2C4G 主机触发 OOM Killer，已补全 256MB 限制。\n',
              },
            },
            {
              toolCallId: 'tc_wm_2',
              toolName: 'write_memory',
              input: {
                path: 'ops/todo-blank.md',
                content: '# 待补充排障草稿\n',
              },
            },
          ],
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      if (turn === 2) {
        return { text: '已写入两篇新记忆。', toolCalls: [], providerId: 'mock', modelId: 'mock' };
      }
      // Turn 2 (new user message): NO tool calls — reply purely from injected system prompt!
      const seesNewNote = input.system.includes('ops/redis-oom-postmortem.md');
      const seesSummary = input.system.includes('maxmemory 未设上限');
      return {
        text: seesNewNote && seesSummary
          ? '记得，目录里有 ops/redis-oom-postmortem.md，主题是 Redis OOM 复盘（maxmemory 未设上限导致 OOM）。'
          : '我没看到这篇记忆。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const sess = ctx.db.createSession({ kind: 'main', title: 'INDEX 自动入册验证' });
    const enq1 = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '新建一篇 Redis OOM 复盘笔记',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(enq1.taskId);

    const indexAfterWrite = ctx.vault.readMemory('INDEX.md');
    expect(indexAfterWrite).toContain(INDEX_AUTO_SECTION_HEADING);
    expect(indexAfterWrite).toContain(
      '- `ops/redis-oom-postmortem.md` — Redis OOM 复盘笔记：定位为 maxmemory 未设上限导致 2C4G 主机触发 OOM Killer，已补全 256MB 限制。'
    );
    expect(indexAfterWrite).toContain('- `ops/todo-blank.md` — 待补充排障草稿（摘要待补）');

    // rebuildIndex() must ALSO preserve curated section untouched while keeping auto entries
    const rebuilt = ctx.vault.rebuildIndex();
    expect(rebuilt).toContain('`运维手册.md` — 运维手册');
    expect(rebuilt).toContain('`ops/redis-oom-postmortem.md` — Redis OOM 复盘笔记：');

    // Turn 2: next user turn sees the new memory directly in L1 Vault Index without calling any tool
    const enq2 = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '你还记得刚才那篇 Redis 复盘吗？不要调工具直接说。',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(enq2.taskId);

    const turn2Prompt = observedSystemPrompts[observedSystemPrompts.length - 1]!;
    expect(turn2Prompt).toContain('ops/redis-oom-postmortem.md');
    expect(turn2Prompt).toContain('Redis OOM 复盘笔记');
    const msgs = ctx.db.listMessages(sess.id, 10);
    const lastReply = msgs.filter((m) => m.role === 'assistant').at(-1)!;
    expect(lastReply.tool_calls).toBeNull();
    expect(lastReply.content).toContain('ops/redis-oom-postmortem.md');
    expect(lastReply.content).toContain('Redis OOM 复盘');
  });

  it('injects the Ops skills catalog and behavioral rules and supports on-demand read_memory for Ops runbooks', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-ops-skills-prompt-'));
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
      masterToken: 'ops-skills-token',
      handHmacSecret: 'ops-skills-hmac',
    });
    cleanups.push(() => {
      ctx.heartbeat.stop();
      ctx.db.close();
    });

    const runtimeAny = ctx.runtime as unknown as {
      buildOpsSystemPrompt: (summary: string | null) => string;
      buildToolsForTask: (
        task: ReturnType<typeof ctx.db.createTask>,
        isPetMode: boolean
      ) => {
        executors: Record<string, (input: Record<string, unknown>, id: string) => Promise<unknown>>;
      };
    };

    const opsPrompt = runtimeAny.buildOpsSystemPrompt(null);
    // Contains Ops skills catalog (filename + title)
    expect(opsPrompt).toContain('## Ops Skills 清单');
    expect(opsPrompt).toContain('`skills/ops/ops-hand-connectivity.md` — ops-hand 连通与 HMAC 对齐排查');
    expect(opsPrompt).toContain('`skills/ops/ops-release-rollout.md` — 产物滚动发布与验收手册');
    expect(opsPrompt).toContain('`skills/ops/ops-l3-etckeeper.md` — L3 高危审批与 etckeeper 快照流程');
    expect(opsPrompt).toContain('## 面向用户说人话');
    expect(opsPrompt).toContain('把工具结果中的内部字段和状态码转述成中文');
    expect(ctx.pet.buildCompanionSystemPrompt()).not.toContain('## 面向用户说人话');
    // Must NOT inject skill body prose (e.g. body-only details)
    expect(opsPrompt).not.toContain('## 适用场景');
    expect(opsPrompt).not.toContain('## 已知坑');
    // Must NOT contain Pet skill names in Ops skills catalog
    expect(opsPrompt).not.toContain('pet-daily-vibe');
    expect(opsPrompt).not.toContain('pet-promo-roast');

    // On-demand read_memory for skills/ops/ works in Ops mode, blocked in Pet mode
    const opsTask = ctx.db.createTask({
      sessionId: 'sess_main',
      mode: 'ops',
      goal: 'read runbook',
      maxSteps: 5,
      status: 'PENDING',
    });
    const petTask = ctx.db.createTask({
      sessionId: 'sess_pet',
      mode: 'pet_social',
      goal: 'chat',
      maxSteps: 5,
      status: 'PENDING',
    });
    const opsBuilt = runtimeAny.buildToolsForTask(opsTask, false);
    const petBuilt = runtimeAny.buildToolsForTask(petTask, true);

    const readOps = (await opsBuilt.executors.read_memory!(
      { path: 'skills/ops/ops-hand-connectivity.md' },
      'tc_read_ops_skill'
    )) as { content: string };
    expect(readOps.content).toContain('## 适用场景');

    await expect(
      petBuilt.executors.read_memory!(
        { path: 'skills/ops/ops-hand-connectivity.md' },
        'tc_pet_try_ops_skill'
      )
    ).rejects.toThrow(/Physical directory isolation/);
  });
});
