import assert from 'node:assert/strict';
import test from 'node:test';
import {
  promoteOptimisticToPersisted,
  reconcileOptimisticWithPersisted,
} from '../src/lib/optimisticMessages.ts';

function makeAttachment(id) {
  return {
    id,
    kind: 'image',
    name: `${id}.png`,
    mime_type: 'image/png',
    size_bytes: 128,
    path: `${id}.png`,
    url: `/api/uploads/${id}`,
    created_at: 1_700_000_000_000,
  };
}

function makeOptimistic(overrides = {}) {
  return {
    localId: 'opt_1',
    sessionId: 'sess_main',
    content: 'hello world',
    attachments: [],
    createdAt: 1_700_000_000_000,
    status: 'sending',
    ...overrides,
  };
}

function makePersisted(overrides = {}) {
  return {
    id: 'msg_1',
    session_id: 'sess_main',
    role: 'user',
    content: 'hello world',
    tool_calls: null,
    attachments: [],
    is_compacted: false,
    created_at: 1_700_000_001_000,
    ...overrides,
  };
}

test('promoteOptimisticToPersisted maps all MessageDto fields accurately', () => {
  const att = makeAttachment('upl_1');
  const opt = makeOptimistic({
    localId: 'opt_42',
    sessionId: 'sess_pet',
    content: '晚安抠抠',
    attachments: [att],
    createdAt: 1_700_000_123_456,
  });

  const persisted = promoteOptimisticToPersisted(opt, 'msg_server_99');
  assert.deepEqual(persisted, {
    id: 'msg_server_99',
    session_id: 'sess_pet',
    role: 'user',
    content: '晚安抠抠',
    tool_calls: null,
    attachments: [att],
    is_compacted: false,
    created_at: 1_700_000_123_456,
  });
});

test('reconcileOptimisticWithPersisted removes matched sending bubble while keeping unmatched and other sessions', () => {
  const matched = makeOptimistic({ localId: 'opt_match', content: 'ping', createdAt: 1_000_000 });
  const unmatched = makeOptimistic({ localId: 'opt_pending', content: 'still flying', createdAt: 1_000_500 });
  const otherSession = makeOptimistic({
    localId: 'opt_other_sess',
    sessionId: 'sess_pet',
    content: 'ping',
    createdAt: 1_000_000,
  });

  const server = [
    makePersisted({ id: 'msg_srv_1', content: 'ping', created_at: 1_002_000 }),
    makePersisted({ id: 'msg_srv_2', role: 'assistant', content: 'still flying', created_at: 1_000_600 }),
  ];

  const remaining = reconcileOptimisticWithPersisted([matched, unmatched, otherSession], server, 'sess_main');
  assert.deepEqual(
    remaining.map((m) => m.localId),
    ['opt_pending', 'opt_other_sess']
  );
});

test('reconcileOptimisticWithPersisted always preserves failed bubbles even when server has identical content', () => {
  const failed = makeOptimistic({
    localId: 'opt_failed',
    content: 'retry me',
    createdAt: 2_000_000,
    status: 'failed',
    error: 'Network error',
  });
  const server = [
    makePersisted({ id: 'msg_srv_dup', content: 'retry me', created_at: 2_000_100 }),
  ];

  const remaining = reconcileOptimisticWithPersisted([failed], server, 'sess_main');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]?.localId, 'opt_failed');
  assert.equal(remaining[0]?.status, 'failed');
});

test('reconcileOptimisticWithPersisted matches concurrent sends by attachment signature and time window without double-claiming', () => {
  const a1 = makeAttachment('upl_a');
  const a2 = makeAttachment('upl_b');
  const baseTs = 5_000_000;

  // Two identical concurrent sends with attachments in different order; server persisted only ONE so far
  const firstWithAtt = makeOptimistic({
    localId: 'opt_att_1',
    content: 'check images',
    attachments: [a2, a1],
    createdAt: baseTs,
  });
  const secondWithAtt = makeOptimistic({
    localId: 'opt_att_2',
    content: 'check images',
    attachments: [a1, a2],
    createdAt: baseTs + 500,
  });
  // Different attachment signature must not match
  const diffAtt = makeOptimistic({
    localId: 'opt_att_diff',
    content: 'check images',
    attachments: [a1],
    createdAt: baseTs,
  });
  // Outside the 120_000ms window must not match
  const outsideWindow = makeOptimistic({
    localId: 'opt_stale_time',
    content: 'check images',
    attachments: [a1, a2],
    createdAt: baseTs + 120_001,
  });

  const server = [
    makePersisted({
      id: 'msg_srv_att',
      content: 'check images',
      attachments: [a1, a2],
      created_at: baseTs,
    }),
  ];

  const remaining = reconcileOptimisticWithPersisted(
    [firstWithAtt, secondWithAtt, diffAtt, outsideWindow],
    server,
    'sess_main'
  );
  // Only firstWithAtt claims msg_srv_att; secondWithAtt must stay because server message cannot be claimed twice
  assert.deepEqual(
    remaining.map((m) => m.localId),
    ['opt_att_2', 'opt_att_diff', 'opt_stale_time']
  );
});
