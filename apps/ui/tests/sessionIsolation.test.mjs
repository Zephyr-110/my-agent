import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSessionScope,
  filterSessionsForChatMode,
  findPreferredSessionForMode,
  findSessionAfterDeletion,
  isDefaultSession,
  isSessionInChatMode,
  resolveChatSessionPresentation,
  resolveSessionTarget,
  sessionKindToChatMode,
  sessionKindToPersona,
  updateSessionDraft,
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

test('deleting the current chat returns to the same persona’s default session', () => {
  const sessions = [
    ...SAMPLE_SESSIONS,
    { id: 'legacy-default', kind: 'main', is_default: true },
    { id: 'sess_pet', kind: 'pet' },
  ];
  assert.equal(findSessionAfterDeletion(sessions, { id: 's-hb', kind: 'heartbeat' })?.id, 'legacy-default');
  assert.equal(findSessionAfterDeletion(sessions, { id: 's-pet-1', kind: 'pet' })?.id, 'sess_pet');
  assert.equal(isDefaultSession(sessions[0]), false);
  assert.equal(isDefaultSession(sessions.at(-1)), true);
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

test('drafts follow the session ID, including edits and clearing after send', () => {
  const first = updateSessionDraft(new Map(), 'ops-1', 'one');
  assert.equal(first.has('ops-2'), false);
  let drafts = updateSessionDraft(first, 'ops-2', 'two');
  drafts = updateSessionDraft(drafts, 'pet', 'hello');
  drafts = updateSessionDraft(drafts, 'ops-1', (text) => `/shell ${text}`);
  assert.equal(drafts.get('ops-1'), '/shell one');
  assert.equal(first.get('ops-1'), 'one');
  drafts = updateSessionDraft(drafts, 'ops-2', '');
  assert.equal(drafts.has('ops-2'), false);
  assert.equal(drafts.get('pet'), 'hello');
  assert.equal(drafts.get('ops-1'), '/shell one');
});

const delta = (session_id, delta_text) => ({
  type: 'chat.delta', payload: { session_id, task_id: `task-${session_id}`, delta_text },
});
const shell = (task_id) => ({ type: 'ops.shell_output', payload: { task_id, chunk: 'output' } });

test('switching isolates streams before history resolves, after failure and on a return visit', () => {
  const first = createSessionScope('s-main');
  first.acceptEvent(delta('s-main', 'old response'), true);
  const pet = createSessionScope('s-pet-1');
  assert.equal(pet.streamText, '');
  assert.equal(pet.acceptEvent(delta('s-main', 'late'), false), false);
  assert.equal(pet.acceptEvent({ type: 'chat.tool_call', payload: { session_id: 's-main' } }, false), false);
  pet.acceptEvent(delta('s-pet-1', 'new'), false);
  const transition = {
    activeId: pet.sessionId, sessions: SAMPLE_SESSIONS, loadedSession: SAMPLE_SESSIONS[0], chatMode: 'pet',
  };
  assert.equal(resolveChatSessionPresentation({ ...transition, failedSessionId: null }).isSessionPending, true);
  assert.equal(resolveChatSessionPresentation({ ...transition, failedSessionId: pet.sessionId }).isSessionPending, false);
  assert.equal(pet.streamText, 'new');
  const returning = createSessionScope('s-main');
  first.acceptEvent(delta('s-main', 'late'), true);
  assert.equal(returning.streamText, '');
  assert.equal(returning.acceptEvent(shell('task-s-main'), true), false);
});

test('shell output requires a live task in this ops session, not just an ops persona', () => {
  const scope = createSessionScope('a');
  scope.syncTasks([
    { id: 'one', session_id: 'a', status: 'RUNNING' },
    { id: 'other', session_id: 'b', status: 'RUNNING' },
    { id: 'done', session_id: 'a', status: 'COMPLETED' },
  ]);
  assert.equal(scope.acceptEvent(shell('one'), true), true);
  assert.equal(scope.acceptEvent(shell('one'), false), false);
  for (const id of ['other', 'done', 'direct']) assert.equal(scope.acceptEvent(shell(id), true), false);
  const status = (session_id, status) => ({ type: 'task.status', payload: { task_id: 'two', session_id, status } });
  scope.acceptEvent(status('b', 'RUNNING'), true);
  assert.equal(scope.acceptEvent(shell('two'), true), false);
  scope.acceptEvent(status('a', 'RUNNING'), true);
  assert.equal(scope.acceptEvent(shell('two'), true), true);
  scope.acceptEvent(status('a', 'COMPLETED'), true);
  assert.equal(scope.acceptEvent(shell('two'), true), false);
  assert.equal(scope.acceptEvent(shell('one'), true), true);
});
