import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { bootstrapBrain } from './index.js';
import { MAIN_MEMORY_LIMIT, MEMORY_ARCHIVE } from './memory/ops-memory.js';
import { PET_IDENTITY_PATH, PERSONA_PORTRAITS } from './memory/persona-identity.js';
import { hashSessionToken } from './gateway/auth-helpers.js';

it('archives legacy Markdown intact, groups topics and dates, bounds main memory, and searches the live owner vault', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-memory-'));
  const memoriesDir = path.join(dataDir, 'memories');
  const original = new Map([
    ['USER.md', '# USER\n\n- 主人的名字是示例用户\n'],
    ['daily/2026-12-01.md', '# 日记\r\n\r\n先写今天的记录。\r\n'],
    ['daily/2026-12-01-extra.md', '# 日记附注\n\n磁盘空间恢复。\n'],
    ['projects/roadmap.md', '# Roadmap\n\n项目交付改用分批验收。\n'],
    ['ops/network.md', '# Network\n\n网关端口迁移。\n'],
    ['persona/voice-notes.md', '# 私人记录\n\n猫窝秘密短语。\n'],
  ]);
  for (const [file, text] of original) {
    const target = path.join(memoriesDir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  const options = { dataDir, memoriesDir, masterToken: 'memory-test', handHmacSecret: 'memory-test' };
  const ctx = bootstrapBrain(options);
  try {
    for (const [file, text] of original) {
      expect(fs.readFileSync(path.join(ctx.vault.memoriesDir, MEMORY_ARCHIVE, file), 'utf8')).toBe(text);
    }
    expect(ctx.vault.readMemory('主人档案.md')).toContain('示例用户');
    expect(ctx.vault.readMemory('运维手册.md')).toContain('网关端口迁移');
    expect(ctx.vault.readMemory('项目状态.md')).toContain('分批验收');
    expect(ctx.vault.readMemory('daily/2026-12-01.md')).toContain('磁盘空间恢复');
    expect(ctx.vault.readMemory('daily/2026-12-01.md')).toContain('先写今天的记录');
    expect(ctx.vault.readMemory('MEMORY.md')).toContain('示例用户');
    expect(ctx.vault.readMemory('MEMORY.md')).toContain('## 主题索引');
    expect(ctx.vault.readMemory('MEMORY.md')).not.toContain('猫窝秘密短语');

    ctx.vault.writeMemory('MEMORY.md', '# 主记忆\n\n- 第一段事实\n\n' + '很长的详细记录。'.repeat(1000) + '\n最终核对词。');
    expect(ctx.vault.readMemory('MEMORY.md').length).toBeLessThanOrEqual(MAIN_MEMORY_LIMIT);
    expect(ctx.vault.readMemory('MEMORY.md')).toContain('主记忆补充.md');
    expect(ctx.vault.readMemory('主记忆补充.md')).toContain('最终核对词');
    expect(() => ctx.vault.readMemory('persona/../MEMORY.md', { petMode: true })).toThrow(/traversal/i);

    const auth = { Authorization: 'Bearer memory-test' };
    expect((await ctx.app.request('/api/vault/portrait/ops', { headers: auth })).status).toBe(404);
    const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    fs.writeFileSync(path.join(ctx.vault.memoriesDir, PERSONA_PORTRAITS.ops), pngSignature);
    const portrait = await ctx.app.request('/api/vault/portrait/ops', { headers: auth });
    expect(portrait.headers.get('Content-Type')).toBe('image/png');
    expect(Buffer.from(await portrait.arrayBuffer())).toEqual(pngSignature);
    expect((await ctx.app.request('/api/vault/portrait/ops')).status).toBe(401);
    expect(ctx.pet.buildCompanionSystemPrompt()).toContain('橘色虎斑');
    expect(ctx.pet.buildCompanionSystemPrompt()).not.toContain('琥珀色');
    expect(ctx.vault.assembleMemoryPrompt({ petMode: false })).not.toContain('橘色虎斑');
    expect(ctx.vault.readMemory(PET_IDENTITY_PATH, { petMode: true })).toContain('金皇冠');

    const seen: string[] = [];
    let turns = 0;
    ctx.llm.hasConfiguredRole = () => true;
    ctx.llm.streamSingleStep = async (role, input) => {
      seen.push(role + ':' + Object.keys(input.tools).join(','));
      turns += 1;
      return {
        text: turns === 1 ? '' : '查完了。',
        toolCalls: turns === 1 ? [
          { toolName: 'memory_search', toolCallId: 'memory-fts-en', input: { query: '网关 端口迁移' } },
          { toolName: 'memory_search', toolCallId: 'memory-fts-short', input: { query: '猫窝' } },
          { toolName: 'memory_search', toolCallId: 'memory-fts-miss', input: { query: '" OR no-match' } },
        ] : [],
        providerId: 'test',
        modelId: 'test',
      };
    };
    const ops = ctx.runtime.enqueueUserMessage({ sessionId: 'sess_main', content: '网关改了什么？', deferExecution: true });
    await ctx.runtime.executeTask(ops.taskId);
    const calls = ctx.db.listMessages('sess_main', 15).filter(({ tool_calls }) => Boolean(tool_calls));
    const history = JSON.stringify(calls);
    expect(history).toContain('网关端口迁移');
    expect(history).not.toContain('猫窝秘密短语');
    const pet = ctx.runtime.enqueueUserMessage({ sessionId: 'sess_pet', content: '你好', deferExecution: true });
    await ctx.runtime.executeTask(pet.taskId);
    expect(seen.find((line) => line.startsWith('pet_social:'))).not.toContain('memory_search');

    const mainBeforeRestart = ctx.vault.readMemory('MEMORY.md');
    const topicsBeforeRestart = ctx.vault.readMemory('项目状态.md');
    ctx.close();
    const restarted = bootstrapBrain(options);
    try {
      expect(restarted.vault.readMemory('MEMORY.md')).toBe(mainBeforeRestart);
      expect(restarted.vault.readMemory('项目状态.md')).toBe(topicsBeforeRestart);
      expect(fs.existsSync(path.join(restarted.vault.memoriesDir, 'projects/roadmap.md'))).toBe(false);
    } finally {
      restarted.close();
    }
  } finally {
    ctx.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

it('groups repeated logins by device fingerprint per account and revokes the whole group', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-devices-'));
  const ctx = bootstrapBrain({ dataDir, masterToken: 'device-test', handHmacSecret: 'device-test' });
  try {
    const login = async (device: string) => {
      const response = await ctx.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Agent-Device': device, 'User-Agent': 'Same browser' },
        body: JSON.stringify({ token: 'device-test' }),
      });
      return ((await response.json()) as { data: { session_id: string; session_token: string } }).data;
    };
    const a1 = await login('a'.repeat(32));
    const a2 = await login('a'.repeat(32));
    const b = await login('b'.repeat(32));
    const expiry = ctx.db.createAuthSession({
      userId: 'owner', tokenHash: hashSessionToken('expired'), label: 'Old', authMethod: 'master_token', ttlMs: -1,
    });
    ctx.db.createAuthSession({
      userId: 'different-account', tokenHash: hashSessionToken('different'), label: 'Same browser',
      authMethod: 'password', ttlMs: 120_000, deviceFingerprint: hashSessionToken('a'.repeat(32)),
    });
    const headers = { Authorization: `Bearer ${a1.session_token}` };
    const response = await ctx.app.request('/api/auth/sessions', { headers });
    const sessions = ((await response.json()) as { data: Array<{ id: string; is_current: boolean }> }).data;
    expect(sessions.map(({ id }) => id)).toEqual([b.session_id, a2.session_id]);
    expect(sessions.find(({ id }) => id === a2.session_id)?.is_current).toBe(true);
    expect(ctx.db.sqlite.prepare('SELECT id FROM auth_sessions WHERE id = ?').get(expiry.id)).toBeUndefined();
    expect((await ctx.app.request(`/api/auth/sessions/${a2.session_id}`, { method: 'DELETE', headers })).status).toBe(200);
    expect(ctx.db.findActiveAuthSessionByHash(hashSessionToken(a1.session_token))).toBeNull();
    expect(ctx.db.findActiveAuthSessionByHash(hashSessionToken(a2.session_token))).toBeNull();
    expect(ctx.db.findActiveAuthSessionByHash(hashSessionToken(b.session_token))).not.toBeNull();
    expect(ctx.db.findActiveAuthSessionByHash(hashSessionToken('different'))).not.toBeNull();
  } finally {
    ctx.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
