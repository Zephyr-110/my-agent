import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCanonicalPath, parseDeepLink } from '../src/lib/routes.ts';

test('console links keep their original target through URL normalization', () => {
  const links = [
    ['/console/ops?anchor=snapshots', '/ops#snapshots', 'opsAnchor', 'snapshots'],
    ['/console/skills?file=skills%2Fpet%2Fkoukou-voice.md', '/vault?tab=skills&file=skills%2Fpet%2Fkoukou-voice.md', 'vaultFilePath', 'skills/pet/koukou-voice.md'],
    ['/console/approvals?approval=apr_123', '/approvals?approval=apr_123', 'approvalId', 'apr_123'],
  ];
  for (const [source, canonical, field, expected] of links) {
    assert.equal(buildCanonicalPath(parseDeepLink(source)), canonical);
    assert.equal(parseDeepLink(canonical)[field], expected);
  }
});

test('parses /memory and /memory/prose into foreground memory tab', () => {
  assert.deepEqual(parseDeepLink('/memory'), { tab: 'memory', approvalId: null });
  assert.deepEqual(parseDeepLink('/memory/prose'), { tab: 'memory', approvalId: null });
  assert.deepEqual(parseDeepLink('/memory/prose/'), { tab: 'memory', approvalId: null });
});

test('parses /approvals/:id with instantApproval and /approvals into console approval history', () => {
  assert.deepEqual(parseDeepLink('/approvals/apr_abc%20123'), {
    tab: 'home',
    approvalId: 'apr_abc 123',
    instantApproval: true,
  });
  assert.deepEqual(parseDeepLink('/approvals'), {
    tab: 'console',
    consoleSection: 'approvals',
    approvalId: null,
  });
});

test('redirects legacy /pet and /vault/pet paths to home /', () => {
  assert.deepEqual(parseDeepLink('/pet'), {
    tab: 'home',
    approvalId: null,
    redirectPath: '/',
  });
  assert.deepEqual(parseDeepLink('/pet/drafts'), {
    tab: 'home',
    approvalId: null,
    redirectPath: '/',
  });
  assert.deepEqual(parseDeepLink('/vault/pet'), {
    tab: 'home',
    approvalId: null,
    redirectPath: '/',
  });
  assert.deepEqual(parseDeepLink('/vault/pet/drafts'), {
    tab: 'home',
    approvalId: null,
    redirectPath: '/',
  });
  assert.deepEqual(parseDeepLink('/vault?tab=pet'), {
    tab: 'home',
    approvalId: null,
    redirectPath: '/',
  });
});

test('normalizes /console?section=ops#audit anchor to health', () => {
  const parsed = parseDeepLink('/console?section=ops#audit');
  assert.equal(parsed.tab, 'console');
  assert.equal(parsed.consoleSection, 'ops');
  assert.equal(parsed.opsAnchor, 'health');

  const opsAudit = parseDeepLink('/ops#audit');
  assert.equal(opsAudit.tab, 'console');
  assert.equal(opsAudit.consoleSection, 'ops');
  assert.equal(opsAudit.opsAnchor, 'health');
});

test('falls back safely on invalid console section and settingsSection values', () => {
  const badConsole = parseDeepLink('/console/nonexistent?section=invalid&settingsSection=bogus');
  assert.equal(badConsole.tab, 'console');
  assert.equal(badConsole.consoleSection, 'ops');
  assert.equal(badConsole.settingsSection, undefined);

  const badSettings = parseDeepLink('/settings/unknown?section=also-invalid');
  assert.equal(badSettings.tab, 'console');
  assert.equal(badSettings.consoleSection, 'settings');
  assert.equal(badSettings.settingsSection, undefined);
});

test('buildCanonicalPath round-trips consistently through parseDeepLink', () => {
  const cases = [
    {
      input: { tab: 'home' },
      expectedPath: '/',
      expected: { tab: 'home', approvalId: null },
    },
    {
      input: { tab: 'home', approvalId: 'apr_9001' },
      expectedPath: '/approvals/apr_9001',
      expected: { tab: 'home', approvalId: 'apr_9001', instantApproval: true },
    },
    {
      input: { tab: 'memory' },
      expectedPath: '/memory',
      expected: { tab: 'memory', approvalId: null },
    },
    {
      input: { tab: 'console', consoleSection: 'ops' },
      expectedPath: '/ops',
      expected: { tab: 'console', consoleSection: 'ops', approvalId: null },
    },
    {
      input: { tab: 'console', consoleSection: 'approvals' },
      expectedPath: '/approvals',
      expected: { tab: 'console', consoleSection: 'approvals', approvalId: null },
    },
    {
      input: { tab: 'console', consoleSection: 'vault' },
      expectedPath: '/vault',
      expected: { tab: 'console', consoleSection: 'vault', vaultSubTab: 'vault', approvalId: null },
    },
    {
      input: { tab: 'console', consoleSection: 'skills' },
      expectedPath: '/vault?tab=skills',
      expected: { tab: 'console', consoleSection: 'skills', vaultSubTab: 'skills', approvalId: null },
    },
    {
      input: { tab: 'console', consoleSection: 'backup' },
      expectedPath: '/vault?tab=backup',
      expected: { tab: 'console', consoleSection: 'backup', vaultSubTab: 'backup', approvalId: null },
    },
    {
      input: { tab: 'console', consoleSection: 'settings', settingsSection: 'providers' },
      expectedPath: '/settings',
      expected: { tab: 'console', consoleSection: 'settings', approvalId: null },
    },
    {
      input: { tab: 'console', consoleSection: 'settings', settingsSection: 'users' },
      expectedPath: '/settings?section=users',
      expected: {
        tab: 'console',
        consoleSection: 'settings',
        settingsSection: 'users',
        approvalId: null,
      },
    },
  ];

  for (const item of cases) {
    const path = buildCanonicalPath(item.input);
    assert.equal(path, item.expectedPath);
    const parsed = parseDeepLink(path);
    for (const [key, value] of Object.entries(item.expected)) {
      assert.equal(parsed[key], value, `${path} -> ${key}`);
    }
  }
});
