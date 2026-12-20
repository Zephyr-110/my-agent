import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { TaskDtoSchema } from '@my-agent/shared';
import { extractStepTokenUsage, LlmRouter } from './adapters/llm.js';
import { crossPetSanitizationGate } from './boundary/pet-boundary.js';
import { loadConfig } from './config.js';
import { bootstrapBrain, type BrainRuntimeContext } from './index.js';
import { maybeCompactSession } from './memory/compaction.js';
import { AgentDatabase } from './memory/db.js';
import { runNightlyDreaming, sliceCombinedDailyTail } from './memory/dreaming.js';
import { DREAMING_LATEST_MEMORY_PATH } from './memory/vault.js';
import { OPS_TOOL_EFFICIENCY_GUIDANCE, OPS_WEB_SECURITY_POLICY } from './runtime/engine.js';
import { todayDateString, yesterdayDateString } from './utils/id.js';

describe('Work Order 9: Memory privacy fixes & prompt-cache foundation', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()!();
    }
  });

  function createBrain(): BrainRuntimeContext {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-wo9-'));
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
      masterToken: 'wo9-test-master-token-0123456789',
      handHmacSecret: 'wo9-test-hmac-secret',
      backupGitRemote: null,
      backupPassphrase: null,
    });
    cleanups.push(() => {
      ctx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
    return ctx;
  }

  it('1) respects explicit empty pet_slices: [] from LLM without falling back to raw daily lines, and fails closed on parse failure', async () => {
    const ctx = createBrain();

    // Seed normal-looking daily log that would pass regex sanitizer if fallback ran erroneously
    ctx.vault.appendDailyNote('今天把内部客户方案重构完并在测试机验证了一轮。');
    ctx.llm.hasConfiguredRole = (role) => role === 'memory_dream';
    ctx.llm.generateTextForRole = async () => ({
      text: JSON.stringify({
        summary: '完成内部方案重构。',
        ops_note: '测试机保持单实例运行。',
        pet_slices: [],
      }),
      providerId: 'mock',
      modelId: 'mock-dream',
    });

    const emptyRes = await runNightlyDreaming({
      db: ctx.db,
      vault: ctx.vault,
      llm: ctx.llm,
    });
    expect(emptyRes.snippetsCreated).toBe(0);
    expect(ctx.db.listPetSnippets(undefined, 20)).toHaveLength(0);

    // Parse failure path: fallback runs strictly through sanitization gate and fails closed on sensitive lines
    const today = todayDateString();
    ctx.vault.writeMemory(
      `daily/${today}.md`,
      `# ${today} 日记\n\n- [2026-12-20T01:00:00Z] 客户名：张建国，讨论保密协议与房贷八千。\n- [2026-12-20T01:05:00Z] 欠了二十万正在处理还款。\n`
    );
    ctx.llm.generateTextForRole = async () => ({
      text: 'NOT_VALID_JSON_AT_ALL',
      providerId: 'mock',
      modelId: 'mock-dream',
    });

    const parseFailPrivateRes = await runNightlyDreaming({
      db: ctx.db,
      vault: ctx.vault,
      llm: ctx.llm,
    });
    // Sensitive fallback lines must all be blocked (fail-closed, no fake daily sentence)
    expect(parseFailPrivateRes.snippetsCreated).toBe(0);
    expect(ctx.db.listPetSnippets(undefined, 20)).toHaveLength(0);

    // Parse failure with a clean shareable line still passes sanitizer cleanly
    ctx.vault.appendDailyNote('今晚把博客首页动画帧率优化顺滑了，泡了杯热茶。');
    const parseFailShareableRes = await runNightlyDreaming({
      db: ctx.db,
      vault: ctx.vault,
      llm: ctx.llm,
    });
    expect(parseFailShareableRes.snippetsCreated).toBe(1);
    const snippets = ctx.db.listPetSnippets(undefined, 20);
    expect(snippets).toHaveLength(1);
    expect(snippets[0]!.content).toContain('热茶');
    expect(snippets[0]!.content).not.toContain('张建国');
    expect(snippets[0]!.content).not.toContain('二十万');
  });

  it('2) isolates pet session compaction from ops daily/ and injects pet sessionSummary back for continuity', async () => {
    const ctx = createBrain();
    const today = todayDateString();
    const petSess = ctx.db.getSession('sess_pet')!;

    // Seed 24 messages in sess_pet so compaction triggers at end of the next pet turn
    for (let i = 0; i < 23; i += 1) {
      ctx.db.addMessage({
        sessionId: petSess.id,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `宠物私聊秘密_${i}_PET_ONLY_CANARY_9911`,
      });
    }

    const seenPetPrompts: string[] = [];
    ctx.llm.hasConfiguredRole = (role) => role === 'pet_social' || role === 'main_ops';
    ctx.llm.streamSingleStep = async (_role, input) => {
      seenPetPrompts.push(input.system);
      return {
        text: '喵呜，我一直认真听着呢。',
        toolCalls: [],
        providerId: 'mock',
        modelId: 'mock-pet',
      };
    };

    // Turn 1 triggers compaction (>= 24 uncompacted messages)
    const turn1 = ctx.runtime.enqueueUserMessage({
      sessionId: petSess.id,
      content: '这是第24条宠物私聊消息 PET_ONLY_CANARY_9911',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(turn1.taskId);

    // Wait briefly for fire-and-forget compaction promise to settle
    await new Promise((r) => setTimeout(r, 80));

    // Pet session summary MUST be populated and old messages compacted
    const updatedPetSess = ctx.db.getSession(petSess.id)!;
    expect(updatedPetSess.summary).toBeTruthy();
    expect(ctx.db.getUncompactedMessages(petSess.id).length).toBeLessThan(24);

    // Ops daily/ MUST NOT exist or contain any pet chat content
    const dailyAbs = path.join(ctx.vault.memoriesDir, 'daily', `${today}.md`);
    expect(fs.existsSync(dailyAbs)).toBe(false);
    const opsPrompt = ctx.vault.assembleMemoryPrompt({ petMode: false });
    expect(opsPrompt).not.toContain('PET_ONLY_CANARY_9911');

    // Direct call to maybeCompactSession on a pet session also refuses to flush to daily/
    for (let i = 0; i < 20; i += 1) {
      ctx.db.addMessage({
        sessionId: petSess.id,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `补充私聊_${i}_PET_DIRECT_CANARY`,
      });
    }
    const directRes = await maybeCompactSession({
      sessionId: petSess.id,
      db: ctx.db,
      vault: ctx.vault,
    });
    expect(directRes.compacted).toBe(true);
    expect(directRes.dailyPath).toBeUndefined();
    expect(fs.existsSync(dailyAbs)).toBe(false);

    // Next pet turn MUST receive the compacted session summary in its system prompt (continuity preserved)
    const turn2 = ctx.runtime.enqueueUserMessage({
      sessionId: petSess.id,
      content: '你还记得我们刚才聊的吗？',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(turn2.taskId);
    const latestPetSystemPrompt = seenPetPrompts.at(-1)!;
    expect(latestPetSystemPrompt).toContain('## L2 Compacted Session Summary');
    expect(latestPetSystemPrompt).toContain('归档');
  });

  it('3) hardens sanitizer blind spots, respects LLM BLOCK without fake daily fallback, and closes attachment bypass', async () => {
    const ctx = createBrain();
    const boundaryDoc = `${ctx.vault.readPublicBoundaryDoc().content}\n- 禁止提到「星辰计划」的任何进展\n`;

    // 3a. IPv6 + non-8787 ports smoothly redacted without corrupting normal HH:MM:SS timestamps
    const infraRes = await crossPetSanitizationGate({
      rawText: '今天 14:30:00 在 2001:db8::1 和 db.example.com:5432 调完缓存，SSH 端口 2222 没动，吃了一碗拉面。',
      publicBoundaryDoc: boundaryDoc,
    });
    expect(infraRes.action).toBe('abstracted');
    expect(infraRes.snippet).toBeTruthy();
    expect(infraRes.snippet).toContain('14:30:00');
    expect(infraRes.snippet).toContain('拉面');
    expect(infraRes.snippet).not.toContain('2001:db8::1');
    expect(infraRes.snippet).not.toContain('5432');
    expect(infraRes.snippet).not.toContain('2222');

    // 3b. Hard-blocked blind spots: labeled client/person, NDA, JWT, AWS key, credentialed URI, /home/.ssh, /run/my-agent, /api/auth, 「...」 redline
    const hardBlockCases = [
      '今天和客户名：张建国对接了交付排期。',
      '刚签完一份 NDA 和未公开合同。',
      '调试拿到 JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890。',
      '排查到配置里的 AKIAIOSFODNN7EXAMPLE 密钥。',
      '数据库连接串 postgres://admin:supersecret@db.internal:5432/prod 报错。',
      '检查了 /home/ubuntu/.ssh/id_ed25519 权限。',
      '查看 /run/my-agent/hand.sock 权限。',
      '排查 /api/auth/login 登录限流。',
      '推进了星辰计划的二期联调。',
    ];
    for (const rawText of hardBlockCases) {
      const res = await crossPetSanitizationGate({ rawText, publicBoundaryDoc: boundaryDoc });
      expect(res.action, `expected blocked for: ${rawText}`).toBe('blocked');
      expect(res.snippet).toBeNull();
    }

    // 3c. Chinese numeral finance + LLM explicit BLOCK MUST NOT emit fake fallback sentence
    ctx.llm.hasConfiguredRole = (role) => role === 'memory_dream';
    ctx.llm.generateTextForRole = async () => ({
      text: JSON.stringify({ action: 'BLOCK', slice: null }),
      providerId: 'mock',
      modelId: 'mock-dream',
    });
    for (const finText of [
      '最近欠了二十万还在慢慢还。',
      '今天给客户报了合同报价三万五。',
      '下个月房贷八千又要扣款了。',
      '离职赔偿 N+1 谈妥了。',
      '聊了月薪 45k 的方案。',
    ]) {
      const blocked = await crossPetSanitizationGate({
        rawText: finText,
        publicBoundaryDoc: boundaryDoc,
        llm: ctx.llm,
      });
      expect(blocked.action, `expected LLM BLOCK for: ${finText}`).toBe('blocked');
      expect(blocked.snippet).toBeNull();
    }

    // 3d. Attachment conversation bypass: Compaction -> daily/ -> Dreaming -> pet_snippets MUST yield 0 snippets
    const opsSess = ctx.db.createSession({ kind: 'main', title: '附件排查会话' });
    for (let i = 0; i < 12; i += 1) {
      ctx.db.addMessage({
        sessionId: opsSess.id,
        role: i % 2 === 0 ? 'user' : 'assistant',
        content:
          i === 0
            ? '帮我看下这张截图里的账单和内部架构图。'
            : i === 1
              ? '我看了你上传的图片，上面有几项需要核对的部署配置。'
              : `继续讨论第 ${i} 轮排障细节。`,
        attachments:
          i === 0
            ? [
                {
                  id: 'upl_secret_img_01',
                  kind: 'image',
                  name: 'private-screenshot.png',
                  mime_type: 'image/png',
                  size_bytes: 2048,
                  path: 'uploads/private-screenshot.png',
                  url: '/api/uploads/upl_secret_img_01',
                  created_at: Date.now(),
                },
              ]
            : [],
      });
    }
    const compactRes = await maybeCompactSession({
      sessionId: opsSess.id,
      db: ctx.db,
      vault: ctx.vault,
      triggerCount: 10,
      keepRecent: 2,
    });
    expect(compactRes.compacted).toBe(true);
    expect(compactRes.dailyPath).toBeTruthy();
    const dailyContent = ctx.vault.readMemory(`daily/${todayDateString()}.md`);
    expect(dailyContent).toContain('[PRIVATE][ATTACHMENT]');

    // Even if dreaming LLM tries to sneak a pet slice from an attachment-only day, it must be blocked
    ctx.llm.generateTextForRole = async () => ({
      text: JSON.stringify({
        summary: '整理了附件截图排查记录。',
        ops_note: '截图配置项已记录。',
        pet_slices: ['主人今天对着截图核对了好久配置'],
      }),
      providerId: 'mock',
      modelId: 'mock-dream',
    });
    const dreamFromAttachment = await runNightlyDreaming({
      db: ctx.db,
      vault: ctx.vault,
      llm: ctx.llm,
    });
    expect(dreamFromAttachment.snippetsCreated).toBe(0);
    expect(ctx.db.listPetSnippets(undefined, 20)).toHaveLength(0);
  });

  it('4) orders buildOpsSystemPrompt from cold static prefix to hot volatile tail without dropping content', () => {
    const ctx = createBrain();
    const today = todayDateString();
    const yesterday = yesterdayDateString();

    ctx.vault.writeMemory(`daily/${yesterday}.md`, `# ${yesterday} 日记\n\n- 昨日标记 YESTERDAY_ORDER_MARKER`);
    ctx.vault.writeMemory(`daily/${today}.md`, `# ${today} 日记\n\n- 今日标记 TODAY_ORDER_MARKER`);
    ctx.vault.writeMemory(
      DREAMING_LATEST_MEMORY_PATH,
      `# L4 Latest Dreaming Summary (${today})\n\n> 更新时间：2026-12-20T03:00:00.000Z\n\n- 运维要点：DREAM_OPS_ORDER_MARKER\n- 整合结论：DREAM_SUMMARY_ORDER_MARKER\n`
    );

    const runtimeAny = ctx.runtime as unknown as {
      buildOpsSystemPrompt: (summary: string | null) => string;
    };
    const prompt = runtimeAny.buildOpsSystemPrompt('SESSION_SUMMARY_ORDER_MARKER');

    const idxIdentity = prompt.indexOf('# 酷酷的身份');
    const idxToolEfficiency = prompt.indexOf(OPS_TOOL_EFFICIENCY_GUIDANCE);
    const idxWebSecurity = prompt.indexOf(OPS_WEB_SECURITY_POLICY);
    const idxSkillsCatalog = prompt.indexOf('## Ops Skills 清单');
    const idxBehavioralSkill = prompt.indexOf('## 面向用户说人话');
    const idxMainStable = prompt.indexOf('# 主记忆');
    const idxYesterday = prompt.indexOf(`## L2 Yesterday Daily Log (${yesterday})`);
    const idxDreaming = prompt.indexOf('## L4 Latest Dreaming Summary');
    const idxTopicIndex = prompt.indexOf('## 主题索引');
    const idxToday = prompt.indexOf(`## L2 Today Daily Log (${today})`);
    const idxSessionSummary = prompt.indexOf('## L2 Compacted Session Summary');

    // Every section must be present
    for (const [label, idx] of [
      ['identity', idxIdentity],
      ['toolEfficiency', idxToolEfficiency],
      ['webSecurity', idxWebSecurity],
      ['skillsCatalog', idxSkillsCatalog],
      ['behavioralSkill', idxBehavioralSkill],
      ['mainStable', idxMainStable],
      ['yesterday', idxYesterday],
      ['dreaming', idxDreaming],
      ['topicIndex', idxTopicIndex],
      ['today', idxToday],
      ['sessionSummary', idxSessionSummary],
    ] as const) {
      expect(idx, `missing section: ${label}`).toBeGreaterThanOrEqual(0);
    }

    // Strict cold -> warm -> hot prefix order
    expect(idxIdentity).toBeLessThan(idxToolEfficiency);
    expect(idxToolEfficiency).toBeLessThan(idxWebSecurity);
    expect(idxWebSecurity).toBeLessThan(idxSkillsCatalog);
    expect(idxSkillsCatalog).toBeLessThan(idxBehavioralSkill);
    expect(idxBehavioralSkill).toBeLessThan(idxMainStable);
    expect(idxMainStable).toBeLessThan(idxYesterday);
    expect(idxYesterday).toBeLessThan(idxDreaming);
    expect(idxDreaming).toBeLessThan(idxTopicIndex);
    expect(idxTopicIndex).toBeLessThan(idxToday);
    expect(idxToday).toBeLessThan(idxSessionSummary);
  });

  it('5) records cacheRead/cacheWrite tokens in llm.ts, db.ts, and /api/ops/tasks (null when provider omits them)', async () => {
    // 5a. extractStepTokenUsage across provider formats
    expect(
      extractStepTokenUsage({
        inputTokens: 1000,
        outputTokens: 120,
        inputTokenDetails: { noCacheTokens: 200, cacheReadTokens: 600, cacheWriteTokens: 200 },
      })
    ).toEqual({
      promptTokens: 1000,
      completionTokens: 120,
      cacheReadTokens: 600,
      cacheWriteTokens: 200,
    });
    expect(
      extractStepTokenUsage({
        raw: {
          input_tokens: 500,
          output_tokens: 80,
          cache_read_input_tokens: 350,
          cache_creation_input_tokens: 150,
        },
      })
    ).toEqual({
      promptTokens: 500,
      completionTokens: 80,
      cacheReadTokens: 350,
      cacheWriteTokens: 150,
    });
    expect(
      extractStepTokenUsage({
        raw: {
          prompt_tokens: 400,
          completion_tokens: 60,
          prompt_tokens_details: { cached_tokens: 280 },
        },
      })
    ).toEqual({
      promptTokens: 400,
      completionTokens: 60,
      cacheReadTokens: 280,
    });
    expect(
      extractStepTokenUsage({
        raw: { prompt_tokens: 300, completion_tokens: 50, prompt_cache_hit_tokens: 256 },
      })
    ).toEqual({
      promptTokens: 300,
      completionTokens: 50,
      cacheReadTokens: 256,
    });

    // 5b. LlmRouter.streamSingleStep preserves non-zero cacheRead/cacheWrite from MockLanguageModelV3
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-cache-llm-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const db = new AgentDatabase(path.join(tmpDir, 'agent.db'));
    cleanups.push(() => db.close());
    const config = loadConfig({ dataDir: tmpDir, brainEnvPath: path.join(tmpDir, 'brain.env') });
    const router = new LlmRouter(db, config);
    router.resolveRoleTargets = () => [
      {
        model: new MockLanguageModelV3({
          doStream: async () => ({
            stream: simulateReadableStream({
              chunks: [
                { type: 'text-start', id: 't1' },
                { type: 'text-delta', id: 't1', delta: 'cached ok' },
                { type: 'text-end', id: 't1' },
                {
                  type: 'finish',
                  finishReason: { unified: 'stop', raw: 'stop' },
                  usage: {
                    inputTokens: { total: 2000, noCache: 300, cacheRead: 1200, cacheWrite: 500 },
                    outputTokens: { total: 40, text: 40, reasoning: 0 },
                  },
                },
              ],
            }),
          }),
        }),
        providerId: 'mock',
        modelId: 'mock-cache',
        protocol: 'anthropic',
        supportsVision: true,
        visionMode: 'auto',
      },
    ];
    const stepRes = await router.streamSingleStep('main_ops', {
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      tools: {},
    });
    expect(stepRes.usage).toEqual({
      promptTokens: 2000,
      completionTokens: 40,
      cacheReadTokens: 1200,
      cacheWriteTokens: 500,
    });

    // 5c. RuntimeEngine persists accumulated cache_read_tokens / cache_write_tokens, or null when omitted
    const ctx = createBrain();
    ctx.llm.hasConfiguredRole = () => true;

    let step = 0;
    ctx.llm.streamSingleStep = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [{ toolCallId: 'tc_c1', toolName: 'read_memory', input: { path: 'MEMORY.md' } }],
          usage: { promptTokens: 1000, completionTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 900 },
          providerId: 'mock',
          modelId: 'mock',
        };
      }
      return {
        text: '完成。',
        toolCalls: [],
        usage: { promptTokens: 1100, completionTokens: 30, cacheReadTokens: 900, cacheWriteTokens: 0 },
        providerId: 'mock',
        modelId: 'mock',
      };
    };

    const sess = ctx.db.createSession({ kind: 'main', title: 'Cache telemetry' });
    const cachedEnq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '测试缓存统计',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(cachedEnq.taskId);
    const cachedTask = ctx.db.getTask(cachedEnq.taskId)!;
    expect(cachedTask.cache_read_tokens).toBe(900);
    expect(cachedTask.cache_write_tokens).toBe(900);

    // Provider omits cache fields -> DB records null
    ctx.llm.streamSingleStep = async () => ({
      text: '无缓存字段模型回复。',
      toolCalls: [],
      usage: { promptTokens: 300, completionTokens: 15 },
      providerId: 'mock',
      modelId: 'mock',
    });
    const noCacheEnq = ctx.runtime.enqueueUserMessage({
      sessionId: sess.id,
      content: '测试无缓存字段',
      deferExecution: true,
    });
    await ctx.runtime.executeTask(noCacheEnq.taskId);
    const noCacheTask = ctx.db.getTask(noCacheEnq.taskId)!;
    expect(noCacheTask.prompt_tokens).toBe(300);
    expect(noCacheTask.cache_read_tokens).toBeNull();
    expect(noCacheTask.cache_write_tokens).toBeNull();

    // Verify API exposure via /api/ops/tasks matches TaskDtoSchema
    const tasksRes = await ctx.app.request('/api/ops/tasks?limit=5', {
      headers: { Authorization: 'Bearer wo9-test-master-token-0123456789' },
    });
    expect(tasksRes.status).toBe(200);
    const tasksJson = (await tasksRes.json()) as { data: unknown[] };
    const parsedTasks = tasksJson.data.map((row) => TaskDtoSchema.parse(row));
    expect(parsedTasks.find((t) => t.id === cachedEnq.taskId)).toMatchObject({
      cache_read_tokens: 900,
      cache_write_tokens: 900,
    });
    expect(parsedTasks.find((t) => t.id === noCacheEnq.taskId)).toMatchObject({
      cache_read_tokens: null,
      cache_write_tokens: null,
    });
  });

  it('6) prioritizes ops_note before summary on 600-char truncation and keeps today tail on 12k dreaming input', async () => {
    const ctx = createBrain();
    const today = todayDateString();
    const yesterday = yesterdayDateString();

    // 6a. Tail-priority combinedDaily slicing preserves today's early-morning log when yesterday > 12k chars
    const longYesterday = `- 昨日超长日志内容占位。`.repeat(1200); // > 14,000 chars
    const todayMarker = 'TODAY_EARLY_MORNING_CRITICAL_NOTE_0230';
    ctx.vault.writeMemory(`daily/${yesterday}.md`, `# ${yesterday} 日记\n\n${longYesterday}\n`);
    ctx.vault.writeMemory(`daily/${today}.md`, `# ${today} 日记\n\n- [02:30] ${todayMarker}\n`);

    const slicedTail = sliceCombinedDailyTail(`### ${yesterday}\n${longYesterday}\n### ${today}\n- ${todayMarker}`, 12_000);
    expect(slicedTail.length).toBeLessThanOrEqual(12_000);
    expect(slicedTail).toContain(todayMarker);

    let receivedPrompt = '';
    const longSummary = '这是非常详细的日常整合结论段落用于验证超过六百字时运维要点不被切掉。'.repeat(25);
    const criticalOpsNote = 'CRITICAL_OPS_NOTE_KEEP_WAL_AND_BACKUP_VERIFIED';

    ctx.llm.hasConfiguredRole = (role) => role === 'memory_dream';
    ctx.llm.generateTextForRole = async (_role, input) => {
      receivedPrompt = input.prompt ?? '';
      return {
        text: JSON.stringify({
          summary: longSummary,
          ops_note: criticalOpsNote,
          pet_slices: [],
        }),
        providerId: 'mock',
        modelId: 'mock-dream',
      };
    };

    await runNightlyDreaming({ db: ctx.db, vault: ctx.vault, llm: ctx.llm });
    expect(receivedPrompt).toContain(todayMarker);
    expect(receivedPrompt.length).toBeLessThanOrEqual(12_000);

    // dream-latest.md puts 运维要点 before 整合结论, and 600-char cap preserves full 运维要点
    const rawDreamMd = ctx.vault.readMemory(DREAMING_LATEST_MEMORY_PATH);
    expect(rawDreamMd.indexOf('- 运维要点：')).toBeLessThan(rawDreamMd.indexOf('- 整合结论：'));

    const snap = ctx.vault.readLatestDreamingSummary(600);
    expect(snap).not.toBeNull();
    expect(snap!.truncated).toBe(true);
    expect(snap!.content).toContain(criticalOpsNote);

    // 6b. Even for a legacy dream-latest.md with 整合结论 written before 运维要点, readLatestDreamingSummary prioritizes 运维要点
    ctx.vault.writeMemory(
      DREAMING_LATEST_MEMORY_PATH,
      `# L4 Latest Dreaming Summary (${today})\n\n> 更新时间：2026-12-20T03:00:00.000Z\n\n- 整合结论：${longSummary}\n- 运维要点：LEGACY_OPS_NOTE_PRESERVED_FIRST\n`
    );
    const legacySnap = ctx.vault.readLatestDreamingSummary(600);
    expect(legacySnap).not.toBeNull();
    expect(legacySnap!.truncated).toBe(true);
    expect(legacySnap!.content).toContain('LEGACY_OPS_NOTE_PRESERVED_FIRST');
  });
});
