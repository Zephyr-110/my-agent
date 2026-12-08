import type { HandClientLike } from '../adapters/hand-client.js';
import type { LlmRouter } from '../adapters/llm.js';
import type { NotifyAdapter } from '../adapters/notify.js';
import type { BrainConfig } from '../config.js';
import type { WsHub } from '../gateway/ws-hub.js';
import type { BackupService } from '../memory/backup.js';
import type { AgentDatabase } from '../memory/db.js';
import { runNightlyDreaming } from '../memory/dreaming.js';
import type { VaultManager } from '../memory/vault.js';
import type { PetPersonaService } from '../persona/pet.js';
import { todayDateString } from '../utils/id.js';
import type { RuntimeEngine } from './engine.js';

const CPU_ALERT_PCT = 85;
const MEM_ALERT_PCT = 85;
const DISK_ALERT_PCT = 85;
const ALERT_COOLDOWN_MS = 15 * 60 * 1000;
const HEARTBEAT_TASK_COOLDOWN_MS = 6 * 60 * 60 * 1000;

export class HeartbeatScheduler {
  private metricsPushTimer: NodeJS.Timeout | null = null;
  private healthCheckTimer: NodeJS.Timeout | null = null;
  private periodicBusinessTimer: NodeJS.Timeout | null = null;
  private lastAlertAt = 0;
  private lastHeartbeatTaskAt = 0;
  private lastDreamDate = '';
  private lastPetDailyDate = '';

  constructor(
    private readonly config: BrainConfig,
    private readonly db: AgentDatabase,
    private readonly vault: VaultManager,
    private readonly hand: HandClientLike,
    private readonly llm: LlmRouter,
    private readonly runtime: RuntimeEngine,
    private readonly pet: PetPersonaService,
    private readonly notify: NotifyAdapter,
    private readonly wsHub: WsHub,
    private readonly backup?: BackupService
  ) {}

  start(): void {
    // 1. Live Ops metrics push every 5s ONLY while Ops panel has active subscribers
    this.metricsPushTimer = setInterval(async () => {
      if (!this.wsHub.hasOpsSubscribers()) return;
      try {
        const m = await this.hand.sysMetrics();
        this.wsHub.broadcast(
          {
            type: 'ops.metrics',
            payload: {
              cpu_usage_pct: m.cpu_usage_pct,
              ...(m.cpu_cores !== undefined ? { cpu_cores: m.cpu_cores } : {}),
              mem_used_mb: m.mem_used_mb,
              mem_total_mb: m.mem_total_mb,
              swap_used_mb: m.swap_used_mb,
              swap_total_mb: m.swap_total_mb,
              disk_root_used_pct: m.disk_root_used_pct,
              ...(m.disk_root_used_gb !== undefined
                ? { disk_root_used_gb: m.disk_root_used_gb }
                : {}),
              ...(m.disk_root_total_gb !== undefined
                ? { disk_root_total_gb: m.disk_root_total_gb }
                : {}),
              load_avg: m.load_avg,
              uptime_sec: m.uptime_sec,
            },
          },
          { onlyOpsSubscribers: true }
        );
      } catch {
        // ignore transient metrics errors
      }
    }, 5_000);

    // 2. Zero-token periodic health check (wakes LLM ONLY on threshold breach)
    this.healthCheckTimer = setInterval(async () => {
      await this.runZeroTokenHealthCheck();
    }, this.config.heartbeatIntervalMs);

    // 3. Periodic business tick (every 10 min): HEARTBEAT.md tasks, daily pet slice, L4 Dreaming
    this.periodicBusinessTimer = setInterval(async () => {
      await this.runPeriodicBusinessTick();
    }, 10 * 60 * 1000);
  }

  stop(): void {
    if (this.metricsPushTimer) clearInterval(this.metricsPushTimer);
    if (this.healthCheckTimer) clearInterval(this.healthCheckTimer);
    if (this.periodicBusinessTimer) clearInterval(this.periodicBusinessTimer);
  }

