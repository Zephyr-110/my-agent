import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CONTROL_MS, PANEL_MS, SCENE_MS, PANEL_EXIT_MS, SCENE_EXIT_MS } from '../src/lib/motionTimings.ts';
import { installTouchPress } from '../src/lib/touchPress.ts';

test('JS lifetimes match the motion tokens used by the UI', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  const tokens = new Map(Array.from(css.matchAll(/--motion-duration-([\w-]+):\s*([^;]+);/g),
    ([, name, value]) => [name, value]));
  assert.deepEqual([CONTROL_MS, PANEL_MS, SCENE_MS], [120, 240, 420]);
  for (const [name, ms] of [['control', CONTROL_MS], ['panel', PANEL_MS], ['scene', SCENE_MS]]) {
    assert.equal(tokens.get(name), `${ms}ms`);
  }
  for (const [name, ms] of [['panel', PANEL_EXIT_MS], ['scene', SCENE_EXIT_MS]]) {
    assert.equal(tokens.get(`${name}-exit`), `calc(var(--motion-duration-${name}) * 0.7)`);
    assert.equal(ms, parseFloat(tokens.get(name)) * 0.7);
  }
  assert.equal(tokens.get('press'), '80ms');
  assert.equal(tokens.get('release'), 'var(--motion-duration-panel-exit)');
  assert.ok(PANEL_EXIT_MS >= 150 && PANEL_EXIT_MS <= 200);
});

test('touch feedback follows the primary finger and clears on cancellation, blur and teardown', (t) => {
  class Control {
    attributes = new Map();
    disabled = false;
    closest() { return this; }
    matches() { return this.disabled; }
    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    get pressed() { return this.attributes.has('data-touch-pressed'); }
  }
  globalThis.Element = Control;
  globalThis.window = new EventTarget();
  t.after(() => {
    delete globalThis.window;
    delete globalThis.Element;
  });
  const cleanup = installTouchPress();
  const button = new Control();
  function fire(type, pointerType = 'touch', isPrimary = true) {
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'target', { value: button });
    Object.assign(event, { pointerType, isPrimary });
    assert.equal(window.dispatchEvent(event), true, 'native gestures must stay enabled');
  }
  fire('pointerdown', 'mouse');
  assert.equal(button.pressed, false);
  button.disabled = true;
  fire('pointerdown');
  assert.equal(button.pressed, false);
  button.disabled = false;
  for (const end of ['pointerup', 'pointercancel', 'blur']) {
    fire('pointerdown');
    fire('pointerup', 'touch', false);
    assert.equal(button.pressed, true);
    fire(end);
    assert.equal(button.pressed, false);
  }
  fire('pointerdown');
  cleanup();
  assert.equal(button.pressed, false);
  fire('pointerdown');
  assert.equal(button.pressed, false);
});
