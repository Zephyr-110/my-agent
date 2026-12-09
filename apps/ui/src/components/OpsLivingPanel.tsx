import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Inbox,
  MessageSquare,
} from 'lucide-react';
import type { SysMetricsData } from '@my-agent/shared';
import { api } from '../lib/api';
import {
  getApprovalNavBadges,
  type PendingApprovalSummary,
} from '../lib/approvalSummary';
import type { WsSubscribeFn } from '../lib/ws';
import type { StateBackgroundStageBounds } from './StateBackgroundPlayer';

const HEALTH_ALERT_THRESHOLD_PCT = 85;
const DESKTOP_SPLIT_MIN_WIDTH = 1024; // Tailwind `lg` breakpoint

interface OpsLivingPanelProps {
  isActive: boolean;
  approvalSummary: PendingApprovalSummary;
  draftReviewSignal: number;
  subscribeWs: WsSubscribeFn;
  onJumpApprovals: () => void;
  onJumpOpsHealth: () => void;
  onJumpPetReviews: () => void;
  onStageBoundsChange?: (bounds: StateBackgroundStageBounds | null) => void;
}

function boundsEqual(
  a: StateBackgroundStageBounds | null,
  b: StateBackgroundStageBounds | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.left - b.left) < 1 &&
    Math.abs(a.top - b.top) < 1 &&
    Math.abs(a.width - b.width) < 1 &&
    Math.abs(a.height - b.height) < 1
  );
}

/**
 * Desktop wide-screen (`lg:`) right-hand living zone for the Ops chat workspace (B6):
 * - Upper open stage exposes the root `<StateBackgroundPlayer />` nook + character unobstructed
 *   (measured via ResizeObserver so the single root video player aligns cleanly with zero reload).
 * - Lower compact dock surfaces the 3 high-signal summaries (pending approvals, host health,
 *   pending pet drafts) reusing Batch 6 APIs and navigation paths with zero new backend endpoints.
 */
