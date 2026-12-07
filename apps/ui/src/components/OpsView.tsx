import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  GitCommit,
  RefreshCw,
  RotateCcw,
  Terminal,
} from 'lucide-react';
import type {
  EtckeeperCommit,
  OpsAuditLogDto,
  SysMetricsData,
  WsClientMessage,
} from '@my-agent/shared';
import { api } from '../lib/api';
import type { WsSubscribeFn } from '../lib/ws';

interface OpsViewProps {
  subscribeWs: WsSubscribeFn;
  sendWs: (msg: WsClientMessage) => void;
  onJumpApprovals: () => void;
}

function progressTone(pct: number): string {
  if (pct >= 85) return 'bg-[var(--danger)]';
  if (pct >= 70) return 'bg-[var(--gold)]';
  return 'bg-[var(--mint)]';
}

function AuditLogRow({ log }: { log: OpsAuditLogDto }) {
  const [expanded, setExpanded] = useState(false);
  const ok = log.exit_code === 0;

  return (
    <div className="border-b border-[var(--border)] last:border-b-0">
      <button
        type="button"
        onClick={() => log.output_tail && setExpanded((v) => !v)}
        className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-[var(--bg-soft)] transition cursor-pointer"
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
          className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold shrink-0 ${
            ok
              ? 'bg-[var(--mint-soft)] text-[var(--mint)]'
              : 'bg-[var(--danger-soft)] text-[var(--danger)]'
          }`}
        >
          exit {log.exit_code ?? '?'}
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
          <div className="rounded-xl bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
            <pre className="px-4 py-3 text-[11.5px] font-mono text-[var(--terminal-text)] whitespace-pre-wrap max-h-56 overflow-y-auto leading-relaxed">
              {log.output_tail}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

export function OpsView({ subscribeWs, sendWs, onJumpApprovals }: OpsViewProps) {
  const [metrics, setMetrics] = useState<SysMetricsData | null>(null);
  const [logs, setLogs] = useState<OpsAuditLogDto[]>([]);
  const [etcCommits, setEtcCommits] = useState<EtckeeperCommit[]>([]);
  const [commitHash, setCommitHash] = useState('');
  const [notice, setNotice] = useState('');
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.getMetrics(), api.listAuditLogs(50), api.getEtckeeperLog(10)])
      .then(([m, audit, commits]) => {
        if (cancelled) return;
        setMetrics(m);
        setLogs(audit);
        setEtcCommits(commits);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  useEffect(() => {
    sendWs({ type: 'subscribe_ops', enabled: true });
    const unsub = subscribeWs((event) => {
      if (event.type === 'ops.metrics') {
        setMetrics((prev) => ({
          cpu_usage_pct: event.payload.cpu_usage_pct,
          mem_used_mb: event.payload.mem_used_mb,
          mem_total_mb: event.payload.mem_total_mb ?? prev?.mem_total_mb ?? 3948,
          swap_total_mb: prev?.swap_total_mb ?? 4096,
          swap_used_mb: event.payload.swap_used_mb ?? prev?.swap_used_mb ?? 0,
          disk_root_used_pct: event.payload.disk_root_used_pct,
          load_avg: event.payload.load_avg ?? prev?.load_avg ?? [0, 0, 0],
          uptime_sec: event.payload.uptime_sec ?? prev?.uptime_sec ?? 0,
        }));
      } else if (event.type === 'ops.shell_output') {
        void api.listAuditLogs(50).then(setLogs);
      }
    });
    return () => {
      unsub();
      sendWs({ type: 'subscribe_ops', enabled: false });
    };
  }, [sendWs, subscribeWs]);

  const handleRollback = async () => {
    setNotice('');
    const res = await api.requestEtckeeperRollback(commitHash.trim() || undefined);
    setNotice(`已提交回滚审批单 ${res.approval.id}`);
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

  const kpiCards = [
    {
      label: 'CPU 负载',
      value: metrics ? `${metrics.cpu_usage_pct.toFixed(1)}%` : '--',
      sub: metrics ? `Load ${metrics.load_avg.join(' / ')}` : '--',
      pct: cpuPct,
      pillTone: 'bg-[var(--coral-soft)] text-[var(--coral)]',
    },
    {
      label: '内存占用',
      value: metrics ? `${memPct}%` : '--',
      sub: metrics ? `${metrics.mem_used_mb} / ${metrics.mem_total_mb} MB` : '--',
      pct: memPct,
      pillTone: 'bg-[var(--gold-soft)] text-[var(--gold-deep)]',
    },
    {
      label: 'Swap 交换',
      value: metrics ? `${swapPct}%` : '--',
      sub: metrics ? `${metrics.swap_used_mb} / ${metrics.swap_total_mb} MB` : '--',
      pct: swapPct,
      pillTone: 'bg-[var(--mint-soft)] text-[var(--mint)]',
    },
    {
      label: '根分区磁盘',
      value: metrics ? `${metrics.disk_root_used_pct.toFixed(1)}%` : '--',
      sub: metrics ? `运行 ${Math.floor(metrics.uptime_sec / 3600)} 小时` : '--',
      pct: diskPct,
      pillTone: 'bg-[var(--bg-sidebar)] text-[var(--text-secondary)]',
    },
  ];

  return (
    <div className="h-full overflow-y-auto px-4 md:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[var(--text-primary)]">主机体检与审计</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              抠抠实时盯盘 · 2C4G 内存与命令执行时间线
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReloadTick((n) => n + 1)}
            className="h-9 px-3.5 rounded-full bg-white hover:bg-[var(--bg-soft)] border border-[var(--border)] text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5 shadow-sm transition cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
        </div>

        {/* 4 Airy Pure-White Rounded KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {kpiCards.map((k) => (
            <div key={k.label} className="muse-card rounded-[22px] p-4 space-y-3">
              <span
                className={`inline-block text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${k.pillTone}`}
              >
                {k.label}
              </span>
              <div className="text-2xl font-mono font-bold text-[var(--text-primary)] tabular-nums">
                {k.value}
              </div>
              <div className="h-2 w-full rounded-full bg-[var(--bg-sidebar)] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${progressTone(k.pct)}`}
                  style={{ width: `${k.pct}%` }}
                />
              </div>
              <div className="text-[11px] font-mono text-[var(--text-muted)] truncate tabular-nums">
                {k.sub}
              </div>
            </div>
          ))}
        </div>

        {/* /etc etckeeper Rollback Card */}
        <div className="muse-card rounded-[22px] p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <RotateCcw className="h-4 w-4 text-[var(--gold-deep)]" />
              <span>/etc 配置快照回滚</span>
              <span className="text-xs font-normal text-[var(--text-muted)]">（需 L3 拍板）</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={commitHash}
                onChange={(e) => setCommitHash(e.target.value)}
                placeholder="HEAD~1"
                className="h-9 w-40 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] px-3.5 text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-white focus:border-[var(--coral)]"
              />
              <button
                type="button"
                onClick={() => void handleRollback()}
                className="h-9 px-4 rounded-full bg-[var(--gold-soft)] hover:opacity-90 border border-[var(--gold-border)] text-[var(--gold-deep)] text-xs font-semibold transition cursor-pointer"
              >
                申请回滚
              </button>
            </div>
          </div>

          {etcCommits.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {etcCommits.map((c) => (
                <button
                  key={`${c.hash}-${c.date}`}
                  type="button"
                  onClick={() => setCommitHash(c.hash)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-soft)] hover:bg-[var(--bg-hover)] border border-[var(--border)] text-[11px] text-[var(--text-secondary)] cursor-pointer"
                >
                  <GitCommit className="h-3 w-3 text-[var(--text-muted)]" />
                  <span className="font-mono font-medium text-[var(--coral)]">{c.hash}</span>
                  <span className="truncate max-w-[160px]">{c.message}</span>
                </button>
              ))}
            </div>
          )}

          {notice && (
            <div className="rounded-xl bg-[var(--gold-soft)] border border-[var(--gold-border)] px-3.5 py-2 text-xs text-[var(--gold-deep)] flex items-center justify-between">
              <span>{notice}</span>
              <button
                type="button"
                onClick={onJumpApprovals}
                className="underline font-semibold cursor-pointer"
              >
                前往审批箱
              </button>
            </div>
          )}
        </div>

        {/* Clean Shell Audit Timeline */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <span className="text-sm font-semibold text-[var(--text-primary)]">命令审计时间线</span>
            <span className="text-xs font-mono text-[var(--text-muted)] tabular-nums">
              {logs.length} 条记录
            </span>
          </div>

          <div className="muse-card rounded-[22px] overflow-hidden">
            {logs.length === 0 ? (
              <div className="py-14 text-center text-xs text-[var(--text-muted)]">
                暂无命令执行记录，可以在对话里试试 /shell
              </div>
            ) : (
              logs.map((log) => <AuditLogRow key={log.id} log={log} />)
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
