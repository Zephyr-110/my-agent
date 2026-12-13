import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveAvatarState,
  INITIAL_TURN_MACHINE_STATE,
  reduceTurnState,
} from '../src/lib/turnStateMachine.ts';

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

test('handles WAITING_APPROVAL and WAITING_CONTINUE state transitions accurately', () => {
  const running = taskStatus(INITIAL_TURN_MACHINE_STATE, 'RUNNING');
  const waitingApproval = taskStatus(running, 'WAITING_APPROVAL');
  assert.equal(waitingApproval.phase, 'waiting_approval');
  assert.equal(waitingApproval.turnHasUnresolvedApproval, true);
  assert.equal(waitingApproval.activeTaskId, taskId);

  // Even if COMPLETED arrives while an approval from this turn is unresolved, stay in waiting_approval
  const completedWithPending = taskStatus(waitingApproval, 'COMPLETED');
  assert.equal(completedWithPending.phase, 'waiting_approval');
  assert.equal(completedWithPending.turnHasUnresolvedApproval, true);

  // Syncing zero pending approvals returns machine to idle
  const resolved = reduceTurnState(completedWithPending, { type: 'approvals_synced', pendingCount: 0 });
  assert.equal(resolved.phase, 'idle');
  assert.equal(resolved.turnHasUnresolvedApproval, false);

  // WAITING_CONTINUE transitions cleanly back to idle with continue summary
  const running2 = taskStatus(INITIAL_TURN_MACHINE_STATE, 'RUNNING', 'task-continue');
  const waitingContinue = taskStatus(running2, 'WAITING_CONTINUE', 'task-continue');
  assert.equal(waitingContinue.phase, 'idle');
  assert.equal(waitingContinue.activeTaskId, null);
  assert.equal(waitingContinue.summaryText, '已达阶段轮次上限 · 等待点击继续');
});

test('resets back to idle cleanly after aborting active streaming, tool, or approval states', () => {
  const streaming = reduceTurnState(taskStatus(INITIAL_TURN_MACHINE_STATE, 'RUNNING'), {
    type: 'ws_event',
    event: { type: 'chat.delta', payload: { session_id: sessionId, task_id: taskId, delta_text: 'partial' } },
  });
  assert.equal(streaming.phase, 'streaming');

  const abortedFromStream = taskStatus(streaming, 'ABORTED');
  assert.equal(abortedFromStream.phase, 'idle');
  assert.equal(abortedFromStream.activeTaskId, null);
  assert.equal(abortedFromStream.turnHasUnresolvedApproval, false);
  assert.equal(
    deriveAvatarState(abortedFromStream, { pendingApprovalsCount: 0, isSleeping: false }),
    'idle'
  );

  const waiting = taskStatus(taskStatus(INITIAL_TURN_MACHINE_STATE, 'RUNNING', 'task-abort-apr'), 'WAITING_APPROVAL', 'task-abort-apr');
  const abortedFromApproval = taskStatus(waiting, 'ABORTED', 'task-abort-apr');
  assert.equal(abortedFromApproval.phase, 'idle');
  assert.equal(abortedFromApproval.activeTaskId, null);
  assert.equal(abortedFromApproval.turnHasUnresolvedApproval, false);
});

test('ignores subagent terminal/pause task.status on same parent session_id while main task is thinking, working, or streaming', () => {
  const thinking = reduceTurnState(INITIAL_TURN_MACHINE_STATE, {
    type: 'ws_event',
    event: {
      type: 'task.status',
      payload: {
        session_id: sessionId,
        task_id: 'main-task',
        status: 'RUNNING',
        step: 0,
        max_steps: 30,
        summary: 'Thinking',
      },
    },
  });
  assert.equal(thinking.phase, 'thinking');
  assert.equal(thinking.activeTaskId, 'main-task');

  const working = taskStatus(thinking, 'RUNNING', 'main-task');
  assert.equal(working.phase, 'working');
  assert.equal(working.activeTaskId, 'main-task');

  const streaming = reduceTurnState(working, {
    type: 'ws_event',
    event: {
      type: 'chat.delta',
      payload: { session_id: sessionId, task_id: 'main-task', delta_text: '主回复输出中…' },
    },
  });
  assert.equal(streaming.phase, 'streaming');

  for (const activeState of [thinking, working, streaming]) {
    for (const subStatus of ['COMPLETED', 'FAILED', 'ABORTED', 'WAITING_CONTINUE', 'WAITING_APPROVAL']) {
      const next = taskStatus(activeState, subStatus, 'subagent-task-99');
      assert.equal(
        next,
        activeState,
        `subagent ${subStatus} on same session_id must not disturb parent ${activeState.phase} state`
      );
      assert.equal(next.activeTaskId, 'main-task');
    }
  }

  // Only the main task's own terminal status clears the active turn
  const mainDone = taskStatus(working, 'COMPLETED', 'main-task');
  assert.equal(mainDone.phase, 'idle');
  assert.equal(mainDone.activeTaskId, null);
  assert.equal(mainDone.lastFinishedTaskId, 'main-task');
});

test('a shell event cannot borrow the active session of another task', () => {
  const running = taskStatus(INITIAL_TURN_MACHINE_STATE, 'PENDING');
  const shell = (task_id) => ({ type: 'ws_event', event: { type: 'ops.shell_output', payload: { task_id } } });
  assert.equal(reduceTurnState(running, shell('other-task')), running);
  assert.equal(reduceTurnState(running, shell(taskId)).phase, 'working');
});
