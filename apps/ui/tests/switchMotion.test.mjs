import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSwitchStyle, playSwitchMotion, resolveMotion, saveSwitchStyle, switchFrames, SWITCH_MOTIONS,
} from '../src/lib/switchMotion.ts';

test('all 16 choices have distinct paths and land at full size and opacity', () => {
  assert.equal(SWITCH_MOTIONS.length, 16);
  assert.equal(new Set(SWITCH_MOTIONS.map(m => m.id)).size, 16);
  for (const compact of [true, false]) {
    for (const dir of [-1, 1]) {
      const seen = new Set();
      for (const { id, ms } of SWITCH_MOTIONS) {
        const frames = switchFrames(id, dir, compact);
        const last = frames.at(-1);
        seen.add(JSON.stringify(frames));
        assert.ok(ms >= 120 && ms <= 420);
        assert.equal(last.opacity, 1);
        assert.equal(last.transform ?? 'none', 'none');
        assert.ok(!JSON.stringify(frames).includes('NaN'));
      }
      assert.equal(seen.size, 16);
    }
  }
});

test('mirrors navigation and reduces travel on small devices', () => {
  assert.match(switchFrames('snap', -1, false)[0].transform, /-32px/);
  assert.match(switchFrames('snap', 1, true)[0].transform, /20px/);
  assert.notDeepEqual(switchFrames('iris', 1, true), switchFrames('iris', -1, true));
});

test('stored selection is validated, survives unavailable storage and respects reduced motion', t => {
  let saved = 'unknown';
  let reduced = false;
  const calls = [];
  globalThis.window = {
    localStorage: { getItem: () => saved, setItem: (_, value) => { saved = value; } },
    matchMedia: query => ({ matches: reduced && query.includes('prefers-reduced-motion') }),
  };
  t.after(() => { delete globalThis.window; });
  assert.equal(resolveMotion(null).id, 'snap');
  assert.equal(getSwitchStyle(), 'snap');
  saveSwitchStyle('page');
  assert.equal(saved, 'page');
  const target = { animate: (frames, opts) => calls.push(opts.id) };
  playSwitchMotion(target, 1);
  reduced = true;
  playSwitchMotion(target, -1);
  assert.deepEqual(calls, ['switch-page']);
  window.localStorage.setItem = () => { throw new Error('read only'); };
  saveSwitchStyle('spring');
  assert.equal(getSwitchStyle(), 'spring');
  Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });
  saveSwitchStyle('fade');
  assert.equal(getSwitchStyle(), 'fade');
});
