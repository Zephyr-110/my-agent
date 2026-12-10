import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterSessionsForChatMode,
  findPreferredSessionForMode,
  isSessionInChatMode,
  resolveChatSessionPresentation,
  resolveSessionTarget,
  sessionKindToChatMode,
  sessionKindToPersona,
} from '../src/lib/sessionIsolation.ts';

const SAMPLE_SESSIONS = [
  { id: 's-main', kind: 'main' },
  { id: 's-pet-1', kind: 'pet' },
  { id: 's-sub', kind: 'subagent' },
  { id: 's-hb', kind: 'heartbeat' },
  { id: 's-pet-2', kind: 'pet' },
];

test('filterSessionsForChatMode isolates pet vs non-pet sessions strictly', () => {
  const opsList = filterSessionsForChatMode(SAMPLE_SESSIONS, 'main');
  assert.deepEqual(
    opsList.map((s) => s.id),
    ['s-main', 's-sub', 's-hb']
  );
  assert.equal(
    opsList.some((s) => s.kind === 'pet'),
    false
  );

  const petList = filterSessionsForChatMode(SAMPLE_SESSIONS, 'pet');
  assert.deepEqual(
    petList.map((s) => s.id),
    ['s-pet-1', 's-pet-2']
  );
  assert.equal(
    petList.every((s) => s.kind === 'pet'),
    true
  );
});

test('sessionKindToPersona always prioritizes explicit session kind over fallback mode', () => {
  assert.equal(sessionKindToPersona('pet', 'main'), 'pet');
  assert.equal(sessionKindToPersona('main', 'pet'), 'ops');
  assert.equal(sessionKindToPersona('subagent', 'pet'), 'ops');
  assert.equal(sessionKindToPersona('heartbeat', 'pet'), 'ops');
  assert.equal(sessionKindToPersona(undefined, 'pet'), 'pet');
  assert.equal(sessionKindToPersona(undefined, 'main'), 'ops');
});

test('sessionKindToChatMode and findPreferredSessionForMode resolve target mode cleanly', () => {
  assert.equal(sessionKindToChatMode('pet'), 'pet');
  assert.equal(sessionKindToChatMode('main'), 'main');
  assert.equal(sessionKindToChatMode('subagent'), 'main');
  assert.equal(sessionKindToChatMode('heartbeat'), 'main');

  assert.equal(findPreferredSessionForMode(SAMPLE_SESSIONS, 'pet')?.id, 's-pet-1');
  assert.equal(findPreferredSessionForMode(SAMPLE_SESSIONS, 'main')?.id, 's-main');
  assert.equal(
    findPreferredSessionForMode(
      [
        { id: 's-pet-1', kind: 'pet' },
        { id: 's-sub', kind: 'subagent' },
      ],
      'main'
    )?.id,
    's-sub'
  );
  assert.equal(isSessionInChatMode({ kind: 'subagent' }, 'main'), true);
  assert.equal(isSessionInChatMode({ kind: 'subagent' }, 'pet'), false);
});

test('resolveSessionTarget and resolveChatSessionPresentation guard cross-mode frames', () => {
  const target = resolveSessionTarget(SAMPLE_SESSIONS, 's-pet-1');
  assert.deepEqual(target, { session: { id: 's-pet-1', kind: 'pet' }, mode: 'pet', theme: 'pet' });
  assert.equal(resolveSessionTarget(SAMPLE_SESSIONS, 'missing'), null);

  // Stale loaded session while activeId changed -> pending skeleton prevents wrong-face flash
  const switching = resolveChatSessionPresentation({
    activeId: 's-pet-1',
    sessions: SAMPLE_SESSIONS,
    loadedSession: { id: 's-main', kind: 'main' },
    failedSessionId: null,
    chatMode: 'pet',
  });
  assert.equal(switching.sessionPersona, 'pet');
  assert.equal(switching.isSessionPending, true);

  // Stale mismatched chatMode vs activeSession kind -> pending until App mode reconciles
  const mismatched = resolveChatSessionPresentation({
    activeId: 's-pet-1',
    sessions: SAMPLE_SESSIONS,
    loadedSession: { id: 's-pet-1', kind: 'pet' },
    failedSessionId: null,
    chatMode: 'main',
  });
  assert.equal(mismatched.sessionPersona, 'pet');
  assert.equal(mismatched.isOpsSession, false);
  assert.equal(mismatched.isSessionPending, true);

  // Aligned & loaded -> ready immediately with exact session persona
  const ready = resolveChatSessionPresentation({
    activeId: 's-sub',
    sessions: SAMPLE_SESSIONS,
    loadedSession: { id: 's-sub', kind: 'subagent' },
    failedSessionId: null,
    chatMode: 'main',
  });
  assert.equal(ready.sessionPersona, 'ops');
  assert.equal(ready.isOpsSession, true);
  assert.equal(ready.isSessionPending, false);
});
