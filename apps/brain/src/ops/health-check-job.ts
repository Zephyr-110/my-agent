import type { HandClientLike } from '../adapters/hand-client.js';
import type { HeartbeatAlerts } from '../runtime/heartbeat-alerts.js';
import type { ScheduledJob } from '../runtime/scheduler.js';

export const RESOURCE_ALERT_PCT = 85;
export const RESOURCE_RECOVERY_PCT = 70;
export const RESOURCE_ALERT_SAMPLES = 3;
export const RESOURCE_ALERT_COOLDOWN_MS = 30 * 60_000;

export function createOpsHealthCheckJob(deps: {
  hand: HandClientLike;
  alerts: HeartbeatAlerts;
  intervalMs: number;
}): ScheduledJob {
  let lastSampleAt = -Infinity;
  const streaks = new Map<string, number>();
  return {
    id: 'ops.health_check',
    schedule: { kind: 'interval', intervalMs: deps.intervalMs },
    async run({ now }) {
      const m = await deps.hand.sysMetrics();
      if (now.getTime() <= lastSampleAt) return false;
      lastSampleAt = now.getTime();
      const memPct = m.mem_total_mb > 0 ? (m.mem_used_mb / m.mem_total_mb) * 100 : 0;
      const resources = [
        { category: 'cpu', label: 'CPU', pct: m.cpu_usage_pct },
        { category: 'memory', label: '内存', pct: memPct },
        { category: 'disk', label: '根分区磁盘', pct: m.disk_root_used_pct },
      ];
      let notified = false;
      for (const { category, label, pct } of resources) {
        const streak = pct >= RESOURCE_ALERT_PCT
          ? Math.min((streaks.get(category) ?? 0) + 1, RESOURCE_ALERT_SAMPLES)
          : 0;
        const content = streak === RESOURCE_ALERT_SAMPLES
          ? `主机资源告警：${label}使用率 ${pct.toFixed(1)}%，连续 ${RESOURCE_ALERT_SAMPLES} 次达到 ${RESOURCE_ALERT_PCT}% 阈值。`
          : null;
        if (deps.alerts.sample(category, content, now, {
          recovered: pct < RESOURCE_RECOVERY_PCT,
          cooldownMs: RESOURCE_ALERT_COOLDOWN_MS,
        })) notified = true;
        streaks.set(category, streak);
      }
      return notified;
    },
  };
}
