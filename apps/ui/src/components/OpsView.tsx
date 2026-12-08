import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileEdit,
  HardDrive,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import type {
  BackupStatusDto,
  EtckeeperCommit,
  OpsAuditLogDto,
  OpsDailyNoteResultDto,
  PetDraftReviewDto,
  SysMetricsData,
  WsClientMessage,
} from '@my-agent/shared';
import { api } from '../lib/api';
import type { WsSubscribeFn } from '../lib/ws';
import { PageHeader } from './PageHeader';

interface OpsViewProps {
  isActive?: boolean;
  subscribeWs: WsSubscribeFn;
  sendWs: (msg: WsClientMessage) => void;
  onJumpApprovals: () => void;
}

const THRESHOLD_PCT = 85;

function progressTone(pct: number): string {
  if (pct >= THRESHOLD_PCT) return 'bg-[var(--danger)]';
  if (pct >= 70) return 'bg-[var(--warning)]';
  return 'bg-[var(--success)]';
}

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

function AuditLogRow({ log }: { log: OpsAuditLogDto }) {
  const [expanded, setExpanded] = useState(false);
  const ok = log.exit_code === 0;

  return (
    <div className="border-b border-[var(--border)] last:border-b-0">
      <button
        type="button"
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

        <span
          className={`px-2 py-0.5 rounded-[var(--radius-pill)] text-[11px] font-mono font-semibold shrink-0 ${
            ok
              ? 'bg-[var(--success-soft)] text-[var(--success)]'
              : 'bg-[var(--danger-soft)] text-[var(--danger)]'
          }`}
        >
          {ok ? '成功' : `退出 ${log.exit_code ?? '?'}`}
        </span>

        <code className="flex-1 text-xs font-mono text-[var(--text-primary)] truncate">
          $ {log.command}
        </code>

        <span className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums shrink-0">
          {log.duration_ms ?? 0}ms
        </span>
        <span className="hidden sm:inline text-[11px] font-mono text-[var(--text-muted)] tabular-nums shrink-0">
          {new Date(log.created_at).toLocaleTimeString()}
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

export function OpsView({ isActive = true, subscribeWs, sendWs, onJumpApprovals }: OpsViewProps) {
  const [metrics, setMetrics] = useState<SysMetricsData | null>(null);
  const [logs, setLogs] = useState<OpsAuditLogDto[]>([]);
  const [etcCommits, setEtcCommits] = useState<EtckeeperCommit[]>([]);
  const [backupStatus, setBackupStatus] = useState<BackupStatusDto | null>(null);
  const [runningBackup, setRunningBackup] = useState(false);
  const [showManifest, setShowManifest] = useState(false);
  const [backupNotice, setBackupNotice] = useState('');
  const [petDrafts, setPetDrafts] = useState<PetDraftReviewDto[]>([]);
  const [reviewComments, setReviewComments] = useState<Record<string, string>>({});
  const [reviewBusyId, setReviewBusyId] = useState<string | null>(null);
  const [reviewNotice, setReviewNotice] = useState('');
  const [dailyNoteText, setDailyNoteText] = useState('');
  const [dailySensitivity, setDailySensitivity] = useState<'auto' | 'private'>('auto');
  const [submittingNote, setSubmittingNote] = useState(false);
  const [lastGateResult, setLastGateResult] = useState<OpsDailyNoteResultDto | null>(null);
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
      const [m, audit, commits, backup, drafts] = await Promise.all([
        api.getMetrics(),
        api.listAuditLogs(50),
        api.getEtckeeperLog(15),
        api.getBackupStatus().catch(() => null),
        api.listOpsPetDrafts().catch(() => []),
      ]);
      setMetrics(m);
      setLogs(audit);
      setEtcCommits(commits);
      if (backup) setBackupStatus(backup);
      setPetDrafts(drafts);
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
        void api.listOpsPetDrafts().then(setPetDrafts);
      }
    });
    return () => {
      unsub();
      sendWs({ type: 'subscribe_ops', enabled: false });
    };
  }, [isActive, sendWs, subscribeWs]);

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

  const handleRunBackup = async () => {
    setRunningBackup(true);
    setBackupNotice('');
    try {
      const next = await api.runBackupNow();
      setBackupStatus(next);
      setBackupNotice(
        `备份完成（${next.last_manifest?.files.length ?? 0} 个文件，密钥自证通过${next.last_manifest?.git_pushed ? '，已推送私有仓库' : '，本地快照已提交'}）`
      );
    } catch (err) {
      setBackupNotice(`备份失败：${err instanceof Error ? err.message : String(err)}`);
      const latest = await api.getBackupStatus().catch(() => null);
      if (latest) setBackupStatus(latest);
    } finally {
      setRunningBackup(false);
    }
  };

  const handleSubmitDailyNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dailyNoteText.trim()) return;
    setSubmittingNote(true);
    try {
      const res = await api.recordOpsDailyNote({
        content: dailyNoteText.trim(),
        sensitivity: dailySensitivity,
        share_to_pet: true,
      });
      setLastGateResult(res);
      setDailyNoteText('');
    } finally {
      setSubmittingNote(false);
    }
  };

  const handleReviewPetDraft = async (
    postId: string,
    status: 'OPS_APPROVED' | 'OPS_NEEDS_REVISION' | 'OPS_REJECTED'
  ) => {
    const comment =
      reviewComments[postId]?.trim() ||
      (status === 'OPS_APPROVED'
        ? '运维初审通过：符合公开记忆边界，交主人终审（不自动发布）。'
        : status === 'OPS_NEEDS_REVISION'
          ? '运维建议修改：请调整措辞后再提交。'
          : '运维拦截：内容触碰公开记忆边界，禁止外发。');
    setReviewBusyId(postId);
    setReviewNotice('');
    try {
      const updated = await api.reviewPetDraft(postId, { status, comment });
      setPetDrafts((prev) => prev.map((d) => (d.post_id === postId ? updated : d)));
      setReviewNotice(`已完成对草稿 ${postId} 的运维点评（状态：${status}，不自动发布）`);
    } finally {
      setReviewBusyId(null);
    }
  };

  const handleAiReviewPetDraft = async (postId: string) => {
    setReviewBusyId(postId);
    setReviewNotice('');
    try {
      const updated = await api.aiReviewPetDraft(postId);
      setPetDrafts((prev) => prev.map((d) => (d.post_id === postId ? updated : d)));
      setReviewNotice(`运维冷静人格已完成点评（${updated.review_status}，不自动发布）`);
    } finally {
      setReviewBusyId(null);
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

  const kpiCards = [
    {
      label: 'CPU 占用',
      value: metrics ? `${metrics.cpu_usage_pct.toFixed(1)}%` : '…',
      sub: metrics
        ? `负载 ${metrics.load_avg.map((n) => n.toFixed(2)).join(' / ')}`
        : '正在采集…',
      pct: cpuPct,
      alert: cpuPct >= THRESHOLD_PCT,
    },
    {
      label: '内存占用',
      value: metrics ? `${memPct}%` : '…',
      sub: metrics ? formatMbPair(metrics.mem_used_mb, metrics.mem_total_mb) : '正在采集…',
      pct: memPct,
      alert: memPct >= THRESHOLD_PCT,
    },
    {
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
      label: '根分区磁盘',
      value: metrics ? `${metrics.disk_root_used_pct.toFixed(1)}%` : '…',
      sub: diskSub,
      pct: diskPct,
      alert: diskPct >= THRESHOLD_PCT,
    },
  ];

  const selectedCommitObj = etcCommits.find((c) => c.hash === selectedCommit);

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]">
      <div className="max-w-4xl mx-auto space-y-4">
        <PageHeader
          title="主机体检"
          description="实时监测服务器健康状态、配置快照与命令执行审计（每 30 秒自动刷新）"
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
        />

        {/* Top Health Conclusion Banner */}
        {loading ? (
          <div className="skeleton h-16 w-full rounded-[var(--radius-card)]" />
        ) : metrics ? (
          <div
            className={`rounded-[var(--radius-card)] border px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 ${
              hasAlert
                ? 'bg-[var(--danger-soft)] border-[var(--danger-border)]'
                : 'bg-[var(--success-soft)] border-[var(--success-border)]'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              {hasAlert ? (
                <AlertTriangle className="h-5 w-5 text-[var(--danger)] shrink-0" />
              ) : (
                <CheckCircle2 className="h-5 w-5 text-[var(--success)] shrink-0" />
              )}
              <div className="min-w-0">
                <div
                  className={`text-[15px] font-bold ${
                    hasAlert ? 'text-[var(--danger)]' : 'text-[var(--success)]'
                  }`}
                >
                  {hasAlert
                    ? `发现资源超标：${alerts.join('、')} 超过 ${THRESHOLD_PCT}%`
                    : `一切正常 · ${coresLabel} ${ramGbLabel} · 已运行 ${formatUptime(metrics.uptime_sec)}`}
                </div>
                <div className="text-xs text-[var(--text-secondary)] mt-0.5">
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
            {kpiCards.map((k) => (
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
                    className={`h-full rounded-[var(--radius-pill)] transition-all duration-300 ${progressTone(k.pct)}`}
                    style={{ width: `${k.pct}%` }}
                  />
                </div>
                <div className="text-xs font-mono text-[var(--text-secondary)] truncate tabular-nums">
                  {k.sub}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Memory & SQLite Backup Status Card (9a) */}
        <div className="muse-card p-[var(--density-card-pad)] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)] flex-wrap">
                <HardDrive className="h-4 w-4 text-[var(--primary)]" />
                <span>记忆与数据库备份</span>
                {backupStatus && (
                  <span
                    className={`px-2 py-0.5 rounded-[var(--radius-pill)] text-[11px] font-medium ${
                      backupStatus.last_status === 'failed'
                        ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
                        : backupStatus.last_status === 'ok' && !backupStatus.stale_alert
                          ? 'bg-[var(--success-soft)] text-[var(--success)]'
                          : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                    }`}
                  >
                    {backupStatus.last_status === 'failed'
                      ? `失败告警（连续 ${backupStatus.consecutive_failures} 次）`
                      : backupStatus.last_status === 'ok'
                        ? backupStatus.stale_alert
                          ? '超过 36 小时未备份'
                          : '备份正常'
                        : '尚未执行备份'}
                  </span>
                )}
              </div>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                最后一次成功时间：
                <span className="font-mono font-semibold text-[var(--text-primary)] ml-1">
                  {backupStatus?.last_success_at
                    ? new Date(backupStatus.last_success_at).toLocaleString()
                    : '暂无成功记录'}
                </span>
                {backupStatus?.remote_label && (
                  <span className="ml-2 text-[var(--text-muted)] font-mono">
                    · 私有远端：{backupStatus.remote_label}
                  </span>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {backupStatus?.last_manifest && (
                <button
                  type="button"
                  onClick={() => setShowManifest((v) => !v)}
                  className="btn-secondary h-10 md:h-9 px-3.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ShieldCheck className="h-3.5 w-3.5 text-[var(--success)]" />
                  {showManifest ? '收起清单' : '内容清单与自证'}
                </button>
              )}
              <button
                type="button"
                disabled={runningBackup}
                data-loading={runningBackup ? 'true' : undefined}
                onClick={() => void handleRunBackup()}
                className="btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${runningBackup ? 'animate-spin' : ''}`} />
                {runningBackup ? '正在备份…' : '立即备份'}
              </button>
            </div>
          </div>

          {backupStatus?.last_status === 'failed' && backupStatus.last_error && (
            <div className="rounded-[var(--radius-control)] bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3.5 py-2.5 text-xs text-[var(--danger)]">
              <strong>备份失败告警：</strong>
              {backupStatus.last_error}
            </div>
          )}

          {backupNotice && (
            <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 py-2 text-xs text-[var(--text-primary)]">
              {backupNotice}
            </div>
          )}

          {backupStatus?.last_manifest && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] px-3 py-2 min-w-0">
                <div className="text-[11px] text-[var(--text-muted)]">记忆 / 索引</div>
                <div className="font-mono font-semibold text-[var(--text-primary)] mt-0.5">
                  {backupStatus.last_manifest.counts.memory_files} 份 · INDEX{' '}
                  {backupStatus.last_manifest.counts.index_lines} 行
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] px-3 py-2 min-w-0">
                <div className="text-[11px] text-[var(--text-muted)]">宠物素材 / 会话</div>
                <div className="font-mono font-semibold text-[var(--text-primary)] mt-0.5">
                  {backupStatus.last_manifest.counts.pet_snippets} 条 ·{' '}
                  {backupStatus.last_manifest.counts.sessions} 会话
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] px-3 py-2 min-w-0">
                <div className="text-[11px] text-[var(--text-muted)]">无密钥自证</div>
                <div className="font-mono font-semibold text-[var(--success)] mt-0.5">
                  {backupStatus.last_manifest.secret_audit.passed ? '通过（0 泄露）' : '未通过'}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] px-3 py-2 min-w-0">
                <div className="text-[11px] text-[var(--text-muted)]">快照耗时 / 加密</div>
                <div className="font-mono font-semibold text-[var(--text-primary)] mt-0.5">
                  {backupStatus.last_manifest.duration_ms}ms ·{' '}
                  {backupStatus.last_manifest.db_encrypted ? 'DB 已加密' : '私有库明文'}
                </div>
              </div>
            </div>
          )}

          {showManifest && backupStatus?.last_manifest && (
            <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] p-3.5 space-y-2 text-xs">
              <div className="text-[var(--text-secondary)]">
                <strong>严格排除项：</strong>
                <span className="font-mono">
                  {backupStatus.last_manifest.excluded_paths.join(' · ')}
                </span>
              </div>
              <div className="text-[var(--text-secondary)]">
                <strong>已备份文件清单（{backupStatus.last_manifest.files.length} 项）：</strong>
              </div>
              <div className="max-h-44 overflow-y-auto rounded-[var(--radius-control)] bg-[var(--bg-surface)] border border-[var(--border)] divide-y divide-[var(--border)] font-mono text-[11px]">
                {backupStatus.last_manifest.files.map((f) => (
                  <div key={f.path} className="px-3 py-1.5 flex items-center justify-between gap-2">
                    <span className="truncate text-[var(--text-primary)]">{f.path}</span>
                    <span className="text-[var(--text-muted)] shrink-0">
                      {f.size_bytes} B · {f.sha256.slice(0, 10)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Group 4: Ops <-> Pet Governance Channel (Sanitization Gate + Draft Review Desk) */}
        <div className="muse-card p-[var(--density-card-pad)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 text-sm font-bold text-[var(--text-primary)]">
                <MessageSquare className="h-4 w-4 text-[var(--primary)]" />
                <span>运维 ↔ 宠物治理通道（脱敏关口 & 草稿过审台）</span>
              </div>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                遵循 <code className="font-mono">public-memory.md</code> 边界，不开直连；运维侧先过审点评，公开发布仍需主人终审（不自动发布）
              </p>
            </div>
            <span className="text-xs font-mono px-2.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] text-[var(--neutral-text)]">
              待运维点评 {petDrafts.filter((d) => d.review_status === 'PENDING_OPS_REVIEW').length} /{' '}
              {petDrafts.length}
            </span>
          </div>

          {/* Ops -> Pet: Daily Note through Sanitization Gate */}
          <form
            onSubmit={handleSubmitDailyNote}
            className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] p-3.5 space-y-2.5"
          >
            <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
              <FileEdit className="h-3.5 w-3.5 text-[var(--primary)]" />
              运维记事 → 脱敏关口（写入当日日记，仅脱敏安全版本进入 pet_snippets）
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={dailyNoteText}
                onChange={(e) => setDailyNoteText(e.target.value)}
                placeholder="记录主人今天发生的事（如：重构完博客喝了杯冰美式；私密内容会被关口自动拦截）"
                className="flex-1 min-w-0 h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input-focus)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--primary)]"
              />
              <select
                value={dailySensitivity}
                onChange={(e) => setDailySensitivity(e.target.value as 'auto' | 'private')}
                aria-label="记事敏感级别"
                className="h-10 md:h-9 rounded-[var(--radius-control)] bg-[var(--bg-input-focus)] border border-[var(--border-strong)] px-2.5 text-xs text-[var(--text-primary)]"
              >
                <option value="auto">自动脱敏过关口</option>
                <option value="private">仅运维私密（拦截）</option>
              </select>
              <button
                type="submit"
                disabled={submittingNote || !dailyNoteText.trim()}
                data-loading={submittingNote ? 'true' : undefined}
                className="btn-primary h-10 md:h-9 px-4 text-xs inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
              >
                {submittingNote ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                {submittingNote ? '处理中…' : '记下'}
              </button>
            </div>
            {lastGateResult && (
              <div
                className={`rounded-[var(--radius-control)] px-3 py-2 text-xs border ${
                  lastGateResult.pet_gate_action === 'blocked'
                    ? 'bg-[var(--warning-soft)] border-[var(--warning-border)] text-[var(--warning)]'
                    : 'bg-[var(--success-soft)] border-[var(--success-border)] text-[var(--success)]'
                }`}
              >
                <div>
                  <strong>关口结果（{lastGateResult.pet_gate_action}）：</strong>
                  {lastGateResult.reason}
                </div>
                {lastGateResult.snippet && (
                  <div className="mt-1 text-[var(--text-primary)]">
                    入池素材：{lastGateResult.snippet.content}
                  </div>
                )}
              </div>
            )}
          </form>

          {reviewNotice && (
            <div className="rounded-[var(--radius-control)] bg-[var(--success-soft)] border border-[var(--success-border)] px-3.5 py-2 text-xs text-[var(--success)]">
              {reviewNotice}
            </div>
          )}

          {/* Pet -> Ops: Draft Review Queue */}
          <div className="space-y-2.5">
            {petDrafts.length === 0 ? (
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] py-7 text-center text-xs text-[var(--text-secondary)]">
                暂无宠物待过审草稿（在「记忆与技能 → 抠抠营业台」生成草稿后会实时出现在这里）
              </div>
            ) : (
              petDrafts.map((draft) => {
                const isPending = draft.review_status === 'PENDING_OPS_REVIEW';
                const probeClean = draft.boundary_flags.length === 0;
                const statusBadge =
                  draft.review_status === 'OPS_APPROVED'
                    ? { text: '运维已过审（待主人终审）', cls: 'bg-[var(--success-soft)] text-[var(--success)]' }
                    : draft.review_status === 'OPS_REJECTED'
                      ? { text: '运维已拦截', cls: 'bg-[var(--danger-soft)] text-[var(--danger)]' }
                      : draft.review_status === 'OPS_NEEDS_REVISION'
                        ? { text: '打回修改', cls: 'bg-[var(--warning-soft)] text-[var(--warning)]' }
                        : { text: '待运维点评', cls: 'bg-[var(--warning-soft)] text-[var(--warning)]' };

                return (
                  <div
                    key={draft.id}
                    className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] p-4 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] border border-[var(--border)] font-medium text-[var(--text-primary)]">
                          {draft.platform === 'douyin' ? '抖音' : 'X'} ·{' '}
                          {draft.post_type === 'promo'
                            ? '吐槽软广'
                            : draft.post_type === 'reply'
                              ? '评论回复'
                              : '日常日记'}
                        </span>
                        <span className={`px-2 py-0.5 rounded-[var(--radius-pill)] font-medium ${statusBadge.cls}`}>
                          {statusBadge.text}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-[var(--radius-pill)] font-mono text-[11px] ${
                            probeClean
                              ? 'bg-[var(--success-soft)] text-[var(--success)]'
                              : 'bg-[var(--danger-soft)] text-[var(--danger)]'
                          }`}
                        >
                          {probeClean
                            ? '客观探针：通过'
                            : `客观探针告警：${draft.boundary_flags.join(', ')}`}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono text-[var(--text-muted)]">
                        {draft.post_id} · {draft.post_status}
                      </span>
                    </div>

                    <p className="rounded-[var(--radius-control)] bg-[var(--bg-surface)] border border-[var(--border)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">
                      {draft.content}
                    </p>

                    {draft.ops_comment && (
                      <div className="rounded-[var(--radius-control)] bg-[var(--bg-surface)] border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                        <strong className="text-[var(--text-primary)]">
                          运维点评（{draft.reviewer}）：
                        </strong>
                        {draft.ops_comment}
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row gap-2 pt-0.5">
                      <input
                        type="text"
                        value={reviewComments[draft.post_id] ?? ''}
                        onChange={(e) =>
                          setReviewComments((prev) => ({
                            ...prev,
                            [draft.post_id]: e.target.value,
                          }))
                        }
                        placeholder={
                          isPending ? '写下运维点评（脱敏、口吻、红线把关意见）…' : '补充或更新运维点评…'
                        }
                        className="flex-1 min-w-0 h-10 md:h-8 rounded-[var(--radius-control)] bg-[var(--bg-input-focus)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--primary)]"
                      />
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={reviewBusyId === draft.post_id}
                          data-loading={reviewBusyId === draft.post_id ? 'true' : undefined}
                          onClick={() => void handleAiReviewPetDraft(draft.post_id)}
                          className="btn-secondary h-10 md:h-8 px-3 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        >
                          {reviewBusyId === draft.post_id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          AI 冷静点评
                        </button>
                        <button
                          type="button"
                          disabled={reviewBusyId === draft.post_id}
                          data-loading={reviewBusyId === draft.post_id ? 'true' : undefined}
                          onClick={() => void handleReviewPetDraft(draft.post_id, 'OPS_APPROVED')}
                          className="btn-approve h-10 md:h-8 px-3 text-[11px] cursor-pointer"
                        >
                          初审通过
                        </button>
                        <button
                          type="button"
                          disabled={reviewBusyId === draft.post_id}
                          data-loading={reviewBusyId === draft.post_id ? 'true' : undefined}
                          onClick={() =>
                            void handleReviewPetDraft(draft.post_id, 'OPS_NEEDS_REVISION')
                          }
                          className="btn-secondary h-10 md:h-8 px-3 text-[11px] cursor-pointer"
                        >
                          打回修改
                        </button>
                        <button
                          type="button"
                          disabled={reviewBusyId === draft.post_id}
                          data-loading={reviewBusyId === draft.post_id ? 'true' : undefined}
                          onClick={() => void handleReviewPetDraft(draft.post_id, 'OPS_REJECTED')}
                          className="btn-danger-outline h-10 md:h-8 px-3 text-[11px] cursor-pointer"
                        >
                          拦截
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* /etc Snapshot Rollback — Dropdown + Warning Button + Confirmation Modal */}
        <div className="muse-card p-[var(--density-card-pad)] space-y-3">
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

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedCommit}
                onChange={(e) => setSelectedCommit(e.target.value)}
                aria-label="选择配置快照版本"
                className="h-10 md:h-9 w-full sm:w-auto sm:min-w-[230px] max-w-full rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 text-xs text-[var(--text-primary)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]"
              >
                {etcCommits.length === 0 ? (
                  <option value="HEAD~1">上一版本（HEAD~1）</option>
                ) : (
                  etcCommits.map((c) => (
                    <option key={`${c.hash}-${c.date}`} value={c.hash}>
                      {c.date} · {c.message} ({c.hash})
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

          {notice && (
            <div className="rounded-[var(--radius-control)] bg-[var(--warning-soft)] border border-[var(--warning-border)] px-3.5 py-2.5 text-xs text-[var(--warning)] flex items-center justify-between gap-2">
              <span>{notice}</span>
              <button
                type="button"
                onClick={onJumpApprovals}
                className="btn-tactile btn-touch px-2 underline font-semibold shrink-0 cursor-pointer inline-flex items-center"
              >
                去审批页确认
              </button>
            </div>
          )}
        </div>

        {/* Shell Audit Timeline */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-[var(--text-primary)]">命令执行审计</span>
            <span className="text-xs font-mono text-[var(--text-secondary)] tabular-nums">
              {loading ? '…' : `${logs.length} 条记录`}
            </span>
          </div>

          <div className="muse-card overflow-hidden">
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
              logs.map((log) => <AuditLogRow key={log.id} log={log} />)
            )}
          </div>
        </div>
      </div>

      {/* Rollback Impact Confirmation Modal */}
      {confirmRollbackOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] backdrop-blur-[2px] p-4"
          onClick={() => setConfirmRollbackOpen(false)}
        >
          <div
            className="w-full max-w-md muse-card p-6 space-y-4"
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
