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
  assert.equal(web.isNative, false);
  assert.equal(web.allowsPasskeys, true);
  assert.equal(web.allowsAutoFocus, true);
  web.onBackButton(() => assert.fail('unexpected hardware event'))();
  web.exitOrMinimize();
});

test('web allowsAutoFocus disables autofocus on mobile widths and touch/coarse pointers while preserving desktop', (t) => {
  t.after(() => { delete globalThis.window; });

  globalThis.window = {
    innerWidth: 1440,
    matchMedia: () => ({ matches: false }),
  };
  assert.equal(web.allowsAutoFocus, true);

  globalThis.window = {
    innerWidth: 390,
    matchMedia: () => ({ matches: false }),
  };
  assert.equal(web.allowsAutoFocus, false);

  globalThis.window = {
    innerWidth: 844,
    matchMedia: (query) => ({ matches: query === '(pointer: coarse)' }),
  };
  assert.equal(web.allowsAutoFocus, false);

  globalThis.window = {
    innerWidth: 1180,
    matchMedia: (query) => ({ matches: query === '(any-pointer: coarse)' }),
  };
  assert.equal(web.allowsAutoFocus, false);

  globalThis.window = {
    innerWidth: 1024,
    matchMedia: (query) => ({ matches: query === '(hover: none)' }),
  };
  assert.equal(web.allowsAutoFocus, false);
});

test('web has no installed version or update source', async () => {
  assert.equal(await web.getAppVersion(), null);
  assert.equal(await web.getUpdateManifest(), null);
});

test('mobile backgrounding dismisses an editable field without restoring it on resume', async (t) => {
  const { installMobileKeyboardDismissal } = await import('../src/lib/mobileKeyboard.ts');
  class Field {
    blurs = 0;
    matches(selector) { return selector.includes('textarea'); }
    blur() { this.blurs++; }
  }
  globalThis.HTMLElement = Field;
  const field = new Field();
  globalThis.document = Object.assign(new EventTarget(), { activeElement: field, hidden: true });
  globalThis.window = Object.assign(new EventTarget(), { innerWidth: 390 });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.HTMLElement;
  });
  const uninstall = installMobileKeyboardDismissal();
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(field.blurs, 1);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(field.blurs, 1);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(field.blurs, 2);
  window.innerWidth = 1440;
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(field.blurs, 2);
  uninstall();
  window.innerWidth = 390;
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(field.blurs, 2);
});
