import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decideBackNavigation,
  INITIAL_HISTORY_DEPTH,
  parseTenantViewFromHistoryState,
  recordHistoryPop,
  recordHistoryPush,
} from '../src/lib/navigationHistory.ts';

test('deep-link arrival with zero in-app history falls back to Home instead of exiting site', () => {
  assert.equal(INITIAL_HISTORY_DEPTH.depth, 0);
  assert.equal(decideBackNavigation(INITIAL_HISTORY_DEPTH), 'fallback-home');

  // Extra popstate at depth 0 clamps cleanly at 0 and still falls back to Home
  const afterExtraPop = recordHistoryPop(INITIAL_HISTORY_DEPTH);
  assert.equal(afterExtraPop.depth, 0);
  assert.equal(decideBackNavigation(afterExtraPop), 'fallback-home');
});

test('in-app pushState increments historyDepth so Back uses window.history.back() until exhausted', () => {
  let state = INITIAL_HISTORY_DEPTH;

  // Home -> Memory (push)
  state = recordHistoryPush(state);
  assert.equal(state.depth, 1);
  assert.equal(decideBackNavigation(state), 'history-back');

  // Memory -> Console (push)
  state = recordHistoryPush(state);
  assert.equal(state.depth, 2);
  assert.equal(decideBackNavigation(state), 'history-back');

  // First Back pop -> returns to Memory (still depth 1)
  state = recordHistoryPop(state);
  assert.equal(state.depth, 1);
  assert.equal(decideBackNavigation(state), 'history-back');

  // Second Back pop -> returns to Home (depth 0)
  state = recordHistoryPop(state);
  assert.equal(state.depth, 0);
  assert.equal(decideBackNavigation(state), 'fallback-home');
});

test('parseTenantViewFromHistoryState restores valid tenant subviews and defaults to chat', () => {
  assert.equal(parseTenantViewFromHistoryState({ tenantView: 'schedules' }), 'schedules');
  assert.equal(parseTenantViewFromHistoryState({ tenantView: 'memory' }), 'memory');
  assert.equal(parseTenantViewFromHistoryState({ tenantView: 'profile' }), 'profile');
  assert.equal(parseTenantViewFromHistoryState({ tenantView: 'chat' }), 'chat');
  assert.equal(parseTenantViewFromHistoryState({ tenantView: 'unknown' }), 'chat');
  assert.equal(parseTenantViewFromHistoryState(null), 'chat');
  assert.equal(parseTenantViewFromHistoryState(undefined), 'chat');
});
