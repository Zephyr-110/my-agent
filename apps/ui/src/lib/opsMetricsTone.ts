export type OpsMetricKey = 'cpu' | 'mem' | 'swap' | 'disk';

export type OpsProgressTone = 'normal' | 'warning' | 'danger';

export const OPS_METRIC_THRESHOLDS: Record<OpsMetricKey, { warn?: number; danger: number }> = {
  disk: { warn: 85, danger: 93 },
  mem: { warn: 80, danger: 90 },
  cpu: { warn: 80, danger: 92 },
  swap: { danger: 80 },
};

/**
 * Resolves per-metric progress bar tone:
 * - Normal load stays quiet warm gray (`--text-muted`), never green.
 * - Crosses to amber (`--warning`) or red (`--danger`) strictly per metric threshold.
 */
export function resolveOpsProgressTone(
  metric: OpsMetricKey,
  pct: number
): { tone: OpsProgressTone; className: string } {
  const th = OPS_METRIC_THRESHOLDS[metric];
  if (pct >= th.danger) return { tone: 'danger', className: 'bg-[var(--danger)]' };
  if (th.warn !== undefined && pct >= th.warn) {
    return { tone: 'warning', className: 'bg-[var(--warning)]' };
  }
  return { tone: 'normal', className: 'bg-[var(--text-muted)]' };
}
