import type { HandClientLike } from '../adapters/hand-client.js';
import type { WsHub } from '../gateway/ws-hub.js';
import type { ScheduledJob } from '../runtime/scheduler.js';

export const OPS_WS_TOPIC = 'ops';
export const OPS_METRICS_INTERVAL_MS = 5_000;

/**
 * Ops-owned live metrics push job (every 5s ONLY while the 'ops' topic has active subscribers).
 */
export function createOpsMetricsBroadcastJob(deps: {
  hand: HandClientLike;
  wsHub: WsHub;
}): ScheduledJob {
  return {
    id: 'ops.metrics_broadcast',
    schedule: { kind: 'interval', intervalMs: OPS_METRICS_INTERVAL_MS },
    isDue: () => deps.wsHub.hasSubscribers(OPS_WS_TOPIC),
    async run() {
      try {
        const m = await deps.hand.sysMetrics();
        deps.wsHub.broadcast(OPS_WS_TOPIC, {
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
        });
        return true;
      } catch {
        // ignore transient metrics errors
        return false;
      }
    },
  };
}
