import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_HISTORY_CACHE_SIZE,
  CHAT_HISTORY_PAGE_SIZE,
  mergeSessionMessages,
  rememberChatHistory,
  shouldShowChatHistorySkeleton,
} from '../src/lib/chatHistory.ts';

const message = (id) => ({ id: String(id), created_at: id });
const history = (id, messages) => ({ session: { id }, messages, hasMore: false });

test('revisiting a cached session keeps its history visible and skips ChatHistorySkeleton while fetching', () => {
  const cache = new Map();
  rememberChatHistory(cache, history('cool', [message(1)]));
  rememberChatHistory(cache, history('coco', []));
  for (const activeId of ['cool', 'coco']) {
    const cached = cache.get(activeId);
    assert.ok(cached);
    assert.equal(shouldShowChatHistorySkeleton(activeId, cached.session.id, true), false);
  }
  assert.equal(shouldShowChatHistorySkeleton('other', 'cool', true), true);
});

test('keeps no more than five histories and evicts the least recently visited session', () => {
  const cache = new Map();
  for (let i = 0; i < CHAT_HISTORY_CACHE_SIZE; i++) {
    rememberChatHistory(cache, history(String(i), []));
  }
  rememberChatHistory(cache, cache.get('0'));
  rememberChatHistory(cache, history('new', []));
  assert.equal(cache.size, 5);
  assert.equal(cache.has('0'), true);
  assert.equal(cache.has('1'), false);
});

test('merges a current page into a cached timeline without duplicate messages or gaps', () => {
  const original = Array.from({ length: 40 }, (_, i) => message(i));
  const latest = Array.from({ length: CHAT_HISTORY_PAGE_SIZE }, (_, i) => message(i + 12));
  assert.deepEqual(mergeSessionMessages(original, latest), [...original, message(40), message(41)]);
  const separate = Array.from({ length: CHAT_HISTORY_PAGE_SIZE }, (_, i) => message(i + 80));
  assert.deepEqual(mergeSessionMessages(original, separate), separate);
  assert.deepEqual(mergeSessionMessages(original, [message(80)]), [message(80)]);
});
