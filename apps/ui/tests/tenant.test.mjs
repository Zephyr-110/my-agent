import assert from 'node:assert/strict';
import test from 'node:test';
import { api, getStoredToken, setStoredToken, subscribeSessionExpiry } from '../src/lib/api.ts';
import { buildCanonicalPath, parseDeepLink } from '../src/lib/routes.ts';
import { accountLoginError, ApiError } from '../src/lib/tenant.ts';

test('invite registration distinguishes invalid codes and existing usernames', () => {
  assert.match(accountLoginError(new ApiError(400, 'INVALID_INVITE', 'Invalid invite'), true), /邀请码.*过期/);
  assert.match(accountLoginError(new ApiError(409, 'USERNAME_TAKEN', 'Username taken'), true), /用户名已被使用/);
  assert.match(accountLoginError(new ApiError(401, 'UNAUTHORIZED', 'Invalid credentials'), false), /用户名或密码错误/);
});

test('paused accounts use local wording while unrelated 429s keep the server message', () => {
  assert.match(new ApiError(429, 'MONTHLY_TOKEN_LIMIT_EXCEEDED', 'quota').message, /已暂停/);
  assert.equal(new ApiError(429, 'RATE_LIMITED', 'rate limited').message, 'rate limited');
});

test('owner user management round-trips through the settings deep link', () => {
  const path = buildCanonicalPath({ tab: 'console', consoleSection: 'settings', settingsSection: 'users' });
  assert.equal(path, '/settings?section=users');
  assert.equal(parseDeepLink(path).settingsSection, 'users');
});

test('invite signup uses its new session for adoption and a failed password login leaves it intact', async (t) => {
  const storage = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  const profile = { name: '猫猫', custom_personality: '安静、友善' };
  let releaseStaleRequest;
  const staleResponse = new Promise((resolve) => { releaseStaleRequest = resolve; });
  const unauthorized = () => Response.json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status: 401 });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (url === '/api/auth/register') {
      assert.deepEqual(body, { invite_code: 'single-use', username: 'cat-lover', password: 'a-password' });
      return Response.json({ ok: true, data: { session_token: 'signup-session', session_id: 'signup-id' } }, { status: 201 });
    }
    if (url === '/api/auth/user/login') return unauthorized();
    if (url === '/api/pet/profile') {
      assert.equal(init.headers.get('Authorization'), 'Bearer signup-session');
      assert.equal(init.method, 'PUT');
      assert.deepEqual(body, profile);
      return Response.json({ ok: true, data: profile });
    }
    if (url === '/api/account/quota') return staleResponse;
    return unauthorized();
  });

  let expired = 0;
  t.after(subscribeSessionExpiry(() => { expired += 1; }));
  await api.register({ invite_code: 'single-use', username: 'cat-lover', password: 'a-password' });
  assert.deepEqual(await api.savePetProfile(profile), profile);
  await assert.rejects(api.loginUser({ username: 'cat-lover', password: 'bad-password' }), { status: 401 });
  assert.equal(getStoredToken(), 'signup-session');
  assert.equal(expired, 0);

  const staleRequest = api.getAccountQuota();
  setStoredToken('new-session');
  releaseStaleRequest(unauthorized());
  await assert.rejects(staleRequest, { status: 401 });
  assert.equal(getStoredToken(), 'new-session');
  assert.equal(expired, 0);

  const reconnectCheck = new AbortController();
  const pendingCheck = api.me(reconnectCheck.signal);
  reconnectCheck.abort();
  await assert.rejects(pendingCheck, { status: 401 });
  assert.equal(getStoredToken(), 'new-session');
  assert.equal(expired, 0);

  await assert.rejects(api.me(), { status: 401 });
  assert.equal(getStoredToken(), '');
  assert.equal(expired, 1);
});

test('account validation times out without clearing the session and can be retried', async (t) => {
  const storage = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = { authenticated: true, session_id: 'test-session', role: 'owner' };
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    assert.equal(url, '/api/auth/me');
    attempts += 1;
    if (attempts === 1) {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return Response.json({ ok: true, data: session });
  });

  setStoredToken('test-token');
  const validation = assert.rejects(api.me(), { name: 'TimeoutError' });
  t.mock.timers.tick(10_000);
  await validation;
  assert.equal(getStoredToken(), 'test-token');
  assert.deepEqual(await api.me(), session);
  assert.equal(attempts, 2);
});
