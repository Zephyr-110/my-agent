import assert from 'node:assert/strict';
import test from 'node:test';

test('first Android launch, custom node and clearing the override route HTTP and WebSocket together', async (t) => {
  // Capacitor detects its injected Android bridge before the UI modules load.
  globalThis.androidBridge = {};
  const saved = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  } });
  t.after(() => {
    delete globalThis.androidBridge;
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  const { platform } = await import('../src/platform/index.ts');
  const {
    buildApiUrl,
    buildWsUrl,
    getBaseUrlOverride,
    isCrossOriginApi,
    setStoredBaseUrl,
    setStoredToken,
  } = await import('../src/lib/api.ts');
  assert.equal(platform.kind, 'android');
  assert.equal(platform.isNative, true);
  assert.equal(platform.allowsPasskeys, false);
  assert.equal(platform.allowsAutoFocus, false);
  assert.equal(platform.showLocalLoginHint, false);
  assert.equal(getBaseUrlOverride(), '');
  assert.equal(isCrossOriginApi(), true);
  setStoredToken('secret-long-lived-session-token');
  assert.equal(buildApiUrl('/api/auth/login'), 'https://coco.zephyr110.com/api/auth/login');
  setStoredBaseUrl('https://custom.example/');
  assert.equal(buildApiUrl('/api/auth/login'), 'https://custom.example/api/auth/login');
  assert.equal(buildWsUrl(), 'wss://custom.example/ws');
  assert.equal(buildWsUrl('ot_ticket_123'), 'wss://custom.example/ws?ticket=ot_ticket_123');
  setStoredBaseUrl('');
  assert.equal(buildWsUrl(), 'wss://coco.zephyr110.com/ws');
  assert.equal(buildWsUrl('ot_ticket_456'), 'wss://coco.zephyr110.com/ws?ticket=ot_ticket_456');
  assert.equal(buildWsUrl().includes('secret-long-lived-session-token'), false);
});
