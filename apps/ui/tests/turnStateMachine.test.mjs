import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_TURN_MACHINE_STATE, reduceTurnState } from '../src/lib/turnStateMachine.ts';

const sessionId = 'chat-session';
const taskId = 'chat-task';

function taskStatus(state, status, id = taskId) {
  return reduceTurnState(state, {
    type: 'ws_event',
    event: {
      type: 'task.status',
      payload: { session_id: sessionId, task_id: id, status, step: 1, max_steps: 30, summary: '' },
    },
  });
}

for (const [status, phase] of [
  ['COMPLETED', 'idle'], ['ABORTED', 'idle'], ['FAILED', 'error'],
]) {
  test(`${status} clears the working phase even with a late delta or stale running snapshot`, () => {
    const running = taskStatus(INITIAL_TURN_MACHINE_STATE, 'RUNNING');
    assert.equal(running.phase, 'working');
    const finished = taskStatus(running, status);
    assert.equal(finished.phase, phase);
    assert.equal(finished.activeTaskId, null);
    assert.equal(reduceTurnState(finished, {
      type: 'ws_event',
      event: { type: 'chat.delta', payload: { session_id: sessionId, task_id: taskId, delta_text: 'late' } },
    }), finished);
    assert.equal(reduceTurnState(finished, {
      type: 'session_task_synced', sessionId, task: { id: taskId, status: 'RUNNING', step_count: 1 },
    }), finished);
  });
}

test('a different task finishing leaves the active task working', () => {
  const running = taskStatus(INITIAL_TURN_MACHINE_STATE, 'RUNNING');
  assert.equal(taskStatus(running, 'COMPLETED', 'background-task'), running);
});

test('an explicit restart allows the same task to stream again', () => {
  const aborted = taskStatus(taskStatus(INITIAL_TURN_MACHINE_STATE, 'RUNNING'), 'ABORTED');
  const restarted = taskStatus(aborted, 'PENDING');
  const streaming = reduceTurnState(restarted, {
    type: 'ws_event',
    event: { type: 'chat.delta', payload: { session_id: sessionId, task_id: taskId, delta_text: 'resumed' } },
  });
  assert.equal(streaming.phase, 'streaming');
});

test('an empty refreshed task snapshot clears only the matching session turn', () => {
  const running = taskStatus(INITIAL_TURN_MACHINE_STATE, 'RUNNING');
  assert.equal(reduceTurnState(running, {
    type: 'session_task_synced', sessionId: 'other-session', task: null,
  }), running);
  assert.equal(reduceTurnState(running, {
    type: 'session_task_synced', sessionId, task: null,
  }).phase, 'idle');
});
