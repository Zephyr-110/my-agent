import { useEffect, useState } from 'react';
import {
  Activity,
  Cpu,
  GitCommit,
  HardDrive,
  History,
  MemoryStick,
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
    setNotice(`已创建 /etc 回滚 L3 审批单 ${res.approval.id}，请在审批箱确认放行。`);
  };

  const memPct =
    metrics && metrics.mem_total_mb > 0
      ? Math.round((metrics.mem_used_mb / metrics.mem_total_mb) * 100)
      : 0;

  return (
    <div className="h-full overflow-y-auto p-4 md:p-6 max-w-5xl mx-auto space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-zinc-100 flex items-center gap-2">
          <Activity className="h-5 w-5 text-emerald-400" />
          2C4G 机器体检与命令审计
        </h2>
        <p className="text-xs text-zinc-400 mt-0.5">
          每 5 秒经 WebSocket 实时推送 Rust ops-hand 系统指标，完整落盘审计所有 Shell 执行流水
        </p>
      </div>

      {/* Metrics Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <Cpu className="h-4 w-4 text-emerald-400" />
            CPU 占用
          </div>
          <div className="text-2xl font-bold text-zinc-100 mt-2">
            {metrics ? `${metrics.cpu_usage_pct.toFixed(1)}%` : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1 font-mono">
            Load: {metrics ? metrics.load_avg.join(' / ') : '--'}
          </div>
        </div>

        <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <MemoryStick className="h-4 w-4 text-sky-400" />
            内存 (4GB 预算)
          </div>
          <div className="text-2xl font-bold text-zinc-100 mt-2">{memPct}%</div>
          <div className="text-[11px] text-zinc-500 mt-1 font-mono">
            {metrics ? `${metrics.mem_used_mb} / ${metrics.mem_total_mb} MB` : '--'}
          </div>
        </div>

        <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <HardDrive className="h-4 w-4 text-amber-400" />
            根分区磁盘
          </div>
          <div className="text-2xl font-bold text-zinc-100 mt-2">
            {metrics ? `${metrics.disk_root_used_pct.toFixed(1)}%` : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1 font-mono">
            Swap: {metrics ? `${metrics.swap_used_mb} / ${metrics.swap_total_mb} MB` : '--'}
          </div>
        </div>

        <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-4">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <History className="h-4 w-4 text-purple-400" />
            运行时长
          </div>
          <div className="text-2xl font-bold text-zinc-100 mt-2">
            {metrics ? `${Math.floor(metrics.uptime_sec / 3600)}h` : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1 font-mono">
            {metrics ? `${metrics.uptime_sec} sec` : '--'}
          </div>
        </div>
      </div>

      {/* etckeeper rollback & snapshot history */}
      <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-zinc-100 flex items-center gap-1.5">
              <RotateCcw className="h-4 w-4 text-amber-400" />
              /etc 配置快照回滚（etckeeper）
            </div>
            <div className="text-xs text-zinc-400 mt-0.5">
              回滚将进入 L3 高危审批箱，确认后签发一次性令牌交由 Rust ops-hand 执行
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={commitHash}
              onChange={(e) => setCommitHash(e.target.value)}
              placeholder="commit hash（默认 HEAD~1）"
              className="rounded-xl bg-zinc-950 border border-zinc-800 px-3 py-1.5 text-xs text-zinc-100 w-44 font-mono"
            />
            <button
              onClick={() => void handleRollback()}
              className="px-3.5 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-xs font-medium cursor-pointer"
            >
              申请回滚
            </button>
          </div>
        </div>

        {etcCommits.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {etcCommits.map((c) => (
              <button
                key={`${c.hash}-${c.date}`}
                onClick={() => setCommitHash(c.hash)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300 cursor-pointer"
              >
                <GitCommit className="h-3 w-3 text-amber-400" />
                <span className="font-mono text-amber-300">{c.hash}</span>
                <span className="text-zinc-400 truncate max-w-[180px]">{c.message}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {notice && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3.5 py-2 text-xs text-amber-200 flex items-center justify-between">
          <span>{notice}</span>
          <button onClick={onJumpApprovals} className="underline font-semibold cursor-pointer">
            前往审批箱
          </button>
        </div>
      )}

      {/* Shell Audit Logs */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-200 flex items-center gap-1.5">
            <Terminal className="h-4 w-4 text-emerald-400" />
            Shell 命令审计时间线 ({logs.length})
          </h3>
          <button
            onClick={() => setReloadTick((n) => n + 1)}
            className="text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            刷新
          </button>
        </div>

        {logs.length === 0 ? (
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/30 p-8 text-center text-xs text-zinc-500">
            暂无 Shell 执行审计记录
          </div>
        ) : (
          <div className="space-y-2">
            {logs.map((log) => (
              <div
                key={log.id}
                className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <code className="text-xs text-emerald-300 font-mono break-all">
                    $ {log.command}
                  </code>
                  <div className="flex items-center gap-2 text-[11px] font-mono">
                    <span
                      className={`px-1.5 py-0.5 rounded ${
                        log.exit_code === 0
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-red-500/15 text-red-300'
                      }`}
                    >
                      exit {log.exit_code ?? '?'}
                    </span>
                    <span className="text-zinc-500">{log.duration_ms ?? 0}ms</span>
                    <span className="text-zinc-500">
                      {new Date(log.created_at).toLocaleTimeString()}
                    </span>
                  </div>
                </div>
                {log.output_tail && (
                  <pre className="rounded-lg bg-black/70 border border-zinc-800/70 p-2 text-[11px] text-zinc-300 font-mono whitespace-pre-wrap max-h-40 overflow-y-auto">
                    {log.output_tail}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
