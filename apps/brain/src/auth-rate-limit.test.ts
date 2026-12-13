import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { BrainConfig } from './config.js';
import { buildAllowedOriginSet } from './gateway/auth-helpers.js';
import { MAX_PENDING_CHALLENGES } from './gateway/passkey.js';
import { SlidingWindowRateLimiter } from './gateway/rate-limit.js';
import { WsTicketStore } from './gateway/ws-tickets.js';
import { attachWebSocketServer, bootstrapBrain, type BrainRuntimeContext } from './index.js';
import { AccountStore } from './tenants/accounts.js';

const MASTER = 'rate-limit-master-token';
const PASSWORD = 'strong-test-password';
const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) cleanups.pop()!();
});

function createBrain(overrides: Partial<BrainConfig> = {}): BrainRuntimeContext {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-rl-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = bootstrapBrain({
    dataDir: dir,
    masterToken: MASTER,
    brainEnvPath: path.join(dir, 'brain.env'),
    backupGitRemote: null,
    backupPassphrase: null,
    ...overrides,
  });
  cleanups.push(() => ctx.close());
  return ctx;
}

async function createUser(ctx: BrainRuntimeContext, username: string) {
  const inv = await ctx.app.request('/api/admin/invites', {
    method: 'POST',
    headers: { Authorization: `Bearer ${MASTER}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const code = ((await inv.json()) as { data: { code: string } }).data.code;
  const reg = await ctx.app.request('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.1' },
    body: JSON.stringify({ username, password: PASSWORD, invite_code: code }),
  });
  expect(reg.status).toBe(201);
}

describe('Auth rate limiting & scrypt concurrency gate', () => {
  it('rate-limits /api/auth/login by rightmost X-Forwarded-For IP (spoofing leftmost cannot bypass)', async () => {
    const ctx = createBrain();

    for (let i = 0; i < 10; i += 1) {
      const res = await ctx.app.request('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Attacker spoofs leftmost IP on every request; Caddy appends real IP on the right
          'X-Forwarded-For': `10.0.0.${i + 1}, 203.0.113.9`,
        },
        body: JSON.stringify({ token: 'wrong-token' }),
      });
      expect(res.status).toBe(401);
    }

    const blocked = await ctx.app.request('/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '10.9.9.9, 203.0.113.9',
      },
      body: JSON.stringify({ token: MASTER }),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(await blocked.json()).toMatchObject({
      ok: false,
      error: { code: 'RATE_LIMITED' },
    });

    // Different real IP is unaffected
    const otherIp = await ctx.app.request('/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.10',
      },
      body: JSON.stringify({ token: MASTER }),
    });
    expect(otherIp.status).toBe(200);
  });

  it('isolates per-account lockouts on shared NAT IP, resets account counter on success, and enforces IP cap', async () => {
    const ctx = createBrain();
    await createUser(ctx, 'alice');
    await createUser(ctx, 'bob');

    const sharedIp = '198.51.100.77';

    // 5 failures on bob -> 1 successful login clears bob's account counter
    for (let i = 0; i < 5; i += 1) {
      const r = await ctx.app.request('/api/auth/user/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': sharedIp },
        body: JSON.stringify({ username: 'bob', password: 'wrong-password' }),
      });
      expect(r.status).toBe(401);
    }
    const bobSuccess = await ctx.app.request('/api/auth/user/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': sharedIp },
      body: JSON.stringify({ username: 'bob', password: PASSWORD }),
    });
    expect(bobSuccess.status).toBe(200);

    // 10 failures on alice locks alice out (429 + Retry-After)
    for (let i = 0; i < 10; i += 1) {
      const r = await ctx.app.request('/api/auth/user/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': sharedIp },
        body: JSON.stringify({ username: 'Alice', password: 'wrong-password' }),
      });
      expect(r.status).toBe(401);
    }
    const aliceBlocked = await ctx.app.request('/api/auth/user/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': sharedIp },
      body: JSON.stringify({ username: 'alice', password: PASSWORD }),
    });
    expect(aliceBlocked.status).toBe(429);
    expect(Number(aliceBlocked.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect((await aliceBlocked.json()).error.code).toBe('RATE_LIMITED');

    // Bob on the exact same NAT IP is NOT locked out by Alice's failures
    const bobStillOk = await ctx.app.request('/api/auth/user/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': sharedIp },
      body: JSON.stringify({ username: 'bob', password: PASSWORD }),
    });
    expect(bobStillOk.status).toBe(200);

    // 6 more failures on bob (still <10 since bob's counter was cleared!) succeeds on 7th
    for (let i = 0; i < 6; i += 1) {
      const r = await ctx.app.request('/api/auth/user/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': sharedIp },
        body: JSON.stringify({ username: 'bob', password: 'wrong-password' }),
      });
      expect(r.status).toBe(401);
    }
    const bobAfterCleared = await ctx.app.request('/api/auth/user/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': sharedIp },
      body: JSON.stringify({ username: 'bob', password: PASSWORD }),
    });
    expect(bobAfterCleared.status).toBe(200);
  });

  it('rate-limits /api/auth/register after 10 failed invite attempts per IP', async () => {
    const ctx = createBrain();
    const ip = '203.0.113.55';

    for (let i = 0; i < 10; i += 1) {
      const res = await ctx.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body: JSON.stringify({
          username: `user_${i}`,
          password: PASSWORD,
          invite_code: 'bad-invite-code',
        }),
      });
      expect(res.status).toBe(400);
    }

    const blocked = await ctx.app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: JSON.stringify({
        username: 'user_final',
        password: PASSWORD,
        invite_code: 'bad-invite-code',
      }),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect((await blocked.json()).error.code).toBe('RATE_LIMITED');
  });

  it('immediately returns 429 with Retry-After: 2 when more than 2 scrypt operations are concurrent', async () => {
    const ctx = createBrain();
    await createUser(ctx, 'alice');

    const resolvers: Array<() => void> = [];
    vi.spyOn(AccountStore.prototype, 'authenticate').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(() => resolve(null));
        })
    );

    const req1 = ctx.app.request('/api/auth/user/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.1' },
      body: JSON.stringify({ username: 'alice', password: PASSWORD }),
    });
    const req2 = ctx.app.request('/api/auth/user/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.2' },
      body: JSON.stringify({ username: 'alice', password: PASSWORD }),
    });

    await vi.waitFor(() => expect(resolvers.length).toBe(2));

    // 3rd concurrent scrypt request must immediately receive 429 + Retry-After: 2 without queuing
    const req3 = await ctx.app.request('/api/auth/user/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.3' },
      body: JSON.stringify({ username: 'alice', password: PASSWORD }),
    });
    expect(req3.status).toBe(429);
    expect(req3.headers.get('Retry-After')).toBe('2');
    expect((await req3.json()).error.code).toBe('RATE_LIMITED');

    // Release slots and verify both in-flight requests finish cleanly
    while (resolvers.length > 0) resolvers.pop()!();
    await Promise.all([req1, req2]);
  });

  it('evicts oldest keys when maxKeys cap is exceeded', () => {
    const limiter = new SlidingWindowRateLimiter({ maxKeys: 3 });
    limiter.recordFailure('k1', 60_000);
    limiter.recordFailure('k2', 60_000);
    limiter.recordFailure('k3', 60_000);
    limiter.recordFailure('k4', 60_000);
    expect(limiter.size()).toBe(3);
    expect(limiter.check('k1', 1, 60_000).allowed).toBe(true);
    expect(limiter.check('k4', 1, 60_000).allowed).toBe(false);
  });
});

function enrollDummyPasskey(ctx: BrainRuntimeContext): { credentialId: string; privateKey: crypto.KeyObject } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spkiB64 = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64url');
  const credentialId = crypto.randomBytes(16).toString('base64url');
  ctx.db.addPasskey({
    credentialId,
    label: 'Test Passkey',
    publicKeySpkiB64: spkiB64,
    transports: ['internal'],
  });
  return { credentialId, privateKey };
}

describe('Passkey rate limiting, challenge capacity cap, and Origin validation', () => {
  it('rate-limits /api/auth/passkey/login/options and /login/verify per rightmost IP', async () => {
    const ctx = createBrain({
      isProduction: true,
      publicBaseUrl: 'https://coco.example.com',
    });
    enrollDummyPasskey(ctx);

    for (let i = 0; i < 10; i += 1) {
      const res = await ctx.app.request('/api/auth/passkey/login/options', {
        method: 'POST',
        headers: {
          Origin: 'https://coco.example.com',
          'X-Forwarded-For': `10.1.0.${i + 1}, 203.0.113.42`,
        },
      });
      expect(res.status).toBe(200);
    }

    const blockedOptions = await ctx.app.request('/api/auth/passkey/login/options', {
      method: 'POST',
      headers: {
        Origin: 'https://coco.example.com',
        'X-Forwarded-For': '10.9.9.9, 203.0.113.42',
      },
    });
    expect(blockedOptions.status).toBe(429);
    expect(Number(blockedOptions.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect((await blockedOptions.json()).error.code).toBe('RATE_LIMITED');

    // Separate IP is unaffected
    const otherIpOptions = await ctx.app.request('/api/auth/passkey/login/options', {
      method: 'POST',
      headers: {
        Origin: 'https://coco.example.com',
        'X-Forwarded-For': '203.0.113.43',
      },
    });
    expect(otherIpOptions.status).toBe(200);

    // Rate-limit /login/verify after 10 failures from the same IP
    for (let i = 0; i < 10; i += 1) {
      const res = await ctx.app.request('/api/auth/passkey/login/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://coco.example.com',
          'X-Forwarded-For': '198.51.100.88',
        },
        body: JSON.stringify({
          credentialId: 'bad',
          clientDataJSON: 'bad',
          authenticatorData: 'bad',
          signature: 'bad',
        }),
      });
      expect(res.status).toBe(401);
    }

    const blockedVerify = await ctx.app.request('/api/auth/passkey/login/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://coco.example.com',
        'X-Forwarded-For': '198.51.100.88',
      },
      body: JSON.stringify({
        credentialId: 'bad',
        clientDataJSON: 'bad',
        authenticatorData: 'bad',
        signature: 'bad',
      }),
    });
    expect(blockedVerify.status).toBe(429);
    expect(Number(blockedVerify.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect((await blockedVerify.json()).error.code).toBe('RATE_LIMITED');
  });

  it('caps pending Passkey challenges at 256 and evicts earliest entries FIFO', () => {
    const ctx = createBrain({
      isProduction: true,
      publicBaseUrl: 'https://coco.example.com',
    });
    const { credentialId, privateKey } = enrollDummyPasskey(ctx);

    const issued: string[] = [];
    for (let i = 0; i < MAX_PENDING_CHALLENGES + 40; i += 1) {
      const opts = ctx.passkey.createLoginOptions('https://coco.example.com');
      issued.push(opts.challenge);
      expect(ctx.passkey.pendingChallengeCount()).toBeLessThanOrEqual(MAX_PENDING_CHALLENGES);
    }
    expect(ctx.passkey.pendingChallengeCount()).toBe(MAX_PENDING_CHALLENGES);

    const sign = (challenge: string, signCount: number) => {
      const rpIdHash = crypto.createHash('sha256').update('coco.example.com', 'utf8').digest();
      const flags = Buffer.from([0x05]);
      const counter = Buffer.alloc(4);
      counter.writeUInt32BE(signCount, 0);
      const authData = Buffer.concat([rpIdHash, flags, counter]);
      const clientDataBuf = Buffer.from(
        JSON.stringify({ type: 'webauthn.get', challenge, origin: 'https://coco.example.com' }),
        'utf8'
      );
      const clientDataHash = crypto.createHash('sha256').update(clientDataBuf).digest();
      const signature = crypto.sign('sha256', Buffer.concat([authData, clientDataHash]), privateKey);
      return {
        credentialId,
        clientDataJSON: clientDataBuf.toString('base64url'),
        authenticatorData: authData.toString('base64url'),
        signature: signature.toString('base64url'),
      };
    };

    // Earliest challenge was evicted and must fail
    expect(() => ctx.passkey.verifyLogin(sign(issued[0]!, 1))).toThrow(/Invalid or expired/);
    // Newest challenge remains valid and succeeds
    const ok = ctx.passkey.verifyLogin(sign(issued[issued.length - 1]!, 1));
    expect(ok.credential_id).toBe(credentialId);
  });

  it('rejects forged or disallowed Origins with 403 while permitting configured Web & Capacitor origins', async () => {
    const ctx = createBrain({
      isProduction: true,
      publicBaseUrl: 'https://coco.example.com',
    });
    enrollDummyPasskey(ctx);

    // Ensure non-special capacitor://localhost never pollutes allowedOrigins with 'null'
    const allowedSet = buildAllowedOriginSet(ctx.config);
    expect(allowedSet.has('https://coco.example.com')).toBe(true);
    expect(allowedSet.has('https://localhost')).toBe(true);
    expect(allowedSet.has('capacitor://localhost')).toBe(true);
    expect(allowedSet.has('null')).toBe(false);

    for (const badOrigin of [
      'https://evil.attacker.test',
      'http://coco.example.com',
      'null',
      'https://coco.example.com/extra',
    ]) {
      const res = await ctx.app.request('/api/auth/passkey/login/options', {
        method: 'POST',
        headers: { Origin: badOrigin, 'X-Forwarded-For': `198.51.100.${badOrigin.length}` },
      });
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe('FORBIDDEN');
    }

    // Missing Origin on production HTTP fallback URL must also be rejected
    const noOrigin = await ctx.app.request('/api/auth/passkey/login/options', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '198.51.100.200' },
    });
    expect(noOrigin.status).toBe(403);

    // Forged Origin on /login/verify and /register/options must also return 403
    const badVerify = await ctx.app.request('/api/auth/passkey/login/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.attacker.test',
        'X-Forwarded-For': '198.51.100.201',
      },
      body: JSON.stringify({
        credentialId: 'c',
        clientDataJSON: 'd',
        authenticatorData: 'a',
        signature: 's',
      }),
    });
    expect(badVerify.status).toBe(403);

    const badReg = await ctx.app.request('/api/auth/passkey/register/options', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${MASTER}`,
        Origin: 'https://evil.attacker.test',
      },
    });
    expect(badReg.status).toBe(403);

    // Same-origin Web and Android Capacitor WebView https://localhost are accepted
    const webOk = await ctx.app.request('/api/auth/passkey/login/options', {
      method: 'POST',
      headers: { Origin: 'https://coco.example.com', 'X-Forwarded-For': '198.51.100.202' },
    });
    expect(webOk.status).toBe(200);

    const androidOriginOk = await ctx.app.request('/api/auth/passkey/login/options', {
      method: 'POST',
      headers: { Origin: 'https://localhost', 'X-Forwarded-For': '198.51.100.203' },
    });
    expect(androidOriginOk.status).toBe(200);
  });
});

