import assert from 'node:assert/strict';
import test from 'node:test';
import {
  describeTaskStatus,
  formatShortTaskId,
  formatTaskDuration,
  formatTaskModeLabel,
  formatTaskTokens,
  isAbortableTaskStatus,
  resolveTaskSummaryText,
} from '../src/lib/opsTasks.ts';

test('identifies abortable vs terminal task statuses accurately', () => {
  for (const status of ['PENDING', 'RUNNING', 'WAITING_APPROVAL', 'WAITING_CONTINUE']) {
    assert.equal(isAbortableTaskStatus(status), true, `${status} should be abortable`);
  }
  for (const status of ['COMPLETED', 'FAILED', 'ABORTED']) {
    assert.equal(isAbortableTaskStatus(status), false, `${status} should not be abortable`);
  }
});

test('formats short task IDs, durations, and token totals with clean empty fallbacks', () => {
  assert.equal(formatShortTaskId('tsk_short'), 'tsk_short');
  assert.equal(formatShortTaskId('tsk_1234567890abcdef'), 'tsk_12345678…');

  assert.equal(formatTaskDuration(null), '—');
  assert.equal(formatTaskDuration(undefined), '—');
  assert.equal(formatTaskDuration(-5), '—');
  assert.equal(formatTaskDuration(420), '420ms');
  assert.equal(formatTaskDuration(1450), '1.5s');
  assert.equal(formatTaskDuration(125_000), '2m 5s');

  assert.deepEqual(formatTaskTokens(null, null), { label: '—' });
  assert.deepEqual(formatTaskTokens(undefined, undefined), { label: '—' });
  assert.deepEqual(formatTaskTokens(205, 75), {
    label: '280 (205+75)',
    title: '输入 205 + 输出 75',
  });
  assert.deepEqual(formatTaskTokens(1200, null), {
    label: '1,200 (1200+0)',
    title: '输入 1,200 + 输出 0',
  });
});

test('maps mode labels, status badges, and summary fallback text cleanly', () => {
  assert.equal(formatTaskModeLabel('ops'), 'ops');
  assert.equal(formatTaskModeLabel('pet_social'), 'pet');
  assert.equal(describeTaskStatus('RUNNING').label, '运行中');
  assert.equal(describeTaskStatus('ABORTED').label, '已中止');
  assert.equal(
    resolveTaskSummaryText({ result_summary: '磁盘巡检正常', goal: '巡检磁盘' }),
    '磁盘巡检正常'
  );
  assert.equal(
    resolveTaskSummaryText({ result_summary: null, goal: '巡检磁盘' }),
    '巡检磁盘'
  );
});
