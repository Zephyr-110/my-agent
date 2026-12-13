import assert from 'node:assert/strict';
import test from 'node:test';

test('same-origin Web buildWsUrl omits session token and cross-origin uses short-lived ticket only', async (t) => {
  const saved = new Map();
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: (key) => saved.delete(key),
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: {
        protocol: 'https:',
        host: 'coco.zephyr110.com',
        hostname: 'coco.zephyr110.com',
        origin: 'https://coco.zephyr110.com',
      },
    },
  });

  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  });

  const { buildWsUrl, isCrossOriginApi, setStoredBaseUrl, setStoredToken } = await import('../src/lib/api.ts');
  setStoredToken('very-secret-session-token');
  setStoredBaseUrl('');

  // Same-origin Web: cookie-only WS URL with zero query parameters and zero session token
  assert.equal(isCrossOriginApi(), false);
  const sameOriginUrl = buildWsUrl();
  assert.equal(sameOriginUrl, 'wss://coco.zephyr110.com/ws');
  assert.equal(sameOriginUrl.includes('token'), false);
  assert.equal(sameOriginUrl.includes('very-secret-session-token'), false);

  // Explicit same-origin override is still treated as same-origin
  setStoredBaseUrl('https://coco.zephyr110.com/');
  assert.equal(isCrossOriginApi(), false);
  assert.equal(buildWsUrl(), 'wss://coco.zephyr110.com/ws');

  // Cross-origin remote node uses one-time ticket when supplied and never embeds session token
  setStoredBaseUrl('https://remote.example.com');
  assert.equal(isCrossOriginApi(), true);
  assert.equal(buildWsUrl(), 'wss://remote.example.com/ws');
  assert.equal(buildWsUrl('short-ticket-xyz'), 'wss://remote.example.com/ws?ticket=short-ticket-xyz');
  assert.equal(buildWsUrl('short-ticket-xyz').includes('very-secret-session-token'), false);
});
