import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getStoredLivingPanelCollapsed,
  LIVING_PANEL_COLLAPSED_STORAGE_KEYS,
  setStoredLivingPanelCollapsed,
} from '../src/lib/opsLivingPanel.ts';

function withMockLocalStorage(fn) {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem(key) {
        return store.has(key) ? store.get(key) : null;
      },
      setItem(key, value) {
        store.set(key, String(value));
      },
      removeItem(key) {
        store.delete(key);
      },
    },
  };
  try {
    fn(store);
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
}

test('defaults to expanded (false) when no stored value exists', () => {
  withMockLocalStorage(() => {
    assert.equal(getStoredLivingPanelCollapsed('ops'), false);
    assert.equal(getStoredLivingPanelCollapsed('pet'), false);
  });
});

test('persists collapse and expand states independently per persona', () => {
  withMockLocalStorage((store) => {
    setStoredLivingPanelCollapsed('ops', true);
    assert.equal(store.get(LIVING_PANEL_COLLAPSED_STORAGE_KEYS.ops), 'true');
    assert.equal(getStoredLivingPanelCollapsed('ops'), true);
    assert.equal(getStoredLivingPanelCollapsed('pet'), false);

    setStoredLivingPanelCollapsed('pet', true);
    assert.equal(store.get(LIVING_PANEL_COLLAPSED_STORAGE_KEYS.pet), 'true');
    assert.equal(getStoredLivingPanelCollapsed('ops'), true);
    assert.equal(getStoredLivingPanelCollapsed('pet'), true);

    setStoredLivingPanelCollapsed('ops', false);
    assert.equal(getStoredLivingPanelCollapsed('ops'), false);
    assert.equal(getStoredLivingPanelCollapsed('pet'), true);
  });
});

test('uses expected localStorage keys and degrades safely without window', () => {
  assert.equal(LIVING_PANEL_COLLAPSED_STORAGE_KEYS.ops, 'coco.livingPanel.collapsed.ops');
  assert.equal(LIVING_PANEL_COLLAPSED_STORAGE_KEYS.pet, 'coco.livingPanel.collapsed.pet');

  const prevWindow = globalThis.window;
  delete globalThis.window;
  try {
    assert.equal(getStoredLivingPanelCollapsed('ops'), false);
    assert.equal(getStoredLivingPanelCollapsed('pet'), false);
    assert.doesNotThrow(() => setStoredLivingPanelCollapsed('ops', true));
  } finally {
    if (prevWindow !== undefined) {
      globalThis.window = prevWindow;
    }
  }
});