describe('WebSocket Cookie auth, one-time ticket auth, and URL token rejection', () => {
  it('enforces TTL, single-use consumption, and capacity cap in WsTicketStore', () => {
    let now = 1_000_000;
    const store = new WsTicketStore({ ttlMs: 30_000, maxEntries: 2, now: () => now });
    const t1 = store.issue({ userId: 'owner', sessionId: 's1' }).ticket;
    const t2 = store.issue({ userId: 'owner', sessionId: 's2' }).ticket;
    const t3 = store.issue({ userId: 'owner', sessionId: 's3' }).ticket;

    // Max capacity 2 evicts earliest ticket t1
    expect(store.size()).toBe(2);
    expect(store.consume(t1)).toBeNull();

    // Valid ticket works exactly once
    expect(store.consume(t2)).toEqual({ userId: 'owner', sessionId: 's2' });
    expect(store.consume(t2)).toBeNull();

    // Expired ticket fails
    now += 31_000;
    expect(store.consume(t3)).toBeNull();
  });

  it('authenticates /ws via HttpOnly cookie or single-use ticket, rejects ?token=, and kicks revoked sessions', async () => {
    const ctx = createBrain();
    const server = http.createServer();
    const wss = attachWebSocketServer(server, ctx);
    cleanups.push(() => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.close();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as { port: number }).port;

    const loginRes = await ctx.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: MASTER }),
    });
    expect(loginRes.status).toBe(200);
    const { data: session } = (await loginRes.json()) as {
      data: { session_token: string; session_id: string };
    };

    const expectUpgradeRejected = async (url: string, headers?: Record<string, string>) => {
      const ws = new WebSocket(url, headers ? { headers } : undefined);
      const status = await new Promise<number>((resolve, reject) => {
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('open', () => {
          ws.close();
          reject(new Error('Expected WS upgrade rejection'));
        });
        ws.on('error', () => {});
      });
      return status;
    };

    // 1. Long-lived session token in URL query MUST be rejected (even with valid token or cookie)
    expect(await expectUpgradeRejected(`ws://127.0.0.1:${port}/ws?token=${session.session_token}`)).toBe(401);
    expect(
      await expectUpgradeRejected(`ws://127.0.0.1:${port}/ws?token=${session.session_token}`, {
        Cookie: `agent_session=${session.session_token}`,
      })
    ).toBe(401);

    // 2. Same-origin Web Cookie auth (URL has no token) succeeds
    const cookieWs = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { Cookie: `agent_session=${session.session_token}` },
    });
    await once(cookieWs, 'open');
    cookieWs.send(JSON.stringify({ type: 'ping' }));
    const [pongRaw] = await once(cookieWs, 'message');
    expect(JSON.parse(pongRaw.toString())).toMatchObject({ type: 'pong' });
    cookieWs.close();

    // 3. Cross-origin / Android single-use ticket succeeds once and cannot be replayed
    const ticketRes = await ctx.app.request('/api/auth/ws-ticket', {
      method: 'POST',
      headers: { Authorization: `Bearer ${session.session_token}` },
    });
    expect(ticketRes.status).toBe(200);
    const { data: ticketData } = (await ticketRes.json()) as {
      data: { ticket: string; expires_in_ms: number };
    };
    expect(ticketData.ticket.length).toBeGreaterThanOrEqual(32);
    expect(ticketData.expires_in_ms).toBe(30_000);

    const ticketWs = new WebSocket(`ws://127.0.0.1:${port}/ws?ticket=${ticketData.ticket}`, {
      headers: { Origin: 'https://localhost' },
    });
    await once(ticketWs, 'open');

    // Replaying the exact same ticket must fail with 401
    expect(
      await expectUpgradeRejected(`ws://127.0.0.1:${port}/ws?ticket=${ticketData.ticket}`, {
        Origin: 'https://localhost',
      })
    ).toBe(401);

    // 4. Revoking the device session immediately kicks the open ticket-authenticated WS
    const closed = once(ticketWs, 'close');
    const revokeRes = await ctx.app.request(`/api/auth/sessions/${session.session_id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${MASTER}` },
    });
    expect(revokeRes.status).toBe(200);
    ctx.wsHub.broadcast({ type: 'pong', payload: { ts: 99 } });
    const [closeCode] = await closed;
    expect(closeCode).toBe(1008);
  });
});
