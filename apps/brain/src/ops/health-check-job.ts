import type { HandClientLike } from '../adapters/hand-client.js';
import type { LlmRouter } from '../adapters/llm.js';
import type { NotifyAdapter } from '../adapters/notify.js';
import type { ScheduledJob } from '../runtime/scheduler.js';

export const CPU_ALERT_PCT = 85;
export const MEM_ALERT_PCT = 85;
export const DISK_ALERT_PCT = 85;
export const ALERT_COOLDOWN_MS = 15 * 60 * 1000;

/**
 * Ops-owned zero-token periodic host resource threshold check.
 * Wakes `fast_worker` ONLY on threshold breach (>= 85%) outside the 15-minute cooldown window.
 */
export function createOpsHealthCheckJob(deps: {
  hand: HandClientLike;
  llm: LlmRouter;
  notify: NotifyAdapter;
  intervalMs: number;
}): ScheduledJob {
  let lastAlertAt = 0;

  return {
    id: 'ops.health_check',
    schedule: { kind: 'interval', intervalMs: deps.intervalMs },
    async run(ctx) {
      const m = await deps.hand.sysMetrics();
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
        return false;
      }

      const nowMs = ctx.now.getTime();
      if (nowMs - lastAlertAt < ALERT_COOLDOWN_MS) {
        return false;
      }
      lastAlertAt = nowMs;

      const alertMsg = `2C4G 宿主机指标越界：${reasons.join('；')}`;
      void deps.notify.send({
        title: '[Heartbeat] 主机资源阈值告警',
        message: alertMsg,
        priority: 4,
        tags: ['warning', 'chart_with_upwards_trend'],
        clickPath: '/ops',
      });

      // Wake fast_worker LLM only if configured
      if (deps.llm.hasConfiguredRole('fast_worker')) {
        ctx.enqueueHeartbeatSession({
          title: `心跳异常排查 ${ctx.today}`,
          content: `${alertMsg}。请只读排查当前高占用进程并给出处置建议，不要擅自执行高危操作。`,
          source: 'heartbeat',
        });
      }

      return true;
    },
  };
}
