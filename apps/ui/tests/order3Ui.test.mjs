import assert from 'node:assert/strict';
import test from 'node:test';
import { describeBackupStatus } from '../src/lib/backupStatus.ts';
import { detectChatErrorMessage, summarizeError } from '../src/lib/errorSummary.ts';
import { describeRawSystemId, sanitizeRawSystemIds, splitTextWithRawIds } from '../src/lib/formatDisplay.ts';
import { extractToolTargetPath, normalizeToolSteps } from '../src/lib/toolCallMeta.ts';
import { describeVaultFile } from '../src/lib/vaultMeta.ts';

test('describeBackupStatus uses semantic red for failed/stale alerts and quiet gray with green dot for ok', () => {
  const failed = describeBackupStatus({
    last_status: 'failed',
    last_attempt_at: 1000,
    last_success_at: null,
    last_error: 'Secret audit blocked backup',
    consecutive_failures: 2,
    remote_configured: true,
    remote_label: 'origin',
    backup_repo_dir: '/tmp/repo',
    stale_alert: true,
    last_manifest: null,
  });
  assert.equal(failed.isAlert, true);
  assert.match(failed.toneClass, /--danger-soft/);
  assert.match(failed.toneClass, /--danger/);
  assert.equal(failed.showSuccessDot, undefined);

  const stale = describeBackupStatus({
    last_status: 'ok',
    last_attempt_at: 1000,
    last_success_at: 1000,
    last_error: null,
    consecutive_failures: 0,
    remote_configured: true,
    remote_label: 'origin',
    backup_repo_dir: '/tmp/repo',
    stale_alert: true,
    last_manifest: null,
  });
  assert.equal(stale.isAlert, true);
  assert.match(stale.toneClass, /--danger-soft/);
  assert.match(stale.toneClass, /--danger/);

  const ok = describeBackupStatus({
    last_status: 'ok',
    last_attempt_at: 1000,
    last_success_at: 1000,
    last_error: null,
    consecutive_failures: 0,
    remote_configured: true,
    remote_label: 'origin',
    backup_repo_dir: '/tmp/repo',
    stale_alert: false,
    last_manifest: null,
  });
  assert.equal(ok.isAlert, false);
  assert.equal(ok.showSuccessDot, true);
  assert.match(ok.toneClass, /--neutral-bg/);
});

test('summarizeError and detectChatErrorMessage localize AI_APICallError, auth_unavailable, and get_service_logs FORBIDDEN', () => {
  const authUnavailable = detectChatErrorMessage(
    '任务执行出错：AI_APICallError: auth_unavailable: no auth available for upstream channel'
  );
  assert.ok(authUnavailable);
  const authSummary = summarizeError(authUnavailable.raw, authUnavailable.fallback);
  assert.match(authSummary.summary, /上游模型服务暂无可用凭证/);
  assert.equal(authSummary.hasDetails, true);
  assert.match(authSummary.rawText, /auth_unavailable/);

  const forbiddenTool = summarizeError(
    'get_service_logs FORBIDDEN: unit "ssh.service" is not in allowed read-only units',
    '工具执行失败'
  );
  assert.match(forbiddenTool.summary, /权限不足/);
  assert.equal(forbiddenTool.hasDetails, true);
  assert.match(forbiddenTool.rawText, /FORBIDDEN/);
  assert.ok(detectChatErrorMessage('get_service_logs FORBIDDEN: unit not allowed'));
  assert.ok(detectChatErrorMessage('auth_unavailable: no auth available'));
  assert.equal(detectChatErrorMessage('get_service_logs 可以读取允许的日志。'), null);
  const withId = summarizeError('找不到会话 sess_mxmor48x_abc123', '任务失败');
  assert.doesNotMatch(withId.summary, /sess_/);
  assert.match(withId.rawText, /sess_mxmor48x_abc123/);

  const breaker = detectChatErrorMessage(
    '触发重复报错熔断（连续 3 次相同错误 `get_service_logs:FORBIDDEN: unit not allowed`），已中止任务并告警。'
  );
  assert.ok(breaker);
  const breakerSummary = summarizeError(breaker.raw, breaker.fallback);
  assert.match(breakerSummary.summary, /权限不足/);
  assert.match(breakerSummary.summary, /任务已中止/);
  assert.equal(breakerSummary.hasDetails, true);

  const plainChinese = summarizeError('请填写任务标题', '默认报错');
  assert.equal(plainChinese.summary, '请填写任务标题');
  assert.equal(plainChinese.hasDetails, false);

  assert.equal(detectChatErrorMessage('主人，今天服务器 CPU 很稳，只有 12%。'), null);
});

test('describeVaultFile provides Chinese display names for pet-daily-vibe and pet-promo-roast', () => {
  assert.equal(describeVaultFile('skills/pet/pet-daily-vibe.md').title, '抠抠日常切片技能');
  assert.equal(describeVaultFile('skills/pet/pet-promo-roast.md').title, '吐槽兼宣传软广技能');
  assert.equal(describeVaultFile('skills/pet-daily-vibe.md').title, '抠抠日常切片技能');
  assert.equal(describeVaultFile('skills/pet-promo-roast.md').title, '吐槽兼宣传软广技能');
});

test('raw session IDs and tool errors are sanitized for primary display while preserving details', () => {
  assert.equal(describeRawSystemId('sess_mxmor48x_abc123'), '会话编号');
  assert.equal(
    sanitizeRawSystemIds('已读取会话 sess_mxmor48x_abc123 的历史消息'),
    '已读取会话 会话编号 的历史消息'
  );
  const segments = splitTextWithRawIds('查看 sess_mxmor48x_abc123 详情');
  assert.deepEqual(segments, [
    { kind: 'text', value: '查看 ' },
    { kind: 'id', value: 'sess_mxmor48x_abc123' },
    { kind: 'text', value: ' 详情' },
  ]);

  assert.equal(
    extractToolTargetPath({
      tool: 'read_session',
      status: 'completed',
      summary: 'read sess_mxmor48x_abc123',
      input: { session_id: 'sess_mxmor48x_abc123' },
    }),
    '目标会话'
  );

  const normalized = normalizeToolSteps([
    {
      tool: 'get_service_logs',
      status: 'error',
      summary: 'FORBIDDEN: unit "ssh.service" is not allowed',
    },
  ]);
  assert.equal(normalized.steps[0]?.opName, '查服务日志');
  assert.match(normalized.steps[0]?.targetPath ?? '', /权限不足/);
  assert.doesNotMatch(normalized.steps[0]?.targetPath ?? '', /FORBIDDEN/);
  assert.match(normalized.steps[0]?.detail ?? '', /FORBIDDEN/);
});
