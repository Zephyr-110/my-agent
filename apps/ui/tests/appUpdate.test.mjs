import assert from 'node:assert/strict';
import test from 'node:test';
import { availableUpdate } from '../src/lib/appUpdate.ts';

const current = { versionCode: 2, versionName: '1.1.0' };
const release = {
  versionCode: 3, versionName: '1.2.0', notes: '更新说明',
  apkUrl: 'https://coco.zephyr110.com/downloads/coco.apk', sha256: 'Af'.repeat(32),
};

test('only a strictly newer numeric build prompts, regardless of display version', () => {
  assert.deepEqual(availableUpdate(current, release), release);
  assert.equal(availableUpdate(current, { ...release, versionCode: 2 }), null);
  assert.equal(availableUpdate(current, { ...release, versionCode: 1 }), null);
  assert.equal(availableUpdate(current, { ...release, versionName: '0.2', sha256: undefined }).versionCode, 3);
});

test('malformed manifests, untrusted download hosts and invalid optional checksums fail closed', () => {
  for (const bad of [null, {}, ...[{ versionCode: '3' }, { versionCode: 2.5 }, { notes: [] },
    { apkUrl: 'http://coco.zephyr110.com/downloads/coco.apk' }, { apkUrl: 'https://example.com/coco.apk' },
    { apkUrl: 'https://coco.zephyr110.com/downloads/../other.apk' },
    { sha256: null }, { sha256: '' }, { sha256: 'z'.repeat(64) }].map(patch => ({ ...release, ...patch }))]) {
    assert.throws(() => availableUpdate(current, bad));
  }
});
