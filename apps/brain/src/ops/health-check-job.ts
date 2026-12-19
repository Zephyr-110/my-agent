import type { HandClientLike } from '../adapters/hand-client.js';
import type { HeartbeatAlerts } from '../runtime/heartbeat-alerts.js';
import type { ScheduledJob } from '../runtime/scheduler.js';

export const CPU_ALERT_PCT = 85;
export const MEM_ALERT_PCT = 85;
export const DISK_ALERT_PCT = 85;

export function createOpsHealthCheckJob(deps: {
  hand: HandClientLike;
  alerts: HeartbeatAlerts;
  intervalMs: number;
}): ScheduledJob {
  let lastSampleAt = -Infinity;
  return {
    id: 'ops.health_check',
    schedule: { kind: 'interval', intervalMs: deps.intervalMs },
    async run({ now }) {
      const m = await deps.hand.sysMetrics();
      if (now.getTime() <= lastSampleAt) return false;
      lastSampleAt = now.getTime();
      const memPct = m.mem_total_mb > 0 ? (m.mem_used_mb / m.mem_total_mb) * 100 : 0;
      const resources = [
        { category: 'cpu', label: 'CPU', pct: m.cpu_usage_pct, limit: CPU_ALERT_PCT },
        { category: 'memory', label: '内存', pct: memPct, limit: MEM_ALERT_PCT },
        { category: 'disk', label: '根分区磁盘', pct: m.disk_root_used_pct, limit: DISK_ALERT_PCT },
      ];
      let opened = false;
      for (const { category, label, pct, limit } of resources) {
        const content = pct >= limit
          ? `主机资源告警：${label}使用率 ${pct.toFixed(1)}%，达到 ${limit}% 阈值。`
          : null;
        if (deps.alerts.sample(category, content, now)) opened = true;
      }
      return opened;
    },
  };
}
