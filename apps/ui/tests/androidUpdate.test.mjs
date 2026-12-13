import assert from 'node:assert/strict';
import test from 'node:test';

test('Android uses the package build and an uncached native manifest request', async (t) => {
  globalThis.androidBridge = {};
  const calls = [];
  const manifest = { versionCode: 12 };
  globalThis.Capacitor = {
    PluginHeaders: [
      { name: 'App', methods: [{ name: 'getInfo', rtype: 'promise' }] },
      { name: 'CapacitorHttp', methods: [{ name: 'get', rtype: 'promise' }] },
    ],
    async nativePromise(plugin, method, options) {
      calls.push({ plugin, method, options });
      if (plugin === 'App') return { build: '11', version: '1.9.4' };
      return { status: 200, data: manifest };
    },
  };
  t.after(() => {
    delete globalThis.androidBridge;
    delete globalThis.Capacitor;
  });
  const { platform } = await import('../src/platform/index.ts');
  assert.deepEqual(await platform.getAppVersion(), { versionCode: 11, versionName: '1.9.4' });
  assert.deepEqual(await platform.getUpdateManifest(), manifest);
  assert.deepEqual(calls.map(c => c.method), ['getInfo', 'get']);
  const { options } = calls[1];
  const url = new URL(options.url);
  assert.equal(url.origin + url.pathname, 'https://coco.zephyr110.com/downloads/version.json');
  assert.ok(url.searchParams.get('t'));
  assert.equal(options.headers['Cache-Control'], 'no-cache');
});
