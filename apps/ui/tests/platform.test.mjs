import assert from 'node:assert/strict';
import test from 'node:test';
import { handleAppBack, registerBackOverlay, registerBackRoute } from '../src/lib/appBack.ts';
import { web } from '../src/platform/web.ts';

test('Back dismisses one overlay, traverses history, returns home, then minimizes', (t) => {
  const calls = [];
  t.mock.method(web, 'exitOrMinimize', () => calls.push('minimize'));
  globalThis.window = { history: { back: () => calls.push('history') } };
  t.after(() => { delete globalThis.window; });
  const page = { history: { current: { depth: 1 } }, atHome: false, goHome: () => calls.push('home') };
  t.after(registerBackRoute(page));
  const closeDrawer = registerBackOverlay(() => calls.push('drawer'));
  const closeModal = registerBackOverlay(() => calls.push('modal'));
  handleAppBack();
  closeModal();
  handleAppBack();
  closeDrawer();
  handleAppBack();
  page.history.current.depth = 0;
  handleAppBack();
  page.atHome = true;
  handleAppBack();
  assert.deepEqual(calls, ['modal', 'drawer', 'history', 'home', 'minimize']);
});

test('web keeps same-origin URLs, browser passkeys and passive hardware navigation', () => {
  assert.equal(web.defaultBaseUrl(), '');
  assert.equal(web.allowsPasskeys, true);
  web.onBackButton(() => assert.fail('unexpected hardware event'))();
  web.exitOrMinimize();
});
