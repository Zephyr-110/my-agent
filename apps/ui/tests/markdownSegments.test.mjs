import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isLeadInBlock, splitMarkdownSegments } from '../src/lib/markdownSegments.ts';

test('keeps the long reply sample’s loose numbering, nested screenshot, table and log in their own sections', () => {
  const sample = readFileSync(new URL('./fixtures/long-chat-reply.md', import.meta.url), 'utf8');
  const segments = splitMarkdownSegments(sample);
  assert.equal(segments.length, 5);
  const [, steps, table, log] = segments;
  assert.match(steps, /10\. .+\n\n11\. .+\n\n {4}!\[.+\]\(.+\)\n\n12\. /);
  assert.match(table, /^## 多列巡检明细\n\n\|[^]*\| 18 \|/);
  assert.match(log, /^## 记录片段\n\n```text\n[^]*\n```$/);

  let locked = [];
  for (let length = 1; length <= sample.length; length += 1) {
    const current = splitMarkdownSegments(sample.slice(0, length));
    assert.deepEqual(current.slice(0, locked.length), locked, `completed segments at character ${length}`);
    locked = current.slice(0, -1);
  }
});

test('keeps Markdown # heading attached to its following paragraph and starts new segment on next heading', () => {
  const md = [
    '## 巡检概览',
    '',
    'CPU 与内存均处于安全区间。',
    '',
    '### 详细指标',
    '',
    '- CPU: 14%',
    '- 内存: 36%',
  ].join('\n');

  const segs = splitMarkdownSegments(md);
  assert.deepEqual(segs, [
    '## 巡检概览\n\nCPU 与内存均处于安全区间。',
    '### 详细指标\n\n- CPU: 14%\n- 内存: 36%',
  ]);
});

test('keeps pure bold subheading (<=40 chars) attached to following list instead of orphan bubble', () => {
  const md = [
    '整体运行正常。',
    '',
    '**排查结论：**',
    '',
    '- agent-brain 在线',
    '- ops-hand 响应正常',
    '',
    '后续无需手动干预。',
  ].join('\n');

  const segs = splitMarkdownSegments(md);
  assert.deepEqual(segs, [
    '整体运行正常。',
    '**排查结论：**\n\n- agent-brain 在线\n- ops-hand 响应正常',
    '后续无需手动干预。',
  ]);

  // Exact 40-char boundary & non-pure bold checks
  assert.equal(isLeadInBlock([`**${'x'.repeat(36)}**`]), true);
  assert.equal(isLeadInBlock([`**${'x'.repeat(37)}**`]), false);
  assert.equal(isLeadInBlock(['**加粗**后面还有正文']), false);
});

test('keeps short colon lead-in (<=45 chars, non-list, non-blockquote) attached to following list', () => {
  const md = [
    '接下来按以下三步处理：',
    '',
    '1. 检查端口监听',
    '2. 重载反向代理',
    '3. 验证健康检查',
    '',
    'Here is the summary:',
    '',
    '- All green',
  ].join('\n');

  const segs = splitMarkdownSegments(md);
  assert.deepEqual(segs, [
    '接下来按以下三步处理：\n\n1. 检查端口监听\n2. 重载反向代理\n3. 验证健康检查',
    'Here is the summary:\n\n- All green',
  ]);

  // Lists, blockquotes, and lines >45 chars ending with colon must NOT delay flush
  assert.equal(isLeadInBlock(['- 列表条目冒号结尾：']), false);
  assert.equal(isLeadInBlock(['1. 有序列表冒号结尾：']), false);
  assert.equal(isLeadInBlock(['> 引用块冒号结尾：']), false);
  assert.equal(isLeadInBlock([`${'a'.repeat(44)}:`]), true); // exact 45 chars -> lead-in
  assert.equal(isLeadInBlock([`${'a'.repeat(45)}:`]), false); // 46 chars -> too long
  assert.equal(
    isLeadInBlock([
      '这是一句非常长且明确超过四十五个字符上限的完整普通叙述段落内容，虽然末尾带了一个中文冒号也不应延迟分段：',
    ]),
    false
  );
});

test('keeps bold subheading attached to immediately following fenced code block (with or without blank line)', () => {
  const md = [
    '先执行以下命令检查磁盘：',
    '',
    '**查看磁盘占用**',
    '',
    '```bash',
    'df -h /',
    '',
    'du -sh /var/log',
    '```',
    '',
    '**直接紧跟代码块**',
    '```json',
    '{"ok": true}',
    '```',
    '',
    '执行完毕。',
  ].join('\n');

  const segs = splitMarkdownSegments(md);
  assert.deepEqual(segs, [
    '先执行以下命令检查磁盘：\n\n**查看磁盘占用**',
    '```bash\ndf -h /\n\ndu -sh /var/log\n```',
    '**直接紧跟代码块**\n```json\n{"ok": true}\n```',
    '执行完毕。',
  ]);

  // Standalone bold subheading + blank line + fenced code block merges into one bubble
  const standalone = ['第一段。', '', '**查看磁盘占用**', '', '```bash', 'df -h /', '```', '', '结束。'].join('\n');
  assert.deepEqual(splitMarkdownSegments(standalone), [
    '第一段。',
    '**查看磁盘占用**\n\n```bash\ndf -h /\n```',
    '结束。',
  ]);
});

test('preserves strict streaming prefix invariance across every character step', () => {
  const sample = [
    '## 阶段一',
    '',
    '先做一次常规检查。',
    '',
    '**核心发现：**',
    '',
    '- 磁盘剩余充足',
    '- 服务全部运行中',
    '',
    '建议执行命令如下：',
    '',
    '```bash',
    'systemctl status agent-brain',
    '',
    'journalctl -n 20',
    '```',
    '',
    '全部检查完成。',
  ].join('\n');

  let lockedSegments = [];
  for (let i = 1; i <= sample.length; i += 1) {
    const prefix = sample.slice(0, i);
    const current = splitMarkdownSegments(prefix);

    // Every previously completed segment (0 .. N-2) must remain byte-for-byte identical
    assert.ok(
      current.length >= lockedSegments.length,
      `Segment count shrank at char ${i}: ${current.length} < ${lockedSegments.length}`
    );
    for (let k = 0; k < lockedSegments.length; k += 1) {
      assert.equal(
        current[k],
        lockedSegments[k],
        `Completed segment[${k}] mutated at char ${i} (prefix tail=${JSON.stringify(prefix.slice(-20))})`
      );
    }

    if (current.length > 1) {
      lockedSegments = current.slice(0, -1);
    }
  }

  const finalSegs = splitMarkdownSegments(sample);
  assert.equal(finalSegs.length, 4);
  assert.equal(finalSegs[0], '## 阶段一\n\n先做一次常规检查。');
  assert.equal(finalSegs[1], '**核心发现：**\n\n- 磁盘剩余充足\n- 服务全部运行中');
  assert.equal(
    finalSegs[2],
    '建议执行命令如下：\n\n```bash\nsystemctl status agent-brain\n\njournalctl -n 20\n```'
  );
  assert.equal(finalSegs[3], '全部检查完成。');
});