  async runZeroTokenHealthCheck(): Promise<{ breached: boolean; reasons: string[] }> {
    const m = await this.hand.sysMetrics();
    const memPct = m.mem_total_mb > 0 ? (m.mem_used_mb / m.mem_total_mb) * 100 : 0;

    const reasons: string[] = [];
    if (m.cpu_usage_pct >= CPU_ALERT_PCT) {
      reasons.push(`CPU ${m.cpu_usage_pct.toFixed(1)}% >= ${CPU_ALERT_PCT}%`);
    }
    if (memPct >= MEM_ALERT_PCT) {
      reasons.push(
        `RAM ${memPct.toFixed(1)}% (${m.mem_used_mb}/${m.mem_total_mb}MB) >= ${MEM_ALERT_PCT}%`
      );
    }
    if (m.disk_root_used_pct >= DISK_ALERT_PCT) {
      reasons.push(`Disk / ${m.disk_root_used_pct.toFixed(1)}% >= ${DISK_ALERT_PCT}%`);
    }

    if (reasons.length === 0) {
      return { breached: false, reasons: [] };
    }

    const now = Date.now();
    if (now - this.lastAlertAt < ALERT_COOLDOWN_MS) {
      return { breached: true, reasons };
    }
    this.lastAlertAt = now;

    const alertMsg = `2C4G 宿主机指标越界：${reasons.join('；')}`;
    void this.notify.send({
      title: '[Heartbeat] 主机资源阈值告警',
      message: alertMsg,
      priority: 4,
      tags: ['warning', 'chart_with_upwards_trend'],
      clickPath: '/ops',
    });

    // Wake fast_worker LLM only if configured
    if (this.llm.hasConfiguredRole('fast_worker')) {
      const hbSession = this.db.createSession({
        kind: 'heartbeat',
        title: `心跳异常排查 ${todayDateString()}`,
      });
      this.runtime.enqueueUserMessage({
        sessionId: hbSession.id,
        content: `${alertMsg}。请只读排查当前高占用进程并给出处置建议，不要擅自执行高危操作。`,
      });
    }

    return { breached: true, reasons };
  }

  /**
   * Executes scheduled non-urgent routines:
   * - Nightly L4 Dreaming + media_tmp cleanup at `dreamHourLocal`
   * - Daily isolated pet slice drafting (zero shell permission) when unused snippets exist
   * - Unchecked `- [ ]` cross-day tasks listed in `memories/HEARTBEAT.md`
   */
  async runPeriodicBusinessTick(now = new Date()): Promise<{
    dreamed: boolean;
    petDrafted: boolean;
    heartbeatTasksQueued: boolean;
  }> {
    const today = todayDateString(now);
    const hour = now.getHours();
    let dreamed = false;
    let petDrafted = false;
    let heartbeatTasksQueued = false;

    // 1. Nightly L4 Dreaming + Automated Backup
    if (hour === this.config.dreamHourLocal && this.lastDreamDate !== today) {
      this.lastDreamDate = today;
      try {
        await runNightlyDreaming({
          db: this.db,
          vault: this.vault,
          llm: this.llm,
          backup: this.backup,
        });
        dreamed = true;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        console.error(`[agent-brain][heartbeat] Nightly dreaming failed: ${errMsg}`);
        void this.notify.send({
          title: '[Dreaming 告警] 夜间记忆整理与备份异常',
          message: errMsg,
          priority: 4,
          tags: ['warning'],
          clickPath: '/ops',
        });
      }
    }

    // 1b. Stale or failed backup watchdog (never fail silently)
    if (this.backup) {
      try {
        await this.backup.checkStaleBackupAndAlert();
      } catch {
        // non-fatal check error
      }
    }

    // 2. Daily isolated pet slice draft (around 19:00 local if unused sanitized snippets exist)
    if (hour >= 19 && this.lastPetDailyDate !== today) {
      const unused = this.db.listPetSnippets(false, 1);
      if (unused.length > 0) {
        this.lastPetDailyDate = today;
        try {
          await this.pet.draftDailyPost({ platform: 'x', autoPublish: false });
          petDrafted = true;
        } catch {
          // ignore
        }
      }
    }

    // 3. HEARTBEAT.md open checklist items (`- [ ] ...`)
    if (
      this.llm.hasConfiguredRole('fast_worker') &&
      now.getTime() - this.lastHeartbeatTaskAt >= HEARTBEAT_TASK_COOLDOWN_MS
    ) {
      try {
        const hbMd = this.vault.readMemory('HEARTBEAT.md');
        const openItems = hbMd
          .split(/\r?\n/)
          .filter((l) => /^\s*-\s*\[\s\]\s+\S+/.test(l))
          .map((l) => l.trim());
        if (openItems.length > 0) {
          this.lastHeartbeatTaskAt = now.getTime();
          const sess = this.db.createSession({
            kind: 'heartbeat',
            title: `HEARTBEAT 周期任务 ${today}`,
          });
          this.runtime.enqueueUserMessage({
            sessionId: sess.id,
            content: `请按 HEARTBEAT.md 推进以下未完成的跨天事项并汇报进展：\n${openItems.join('\n')}`,
          });
          heartbeatTasksQueued = true;
        }
      } catch {
        // ignore missing HEARTBEAT.md
      }
    }

    return { dreamed, petDrafted, heartbeatTasksQueued };
  }
}
