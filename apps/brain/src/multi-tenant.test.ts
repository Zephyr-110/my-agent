import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotifyAdapter } from './adapters/notify.js';
import { loadConfig } from './config.js';
import { hashSessionToken } from './gateway/auth-helpers.js';
import { attachWebSocketServer, bootstrapBrain, type BrainRuntimeContext } from './index.js';
import { restoreFromBackup } from './memory/backup.js';
import { AgentDatabase } from './memory/db.js';
import { OPS_WS_TOPIC } from './ops/metrics-broadcast-job.js';
import { AccountStore } from './tenants/accounts.js';
import { migrateOwnerLayout } from './tenants/layout.js';
import { TokenQuota, TokenQuotaError } from './tenants/quota.js';

const master = 'multi-tenant-owner-token';
const password = 'a-long-test-password';
const cleanup: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  while (cleanup.length) cleanup.pop()!();
});

function fixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-mt1-'));
  cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const options = {
    dataDir, masterToken: master, brainEnvPath: path.join(dataDir, 'brain.env'),
    backupGitRemote: null, backupPassphrase: null,
  };
  return {
    dataDir, options,
    boot: () => bootstrapBrain(options),
  };
}

function request(
  ctx: BrainRuntimeContext, url: string, token?: string, method = 'GET', body?: unknown,
) {
  return ctx.app.request(url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function invite(ctx: BrainRuntimeContext, expiresAt?: number): Promise<string> {
  const response = await request(ctx, '/api/admin/invites', master, 'POST',
    expiresAt === undefined ? {} : { expires_at: expiresAt });
  expect(response.status).toBe(201);
  return (await response.json()).data.code;
}

function register(ctx: BrainRuntimeContext, username: string, code: string) {
  return request(ctx, '/api/auth/register', undefined, 'POST', { username, password, invite_code: code });
}

async function addUser(ctx: BrainRuntimeContext, username: string) {
  const response = await register(ctx, username, await invite(ctx));
  expect(response.status).toBe(201);
  const { session_token: token, session_id: sessionId } = (await response.json()).data;
  const userId = ctx.db.findActiveAuthSessionByHash(hashSessionToken(token))!.user_id;
  return { token: token as string, sessionId: sessionId as string, userId };
}

describe('multi-tenant backend', () => {
  it('only registers with unexpired, single-use invites and binds password sessions to their accounts', async () => {
    const ctx = fixture().boot();
    cleanup.push(() => ctx.close());
    const invalid = await register(ctx, 'alice', 'invalid');
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe('INVALID_INVITE');

    const expiresAt = Date.now() + 60_000;
    const expiring = await invite(ctx, expiresAt);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(expiresAt);
    const expired = await register(ctx, 'alice', expiring);
    expect((await expired.json()).error.code).toBe('INVALID_INVITE');
    clock.mockRestore();

    const shared = await invite(ctx);
    const results = await Promise.all([register(ctx, 'race-one', shared), register(ctx, 'race-two', shared)]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 400]);

    const alice = await addUser(ctx, 'Alice');
    const duplicateInvite = await invite(ctx);
    expect((await register(ctx, 'ALICE', duplicateInvite)).status).toBe(409);
    expect((await register(ctx, 'bob', duplicateInvite)).status).toBe(201);
    expect((await register(ctx, 'another', duplicateInvite)).status).toBe(400);

    const login = await request(ctx, '/api/auth/user/login', undefined, 'POST', { username: 'ALICE', password });
    expect(login.status).toBe(200);
    expect(login.headers.get('set-cookie')).toContain('HttpOnly');
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const me = await ctx.app.request('/api/auth/me', { headers: { Cookie: cookie } });
    expect((await me.json()).data).toEqual({
      authenticated: true, session_id: (await login.json()).data.session_id, role: 'user',
    });
    expect((await (await request(ctx, '/api/auth/me', master)).json()).data.role).toBe('owner');
    const mySessions = await request(ctx, '/api/auth/sessions', alice.token);
    expect((await mySessions.json()).data).toEqual([
      expect.objectContaining({ auth_method: 'password' }),
      expect.objectContaining({ auth_method: 'password' }),
    ]);
    expect((await request(ctx, `/api/auth/sessions/${alice.sessionId}`, master, 'DELETE')).status).toBe(404);
    expect((await request(ctx, '/api/auth/user/login', undefined, 'POST',
      { username: 'alice', password: 'wrong-password' })).status).toBe(401);
    expect((await request(ctx, '/api/admin/invites', alice.token, 'POST', {})).status).toBe(404);
  });

  it('isolates chat, vault files, uploads, scheduled tasks, and owner-only endpoints at the API boundary', async () => {
    const ctx = fixture().boot();
    cleanup.push(() => ctx.close());
    // Keep this upload isolation test independent of the host volume's free space.
    vi.spyOn(fs, 'statfsSync').mockReturnValue({ blocks: 100, bavail: 90 } as fs.StatsFs);
    const alice = await addUser(ctx, 'alice');
    const bob = await addUser(ctx, 'bob');
    const session = await request(ctx, '/api/chat/sessions', alice.token, 'POST', { title: 'Alice private' });
    expect(session.status).toBe(201);
    const sessionId = (await session.json()).data.id;
    const messagePath = `/api/chat/sessions/${sessionId}/messages`;
    const message = await request(ctx, messagePath, alice.token, 'POST', { content: 'Alice only' });
    expect(message.status).toBe(202);
    const taskId = (await message.json()).data.task_id;
    await vi.waitFor(() => expect(ctx.findTenant(alice.userId)!.db.getTask(taskId)?.status).toBe('FAILED'));
    expect((await request(ctx, messagePath, bob.token)).status).toBe(404);
    expect((await request(ctx, messagePath, master)).status).toBe(404);
    expect((await request(ctx, `/api/chat/sessions/${sessionId}`, bob.token, 'DELETE')).status).toBe(404);
    expect((await request(ctx, `/api/chat/sessions/${sessionId}`, master, 'DELETE')).status).toBe(404);
    expect((await request(ctx, `/api/chat/sessions/${sessionId}`, undefined, 'DELETE')).status).toBe(401);
    expect((await request(ctx, '/api/chat/sessions/sess_pet', alice.token, 'DELETE')).status).toBe(403);
    expect((await request(ctx, `/api/chat/tasks/${taskId}/abort`, bob.token, 'POST')).status).toBe(404);
    expect((await (await request(ctx, '/api/chat/sessions/sess_pet/messages', bob.token)).json()).data.messages)
      .toEqual([]);
    expect((await request(ctx, '/api/chat/sessions', alice.token, 'POST', { kind: 'main' })).status).toBe(403);
    expect((await request(ctx, '/api/chat/sessions?user_id=owner', alice.token)).status).toBe(400);
    expect((await request(ctx, '/api/chat/sessions', alice.token, 'POST', { user_id: 'owner' })).status).toBe(400);

    const memoryPath = 'memories/private.md';
    const file = `/api/vault/file?path=${memoryPath}`;
    expect((await request(ctx, '/api/vault/file', alice.token, 'PUT',
      { path: memoryPath, content: 'Alice private vault' })).status).toBe(200);
    expect((await (await request(ctx, file, alice.token)).json()).data.content).toBe('Alice private vault');
    expect((await request(ctx, file, bob.token)).status).toBe(404);
    expect((await request(ctx, '/api/vault/file?path=memories/public-memory.md', bob.token)).status).toBe(404);
    expect((await request(ctx, '/api/vault/file?path=memories/../../owner/memories/PET_SOUL.md', bob.token)).status)
      .toBe(400);

    const uploaded = await ctx.app.request(`/api/uploads?filename=private.txt&session_id=${sessionId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'text/plain' },
      body: 'Alice private upload',
    });
    expect(uploaded.status).toBe(201);
    const upload = (await uploaded.json()).data;
    expect(await (await request(ctx, upload.url, alice.token)).text()).toBe('Alice private upload');
    expect((await request(ctx, upload.url, bob.token)).status).toBe(404);
    expect((await request(ctx, upload.url, bob.token, 'DELETE')).status).toBe(404);
    expect(fs.existsSync(path.join(ctx.config.dataDir, '..', alice.userId, 'uploads', upload.path))).toBe(true);
    expect((await request(ctx, '/api/chat/sessions/sess_pet/messages', bob.token, 'POST',
      { content: 'Read this', attachments: [upload] })).status).toBe(400);

    const scheduleUrl = '/api/pet/scheduled-tasks';
    const schedule = await request(ctx, scheduleUrl, alice.token, 'POST',
      { title: 'Alice reminder', prompt: 'Remember this', schedule_kind: 'once', delay_minutes: 1 });
    expect(schedule.status).toBe(201);
    const task = (await schedule.json()).data;
    expect((await (await request(ctx, scheduleUrl, bob.token)).json()).data).toEqual([]);
    expect((await request(ctx, `${scheduleUrl}/${task.id}`, bob.token, 'PATCH', { enabled: false })).status).toBe(404);
    const afterDue = new Date(task.next_run_at + 1);
    const aliceRuntime = ctx.findTenant(alice.userId)!;
    aliceRuntime.quota.setLimit(0);
    const sessionsBeforePausedRun = aliceRuntime.db.listSessions().length;
    expect(await aliceRuntime.heartbeat.runJobById('runtime.scheduled_tasks', afterDue)).toBe(true);
    expect(await ctx.findTenant(bob.userId)!.heartbeat.runJobById('runtime.scheduled_tasks', afterDue)).toBe(false);
    expect(aliceRuntime.db.getScheduledTask(task.id)?.last_status).toBe('skipped');
    expect(aliceRuntime.db.getScheduledTask(task.id)?.enabled).toBe(false);
    expect(aliceRuntime.db.listSessions().length).toBe(sessionsBeforePausedRun);

    for (const ownerPath of ['/api/ops/metrics', '/api/ops/pet-drafts', '/api/approvals', '/api/settings/models',
      '/api/pet/posts', '/api/pet/reviews', '/api/pet/status', '/api/auth/passkey/credentials']) {
      // Even if the client still has an owner cookie, the valid bearer session is authoritative.
      const forbidden = await ctx.app.request(ownerPath, {
        headers: { Authorization: `Bearer ${bob.token}`, Cookie: `agent_session=${master}` },
      });
      expect(forbidden.status, ownerPath).toBe(404);
    }
    expect((await request(ctx, '/api/ops/etckeeper/rollback', bob.token, 'POST', {})).status).toBe(404);
    expect((await request(ctx, '/api/ops/etckeeper/log', bob.token)).status).toBe(404);
    expect((await request(ctx, '/api/pet/posts', master)).status).toBe(200);
  });

  it('meters calls beyond legacy limits and preserves account-specific pauses across restarts', async () => {
    vi.stubEnv('DEFAULT_MONTHLY_TOKEN_LIMIT', '100000');
    const test = fixture();
    const ctx = test.boot();
    let active = ctx;
    cleanup.push(() => active.close());
    const alice = await addUser(ctx, 'alice');
    const bob = await addUser(ctx, 'bob');
    const aliceRuntime = ctx.findTenant(alice.userId)!;
    const unlimited = Number.MAX_SAFE_INTEGER;
    expect((await (await request(ctx, '/api/admin/users', master)).json()).data)
      .toContainEqual({ id: alice.userId, username: 'alice', quota: expect.objectContaining({ limit: unlimited, used_tokens: 0 }) });
    expect((await request(ctx, '/api/admin/users/owner/quota', master, 'PUT', { monthly_token_limit: 0 })).status).toBe(400);
    expect((await request(ctx, '/api/admin/users/alice/quota', bob.token, 'PUT',
      { monthly_token_limit: 0 })).status).toBe(404);
    aliceRuntime.db.setAppSetting('monthly_token_limit', 12);
    ctx.db.setAppSetting('monthly_token_limit', 0);
    expect(ctx.quota.status().limit).toBe(unlimited);
    expect(() => ctx.quota.assertAvailable()).not.toThrow();

    vi.stubEnv('MT1_TEST_PROVIDER_KEY', 'local-test-key');
    ctx.llm.upsertProvider({
      id: 'mt1', protocol: 'openai-compatible', baseURL: 'https://mt1.example.test/v1',
      envKeyName: 'MT1_TEST_PROVIDER_KEY',
    });
    ctx.llm.upsertRoleRoute({ role: 'pet_social', providerId: 'mt1', modelId: 'mt1-model' });
    const requests: Array<{ stream?: boolean; messages: Array<{ content: string }>; stream_options?: unknown;
      tools?: Array<{ function: { name: string } }> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as (typeof requests)[number];
      requests.push(body);
      const common = { id: 'mt1', model: 'mt1-model', created: 1 };
      const usage = { prompt_tokens: 4, completion_tokens: 2, total_tokens: 7 };
      if (!body.stream) {
        return Response.json({ ...common, choices: [{ index: 0, finish_reason: 'stop',
          message: { role: 'assistant', content: 'A reminder from your cat' } }], usage });
      }
      const frames = [
        { ...common, choices: [{ index: 0, delta: { content: 'Miaow' }, finish_reason: null }] },
        { ...common, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { ...common, choices: [], usage },
      ];
      return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') +
        'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    }));

    expect((await (await request(ctx, '/api/pet/profile', alice.token)).json()).data)
      .toEqual({ name: '猫猫', template_id: 'gentle', configured: false });
    expect((await request(ctx, '/api/pet/profile', alice.token, 'PUT', {
      name: 'Mooncat', custom_personality: 'Makes quiet jokes',
    })).status).toBe(200);
    expect((await (await request(ctx, '/api/pet/profile', alice.token)).json()).data)
      .toEqual({ name: 'Mooncat', custom_personality: 'Makes quiet jokes', configured: true });
    expect((await (await request(ctx, '/api/pet/profile', bob.token)).json()).data.configured).toBe(false);
    expect((await (await request(ctx, '/api/pet/templates', alice.token)).json()).data).toHaveLength(4);
    const talk = await request(ctx, '/api/chat/sessions/sess_pet/messages', alice.token, 'POST',
      { content: 'A story for the diary' });
    expect(talk.status).toBe(202);
    const taskId = (await talk.json()).data.task_id;
    await vi.waitFor(() => expect(aliceRuntime.db.getTask(taskId)?.status).toBe('COMPLETED'));
    expect(requests[0]?.messages[0]?.content).toContain('Mooncat');
    expect(requests[0]?.messages[0]?.content).toContain('Makes quiet jokes');
    expect(requests[0]?.tools?.map(({ function: tool }) => tool.name).sort()).toEqual([
      'create_scheduled_task',
      'delete_scheduled_task',
      'disable_scheduled_task',
      'list_scheduled_tasks',
      'memory_search',
      'read_memory',
      'read_session',
      'search_sessions',
      'update_scheduled_task',
      'write_memory',
    ]);
    expect(requests[0]?.stream_options).toEqual({ include_usage: true });
    expect(aliceRuntime.quota.status().used_tokens).toBe(7);
    const evening = new Date();
    evening.setHours(20, 0, 0, 0);
    const [ranDailyJob] = await Promise.all([
      aliceRuntime.heartbeat.runJobById('pet.daily_memory', evening),
      aliceRuntime.llm.generateTextForRole('pet_social', { prompt: 'Concurrent request' }),
    ]);
    expect(ranDailyJob).toBe(true);
    expect(await ctx.findTenant(bob.userId)!.heartbeat.runJobById('pet.daily_memory', evening)).toBe(false);
    expect(aliceRuntime.db.listSocialPosts()).toEqual([]);
    expect(aliceRuntime.vault.listVaultFiles().some(({ path }) => path.includes('pet-daily/'))).toBe(true);
    expect(requests).toHaveLength(3);
    expect(aliceRuntime.quota.status()).toMatchObject({ limit: unlimited, used_tokens: 21 });

    expect((await request(ctx, '/api/admin/users/alice/quota', master, 'PUT', { monthly_token_limit: 0 })).status).toBe(200);
    const blocked = await request(ctx, '/api/chat/sessions/sess_pet/messages', alice.token, 'POST',
      { content: 'Account paused' });
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error.code).toBe('MONTHLY_TOKEN_LIMIT_EXCEEDED');
    await expect(aliceRuntime.llm.generateTextForRole('pet_social', { prompt: 'Paused request' }))
      .rejects.toThrow('Model calls are paused');
    expect(requests).toHaveLength(3);
    const bobQuota = await request(ctx, '/api/account/quota', bob.token);
    expect((await bobQuota.json()).data).toMatchObject({ limit: unlimited, used_tokens: 0 });
    ctx.close();
    active = test.boot();
    const persisted = await request(active, '/api/account/quota', alice.token);
    expect((await persisted.json()).data).toMatchObject({ limit: 0, used_tokens: 21 });
    const reloadedQuota = active.findTenant(alice.userId)!.quota;
    expect(reloadedQuota.status('2099-01')).toMatchObject({ limit: 0, used_tokens: 0 });
    const resumed = await request(active, '/api/admin/users/alice/quota', master, 'PUT', { monthly_token_limit: 100 });
    expect((await resumed.json()).data).toMatchObject({ limit: unlimited, used_tokens: 21 });
    expect(() => reloadedQuota.assertAvailable()).not.toThrow();
  });

  it('scopes WebSocket events and ops subscriptions to the authenticated account', async () => {
    const ctx = fixture().boot();
    cleanup.push(() => ctx.close());
    const alice = await addUser(ctx, 'alice');
    const bob = await addUser(ctx, 'bob');
    const server = http.createServer();
    const wss = attachWebSocketServer(server, ctx);
    cleanup.push(() => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as { port: number }).port;
    const connect = async (token: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
        headers: { Cookie: `agent_session=${token}` },
      });
      const events: Array<{ type: string }> = [];
      ws.on('message', (raw) => events.push(JSON.parse(raw.toString())));
      await once(ws, 'open');
      return { ws, events };
    };
    const [a, b, owner] = await Promise.all([connect(alice.token), connect(bob.token), connect(master)]);
    for (const { ws } of [a, b, owner]) {
      ws.send(JSON.stringify({ type: 'subscribe_ops', enabled: true }));
    }
    await vi.waitFor(() => expect(ctx.wsHub.hasSubscribers(OPS_WS_TOPIC)).toBe(true));
    expect(ctx.findTenant(alice.userId)!.wsHub.hasSubscribers(OPS_WS_TOPIC)).toBe(false);
    ctx.findTenant(alice.userId)!.wsHub.broadcast({ type: 'pong', payload: { ts: 1 } });
    ctx.wsHub.broadcast(OPS_WS_TOPIC, { type: 'pong', payload: { ts: 2 } });
    await vi.waitFor(() => {
      expect(a.events).toEqual([{ type: 'pong', payload: { ts: 1 } }]);
      expect(owner.events).toEqual([{ type: 'pong', payload: { ts: 2 } }]);
    });
    expect(b.events).toEqual([]);
    const closed = once(a.ws, 'close');
    expect((await request(ctx, `/api/auth/sessions/${alice.sessionId}`, alice.token, 'DELETE')).status).toBe(200);
    ctx.findTenant(alice.userId)!.wsHub.broadcast({ type: 'pong', payload: { ts: 3 } });
    await closed;
    expect(a.events).toHaveLength(1);
  });

  it('migrates committed WAL data, legacy sessions and files once, with a restorable backup', async () => {
    const test = fixture();
    const config = loadConfig(test.options);
    const legacy = new AgentDatabase(config.dbPath);
    cleanup.push(() => legacy.close());
    legacy.ensureDefaultSessions();
    const message = legacy.addMessage({ sessionId: 'sess_main', role: 'user', content: 'Legacy message from WAL' });
    // Simulate the auth schema from before account binding.
    legacy.sqlite.exec(`
      DROP TABLE auth_sessions;
      CREATE TABLE auth_sessions (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
        auth_method TEXT NOT NULL CHECK (auth_method IN ('master_token', 'passkey')),
        created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      );
    `);
    const device = 'legacy-device-token';
    const now = Date.now();
    legacy.sqlite.prepare('INSERT INTO auth_sessions VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('legacy-session', hashSessionToken(device), 'Existing device', 'passkey', now, now, now + 60_000);
    expect(fs.existsSync(config.dbPath + '-wal')).toBe(true);
    for (const dir of [config.memoriesDir, config.uploadsDir, config.outboxDir]) {
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'legacy.txt'), dir);
    }
    const ctx = test.boot();
    cleanup.push(() => { if (ctx.db.sqlite.open) ctx.close(); });
    expect(ctx.config.dataDir).toBe(path.join(test.dataDir, 'users', 'owner'));
    expect(ctx.db.getMessage(message.id)?.content).toBe('Legacy message from WAL');
    const me = await request(ctx, '/api/auth/me', device);
    expect((await me.json()).data.session_id).toBe('legacy-session');
    expect(ctx.db.findActiveAuthSessionByHash(hashSessionToken(device))?.user_id).toBe('owner');
    expect(fs.readFileSync(path.join(ctx.config.uploadsDir, 'legacy.txt'), 'utf8')).toBe(config.uploadsDir);
    expect(fs.readFileSync(path.join(ctx.config.outboxDir, 'legacy.txt'), 'utf8')).toBe(config.outboxDir);
    ctx.vault.writeMemory('migration-marker.md', 'Write to the active layout');
    ctx.close();

    const backupRoot = path.join(test.dataDir, 'legacy-mt1-backups');
    const [backupName] = fs.readdirSync(backupRoot);
    const backup = path.join(backupRoot, backupName!);
    const manifest = JSON.parse(fs.readFileSync(path.join(backup, 'layout.json'), 'utf8'));
    const dbEntry = manifest.find(({ target }: { target: string }) => target === 'agent.db');
    const copy = new Database(path.join(backup, dbEntry.entry), { readonly: true });
    try {
      expect(copy.prepare('SELECT content FROM messages WHERE id = ?').get(message.id))
        .toEqual({ content: 'Legacy message from WAL' });
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      copy.close();
    }
    expect(fs.readFileSync(path.join(config.memoriesDir, 'legacy.txt'), 'utf8')).toBe(config.memoriesDir);
    const rebooted = test.boot();
    cleanup.push(() => rebooted.close());
    expect(fs.readdirSync(backupRoot)).toEqual([backupName]);
    expect(rebooted.vault.readMemory('migration-marker.md')).toBe('Write to the active layout');
  });

  it('leaves legacy data intact and refuses to publish a failed migration', () => {
    const config = loadConfig(fixture().options);
    fs.writeFileSync(config.dbPath, 'broken legacy SQLite');
    fs.mkdirSync(config.memoriesDir);
    fs.writeFileSync(path.join(config.memoriesDir, 'keep.md'), 'Do not lose this');
    expect(() => migrateOwnerLayout(config)).toThrow('Owner layout migration failed');
    expect(fs.readFileSync(config.dbPath, 'utf8')).toBe('broken legacy SQLite');
    expect(fs.readFileSync(path.join(config.memoriesDir, 'keep.md'), 'utf8')).toBe('Do not lose this');
    expect(fs.existsSync(path.join(config.dataDir, 'users', 'owner'))).toBe(false);
  });

  it('exports only owner data in Git backups and treats removal of a guest directory as account deletion', async () => {
    const test = fixture();
    const ctx = test.boot();
    let active = ctx;
    cleanup.push(() => active.close());
    const alice = await addUser(ctx, 'alice');
    await invite(ctx);
    ctx.vault.writeMemory('owner-note.md', 'Owner note');
    const aliceRuntime = ctx.findTenant(alice.userId)!;
    aliceRuntime.vault.writeMemory('private.md', 'Alice private note');
    const backup = await ctx.backup.runBackup({ trigger: 'test' });
    expect(backup.ok).toBe(true);
    const backupDbPath = path.join(ctx.backup.repoDir, 'db', 'agent.db');
    const snapshot = new Database(backupDbPath, { readonly: true });
    try {
      expect(snapshot.prepare('SELECT username FROM tenant_accounts').all()).toEqual([{ username: 'owner' }]);
      expect(snapshot.prepare('SELECT * FROM tenant_invites').all()).toEqual([]);
      expect(snapshot.prepare('SELECT * FROM auth_sessions').all()).toEqual([]);
    } finally {
      snapshot.close();
    }
    expect(fs.existsSync(path.join(ctx.backup.repoDir, 'memories', 'private.md'))).toBe(false);
    const accountDir = aliceRuntime.config.dataDir;
    ctx.close();
    fs.rmSync(accountDir, { recursive: true });
    active = test.boot();
    expect((await request(active, '/api/auth/me', alice.token)).status).toBe(401);
    expect((await request(active, '/api/auth/user/login', undefined, 'POST', { username: 'alice', password })).status)
      .toBe(401);
    expect((await addUser(active, 'alice')).userId).not.toBe(alice.userId);
  });

  it('runs quota calls concurrently without blocking, rejects when paused, and accumulates tokens atomically', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-quota-'));
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const db = new AgentDatabase(path.join(dir, 'agent.db'));
    cleanup.push(() => db.close());
    const quota = new TokenQuota(db, 'usr_concurrent');

    // 1. Concurrent calls must not block each other: fast finishes before slow resolves
    let releaseSlow!: () => void;
    const slowDeferred = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const order: string[] = [];

    const slowPromise = quota.run(async (record) => {
      await slowDeferred;
      record({ inputTokens: 10, outputTokens: 5, totalTokens: 15 } as never);
      order.push('slow_done');
      return 'slow';
    });
    const fastPromise = quota.run(async (record) => {
      record({ inputTokens: 2, outputTokens: 3, totalTokens: 5 } as never);
      order.push('fast_done');
      return 'fast';
    });

    await expect(fastPromise).resolves.toBe('fast');
    expect(order).toEqual(['fast_done']);
    releaseSlow();
    await expect(slowPromise).resolves.toBe('slow');
    expect(order).toEqual(['fast_done', 'slow_done']);
    expect(quota.status().used_tokens).toBe(20);

    // 2. Paused state rejects immediately without invoking callback, then resumes cleanly
    quota.setLimit(0);
    expect(quota.isPaused()).toBe(true);
    const pausedCallback = vi.fn(async () => 'should-not-run');
    await expect(quota.run(pausedCallback)).rejects.toBeInstanceOf(TokenQuotaError);
    expect(pausedCallback).not.toHaveBeenCalled();

    quota.setLimit(100);
    expect(quota.isPaused()).toBe(false);
    await expect(quota.run(async () => 'resumed')).resolves.toBe('resumed');

    // 3. 10 concurrent calls recording 100 tokens each accumulate cleanly without loss
    const db2 = new AgentDatabase(path.join(dir, 'agent2.db'));
    cleanup.push(() => db2.close());
    const quota2 = new TokenQuota(db2, 'usr_atomic');
    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        quota2.run(async (record) => {
          await new Promise((resolve) => setTimeout(resolve, (idx % 3) * 5));
          record({ inputTokens: 60, outputTokens: 40, totalTokens: 100 } as never);
        })
      )
    );
    expect(quota2.status().used_tokens).toBe(1000);
  });

  it('skips paused tenant scheduled tasks without creating sessions, calling LLM, or retry-spamming', async () => {
    const ctx = fixture().boot();
    cleanup.push(() => ctx.close());
    const alice = await addUser(ctx, 'alice');
    const aliceRuntime = ctx.findTenant(alice.userId)!;

    const llmSpy = vi.spyOn(aliceRuntime.llm, 'streamSingleStep');
    const notifySpy = vi.spyOn(NotifyAdapter.prototype, 'send');
    aliceRuntime.quota.setLimit(0);

    const baseMs = new Date(2026, 11, 12, 10, 0, 0, 0).getTime();
    const onceTask = aliceRuntime.scheduledTasks.createTask(
      { title: 'Paused once', prompt: 'Hello once', schedule_kind: 'once', run_at: baseMs + 60_000 },
      baseMs
    );
    const recurringTask = aliceRuntime.scheduledTasks.createTask(
      { title: 'Paused recurring', prompt: 'Hello recurring', schedule_kind: 'every_n_hours', hours: 2 },
      baseMs
    );

    const sessionsBefore = aliceRuntime.db.listSessions().length;

    // Trigger once task while paused -> skipped, disabled, no new session
    const onceFireMs = baseMs + 60_000;
    expect(await aliceRuntime.heartbeat.runJobById('runtime.scheduled_tasks', new Date(onceFireMs))).toBe(true);
    const afterOnce = aliceRuntime.db.getScheduledTask(onceTask.id)!;
    expect(afterOnce.last_status).toBe('skipped');
    expect(afterOnce.last_run_at).toBe(onceFireMs);
    expect(afterOnce.enabled).toBe(false);
    expect(afterOnce.next_run_at).toBeNull();
    expect(aliceRuntime.db.listSessions().length).toBe(sessionsBefore);

    // Trigger recurring task while paused -> skipped, stays enabled, next_run_at advanced strictly ahead
    const recFireMs = baseMs + 2 * 3_600_000;
    expect(await aliceRuntime.heartbeat.runJobById('runtime.scheduled_tasks', new Date(recFireMs))).toBe(true);
    const afterRec = aliceRuntime.db.getScheduledTask(recurringTask.id)!;
    expect(afterRec.last_status).toBe('skipped');
    expect(afterRec.last_run_at).toBe(recFireMs);
    expect(afterRec.enabled).toBe(true);
    expect(afterRec.next_run_at).toBe(recFireMs + 2 * 3_600_000);
    expect(aliceRuntime.db.listSessions().length).toBe(sessionsBefore);

    // Next minute tick must NOT retry-spam
    expect(await aliceRuntime.heartbeat.runJobById('runtime.scheduled_tasks', new Date(recFireMs + 60_000))).toBe(false);
    expect(llmSpy).not.toHaveBeenCalled();
    expect(notifySpy).not.toHaveBeenCalled();
  });

  it('grants tenant isolated scheduled-task and self-search tools while blocking spawn_task and owner data', async () => {
    const ctx = fixture().boot();
    cleanup.push(() => ctx.close());
    const alice = await addUser(ctx, 'alice');
    const aliceRuntime = ctx.findTenant(alice.userId)!;

    // Seed owner-only memory and session that tenant must NEVER see
    ctx.vault.writeMemory('ops/secret-owner-note.md', '# Owner Ops\n\nOWNER_ONLY_SECRET_PHRASE');
    ctx.db.addMessage({ sessionId: 'sess_main', role: 'user', content: 'OWNER_ONLY_SESSION_PHRASE' });

    // Seed Alice's private pet-daily diary and private session message
    aliceRuntime.vault.writeMemory('pet-daily/2026-12-12.md', '# 宠物日记\n\n今天在窗台晒了两个小时太阳，梦到草莓小鱼干。');
    aliceRuntime.db.addMessage({ sessionId: 'sess_pet', role: 'user', content: 'Remember I love matcha latte every morning' });

    const petTaskRec = aliceRuntime.db.createTask({
      sessionId: 'sess_pet',
      mode: 'pet_social',
      goal: 'check tenant tools',
      maxSteps: 10,
      status: 'PENDING',
    });
    const runtimeAny = aliceRuntime.runtime as unknown as {
      buildToolsForTask: (
        task: typeof petTaskRec,
        isPetMode: boolean
      ) => {
        tools: Record<string, { description?: string; inputSchema?: { shape?: Record<string, unknown> } }>;
        executors: Record<string, (input: Record<string, unknown>, id: string) => Promise<unknown>>;
      };
    };
    const built = runtimeAny.buildToolsForTask(petTaskRec, true);

    // Tenant has scheduled task tools + self-search tools
    for (const allowed of [
      'create_scheduled_task',
      'list_scheduled_tasks',
      'update_scheduled_task',
      'disable_scheduled_task',
      'delete_scheduled_task',
      'memory_search',
      'search_sessions',
      'read_session',
      'read_memory',
      'write_memory',
    ]) {
      expect(built.tools).toHaveProperty(allowed);
    }

    // Tenant physically lacks ops / privileged tools
    for (const forbidden of [
      'spawn_task',
      'exec_shell',
      'get_sys_metrics',
      'get_service_status',
      'get_service_logs',
      'read_file',
      'search_files',
      'etckeeper_log',
    ]) {
      expect(built.tools).not.toHaveProperty(forbidden);
    }

    // Tenant scheduled task tool forces pet persona and omits ops/ntfy metadata
    expect(built.tools.create_scheduled_task?.description).not.toMatch(/ops|ntfy/i);
    expect(built.tools.create_scheduled_task?.inputSchema?.shape).not.toHaveProperty('persona');
    const created = (await built.executors.create_scheduled_task!(
      {
        title: '喝水提醒',
        prompt: '提醒喝水',
        schedule_kind: 'once',
        delay_minutes: 10,
        persona: 'ops',
      },
      'tc_tenant_sched'
    )) as { ok: boolean; task: { id: string; persona: string } };
    expect(created.ok).toBe(true);
    expect(created.task.persona).toBe('pet');
    expect(ctx.db.getScheduledTask(created.task.id)).toBeNull(); // isolated from owner DB

    const listed = (await built.executors.list_scheduled_tasks!({}, 'tc_tenant_list')) as {
      count: number;
      tasks: Array<{ id: string }>;
    };
    expect(listed.count).toBe(1);
    expect(listed.tasks[0]?.id).toBe(created.task.id);

    // Tenant memory_search finds own pet-daily/ diary and cannot see owner's memory
    const diaryHits = (await built.executors.memory_search!(
      { query: '草莓小鱼干' },
      'tc_mem_diary'
    )) as Array<{ path: string; excerpt: string }>;
    expect(diaryHits.some((h) => h.path === 'pet-daily/2026-12-12.md')).toBe(true);

    const ownerMemHits = (await built.executors.memory_search!(
      { query: 'OWNER_ONLY_SECRET_PHRASE' },
      'tc_mem_owner'
    )) as Array<unknown>;
    expect(ownerMemHits).toEqual([]);

    // Tenant search_sessions & read_session find own session and never see owner's session
    const sessHits = (await built.executors.search_sessions!(
      { query: 'matcha' },
      'tc_sess_search'
    )) as Array<{ session_id: string }>;
    expect(sessHits.some((h) => h.session_id === 'sess_pet')).toBe(true);

    const ownerSessHits = (await built.executors.search_sessions!(
      { query: 'OWNER_ONLY_SESSION_PHRASE' },
      'tc_sess_owner'
    )) as Array<unknown>;
    expect(ownerSessHits).toEqual([]);

    const readSess = (await built.executors.read_session!(
      { session_id: 'sess_pet', limit: 10 },
      'tc_sess_read'
    )) as Array<{ content: string }>;
    expect(readSess.some((m) => m.content.includes('matcha'))).toBe(true);
    expect(
      (await built.executors.read_session!({ session_id: 'sess_main', limit: 10 }, 'tc_sess_read_owner')) as unknown[]
    ).toEqual([]);
  });

  it('encrypts and restores owner + tenant data with BACKUP_PASSPHRASE, and scrubs guests when unencrypted', async () => {
    const test = fixture();
    const ctx = test.boot();
    cleanup.push(() => ctx.close());

    const alice = await addUser(ctx, 'alice');
    await invite(ctx); // Unused invite must always be scrubbed in snapshots
    ctx.vault.writeMemory('owner-note.md', 'Owner disaster recovery note');
    ctx.db.addMessage({ sessionId: 'sess_main', role: 'user', content: 'Owner message before backup' });

    const aliceRuntime = ctx.findTenant(alice.userId)!;
    aliceRuntime.vault.writeMemory('pet-daily/2026-12-12.md', '# 日记\n\n小猫今天学了备份恢复。');
    aliceRuntime.db.addMessage({ sessionId: 'sess_pet', role: 'user', content: 'Alice message before backup' });
    // Place an upload file in tenant uploads/ to verify uploads are never backed up
    fs.mkdirSync(path.join(aliceRuntime.config.uploadsDir, 'chat'), { recursive: true });
    fs.writeFileSync(path.join(aliceRuntime.config.uploadsDir, 'chat', 'skip-me.txt'), 'not backed up');

    // 1. Without passphrase: non-owner tenant_accounts scrubbed, tenant DBs NOT backed up
    const plainRes = await ctx.backup.runBackup({
      trigger: 'test_plain',
      passphraseOverride: null,
    });
    expect(plainRes.ok).toBe(true);
    expect(plainRes.manifest?.db_encrypted).toBe(false);
    expect(plainRes.manifest?.tenants).toEqual([]);
    expect(fs.existsSync(path.join(ctx.backup.repoDir, 'tenants'))).toBe(false);
    const plainOwnerSnap = new Database(path.join(ctx.backup.repoDir, 'db', 'agent.db'), { readonly: true });
    try {
      expect(plainOwnerSnap.prepare('SELECT username FROM tenant_accounts').all()).toEqual([{ username: 'owner' }]);
      expect(plainOwnerSnap.prepare('SELECT * FROM tenant_invites').all()).toEqual([]);
    } finally {
      plainOwnerSnap.close();
    }

    // 2. With passphrase: owner + tenant DBs encrypted (.enc), tenant_invites scrubbed, restore preserves auth & data
    const pass = 'mt-backup-passphrase-2026';
    const encRes = await ctx.backup.runBackup({
      trigger: 'test_encrypted',
      passphraseOverride: pass,
    });
    expect(encRes.ok).toBe(true);
    expect(encRes.manifest?.db_encrypted).toBe(true);
    expect(encRes.manifest?.tenants).toHaveLength(1);
    expect(encRes.manifest?.tenants?.[0]?.user_id).toBe(alice.userId);
    expect(encRes.manifest?.tenants?.[0]?.db_encrypted).toBe(true);
    expect(fs.existsSync(path.join(ctx.backup.repoDir, 'db', 'agent.db'))).toBe(false);
    expect(fs.existsSync(path.join(ctx.backup.repoDir, 'db', 'agent.db.enc'))).toBe(true);
    expect(fs.existsSync(path.join(ctx.backup.repoDir, 'tenants', alice.userId, 'db', 'agent.db'))).toBe(false);
    expect(fs.existsSync(path.join(ctx.backup.repoDir, 'tenants', alice.userId, 'db', 'agent.db.enc'))).toBe(true);
    expect(encRes.manifest?.files.some((f) => f.path.includes('skip-me.txt'))).toBe(false);

    // 3. Restore to a brand-new empty directory
    const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-mt-restore-'));
    cleanup.push(() => fs.rmSync(restoreDir, { recursive: true, force: true }));
    const restored = await restoreFromBackup({
      source: ctx.backup.repoDir,
      targetDataDir: restoreDir,
      passphrase: pass,
    });
    expect(restored.errors).toEqual([]);
    expect(restored.ok).toBe(true);
    expect(restored.tenants_restored).toBe(1);

    // Verify restored owner DB has empty invites/auth_sessions and working AccountStore.authenticate() for Alice
    const restoredOwnerDb = new AgentDatabase(path.join(restoreDir, 'users', 'owner', 'agent.db'));
    cleanup.push(() => restoredOwnerDb.close());
    expect(restoredOwnerDb.sqlite.prepare('SELECT * FROM tenant_invites').all()).toEqual([]);
    expect(restoredOwnerDb.sqlite.prepare('SELECT * FROM auth_sessions').all()).toEqual([]);
    const restoredAccounts = new AccountStore(restoredOwnerDb);
    const authedAlice = await restoredAccounts.authenticate('alice', password);
    expect(authedAlice).toEqual({ id: alice.userId, username: 'alice' });

    // Verify Alice's restored memory & messages
    const restoredAliceDiary = fs.readFileSync(
      path.join(restoreDir, 'users', alice.userId, 'memories', 'pet-daily', '2026-12-12.md'),
      'utf8'
    );
    expect(restoredAliceDiary).toContain('小猫今天学了备份恢复');
    const restoredAliceDb = new AgentDatabase(path.join(restoreDir, 'users', alice.userId, 'agent.db'));
    cleanup.push(() => restoredAliceDb.close());
    const aliceMsgs = restoredAliceDb.listMessages('sess_pet', 20);
    expect(aliceMsgs.some((m) => m.content === 'Alice message before backup')).toBe(true);
  });
});
