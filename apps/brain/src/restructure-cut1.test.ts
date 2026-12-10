import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApprovalService } from './approval/service.js';
import { NotifyAdapter } from './adapters/notify.js';
import { WsHub } from './gateway/ws-hub.js';
import { AgentDatabase } from './memory/db.js';
import {
  ABOUT_YOU_SNAPSHOT_TITLE,
  getAboutYouSnapshotPath,
  getOrCreateAboutYouProseSnapshot,
  readAboutYouProseSnapshot,
  runNightlyDreaming,
} from './memory/dreaming.js';
import { VaultManager } from './memory/vault.js';

describe('Restructure Cut 1 backend pipelines (approvals suggestion/order + prose snapshot)', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function makeTempEnv() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agent-cut1-'));
    dirs.push(dir);
    const db = new AgentDatabase(path.join(dir, 'agent.db'));
    const vault = new VaultManager(path.join(dir, 'memories'), path.join(dir, 'skills'));
    const wsHub = new WsHub();
    const notify = new NotifyAdapter({});
    const approvals = new ApprovalService(db, wsHub, notify);
    return { dir, db, vault, approvals };
  }

  it('persists summary/suggestion, supports legacy null fallback, and sorts PENDING L3-first then created_at ASC', async () => {
    const { db, approvals } = makeTempEnv();

    const l2Old = await approvals.createPending({
      category: 'social_promo',
      riskLevel: 'L2',
      title: 'L2 early pet draft',
      summary: '抠抠写好了 X 软广草稿',
      suggestion: '已脱敏，看看口吻合适就批准～',
      payload: { platform: 'x', text: 'hello' },
    });

    const l3First = await approvals.createPending({
      category: 'ops_shell',
      riskLevel: 'L3',
      title: 'L3 first shell',
      summary: '要在主机执行高危命令',
      suggestion: '建议先核对目标路径再放行。',
      payload: { command: 'systemctl restart caddy' },
    });

    // Legacy / missing summary & suggestion remains cleanly nullable
    const l3Legacy = await approvals.createPending({
      category: 'ops_shell',
      riskLevel: 'L3',
      title: 'L3 legacy shell without suggestion',
      payload: { command: 'nginx -t' },
    });

    const l2New = await approvals.createPending({
      category: 'social_reply',
      riskLevel: 'L2',
      title: 'L2 later pet reply',
      summary: '抠抠拟好了评论回复',
      suggestion: '纯礼貌回复，不涉及主机信息。',
      payload: { platform: 'douyin', text: 'thanks' },
    });

    const pending = db.listApprovals('PENDING', 20);
    expect(pending.map((a) => a.id)).toEqual([l3First.id, l3Legacy.id, l2Old.id, l2New.id]);
    expect(pending[0]?.summary).toBe('要在主机执行高危命令');
    expect(pending[0]?.suggestion).toBe('建议先核对目标路径再放行。');
    expect(pending[1]?.summary).toBeNull();
    expect(pending[1]?.suggestion).toBeNull();
    expect(pending[2]?.summary).toBe('抠抠写好了 X 软广草稿');

    db.close();
  });

  it('generates read-only prose snapshot lazily on first access outside Vault and refreshes during dreaming', async () => {
    const { db, vault } = makeTempEnv();
    const snapshotPath = getAboutYouSnapshotPath(vault);

    // Strictly outside memories/ (Vault)
    expect(snapshotPath.startsWith(vault.memoriesDir)).toBe(false);
    expect(readAboutYouProseSnapshot(vault)).toBeNull();

    const beforeVaultFiles = vault.listVaultFiles().map((f) => f.path).sort();

    // First access generates on demand without waiting for night dreaming
    const first = await getOrCreateAboutYouProseSnapshot({ vault });
    expect(first.title).toBe(ABOUT_YOU_SNAPSHOT_TITLE);
    expect(first.source).toBe('on_demand');
    expect(first.content.length).toBeGreaterThan(40);
    expect(fs.existsSync(snapshotPath)).toBe(true);

    // Zero write-back into Vault files!
    const afterOnDemandVaultFiles = vault.listVaultFiles().map((f) => f.path).sort();
    expect(afterOnDemandVaultFiles).toEqual(beforeVaultFiles);

    // Second read returns cached snapshot without regenerating
    const second = await getOrCreateAboutYouProseSnapshot({ vault });
    expect(second.updated_at).toBe(first.updated_at);

    // Nightly dreaming refreshes snapshot with source = 'dreaming'
    const dreamRes = await runNightlyDreaming({ db, vault });
    expect(dreamRes.proseUpdated).toBe(true);
    const refreshed = readAboutYouProseSnapshot(vault);
    expect(refreshed?.source).toBe('dreaming');
    expect(refreshed?.title).toBe(ABOUT_YOU_SNAPSHOT_TITLE);

    db.close();
  });
});
