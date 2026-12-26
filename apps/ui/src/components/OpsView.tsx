import { useBackOverlay } from '../lib/appBack';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  Clock,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Terminal,
  X,
} from 'lucide-react';
import type {
  BackupManifest,
  BackupStatusDto,
  EtckeeperCommit,
  OpsAuditLogDto,
  SysMetricsData,
  WsClientMessage,
} from '@my-agent/shared';
import { api } from '../lib/api';
import { describeBackupStatus } from '../lib/backupStatus';
import { formatCommandWithTruncatedPaths, formatDateTime24 } from '../lib/formatDisplay';
import { useAnimatedPresence } from '../lib/motionOrchestration';
import type { OpsAnchor } from '../lib/routes';
import { useScrollEdgeFade } from '../lib/scrollMotion';
import { ApiError } from '../lib/tenant';
import type { WsSubscribeFn } from '../lib/ws';
import { CopyIdText } from './CopyIdTag';
import { AnimatedDisclosure } from './AnimatedDisclosure';
import { OpsTasksPanel } from './ops/OpsTasksPanel';
import { PageHeader, PageSelect } from './PageHeader';
import { ScheduledTasksPanel } from './ScheduledTasksPanel';

type OpsViewTab = OpsAnchor | 'schedules';

interface OpsViewProps {
  isActive?: boolean;
  focusAnchor?: OpsAnchor | null;
  focusAnchorNonce?: number;
  subscribeWs: WsSubscribeFn;
  sendWs: (msg: WsClientMessage) => void;
  backupSignal?: number;
  onJumpApprovals: () => void;
  onJumpVaultBackup: () => void;
}

const THRESHOLD_PCT = 85;

function formatClockTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function OpsView({
  isActive = true,
  focusAnchor = null,
  focusAnchorNonce = 0,
  subscribeWs,
  sendWs,
  backupSignal = 0,
  onJumpApprovals,
  onJumpVaultBackup,
}: OpsViewProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const healthSectionRef = useRef<HTMLElement>(null);
  const snapshotsSectionRef = useRef<HTMLElement>(null);

  const [activeAnchor, setActiveAnchor] = useState<OpsViewTab>(focusAnchor ?? 'health');
  const [metrics, setMetrics] = useState<SysMetricsData | null>(null);
  const [etcCommits, setEtcCommits] = useState<EtckeeperCommit[]>([]);
  const [auditLogs, setAuditLogs] = useState<OpsAuditLogDto[]>([]);
  const [auditRefreshing, setAuditRefreshing] = useState(false);
  const [backupStatus, setBackupStatus] = useState<BackupStatusDto | null>(null);
  const [manifestOpen, setManifestOpen] = useState(false);
  const [manifestLoading, setManifestLoading] = useState(false);
  const [manifest, setManifest] = useState<BackupManifest | null>(null);
  const [manifestEmpty, setManifestEmpty] = useState(false);
  const [manifestLoaded, setManifestLoaded] = useState(false);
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
      const [m, commits, backup, audits] = await Promise.all([
        api.getMetrics().catch(() => null),
        api.getEtckeeperLog(15).catch(() => null),
        api.getBackupStatus().catch(() => null),
        api.listAuditLogs(50).catch(() => null),
      ]);
      setMetrics(m);
      if (commits) setEtcCommits(commits);
      if (backup) setBackupStatus(backup);
      if (audits) setAuditLogs(audits);
      if (commits?.length) {
        setSelectedCommit((prev) =>
          commits.some((c) => c.hash === prev) ? prev : commits[0]!.hash
        );
      }
      if (m) setLastUpdated(Date.now());
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const loadBackupManifest = useCallback(async () => {
    setManifestLoading(true);
    try {
      const data = await api.getBackupManifest();
      setManifest(data);
      setManifestEmpty(!data);
      setManifestLoaded(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setManifest(null);
        setManifestEmpty(true);
        setManifestLoaded(true);
      } else {
        setManifest(null);
        setManifestEmpty(true);
        setManifestLoaded(true);
      }
    } finally {
      setManifestLoading(false);
    }
  }, []);

  const handleToggleManifest = useCallback(() => {
    setManifestOpen((prev) => {
      const next = !prev;
      if (next && !manifestLoaded && !manifestLoading) {
        void loadBackupManifest();
      }
      return next;
    });
  }, [loadBackupManifest, manifestLoaded, manifestLoading]);

  const handleRefreshAuditLogs = useCallback(async () => {
    setAuditRefreshing(true);
    try {
      const audits = await api.listAuditLogs(50);
      setAuditLogs(audits);
    } catch {
      // keep existing audit list on transient error
    } finally {
      setAuditRefreshing(false);
    }
  }, []);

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

  const formatPct = (value: number) => `${Math.min(100, Math.max(0, value)).toFixed(1)}%`;
  const resources = metrics ? [
    { id: 'cpu', label: 'CPU', usage: metrics.cpu_usage_pct },
    { id: 'memory', label: '内存', usage: metrics.mem_total_mb > 0 ? (metrics.mem_used_mb / metrics.mem_total_mb) * 100 : null },
    { id: 'disk', label: '磁盘', usage: metrics.disk_root_used_pct },
  ] : [];
  const alerts = resources.flatMap(({ label, usage }) =>
    usage !== null && usage >= THRESHOLD_PCT ? [`${label} ${formatPct(usage)}`] : []);
  const hasAlert = alerts.length > 0;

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
    const target = snapshotsSectionRef.current;
    if (!target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    container.scrollTop = Math.max(
      0,
      container.scrollTop + (targetRect.top - containerRect.top) - 12
    );
  }, []);

  const handleAnchorClick = useCallback(
    (anchor: OpsViewTab) => {
      setActiveAnchor(anchor);
      if (anchor === 'schedules') {
        const container = scrollContainerRef.current;
        if (container) container.scrollTop = 0;
        return;
      }
      window.requestAnimationFrame(() => {
        scrollToSectionInstant(anchor);
      });
    },
    [scrollToSectionInstant]
  );

  // Instant jump when navigated to /ops#health|snapshots (no smooth scroll animation; once per request nonce)
  const lastHandledAnchorNonceRef = useRef(0);
  useEffect(() => {
    if (!isActive || focusAnchorNonce === lastHandledAnchorNonceRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      if (activeAnchor === 'schedules') {
        setActiveAnchor(focusAnchor ?? 'health');
        return;
      }
      lastHandledAnchorNonceRef.current = focusAnchorNonce;
      setActiveAnchor(focusAnchor ?? 'health');
      if (focusAnchor) scrollToSectionInstant(focusAnchor);
      else if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeAnchor, isActive, focusAnchor, focusAnchorNonce, scrollToSectionInstant]);

  const handleContainerScroll = useCallback(() => {
    if (activeAnchor === 'schedules') return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const topEdge = container.getBoundingClientRect().top + 48;
    const snapshotsEl = snapshotsSectionRef.current;
    if (snapshotsEl && snapshotsEl.getBoundingClientRect().top <= topEdge) {
      setActiveAnchor('snapshots');
    } else {
      setActiveAnchor('health');
    }
  }, [activeAnchor]);

  const selectedCommitObj = etcCommits.find((c) => c.hash === selectedCommit);
  const backupBadge = describeBackupStatus(backupStatus);

  const scrollFade = useScrollEdgeFade(scrollContainerRef, String(etcCommits.length) + ':' + loading + ':' + hasAlert);
  useBackOverlay(isActive && confirmRollbackOpen, () => setConfirmRollbackOpen(false));
  const rollbackModal = useAnimatedPresence(confirmRollbackOpen);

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
          description="资源异常与 /etc 配置快照（每 30 秒自动刷新）"
          actions={
            <div className="flex flex-wrap items-center gap-3">
              <PageSelect
                label="体检视图"
                activeKey={activeAnchor}
                onChange={handleAnchorClick}
                items={[
                  { key: 'health', label: '健康' },
                  { key: 'snapshots', label: '快照' },
                  { key: 'schedules', label: '定时任务' },
                ]}
              />
              <span className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] font-mono tabular-nums">
                <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                {lastUpdated ? `最后更新 ${formatClockTime(lastUpdated)}` : '正在获取…'}
              </span>
              <button
                type="button"
                disabled={refreshing}
                data-loading={refreshing ? 'true' : undefined}
                onClick={() => void fetchSnapshot(false)}
                className="btn-secondary h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                刷新
              </button>
            </div>
          }
        />

        {activeAnchor === 'schedules' ? (
          <ScheduledTasksPanel mode="ops" isActive={isActive} />
        ) : (
          <>
        <section ref={healthSectionRef} aria-label="主机健康概览" aria-live="polite" className="space-y-3">
          {resources.length > 0 && (
            <dl className="grid grid-cols-3 gap-2 sm:gap-3">
              {resources.map(({ id, label, usage }) => (
                <div key={id} data-host-resource={id} className="muse-card min-w-0 px-3 py-3 sm:px-4">
                  <dt className="text-sm text-[var(--text-secondary)]">{label}</dt>
                  <dd key={usage === null ? 'empty' : formatPct(usage)} className="mt-1 font-mono text-lg sm:text-xl font-medium tabular-nums text-[var(--text-primary)]">
                    <span>{usage === null ? '—' : formatPct(usage)}</span>
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {loading ? (
            <div className="skeleton h-16 w-full rounded-[var(--radius-card)]" />
          ) : !metrics ? (
            <p className="text-sm text-[var(--text-secondary)]">无法取得主机体检数据</p>
          ) : hasAlert ? (
            <div data-ops-health-banner="alert" className="muse-card border-[var(--border)] p-4">
              <div className="flex items-center gap-2 font-medium text-[var(--text-secondary)]">
                <AlertTriangle className="h-4 w-4" />
                <span>资源用量达到告警阈值（{THRESHOLD_PCT}%）</span>
              </div>
              <ul className="mt-2 space-y-1 text-sm text-[var(--text-secondary)]">
                {alerts.map((alert) => <li key={alert}>{alert}</li>)}
              </ul>
            </div>
          ) : (
            <p data-ops-health-banner="healthy" className="text-sm text-[var(--text-secondary)]">暂无异常</p>
          )}
        </section>

        <div className="space-y-3">
        {/* Backup Status Summary & On-Demand Backup Manifest */}
        <div className="muse-card px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0 flex-wrap">
              <HardDrive
                className={`h-4 w-4 shrink-0 ${
                  backupBadge.isAlert ? 'text-[var(--danger)]' : 'text-[var(--primary)]'
                }`}
              />
              <span className="text-sm font-medium text-[var(--text-primary)]">
                记忆与数据库备份
              </span>
              <span
                className={`inline-flex items-center gap-2 px-2 py-1 rounded-[var(--radius-pill)] text-xs font-medium ${backupBadge.toneClass}`}
              >
                {backupBadge.showSuccessDot && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />}
                {backupBadge.text}
              </span>
              <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
                最近成功：
                {backupStatus?.last_success_at
                  ? formatDateTime24(backupStatus.last_success_at)
                  : '暂无成功记录'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                aria-expanded={manifestOpen}
                onClick={handleToggleManifest}
                className="btn-secondary h-10 md:h-8 px-3 text-sm inline-flex items-center gap-1 cursor-pointer"
              >
                <span>{manifestOpen ? '收起备份清单' : '查看备份清单'}</span>
                <ChevronDown className="disclosure-chevron h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onJumpVaultBackup}
                className="btn-secondary h-10 md:h-8 px-3 text-sm inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <span>前往备份与恢复</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <AnimatedDisclosure open={manifestOpen}>
            <div className="mt-3 border-t border-[var(--border)] pt-3 space-y-3 text-sm">
              {manifestLoading ? (
                <div role="status" aria-label="正在读取备份清单" className="space-y-2 py-1">
                  <div className="skeleton h-4 w-3/4 rounded-[var(--radius-control)]" />
                  <div className="skeleton h-4 w-1/2 rounded-[var(--radius-control)]" />
                </div>
              ) : !manifest || manifestEmpty ? (
                <p className="text-[var(--text-secondary)]">
                  尚未生成备份清单，请先执行一次备份。
                </p>
              ) : (
                <div className="space-y-3 font-mono tabular-nums">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--text-secondary)]">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span>备份时间：{formatDateTime24(manifest.created_at_ms)}</span>
                      <span>数据库：{manifest.db_encrypted ? '已加密 (.enc)' : '未加密'}</span>
                      <span>文件数：{manifest.files.length}</span>
                      <span>总大小：{formatBytes(manifest.total_bytes)}</span>
                    </div>
                    <button
                      type="button"
                      disabled={manifestLoading}
                      onClick={() => void loadBackupManifest()}
                      className="btn-secondary h-7 px-2 text-sm inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`h-3 w-3 ${manifestLoading ? 'animate-spin' : ''}`} />
                      <span>刷新清单</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
                    <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2">
                      <div className="text-sm text-[var(--text-muted)]">记忆文件</div>
                      <div className="text-sm font-medium text-[var(--text-primary)]">{manifest.counts.memory_files}</div>
                    </div>
                    <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2">
                      <div className="text-sm text-[var(--text-muted)]">技能文件</div>
                      <div className="text-sm font-medium text-[var(--text-primary)]">{manifest.counts.skill_files}</div>
                    </div>
                    <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2">
                      <div className="text-sm text-[var(--text-muted)]">会话</div>
                      <div className="text-sm font-medium text-[var(--text-primary)]">{manifest.counts.sessions}</div>
                    </div>
                    <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2">
                      <div className="text-sm text-[var(--text-muted)]">消息</div>
                      <div className="text-sm font-medium text-[var(--text-primary)]">{manifest.counts.messages}</div>
                    </div>
                    <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2">
                      <div className="text-sm text-[var(--text-muted)]">任务</div>
                      <div className="text-sm font-medium text-[var(--text-primary)]">{manifest.counts.tasks}</div>
                    </div>
                    <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2">
                      <div className="text-sm text-[var(--text-muted)]">审批</div>
                      <div className="text-sm font-medium text-[var(--text-primary)]">{manifest.counts.approvals}</div>
                    </div>
                  </div>

                  {Array.isArray(manifest.tenants) && manifest.tenants.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <div className="text-sm text-[var(--text-secondary)]">
                        租户加密快照（{manifest.tenants.length} 个）
                      </div>
                      <div className="space-y-1">
                        {manifest.tenants.map((tenant, idx) => (
                          <div
                            key={tenant.user_id}
                            className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-2 space-y-1 text-sm text-[var(--text-secondary)]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[var(--text-primary)]">租户 #{idx + 1}</span>
                              <span>
                                {tenant.db_encrypted ? '已加密' : '未加密'} · 记忆 {tenant.counts.memory_files} · 会话 {tenant.counts.sessions} · 消息 {tenant.counts.messages}
                              </span>
                            </div>
                            <details className="text-xs text-[var(--text-muted)]">
                              <summary className="cursor-pointer select-none hover:text-[var(--text-primary)]">
                                查看租户标识
                              </summary>
                              <div className="mt-1 font-mono break-all text-[var(--text-secondary)]">
                                {tenant.user_id}
                              </div>
                            </details>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </AnimatedDisclosure>
        </div>

        {/* Collapsible Background Tasks Observability Panel */}
        <OpsTasksPanel isActive={isActive} subscribeWs={subscribeWs} />

        </div>

        {/* Section 2: 快照（/etc 配置快照回滚） */}
        <section ref={snapshotsSectionRef} aria-label="系统配置快照" className="muse-card p-[var(--density-card-pad)] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                <RotateCcw className="h-4 w-4 text-[var(--text-secondary)]" />
                <span>系统配置（/etc）快照回滚</span>
              </div>
              <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                误改配置后可选择历史快照申请回滚，提交后会进入 L3 高危审批
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <select
                value={selectedCommit}
                onChange={(e) => setSelectedCommit(e.target.value)}
                aria-label="选择配置快照版本"
                className="h-10 md:h-9 w-full sm:w-auto sm:min-w-[230px] max-w-full rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] pl-3 pr-8 truncate text-sm font-mono text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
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
                className="btn-secondary h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                申请回滚配置
              </button>
            </div>
          </div>

          {selectedCommitObj && (
            <p
              data-ops-snapshot-desc="true"
              className="text-sm text-[var(--text-secondary)] bg-[var(--bg-soft)] rounded-[var(--radius-control)] px-3 py-2 break-words [overflow-wrap:anywhere]"
            >
              <span className="font-mono text-[var(--text-muted)] mr-1.5">
                {selectedCommitObj.hash.slice(0, 7)}
              </span>
              <span><CopyIdText text={selectedCommitObj.message} /></span>
            </p>
          )}

          {notice && (
            <div className="rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-secondary)] flex items-center justify-between gap-2">
              <span className="flex items-center gap-1 flex-wrap"><CopyIdText text={notice} /></span>
              <button
                type="button"
                onClick={onJumpApprovals}
                className="btn-tactile btn-touch px-2 underline font-medium shrink-0 cursor-pointer inline-flex items-center"
              >
                去审批页确认
              </button>
            </div>
          )}
        </section>

        {/* Section 3: 近期运维审计流水 */}
        <section aria-label="近期运维审计流水" className="muse-card p-[var(--density-card-pad)] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
                <Terminal className="h-4 w-4 text-[var(--primary)]" />
                <span>近期运维审计流水</span>
                <span className="text-xs font-mono font-normal text-[var(--text-muted)] tabular-nums">
                  {auditLogs.length} 条
                </span>
              </div>
              <p className="text-sm text-[var(--text-secondary)] mt-0.5">
                记录通过 ops-hand 执行的 Shell 命令与 /etc 变更历史
              </p>
            </div>
            <button
              type="button"
              disabled={auditRefreshing}
              onClick={() => void handleRefreshAuditLogs()}
              className="btn-secondary h-9 md:h-8 px-3 text-sm inline-flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${auditRefreshing ? 'animate-spin' : ''}`} />
              <span>刷新流水</span>
            </button>
          </div>

          {auditLogs.length === 0 ? (
            <p className="text-sm text-[var(--text-secondary)] py-2">暂无运维审计记录</p>
          ) : (
            <div className="divide-y divide-[var(--border)] rounded-[var(--radius-control)] bg-[var(--bg-soft)] overflow-hidden">
              {auditLogs.map((log) => {
                const ok = log.exit_code === 0;
                return (
                  <div key={log.id} className="px-3 py-3 space-y-1 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <code className="font-mono text-[var(--text-primary)] break-all">
                        <CopyIdText text={formatCommandWithTruncatedPaths(log.command, 56)} />
                      </code>
                      <div className="flex items-center gap-2 shrink-0 tabular-nums text-xs">
                        <span className="px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--text-secondary)]">
                          {ok ? '成功' : `退出 ${log.exit_code ?? '异常'}`}
                        </span>
                        {log.duration_ms !== null && (
                          <span className="font-mono text-[var(--text-muted)]">{log.duration_ms}ms</span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[var(--text-muted)] tabular-nums">
                      <span>{formatDateTime24(log.created_at)}</span>
                      {log.approval_id && (
                        <details className="font-sans">
                          <summary className="cursor-pointer select-none hover:text-[var(--text-primary)]">
                            审批详情
                          </summary>
                          <div className="mt-1 font-mono text-[var(--text-secondary)] break-all">
                            {log.approval_id}
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
          </>
        )}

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
            onAnimationEnd={rollbackModal.onAnimationEnd}
            className={`modal-panel-${rollbackModal.stage} w-full max-w-md muse-card p-6 space-y-4`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="h-9 w-9 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--text-secondary)] flex items-center justify-center shrink-0">
                  <AlertTriangle className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-base font-bold text-[var(--text-primary)]">
                    确认申请回滚 /etc 配置？
                  </h3>
                  <p className="text-sm text-[var(--text-secondary)]">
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

            <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] p-4 space-y-2 text-sm">
              <div className="text-[var(--text-secondary)]">
                目标快照：
                <span className="font-medium text-[var(--text-primary)] ml-1">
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
                className="btn-secondary h-10 md:h-9 px-4 text-sm cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submittingRollback}
                data-loading={submittingRollback ? 'true' : undefined}
                onClick={() => void handleConfirmRollback()}
                className="btn-secondary h-10 md:h-9 px-6 text-sm inline-flex items-center gap-2 cursor-pointer"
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
