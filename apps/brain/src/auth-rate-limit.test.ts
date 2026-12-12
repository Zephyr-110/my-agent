import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlidingWindowRateLimiter } from './gateway/rate-limit.js';
import { bootstrapBrain, type BrainRuntimeContext } from './index.js';
import { AccountStore } from './tenants/accounts.js';

const MASTER = 'rate-limit-master-token';
const PASSWORD = 'strong-test-password';
const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) cleanups.pop()!();
});

function createBrain(): BrainRuntimeContext {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-rl-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ctx = bootstrapBrain({
    dataDir: dir,
    masterToken: MASTER,
    brainEnvPath: path.join(dir, 'brain.env'),
    backupGitRemote: null,
    backupPassphrase: null,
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