export function OpsLivingPanel({
  isActive,
  approvalSummary,
  draftReviewSignal,
  subscribeWs,
  onJumpApprovals,
  onJumpOpsHealth,
  onJumpPetReviews,
  onStageBoundsChange,
}: OpsLivingPanelProps) {
  const stageSlotRef = useRef<HTMLDivElement>(null);
  const lastBoundsRef = useRef<StateBackgroundStageBounds | null>(null);
  const wasDesktopWideRef = useRef(
    typeof window !== 'undefined' && window.innerWidth >= DESKTOP_SPLIT_MIN_WIDTH
  );
  const activeRef = useRef(isActive);
  const loadSeqRef = useRef(0);

  const [metrics, setMetrics] = useState<SysMetricsData | null>(null);
  const metricsRef = useRef<SysMetricsData | null>(null);
  const [pendingDraftCount, setPendingDraftCount] = useState<number | null>(null);

  useEffect(() => {
    activeRef.current = isActive;
  }, [isActive]);

  useEffect(() => {
    metricsRef.current = metrics;
  }, [metrics]);

  const loadSummaries = useCallback(() => {
    if (!activeRef.current || window.innerWidth < DESKTOP_SPLIT_MIN_WIDTH) return;
    const seq = ++loadSeqRef.current;
    void Promise.all([
      api.getMetrics().catch(() => null),
      api.listOpsPetDrafts('PENDING_OPS_REVIEW').catch(() => null),
    ]).then(([m, drafts]) => {
      if (!activeRef.current || loadSeqRef.current !== seq) return;
      if (m) {
        metricsRef.current = m;
        setMetrics(m);
      }
      if (drafts) setPendingDraftCount(drafts.length);
    });
  }, []);

  const emitBounds = useCallback(
    (next: StateBackgroundStageBounds | null) => {
      if (boundsEqual(lastBoundsRef.current, next)) return;
      lastBoundsRef.current = next;
      onStageBoundsChange?.(next);
    },
    [onStageBoundsChange]
  );

  // Measure open living stage rect & immediately hydrate summaries when widening across 1024px
  useEffect(() => {
    if (!isActive) {
      emitBounds(null);
      return;
    }

    wasDesktopWideRef.current = window.innerWidth >= DESKTOP_SPLIT_MIN_WIDTH;

    const measure = () => {
      const isWideNow = window.innerWidth >= DESKTOP_SPLIT_MIN_WIDTH;
      const crossedIntoWide = !wasDesktopWideRef.current && isWideNow;
      wasDesktopWideRef.current = isWideNow;
      if (crossedIntoWide && metricsRef.current === null) {
        loadSummaries();
      }

      const el = stageSlotRef.current;
      if (!el || !isWideNow) {
        emitBounds(null);
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 120) {
        emitBounds(null);
        return;
      }
      emitBounds({
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    };

    const raf = window.requestAnimationFrame(measure);
    const el = stageSlotRef.current;
    const ro = el ? new ResizeObserver(measure) : null;
    if (el && ro) ro.observe(el);
    window.addEventListener('resize', measure);

    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      emitBounds(null);
    };
  }, [emitBounds, isActive, loadSummaries]);

  // Fetch existing host health & pending pet draft summaries on desktop wide screen (zero new endpoints)
  useEffect(() => {
    if (!isActive) return;
    loadSummaries();
    const timer = window.setInterval(loadSummaries, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isActive, loadSummaries]);

  // Keep pending pet drafts count synced when reviews happen on PetView (same signal as OpsView)
  useEffect(() => {
    if (!isActive || draftReviewSignal === 0) return;
    if (window.innerWidth < DESKTOP_SPLIT_MIN_WIDTH) return;
    let cancelled = false;
    api
      .listOpsPetDrafts('PENDING_OPS_REVIEW')
      .then((list) => {
        if (!cancelled) setPendingDraftCount(list.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [draftReviewSignal, isActive]);

  // Consume passive WS updates without interfering with OpsView's subscribe_ops lifecycle
  useEffect(() => {
    if (!isActive) return;
    return subscribeWs((event) => {
      if (event.type === 'ops.metrics') {
        setMetrics((prev) => ({
          cpu_usage_pct: event.payload.cpu_usage_pct,
          cpu_cores: event.payload.cpu_cores ?? prev?.cpu_cores,
          mem_used_mb: event.payload.mem_used_mb,
          mem_total_mb: event.payload.mem_total_mb ?? prev?.mem_total_mb ?? 3948,
          swap_total_mb: event.payload.swap_total_mb ?? prev?.swap_total_mb ?? 4096,
          swap_used_mb: event.payload.swap_used_mb ?? prev?.swap_used_mb ?? 0,
          disk_root_used_pct: event.payload.disk_root_used_pct,
          disk_root_used_gb: event.payload.disk_root_used_gb ?? prev?.disk_root_used_gb,
          disk_root_total_gb: event.payload.disk_root_total_gb ?? prev?.disk_root_total_gb,
          load_avg: event.payload.load_avg ?? prev?.load_avg ?? [0, 0, 0],
          uptime_sec: event.payload.uptime_sec ?? prev?.uptime_sec ?? 0,
        }));
      } else if (event.type === 'pet.draft_submitted') {
        if (window.innerWidth < DESKTOP_SPLIT_MIN_WIDTH) return;
        void api
          .listOpsPetDrafts('PENDING_OPS_REVIEW')
          .then((list) => setPendingDraftCount(list.length))
          .catch(() => {});
      }
    });
  }, [isActive, subscribeWs]);

  const cpuPct = metrics ? Math.min(100, Math.max(0, metrics.cpu_usage_pct)) : null;
  const memPct =
    metrics && metrics.mem_total_mb > 0
      ? Math.min(100, Math.round((metrics.mem_used_mb / metrics.mem_total_mb) * 100))
      : null;
  const diskPct = metrics ? Math.min(100, Math.max(0, metrics.disk_root_used_pct)) : null;

  const healthAlerts: string[] = [];
  if (cpuPct !== null && cpuPct >= HEALTH_ALERT_THRESHOLD_PCT) {
    healthAlerts.push(`CPU ${cpuPct.toFixed(0)}%`);
  }
  if (memPct !== null && memPct >= HEALTH_ALERT_THRESHOLD_PCT) {
    healthAlerts.push(`内存 ${memPct}%`);
  }
  if (diskPct !== null && diskPct >= HEALTH_ALERT_THRESHOLD_PCT) {
    healthAlerts.push(`磁盘 ${diskPct.toFixed(0)}%`);
  }
  const hasHealthAlert = healthAlerts.length > 0;
  const approvalSegments = getApprovalNavBadges(approvalSummary);

  return (
    <aside
      aria-label="酷酷的生活区与要紧事摘要"
      className="hidden lg:flex flex-1 min-w-0 min-h-0 flex-col justify-between overflow-hidden"
    >
      {/* Upper Open Stage: unobstructed showcase window for the root nook + character layer */}
      <div ref={stageSlotRef} className="flex-1 min-h-[220px] w-full" aria-hidden="true" />

      {/* Bottom Dock: Compact High-Signal Ops Summaries (reusing Batch 6 data & routes) */}
      <div className="relative z-10 px-4 xl:px-5 pb-3.5 pt-2 shrink-0 space-y-2">
        <div className="flex items-center justify-between px-0.5 text-[10.5px] font-mono text-[var(--text-muted)] tracking-wider">
          <span>要紧事</span>
          <span>OPS BRIEF</span>
        </div>

        {/* 1. Pending Approvals Summary (strictly split by persona: Ops L3 danger vs Pet L2 warning) */}
        <button
          type="button"
          onClick={onJumpApprovals}
          data-approval-card-tone={approvalSummary.tone}
          className={`btn-tactile w-full text-left rounded-[var(--radius-card)] border px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer ${
            approvalSummary.tone === 'danger'
              ? 'border-[var(--danger-border)] hover:border-[var(--danger)]'
              : approvalSummary.tone === 'warning'
                ? 'border-[var(--warning-border)] hover:border-[var(--warning)]'
                : 'border-[var(--border)] hover:border-[var(--border-strong)]'
          }`}
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-card) 82%, transparent)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <Inbox
              className={`h-4 w-4 shrink-0 ${
                approvalSummary.tone === 'danger'
                  ? 'text-[var(--danger)]'
                  : approvalSummary.tone === 'warning'
                    ? 'text-[var(--warning)]'
                    : 'text-[var(--text-muted)]'
              }`}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-semibold text-[var(--text-primary)]">待审批</span>
                {approvalSegments.length > 0 ? (
                  approvalSegments.map((seg) => (
                    <span
                      key={seg.key}
                      data-approval-count={seg.key}
                      className={`font-mono text-[10.5px] tabular-nums px-1.5 py-0.5 rounded-[var(--radius-pill)] font-bold ${
                        seg.tone === 'danger'
                          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                          : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                      }`}
                    >
                      {seg.persona} {seg.count}
                    </span>
                  ))
                ) : (
                  <span className="font-mono text-[10.5px] tabular-nums px-1.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--text-muted)]">
                    0
                  </span>
                )}
              </div>
              <div className="mt-0.5 space-y-0.5">
                {approvalSegments.length > 0 ? (
                  approvalSegments.map((seg) => (
                    <div
                      key={seg.key}
                      className={`text-[11px] truncate ${
                        seg.tone === 'danger' ? 'text-[var(--danger)]' : 'text-[var(--warning)]'
                      }`}
                    >
                      {seg.label}
                    </div>
                  ))
                ) : (
                  <div className="text-[11px] text-[var(--text-secondary)] truncate">
                    暂无待审批操作
                  </div>
                )}
              </div>
            </div>
          </div>
          <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        </button>

        {/* 2. Host Health Summary */}
        <button
          type="button"
          onClick={onJumpOpsHealth}
          className={`btn-tactile w-full text-left rounded-[var(--radius-card)] border px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer ${
            hasHealthAlert
              ? 'border-[var(--danger-border)] hover:border-[var(--danger)]'
              : 'border-[var(--border)] hover:border-[var(--border-strong)]'
          }`}
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-card) 82%, transparent)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {hasHealthAlert ? (
              <AlertTriangle className="h-4 w-4 text-[var(--danger)] shrink-0" />
            ) : metrics ? (
              <CheckCircle2 className="h-4 w-4 text-[var(--success)] shrink-0" />
            ) : (
              <Activity className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">主机健康</span>
                <span
                  className={`text-[10.5px] font-mono px-1.5 py-0.5 rounded-[var(--radius-pill)] ${
                    hasHealthAlert
                      ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                      : metrics
                        ? 'bg-[var(--success-soft)] text-[var(--success)]'
                        : 'bg-[var(--neutral-bg)] text-[var(--text-muted)]'
                  }`}
                >
                  {hasHealthAlert ? '超标' : metrics ? '正常' : '…'}
                </span>
              </div>
              <div className="text-[11px] font-mono text-[var(--text-secondary)] truncate mt-0.5 tabular-nums">
                {metrics
                  ? hasHealthAlert
                    ? `告警：${healthAlerts.join(' · ')}`
                    : `CPU ${cpuPct?.toFixed(0)}% · 内存 ${memPct}% · 磁盘 ${diskPct?.toFixed(0)}%`
                  : '正在获取主机健康指标…'}
              </div>
            </div>
          </div>
          <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        </button>

        {/* 3. Pending Pet Drafts Summary */}
        <button
          type="button"
          onClick={onJumpPetReviews}
          className="btn-tactile w-full text-left rounded-[var(--radius-card)] border border-[var(--border)] hover:border-[var(--border-strong)] px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-card) 82%, transparent)',
            backdropFilter: 'blur(10px)',
            WebkitBackdropFilter: 'blur(10px)',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <MessageSquare
              className={`h-4 w-4 shrink-0 ${
                (pendingDraftCount ?? 0) > 0
                  ? 'text-[var(--warning)]'
                  : 'text-[var(--text-muted)]'
              }`}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">待审草稿</span>
                <span
                  className={`font-mono text-[10.5px] tabular-nums px-1.5 py-0.5 rounded-[var(--radius-pill)] ${
                    (pendingDraftCount ?? 0) > 0
                      ? 'bg-[var(--warning-soft)] text-[var(--warning)] font-bold'
                      : 'bg-[var(--neutral-bg)] text-[var(--text-muted)]'
                  }`}
                >
                  {pendingDraftCount === null ? '…' : pendingDraftCount}
                </span>
              </div>
              <div className="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                {(pendingDraftCount ?? 0) > 0
                  ? `${pendingDraftCount} 条宠物草稿待运维初审`
                  : '暂无待审宠物草稿'}
              </div>
            </div>
          </div>
          <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
        </button>
      </div>
    </aside>
  );
}
