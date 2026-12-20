import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { CONTROL_MS, PANEL_MS, SCENE_MS, PANEL_EXIT_MS, SCENE_EXIT_MS } from '../src/lib/motionTimings.ts';
import { installTouchPress } from '../src/lib/touchPress.ts';
import { chooseConsoleMotion, consoleDollyFrame, consoleMotionDuration } from '../src/lib/consoleTransition.ts';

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

test('command palette trigger and items apply zero-delay press highlight above generic button rules', () => {
  const css = readFileSync(new URL('../src/motion.css', import.meta.url), 'utf8');
  const genericPressAt = css.indexOf('transition-duration: var(--motion-duration-press);');
  const triggerRuleAt = css.indexOf('button[data-command-palette-trigger].btn-icon:is(:active, [data-touch-pressed])');
  const itemRuleAt = css.indexOf('button[data-command-item]:is(:active, [data-touch-pressed])');
  assert.ok(genericPressAt > 0 && triggerRuleAt > genericPressAt && itemRuleAt > genericPressAt);
  assert.match(css.slice(triggerRuleAt, itemRuleAt), /transition-duration:\s*0ms;/);
  assert.match(css.slice(itemRuleAt), /transition-duration:\s*0ms;/);
  const palette = readFileSync(new URL('../src/components/console/CommandPalette.tsx', import.meta.url), 'utf8');
  assert.match(palette, /onPointerDown=\{\(\) => setActiveIndex\(idx\)\}/);
  assert.match(palette, /touch-manipulation/);
});

test('desktop hands off before the CRT fills the frame and pulls back within 260 ms', () => {
  const enter = consoleMotionDuration('push', 'dolly');
  const exit = consoleMotionDuration('pull', 'dolly');
  assert.ok(exit <= 260);
  assert.equal(consoleDollyFrame('push', 0).roomOpacity, 0);
  assert.ok(consoleDollyFrame('push', 50).roomOpacity < 1);
  const handoff = consoleDollyFrame('push', 125);
  assert.equal(handoff.revealDestination, true);
  assert.ok(handoff.cameraProgress < 1 && handoff.roomOpacity < 1);
  assert.equal(consoleDollyFrame('push', enter).roomOpacity, 0);
  assert.ok(consoleDollyFrame('pull', exit - 15).cameraProgress > 0);
  assert.equal(consoleDollyFrame('pull', exit).roomOpacity, 0);
});

test('narrow screens use the 200 ms pane transition and reduced motion uses a short fade', () => {
  assert.equal(chooseConsoleMotion(false, false, false, true), 'dolly');
  assert.equal(chooseConsoleMotion(false, false, true, true), 'scale');
  assert.equal(consoleMotionDuration('push', 'scale'), 200);
  assert.equal(chooseConsoleMotion(true, false, false, true), 'fade');
  assert.ok(consoleMotionDuration('pull', 'fade') <= 150);
});

test('light theme always crossfades, including on narrow screens', () => {
  assert.equal(chooseConsoleMotion(false, true, false, true), 'fade');
  assert.equal(chooseConsoleMotion(false, true, true, true), 'fade');
  assert.equal(consoleMotionDuration('push', 'fade'), 120);
});
