import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { streamStarts } from '../src/lib/streamMotion.ts';
import { drawerSettleMs } from '../src/lib/mobileSwipe.ts';
import { installPointerMotion, pointerOffset } from '../src/lib/pointerMotion.ts';
import { CONTROL_MS, LIST_STEP_MS, PANEL_MS, SCENE_MS, PANEL_EXIT_MS, SCENE_EXIT_MS, PERSONA_SCENE_MS } from '../src/lib/motionTimings.ts';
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
  assert.equal(tokens.get('persona-scene'), `${PERSONA_SCENE_MS}ms`);
  assert.equal(tokens.get('list-step'), `${LIST_STEP_MS}ms`);
  assert.equal(tokens.get('console-scale'), `${consoleMotionDuration('push', 'scale')}ms`);
  assert.equal(tokens.get('press'), '80ms');
  assert.equal(tokens.get('release'), 'var(--motion-duration-panel-exit)');
  assert.ok(PANEL_EXIT_MS >= 150 && PANEL_EXIT_MS <= 200);
});

test('drawer settles faster near the destination and on flicks without outliving the panel', () => {
  for (const opening of [true, false]) {
    const limit = opening ? PANEL_MS : PANEL_EXIT_MS;
    const start = opening ? 0 : 1;
    assert.equal(drawerSettleMs(start, opening, 0), limit);
    assert.equal(drawerSettleMs(1 - start, opening, 0), CONTROL_MS);
    const slow = drawerSettleMs(0.5, opening, 0);
    const fast = drawerSettleMs(0.5, opening, opening ? 1 : -1);
    assert.ok(CONTROL_MS <= fast && fast < slow && slow < limit);
    assert.equal(drawerSettleMs(0.5, opening, 5), fast);
  }
});

test('streamed text keeps eight recent runs and merges split graphemes', () => {
  let starts = [];
  let previous = '';
  for (const chunk of ['复习', '👩', '\u200d', '💻', 'e', '\u0301', '👍', '🏽', '结束']) {
    const text = previous + chunk;
    starts = streamStarts(previous, starts, text);
    previous = text;
  }
  assert.deepEqual(starts.map((s, i) => previous.slice(s, starts[i + 1])), ['👩‍💻', 'é', '👍🏽', '结束']);
  for (let i = 0; i < 80; i++) {
    starts = streamStarts(previous, starts, previous + i);
    previous += i;
  }
  assert.equal(starts.length, 8);
  assert.equal(previous.slice(starts[0]), '7273747576777879');
  assert.deepEqual(streamStarts(previous, starts, '修正后的段落'), []);
});

test('pointer animation stays bounded, skips touch and cancels pending work on preference changes', (t) => {
  assert.deepEqual([-20, 10, 50, 90, 200].map(x => pointerOffset(x, 10, 80)), [-1, -1, 0, 1, 1]);
  assert.equal(pointerOffset(50, 0, 0), 0);
  class Card {
    closest() { return this; }
    removeAttribute() {}
    style = { removeProperty() {} };
  }
  const media = Object.assign(new EventTarget(), { matches: true });
  let queued = 0;
  globalThis.Element = Card;
  globalThis.window = Object.assign(new EventTarget(), { matchMedia: () => media });
  globalThis.requestAnimationFrame = () => ++queued;
  globalThis.cancelAnimationFrame = () => queued--;
  t.after(() => {
    delete globalThis.Element;
    delete globalThis.window;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const card = new Card();
  const move = (pointerType) => {
    const event = Object.assign(new Event('pointermove'), { pointerType });
    Object.defineProperty(event, 'target', { value: card });
    window.dispatchEvent(event);
  };
  const cleanup = installPointerMotion();
  move('touch');
  assert.equal(queued, 0);
  move('mouse');
  move('mouse');
  assert.equal(queued, 1);
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  move('mouse');
  assert.equal(queued, 0);
  cleanup();
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  move('mouse');
  assert.equal(queued, 0);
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
  assert.equal(consoleMotionDuration('pull', 'scale'), PANEL_EXIT_MS);
  assert.equal(chooseConsoleMotion(true, false, false, true), 'fade');
  assert.ok(consoleMotionDuration('pull', 'fade') <= 150);
});

test('light theme always crossfades, including on narrow screens', () => {
  assert.equal(chooseConsoleMotion(false, true, false, true), 'fade');
  assert.equal(chooseConsoleMotion(false, true, true, true), 'fade');
  assert.equal(consoleMotionDuration('push', 'fade'), 120);
});
