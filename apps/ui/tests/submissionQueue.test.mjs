import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDeepLink } from '../src/lib/routes.ts';
import {
  resolveApprovalDeliverer,
  resolveSubmissionCopy,
  sortPendingApprovalsForDelivery,
} from '../src/lib/submissionQueue.ts';

test('sortPendingApprovalsForDelivery orders L3 first then created_at ASC and excludes decided items', () => {
  const queue = sortPendingApprovalsForDelivery([
    { id: 'l2-early', status: 'PENDING', risk_level: 'L2', category: 'social_promo', title: 't1', payload: {}, params_sha256: null, task_id: null, decision_note: null, created_at: 100, decided_at: null },
    { id: 'l3-done', status: 'APPROVED', risk_level: 'L3', category: 'ops_shell', title: 't2', payload: {}, params_sha256: null, task_id: null, decision_note: null, created_at: 50, decided_at: 60 },
    { id: 'l3-late', status: 'PENDING', risk_level: 'L3', category: 'ops_shell', title: 't3', payload: {}, params_sha256: null, task_id: null, decision_note: null, created_at: 300, decided_at: null },
    { id: 'l3-early', status: 'PENDING', risk_level: 'L3', category: 'ops_shell', title: 't4', payload: {}, params_sha256: null, task_id: null, decision_note: null, created_at: 200, decided_at: null },
    { id: 'l2-late', status: 'PENDING', risk_level: 'L2', category: 'social_reply', title: 't5', payload: {}, params_sha256: null, task_id: null, decision_note: null, created_at: 400, decided_at: null },
  ]);
  assert.deepEqual(
    queue.map((a) => a.id),
    ['l3-early', 'l3-late', 'l2-early', 'l2-late']
  );
});

test('resolveSubmissionCopy enforces persona attribution and gracefully degrades missing suggestion/summary', () => {
  const petLegacy = resolveSubmissionCopy({
    id: 'a1',
    status: 'PENDING',
    risk_level: 'L2',
    category: 'social_promo',
    title: '宠物吐槽软广 (X)',
    summary: null,
    suggestion: null,
    payload: { platform: 'x', text: '抠抠来营业啦' },
    params_sha256: null,
    task_id: null,
    decision_note: null,
    created_at: 100,
    decided_at: null,
  });
  assert.equal(resolveApprovalDeliverer({ category: 'social_promo' }), 'pet');
  assert.equal(petLegacy.deliverer, 'pet');
  assert.equal(petLegacy.delivererName, '抠抠');
  assert.ok(petLegacy.summary.length > 0);
  assert.ok(petLegacy.suggestion.length > 0);
  assert.equal(petLegacy.rawText, '抠抠来营业啦');

  const opsRich = resolveSubmissionCopy({
    id: 'a2',
    status: 'PENDING',
    risk_level: 'L3',
    category: 'ops_shell',
    title: 'L3 命令',
    summary: '准备重启 Caddy',
    suggestion: '确认无长连接后再批。',
    payload: { command: 'systemctl restart caddy' },
    params_sha256: null,
    task_id: null,
    decision_note: null,
    created_at: 200,
    decided_at: null,
  });
  assert.equal(opsRich.deliverer, 'ops');
  assert.equal(opsRich.delivererName, '酷酷');
  assert.equal(opsRich.summary, '准备重启 Caddy');
  assert.equal(opsRich.suggestion, '确认无长连接后再批。');
  assert.equal(opsRich.isCommand, true);
});

test('parseDeepLink maps legacy and Cut 1 IA routes cleanly without 404s', () => {
  assert.deepEqual(parseDeepLink('/approvals/apr_123'), {
    tab: 'home',
    approvalId: 'apr_123',
    instantApproval: true,
  });
  assert.equal(parseDeepLink('/approvals').tab, 'console');
  assert.equal(parseDeepLink('/approvals').consoleSection, 'approvals');
  assert.equal(parseDeepLink('/memory').tab, 'memory');
  assert.equal(parseDeepLink('/ops#audit').tab, 'console');
  assert.equal(parseDeepLink('/ops#audit').consoleSection, 'ops');
  assert.equal(parseDeepLink('/ops#audit').opsAnchor, 'health');
  assert.equal(parseDeepLink('/vault?tab=skills').tab, 'console');
  assert.equal(parseDeepLink('/vault?tab=skills').consoleSection, 'skills');
  assert.equal(parseDeepLink('/settings/appearance').tab, 'console');
  assert.equal(parseDeepLink('/settings/appearance').consoleSection, 'settings');
  assert.equal(parseDeepLink('/settings/appearance').settingsSection, 'appearance');
  assert.equal(parseDeepLink('/vault/pet').tab, 'home');
  assert.equal(parseDeepLink('/vault/pet').redirectPath, '/');
  assert.equal(parseDeepLink('/pet?tab=reviews&draft=old-post').tab, 'home');
  assert.equal(parseDeepLink('/pet?tab=reviews&draft=old-post').redirectPath, '/');
});
