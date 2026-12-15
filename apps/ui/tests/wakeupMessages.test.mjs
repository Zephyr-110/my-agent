import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileOptimisticWithPersisted } from '../src/lib/optimisticMessages.ts';
import {
  filterVisibleChatMessages,
  findRetryPromptForMessage,
  isWakeupMessage,
} from '../src/lib/wakeupMessages.ts';

function makeMsg(overrides = {}) {
  return {
    id: 'msg_1',
    session_id: 'sess_main',
    role: 'user',
    content: '你好',
    tool_calls: null,
    attachments: [],
    is_compacted: false,
    created_at: 1_700_000_000_000,
    ...overrides,
  };
}

test('isWakeupMessage matches structured scheduled_task and heartbeat source markers regardless of content', () => {
  assert.equal(
    isWakeupMessage(makeMsg({ source: 'scheduled_task', content: '提醒主人喝一杯温水' })),
    true
  );
  assert.equal(
    isWakeupMessage(makeMsg({ source: 'heartbeat', content: '执行例行检查' })),
    true
  );
  assert.equal(
    isWakeupMessage(makeMsg({ role: 'system', source: 'heartbeat', content: '系统唤醒' })),
    true
  );
});

test('isWakeupMessage filters legacy historical wake-up messages by content markers without hiding normal user/assistant messages', () => {
  // Legacy bracketed wake-up prompts (without source field)
  for (const content of [
    '[定时任务] 检查磁盘空间',
    '[定时提醒:早安] 提醒主人喝水',
    '[系统唤醒] 开始夜间巡检',
    '[唤醒] 定时巡检',
    '[Heartbeat] 检查服务状态',
    '[scheduled_task] run backup check',
    '请按 HEARTBEAT.md 推进以下未完成的跨天事项并汇报进展：\n- [ ] 检查日志',
    '2C4G 宿主机指标越界：CPU 92.0% >= 85%。请只读排查当前高占用进程并给出处置建议，不要擅自执行高危操作。',
  ]) {
    assert.equal(isWakeupMessage(makeMsg({ role: 'user', content })), true, `user: ${content}`);
    assert.equal(isWakeupMessage(makeMsg({ role: 'system', content })), true, `system: ${content}`);
  }

  // Explicit human source='user' must NEVER be hidden even if user pastes a tag prefix
  assert.equal(
    isWakeupMessage(makeMsg({ role: 'user', source: 'user', content: '[定时任务] 帮我查一下' })),
    false
  );

  // Assistant messages are never wake-up prompts even when referencing tags or subagent reports
  assert.equal(
    isWakeupMessage(makeMsg({ role: 'assistant', content: '[定时任务] 已帮你建好啦！' })),
    false
  );
  assert.equal(
    isWakeupMessage(makeMsg({ role: 'assistant', content: '[后台任务 tsk_1 (COMPLETED)]\n已完成' })),
    false
  );

  // Ordinary human & system messages stay visible
  assert.equal(isWakeupMessage(makeMsg({ role: 'user', content: '明天提醒我喝水' })), false);
  assert.equal(isWakeupMessage(makeMsg({ role: 'system', content: '普通系统通知' })), false);
});

test('filterVisibleChatMessages removes tagged and historical wake-up prompts from rendered chat list while preserving order', () => {
  const raw = [
    makeMsg({ id: 'm1', role: 'user', source: 'user', content: '早上好' }),
    makeMsg({ id: 'm2', role: 'assistant', content: '早安！' }),
    makeMsg({ id: 'm3', role: 'user', source: 'scheduled_task', content: '提醒主人喝水' }),
    makeMsg({ id: 'm4', role: 'assistant', content: '主人记得喝一杯温水哦～' }),
    makeMsg({
      id: 'm5',
      role: 'user',
      content: '请按 HEARTBEAT.md 推进以下未完成的跨天事项并汇报进展：\n- [ ] 检查备份',
    }),
    makeMsg({ id: 'm6', role: 'assistant', content: '备份检查完成，一切正常。' }),
    makeMsg({ id: 'm7', role: 'user', content: '[系统唤醒] 晚间汇总' }),
    makeMsg({ id: 'm8', role: 'assistant', content: '今日一切平稳。' }),
  ];

  const visible = filterVisibleChatMessages(raw);
  assert.deepEqual(
    visible.map((m) => m.id),
    ['m1', 'm2', 'm4', 'm6', 'm8']
  );
  // Original array is never mutated
  assert.equal(raw.length, 8);
});

test('findRetryPromptForMessage returns null when assistant replied to a wake-up prompt', () => {
  const raw = [
    makeMsg({ id: 'u1', role: 'user', source: 'user', content: '看看磁盘' }),
    makeMsg({ id: 'a1', role: 'assistant', content: '磁盘剩余 60%' }),
    makeMsg({ id: 'w1', role: 'user', source: 'scheduled_task', content: '定时巡检内存' }),
    makeMsg({ id: 'a2', role: 'assistant', content: '内存正常' }),
    makeMsg({ id: 'u2', role: 'user', content: '谢谢' }),
    makeMsg({ id: 'a3', role: 'assistant', content: '不客气' }),
  ];

  assert.equal(findRetryPromptForMessage(raw, 'a1'), '看看磁盘');
  assert.equal(findRetryPromptForMessage(raw, 'a2'), null);
  assert.equal(findRetryPromptForMessage(raw, 'a3'), '谢谢');
});

test('reconcileOptimisticWithPersisted ignores wake-up messages when matching pending user sends', () => {
  const optimistic = [
    {
      localId: 'opt_1',
      sessionId: 'sess_main',
      content: '检查磁盘',
      attachments: [],
      createdAt: 1_700_000_000_000,
      status: 'sending',
    },
  ];
  const persisted = [
    makeMsg({
      id: 'msg_wakeup',
      role: 'user',
      source: 'scheduled_task',
      content: '检查磁盘',
      created_at: 1_700_000_000_500,
    }),
  ];

  const remaining = reconcileOptimisticWithPersisted(optimistic, persisted, 'sess_main');
  assert.deepEqual(
    remaining.map((m) => m.localId),
    ['opt_1']
  );
});
