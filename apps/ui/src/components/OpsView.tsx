import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clock,
  HardDrive,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Terminal,
  X,
} from 'lucide-react';
import type {
  BackupStatusDto,
  EtckeeperCommit,
  OpsAuditLogDto,
  SysMetricsData,
  WsClientMessage,
} from '@my-agent/shared';
import { api } from '../lib/api';
import { describeBackupStatus } from '../lib/backupStatus';
import {
  formatCommandWithTruncatedPaths,
  formatDateTime24,
  formatTime24,
} from '../lib/formatDisplay';
import { useAnimatedPresence } from '../lib/motionOrchestration';
import { type OpsMetricKey, resolveOpsProgressTone } from '../lib/opsMetricsTone';
import type { OpsAnchor } from '../lib/routes';
import { useOnceSeenStagger, useScrollEdgeFade } from '../lib/scrollMotion';
import type { WsSubscribeFn } from '../lib/ws';
import { CopyIdText } from './CopyIdTag';
import { PageHeader, SegmentedTabs } from './PageHeader';

interface OpsViewProps {
  isActive?: boolean;
  focusAnchor?: OpsAnchor | null;
  focusAnchorNonce?: number;
  subscribeWs: WsSubscribeFn;
  sendWs: (msg: WsClientMessage) => void;
  draftReviewSignal?: number;
  backupSignal?: number;
  onJumpApprovals: () => void;
  onJumpPetReviews: () => void;
  onJumpVaultBackup: () => void;
}

const THRESHOLD_PCT = 85;

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  return `${Math.max(1, mins)} 分钟`;
}

function formatMbPair(usedMb: number, totalMb: number): string {
  if (totalMb >= 1024) {
    return `已用 ${(usedMb / 1024).toFixed(1)} / ${(totalMb / 1024).toFixed(1)} GB`;
  }
  return `已用 ${usedMb} / ${totalMb} MB`;
}

function formatClockTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function AuditLogRow({ log, staggerIdx }: { log: OpsAuditLogDto; staggerIdx?: number }) {
  const [expanded, setExpanded] = useState(false);
  const ok = log.exit_code === 0;

  return (
    <div
      data-stagger-item={staggerIdx !== undefined ? 'true' : undefined}
      style={staggerIdx !== undefined ? ({ '--stagger-idx': staggerIdx } as CSSProperties) : undefined}
      className={`border-b border-[var(--border)] last:border-b-0 ${
        staggerIdx !== undefined ? 'list-item-stagger' : ''
      } ${ok ? '' : 'bg-[var(--danger-soft)]/50'}`}
    >
      <button
        type="button"
        data-press-surface="row"
        onClick={() => log.output_tail && setExpanded((v) => !v)}
        disabled={!log.output_tail}
        className="btn-tactile w-full min-h-[44px] px-4 py-3 flex items-center gap-3 text-left hover:bg-[var(--bg-soft)] cursor-pointer disabled:opacity-100 disabled:cursor-default"
      >
        <span className="text-[var(--text-muted)] shrink-0">
          {log.output_tail ? (
            expanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )
          ) : (
            <Terminal className="h-3.5 w-3.5 opacity-45" />
          )}
        </span>

        {ok ? (
          <span
            data-audit-status="ok"
            className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[var(--text-secondary)] shrink-0"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)] shrink-0" aria-hidden="true" />
            成功
          </span>
        ) : (
          <span
            data-audit-status="failed"
            className="px-2 py-0.5 rounded-[var(--radius-pill)] text-[11px] font-mono font-semibold shrink-0 bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]"
          >
            退出 {log.exit_code ?? '?'}
          </span>
        )}

        <code
          title={log.command}
          className="flex-1 text-xs font-mono text-[var(--text-primary)] truncate"
        >
          $ {formatCommandWithTruncatedPaths(log.command)}
        </code>

        <span className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums shrink-0">
          {log.duration_ms ?? 0}ms
        </span>
        <span className="hidden sm:inline text-[11px] font-mono text-[var(--text-muted)] tabular-nums shrink-0">
          {formatTime24(log.created_at)}
        </span>
      </button>

      {expanded && log.output_tail && (
        <div className="px-4 pb-3">
          <div className="rounded-[var(--radius-control)] bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
            <pre className="px-4 py-3 text-[11.5px] font-mono text-[var(--terminal-text)] whitespace-pre-wrap max-h-56 overflow-y-auto leading-relaxed">
              {log.output_tail}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

export function OpsView({
  isActive = true,
  focusAnchor = null,
  focusAnchorNonce = 0,
  subscribeWs,
  sendWs,
  draftReviewSignal = 0,
  backupSignal = 0,
  onJumpApprovals,
  onJumpPetReviews,
  onJumpVaultBackup,
}: OpsViewProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const healthSectionRef = useRef<HTMLElement>(null);
  const snapshotsSectionRef = useRef<HTMLElement>(null);
  const auditSectionRef = useRef<HTMLElement>(null);

  const [activeAnchor, setActiveAnchor] = useState<OpsAnchor>(focusAnchor ?? 'health');
  const [metrics, setMetrics] = useState<SysMetricsData | null>(null);
  const [logs, setLogs] = useState<OpsAuditLogDto[]>([]);
  const [etcCommits, setEtcCommits] = useState<EtckeeperCommit[]>([]);
  const [backupStatus, setBackupStatus] = useState<BackupStatusDto | null>(null);
  const [pendingPetDraftCount, setPendingPetDraftCount] = useState(0);
  const [selectedCommit, setSelectedCommit] = useState('HEAD~1');
  const [confirmRollbackOpen, setConfirmRollbackOpen] = useState(false);
  const [submittingRollback, setSubmittingRollback] = useState(false);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  const fetchSnapshot = useCallback(async (isInitial = false) => {
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    try {
      const [m, audit, commits, backup, pendingDrafts] = await Promise.all([
        api.getMetrics(),
        api.listAuditLogs(50),
        api.getEtckeeperLog(15),
        api.getBackupStatus().catch(() => null),
        api.listOpsPetDrafts('PENDING_OPS_REVIEW').catch(() => []),
      ]);
      setMetrics(m);
      setLogs(audit);
      setEtcCommits(commits);
      if (backup) setBackupStatus(backup);
      setPendingPetDraftCount(pendingDrafts.length);
      if (commits.length > 0) {
        setSelectedCommit((prev) =>
          commits.some((c) => c.hash === prev) ? prev : commits[0]!.hash
        );
      }
      setLastUpdated(Date.now());
    } catch {
      // keep previous metrics visible on transient error
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Re-sync pending pet draft summary immediately after reviews happen on PetView
  useEffect(() => {
    if (draftReviewSignal === 0) return;
    let cancelled = false;
    api
      .listOpsPetDrafts('PENDING_OPS_REVIEW')
      .then((pendingDrafts) => {
        if (!cancelled) setPendingPetDraftCount(pendingDrafts.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [draftReviewSignal]);

  // Re-sync backup summary immediately after a manual backup runs on 记忆 → 备份与恢复
  useEffect(() => {
    if (backupSignal === 0) return;
    let cancelled = false;
    api
      .getBackupStatus()
      .then((backup) => {
        if (!cancelled) setBackupStatus(backup);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [backupSignal]);

  // Auto-load when active + 30-second periodic refresh (paused when tab is inactive)
  useEffect(() => {
    if (!isActive) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) void fetchSnapshot(lastUpdated === null);
    });
    const timer = window.setInterval(() => {
      if (active) void fetchSnapshot(false);
    }, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive, fetchSnapshot]);

  // Live WS subscription for faster metric updates while active
  useEffect(() => {
    if (!isActive) return;
    sendWs({ type: 'subscribe_ops', enabled: true });
    const unsub = subscribeWs((event) => {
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
        setLastUpdated(Date.now());
      } else if (event.type === 'ops.shell_output') {
        void api.listAuditLogs(50).then(setLogs);
      } else if (event.type === 'pet.draft_submitted') {
        void api
          .listOpsPetDrafts('PENDING_OPS_REVIEW')
          .then((list) => setPendingPetDraftCount(list.length))
          .catch(() => {});
      }
    });
    return () => {
      unsub();
      sendWs({ type: 'subscribe_ops', enabled: false });
    };
  }, [isActive, sendWs, subscribeWs]);

  // Escape closes rollback confirmation modal when open
  useEffect(() => {
    if (!confirmRollbackOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setConfirmRollbackOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmRollbackOpen]);

  const handleConfirmRollback = async () => {
    setSubmittingRollback(true);
    setNotice('');
    try {
      const target = selectedCommit.trim() || 'HEAD~1';
      const res = await api.requestEtckeeperRollback(target);
      setNotice(`已提交回滚至 ${target} 的 L3 高危审批单（${res.approval.id}），请前往审批页通过`);
      setConfirmRollbackOpen(false);
    } finally {
      setSubmittingRollback(false);
    }
  };

  const cpuPct = metrics ? Math.min(100, Math.max(0, metrics.cpu_usage_pct)) : 0;
  const memPct =
    metrics && metrics.mem_total_mb > 0
      ? Math.min(100, Math.round((metrics.mem_used_mb / metrics.mem_total_mb) * 100))
      : 0;
  const swapPct =
    metrics && metrics.swap_total_mb > 0
      ? Math.min(100, Math.round((metrics.swap_used_mb / metrics.swap_total_mb) * 100))
      : 0;
  const diskPct = metrics ? Math.min(100, Math.max(0, metrics.disk_root_used_pct)) : 0;

  // Health conclusion summary
  const alerts: string[] = [];
  if (metrics) {
    if (cpuPct >= THRESHOLD_PCT) alerts.push(`CPU ${cpuPct.toFixed(1)}%`);
    if (memPct >= THRESHOLD_PCT) alerts.push(`内存 ${memPct}%`);
    if (diskPct >= THRESHOLD_PCT) alerts.push(`磁盘 ${diskPct.toFixed(1)}%`);
  }
  const hasAlert = alerts.length > 0;
  const coresLabel = metrics?.cpu_cores ? `${metrics.cpu_cores} 核` : '主机';
  const ramGbLabel = metrics ? `${Math.max(1, Math.round(metrics.mem_total_mb / 1024))}G` : '';

  const diskSub =
    metrics && metrics.disk_root_total_gb !== undefined && metrics.disk_root_used_gb !== undefined
      ? `已用 ${metrics.disk_root_used_gb.toFixed(1)} / ${metrics.disk_root_total_gb.toFixed(1)} GB`
      : metrics
        ? `根分区已用 ${metrics.disk_root_used_pct.toFixed(1)}%`
        : '—';

  const kpiCards: Array<{ key: OpsMetricKey; label: string; value: string; sub: string; pct: number; alert: boolean }> = [
    {
      key: 'cpu',
      label: 'CPU 占用',
      value: metrics ? `${metrics.cpu_usage_pct.toFixed(1)}%` : '…',
      sub: metrics
        ? `负载 ${metrics.load_avg.map((n) => n.toFixed(2)).join(' / ')}`
        : '正在采集…',
      pct: cpuPct,
      alert: cpuPct >= THRESHOLD_PCT,
    },
    {
      key: 'mem',
      label: '内存占用',
      value: metrics ? `${memPct}%` : '…',
      sub: metrics ? formatMbPair(metrics.mem_used_mb, metrics.mem_total_mb) : '正在采集…',
      pct: memPct,
      alert: memPct >= THRESHOLD_PCT,
    },
    {
      key: 'swap',
      label: 'Swap 交换空间',
      value: metrics ? `${swapPct}%` : '…',
      sub:
        metrics && metrics.swap_total_mb > 0
          ? formatMbPair(metrics.swap_used_mb, metrics.swap_total_mb)
          : metrics
            ? '未启用 Swap（0 / 0 MB）'
            : '正在采集…',
      pct: swapPct,
      alert: false,
    },
    {
      key: 'disk',
      label: '根分区磁盘',
      value: metrics ? `${metrics.disk_root_used_pct.toFixed(1)}%` : '…',
      sub: diskSub,
      pct: diskPct,
      alert: diskPct >= THRESHOLD_PCT,
    },
  ];

  const scrollToSectionInstant = useCallback((anchor: OpsAnchor) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (anchor === 'health') {
      const target = healthSectionRef.current;
      if (!target) {
        container.scrollTop = 0;
        return;
      }
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      container.scrollTop = Math.max(
        0,
        container.scrollTop + (targetRect.top - containerRect.top) - 12
      );
      return;
    }
    const target = anchor === 'snapshots' ? snapshotsSectionRef.current : auditSectionRef.current;
    if (!target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    container.scrollTop = Math.max(
      0,
      container.scrollTop + (targetRect.top - containerRect.top) - 12
    );
  }, []);

  const handleAnchorClick = useCallback(
    (anchor: OpsAnchor) => {
      setActiveAnchor(anchor);
      scrollToSectionInstant(anchor);
    },
    [scrollToSectionInstant]
  );

  // Instant jump when navigated to /ops#health|snapshots|audit (no smooth scroll animation; once per request nonce)
  const lastHandledAnchorNonceRef = useRef(0);
  useEffect(() => {
    if (!isActive || !focusAnchor || focusAnchorNonce === lastHandledAnchorNonceRef.current) return;
    lastHandledAnchorNonceRef.current = focusAnchorNonce;
    const raf = window.requestAnimationFrame(() => {
      setActiveAnchor(focusAnchor);
      scrollToSectionInstant(focusAnchor);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isActive, focusAnchor, focusAnchorNonce, scrollToSectionInstant]);

  const handleContainerScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const topEdge = container.getBoundingClientRect().top + 48;
    const auditEl = auditSectionRef.current;
    const snapshotsEl = snapshotsSectionRef.current;
    if (auditEl && auditEl.getBoundingClientRect().top <= topEdge) {
      setActiveAnchor('audit');
    } else if (snapshotsEl && snapshotsEl.getBoundingClientRect().top <= topEdge) {
      setActiveAnchor('snapshots');
    } else {
      setActiveAnchor('health');
    }
  }, []);

  const selectedCommitObj = etcCommits.find((c) => c.hash === selectedCommit);
  const backupBadge = describeBackupStatus(backupStatus);

  const logIds = useMemo(() => logs.map((l) => l.id), [logs]);
  const logStagger = useOnceSeenStagger(logIds, !loading);
  const scrollFade = useScrollEdgeFade(scrollContainerRef, `${logs.length}:${loading}`);
  const rollbackModal = useAnimatedPresence(confirmRollbackOpen, 220);

  return (
    <div
      ref={scrollContainerRef}
      onScroll={handleContainerScroll}
      data-scroll-fade={scrollFade}
      className="h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]"
    >
      <div data-page-stagger-root="true" className="max-w-4xl mx-auto space-y-4">
        <PageHeader
          title="主机体检"
          description="实时监测服务器健康状态、/etc 配置快照与命令执行审计（每 30 秒自动刷新）"
          actions={
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] font-mono tabular-nums">
                <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                {lastUpdated ? `最后更新 ${formatClockTime(lastUpdated)}` : '正在获取…'}
              </span>
              <button
                type="button"
                disabled={refreshing}
                data-loading={refreshing ? 'true' : undefined}
                onClick={() => void fetchSnapshot(false)}
                className="btn-secondary h-10 md:h-9 px-3.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                刷新
              </button>
            </div>
          }
          tabs={
            <nav aria-label="主机体检页内索引">
              <SegmentedTabs
                size="sm"
                activeKey={activeAnchor}
                onChange={handleAnchorClick}
                items={[
                  {
                    key: 'health',
                    label: '健康',
                    icon: <Activity className="h-3.5 w-3.5" />,
                  },
                  {
                    key: 'snapshots',
                    label: '快照',
                    icon: <RotateCcw className="h-3.5 w-3.5" />,
                  },
                  {
                    key: 'audit',
                    label: '审计',
                    badge: loading ? '…' : logs.length,
                    icon: <Terminal className="h-3.5 w-3.5" />,
                  },
                ]}
              />
            </nav>
          }
        />

        {/* Section 1: 健康（健康结论横幅 + 4 KPI 卡） */}
        <section ref={healthSectionRef} id="ops-health" className="space-y-4">
        {/* Top Health Conclusion Banner */}
        {loading ? (
          <div className="skeleton h-16 w-full rounded-[var(--radius-card)]" />
        ) : metrics ? (
          <div
            data-ops-health-banner={hasAlert ? 'alert' : 'healthy'}
            className={
              hasAlert
                ? 'rounded-[var(--radius-card)] border px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 bg-[var(--danger-soft)] border-[var(--danger-border)]'
                : 'muse-card px-4 py-3.5 flex flex-wrap items-center justify-between gap-3'
            }
          >
            <div className="flex items-center gap-3 min-w-0">
              {hasAlert ? (
                <AlertTriangle className="h-5 w-5 text-[var(--danger)] shrink-0" />
              ) : (
                <span
                  className="h-2.5 w-2.5 rounded-full bg-[var(--success)] shrink-0"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <div
                  className={`text-[15px] font-bold tabular-nums ${
                    hasAlert ? 'text-[var(--danger)]' : 'text-[var(--text-primary)]'
                  }`}
                >
                  {hasAlert
                    ? `发现资源超标：${alerts.join('、')} 超过 ${THRESHOLD_PCT}%`
                    : `一切正常 · ${coresLabel} ${ramGbLabel} · 已运行 ${formatUptime(metrics.uptime_sec)}`}
                </div>
                <div className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                  {hasAlert
                    ? `${coresLabel} ${ramGbLabel} · 已运行 ${formatUptime(metrics.uptime_sec)}，建议在对话中排查高占用进程`
                    : `CPU、内存、磁盘均在安全阈值（< ${THRESHOLD_PCT}%）以内`}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* 4 Unified Neutral-Label KPI Cards */}
        {loading ? (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="muse-card p-[var(--density-card-pad)] space-y-3">
                <div className="skeleton h-4 w-20 rounded-[var(--radius-pill)]" />
                <div className="skeleton h-7 w-16 rounded-[var(--radius-control)]" />
                <div className="skeleton h-2 w-full rounded-[var(--radius-pill)]" />
                <div className="skeleton h-3.5 w-28 rounded-[var(--radius-pill)]" />
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {kpiCards.map((k) => {
              const bar = resolveOpsProgressTone(k.key, k.pct);
              return (
                <div
                  key={k.label}
                  className={`muse-card p-[var(--density-card-pad)] space-y-2.5 min-w-0 ${
                    k.alert ? 'border-[var(--danger)]' : ''
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--text-secondary)]">
                    {k.label}
                  </div>
                  <div
                    className={`text-2xl font-mono font-bold tabular-nums ${
                      k.alert ? 'text-[var(--danger)]' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {k.value}
                  </div>
                  <div className="h-2 w-full rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] overflow-hidden">
                    <div
                      data-kpi-metric={k.key}
                      data-kpi-tone={bar.tone}
                      className={`h-full rounded-[var(--radius-pill)] transition-all duration-300 ${bar.className}`}
                      style={{ width: `${k.pct}%` }}
                    />
                  </div>
                  <div className="text-xs font-mono text-[var(--text-secondary)] truncate tabular-nums">
                    {k.sub}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </section>

        {/* Cross-page compact summaries (backup lives in 记忆 → 备份与恢复; drafts live in 宠物 → 草稿审核) */}
        <div className="space-y-2.5">
        {/* Backup Status One-Line Summary (full 9a card lives in 记忆 → 备份与恢复) */}
        <div className="muse-card px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
            <HardDrive
              className={`h-4 w-4 shrink-0 ${
                backupBadge.isAlert ? 'text-[var(--danger)]' : 'text-[var(--primary)]'
              }`}
            />
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              记忆与数据库备份
            </span>
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[var(--radius-pill)] text-[11px] font-medium ${backupBadge.toneClass}`}
            >
              {backupBadge.dotClass && (
                <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${backupBadge.dotClass}`} aria-hidden="true" />
              )}
              {backupBadge.text}
            </span>
            <span className="text-[11px] font-mono text-[var(--text-secondary)] tabular-nums">
              最近成功：
              {backupStatus?.last_success_at
                ? formatDateTime24(backupStatus.last_success_at)
                : '暂无成功记录'}
            </span>
          </div>
          <button
            type="button"
            onClick={onJumpVaultBackup}
            className="btn-secondary h-10 md:h-8 px-3 text-xs inline-flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <span>前往备份与恢复</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Pet Draft Review Summary Card (full governance channel lives in 宠物 → 草稿审核) */}
        <div
          className={`muse-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
            pendingPetDraftCount === 0 ? 'opacity-80' : ''
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
            <MessageSquare
              className={`h-4 w-4 shrink-0 ${
                pendingPetDraftCount > 0 ? 'text-[var(--warning)]' : 'text-[var(--text-muted)]'
              }`}
            />
            <span
              className={`text-xs font-semibold ${
                pendingPetDraftCount > 0
                  ? 'text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              宠物草稿待审{' '}
              <span
                className={`font-mono tabular-nums px-1.5 py-0.5 rounded-[var(--radius-pill)] ${
                  pendingPetDraftCount > 0
                    ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                    : 'bg-[var(--neutral-bg)] text-[var(--text-muted)]'
                }`}
              >
                {pendingPetDraftCount}
              </span>{' '}
              条
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              治理通道与脱敏关口已归位至宠物页
            </span>
          </div>
          <button
            type="button"
            onClick={onJumpPetReviews}
            className="btn-secondary h-10 md:h-8 px-3 text-xs inline-flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <span>前往宠物草稿审核</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
        </div>

        {/* Section 2: 快照（/etc 配置快照回滚） */}
        <section ref={snapshotsSectionRef} id="ops-snapshots" className="muse-card p-[var(--density-card-pad)] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)]">
                <RotateCcw className="h-4 w-4 text-[var(--danger)]" />
                <span>系统配置（/etc）快照回滚</span>
              </div>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                误改配置后可选择历史快照申请回滚，提交后会进入 L3 高危审批
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <select
                value={selectedCommit}
                onChange={(e) => setSelectedCommit(e.target.value)}
                aria-label="选择配置快照版本"
                className="h-10 md:h-9 w-full sm:w-auto sm:min-w-[230px] max-w-full rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] pl-3 pr-9 truncate text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
              >
                {etcCommits.length === 0 ? (
                  <option value="HEAD~1">上一版本 · HEAD~1</option>
                ) : (
                  etcCommits.map((c) => (
                    <option key={`${c.hash}-${c.date}`} value={c.hash}>
                      {c.date} · {c.hash.slice(0, 7)}
                    </option>
                  ))
                )}
              </select>

              <button
                type="button"
                onClick={() => setConfirmRollbackOpen(true)}
                className="btn-danger-outline h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                申请回滚配置
              </button>
            </div>
          </div>

          {selectedCommitObj && (
            <p
              data-ops-snapshot-desc="true"
              className="text-xs text-[var(--text-secondary)] bg-[var(--bg-soft)] border border-[var(--border)] rounded-[var(--radius-control)] px-3 py-2 break-words [overflow-wrap:anywhere]"
            >
              <span className="font-mono text-[var(--text-muted)] mr-1.5">
                {selectedCommitObj.hash.slice(0, 7)}
              </span>
              <span>{selectedCommitObj.message}</span>
            </p>
          )}

          {notice && (
            <div className="rounded-[var(--radius-control)] bg-[var(--warning-soft)] border border-[var(--warning-border)] px-3.5 py-2.5 text-xs text-[var(--warning)] flex items-center justify-between gap-2">
              <span className="flex items-center gap-1 flex-wrap"><CopyIdText text={notice} /></span>
              <button
                type="button"
                onClick={onJumpApprovals}
                className="btn-tactile btn-touch px-2 underline font-semibold shrink-0 cursor-pointer inline-flex items-center"
              >
                去审批页确认
              </button>
            </div>
          )}
        </section>

        {/* Section 3: 审计（Shell 命令执行审计时间线） */}
        <section ref={auditSectionRef} id="ops-audit" className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-[var(--text-primary)]">命令执行审计</span>
            <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
              {loading ? '…' : `${logs.length} 条记录`}
            </span>
          </div>

          <div data-mobile-solid-list="true" className="muse-card overflow-hidden">
            {loading ? (
              <div className="p-4 space-y-2.5">
                <div className="skeleton h-9 w-full rounded-[var(--radius-control)]" />
                <div className="skeleton h-9 w-full rounded-[var(--radius-control)]" />
              </div>
            ) : logs.length === 0 ? (
              <div className="py-12 text-center text-xs text-[var(--text-secondary)]">
                暂无命令执行记录，可以在对话页发送 <code className="font-mono">/shell echo ok</code> 试一下
              </div>
            ) : (
              logs.map((log) => (
                <AuditLogRow key={log.id} log={log} staggerIdx={logStagger.get(log.id)} />
              ))
            )}
          </div>
        </section>
      </div>

      {/* Rollback Impact Confirmation Modal */}
      {rollbackModal.mounted && (
        <div
          data-overlay-stage={rollbackModal.stage}
          className={`overlay-backdrop-${rollbackModal.stage} fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] backdrop-blur-[2px] p-4 ${
            rollbackModal.stage === 'exit' ? 'pointer-events-none' : ''
          }`}
          onClick={() => setConfirmRollbackOpen(false)}
        >
          <div
            className={`modal-panel-${rollbackModal.stage} w-full max-w-md muse-card p-6 space-y-4`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="h-9 w-9 rounded-[var(--radius-pill)] bg-[var(--danger-soft)] text-[var(--danger)] flex items-center justify-center shrink-0">
                  <AlertTriangle className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    确认申请回滚 /etc 配置？
                  </h3>
                  <p className="text-xs text-[var(--text-secondary)]">
                    该操作属于 L3 高危运维变更
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmRollbackOpen(false)}
                aria-label="关闭"
                className="btn-icon h-10 w-10 md:h-8 md:w-8 cursor-pointer shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] p-3.5 space-y-1.5 text-xs">
              <div className="text-[var(--text-secondary)]">
                目标快照：
                <span className="font-semibold text-[var(--text-primary)] ml-1">
                  {selectedCommitObj
                    ? `${selectedCommitObj.date} · ${selectedCommitObj.message} (${selectedCommitObj.hash})`
                    : selectedCommit}
                </span>
              </div>
              <p className="text-[var(--text-secondary)] leading-relaxed">
                <strong>可能影响：</strong>回滚会还原 /etc 下的系统文件，可能影响 SSH、防火墙、Caddy 或 systemd 服务配置。提交后仅创建审批单，需你在审批页点击「通过并执行」才会生效。
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmRollbackOpen(false)}
                className="btn-secondary h-10 md:h-9 px-4 text-xs cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submittingRollback}
                data-loading={submittingRollback ? 'true' : undefined}
                onClick={() => void handleConfirmRollback()}
                className="btn-danger h-10 md:h-9 px-5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                {submittingRollback && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submittingRollback ? '正在提交…' : '确认提交回滚审批'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
