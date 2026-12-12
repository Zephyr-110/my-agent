import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Layers,
  Loader2,
  RefreshCw,
  Square,
} from 'lucide-react';
import type { TaskDto } from '@my-agent/shared';
import { api } from '../../lib/api';
import { COPY_FEEDBACK_MS, copyPlainText } from '../../lib/clipboard';
import { formatDateTime24 } from '../../lib/formatDisplay';
import {
  describeTaskStatus,
  formatShortTaskId,
  formatTaskDuration,
  formatTaskModeLabel,
  formatTaskTokens,
  isAbortableTaskStatus,
  resolveTaskSummaryText,
} from '../../lib/opsTasks';
import type { WsSubscribeFn } from '../../lib/ws';

const WS_REFRESH_THROTTLE_MS = 800;

interface OpsTasksPanelProps {
  isActive: boolean;
  subscribeWs: WsSubscribeFn;
}

function CopyableTaskId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await copyPlainText(id);
    if (!ok) return;
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
  };

  return (
    <button
      type="button"
      data-ops-task-copy-id={id}
      onClick={() => void handleCopy()}
      title={copied ? '已复制' : `点击复制完整 ID：${id}`}
      aria-label={copied ? `已复制 ${id}` : `复制任务 ID ${id}`}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border)] font-mono text-[11px] leading-tight text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums cursor-pointer transition-colors shrink-0"
    >
      <span>{copied ? '已复制' : formatShortTaskId(id)}</span>
      {copied ? (
        <Check className="h-3 w-3 text-[var(--success)] shrink-0" strokeWidth={2.25} />
      ) : (
        <Copy className="h-2.5 w-2.5 text-[var(--text-muted)] shrink-0" />
      )}
    </button>
  );
}

/**
 * Collapsible, low-noise background task observability section inside OpsView:
 * - Collapsed by default; loads on first expand (no background polling, no badges/red dots).
 * - While expanded & active, throttles reloads on WS `task.status` events.
 * - Supports one-click abort for active/paused tasks with local row update.
 */
export function OpsTasksPanel({ isActive, subscribeWs }: OpsTasksPanelProps) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [abortError, setAbortError] = useState<string | null>(null);
  const [tasks, setTasks] = useState<TaskDto[]>([]);
  const [abortingIds, setAbortingIds] = useState<Record<string, boolean>>({});

  const inFlightRef = useRef(false);
  const lastLoadedAtRef = useRef(0);
  const throttleTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
    };
  }, []);

  const loadTasks = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    setError(null);
    setAbortError(null);
    try {
      const list = await api.listOpsTasks(30);
      if (!mountedRef.current) return;
      setTasks(list);
      setLoaded(true);
      lastLoadedAtRef.current = Date.now();
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error && err.message.trim() ? err.message : '加载后台任务失败');
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  const scheduleThrottledRefresh = useCallback(() => {
    const elapsed = Date.now() - lastLoadedAtRef.current;
    if (elapsed >= WS_REFRESH_THROTTLE_MS && !inFlightRef.current) {
      void loadTasks();
      return;
    }
    if (throttleTimerRef.current !== null) return;
    const delay = Math.max(120, WS_REFRESH_THROTTLE_MS - elapsed);
    throttleTimerRef.current = window.setTimeout(() => {
      throttleTimerRef.current = null;
      void loadTasks();
    }, delay);
  }, [loadTasks]);

  // Listen to WS `task.status` ONLY while expanded and tab is active (no setInterval polling)
  useEffect(() => {
    if (!open || !isActive) {
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
      return;
    }
    const unsub = subscribeWs((event) => {
      if (event.type === 'task.status') {
        scheduleThrottledRefresh();
      }
    });
    return () => {
      unsub();
      if (throttleTimerRef.current !== null) {
        window.clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
    };
  }, [open, isActive, subscribeWs, scheduleThrottledRefresh]);

  const handleToggle = useCallback(() => {
    const next = !open;
    setOpen(next);
    if (next && !loaded && !inFlightRef.current) {
      void loadTasks();
    }
  }, [open, loaded, loadTasks]);

  const handleAbort = useCallback(async (taskId: string) => {
    setAbortError(null);
    setAbortingIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      const updated = await api.abortOpsTask(taskId);
      if (!mountedRef.current) return;
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    } catch (err) {
      if (!mountedRef.current) return;
      setAbortError(err instanceof Error && err.message.trim() ? err.message : '中止任务失败');
    } finally {
      if (mountedRef.current) {
        setAbortingIds((prev) => {
          const next = { ...prev };
          delete next[taskId];
          return next;
        });
      }
    }
  }, []);

  return (
    <section
      aria-label="后台任务活动"
      data-ops-tasks-panel="true"
      className="muse-card px-4 py-3 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
          <Layers className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
          <span className="text-xs font-semibold text-[var(--text-primary)]">后台任务活动</span>
          <span className="text-[11px] text-[var(--text-muted)]">
            子任务、定时与主对话近期执行记录
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {open && (
            <button
              type="button"
              disabled={loading}
              data-ops-tasks-refresh="true"
              onClick={() => void loadTasks()}
              className="btn-secondary h-10 md:h-8 px-2.5 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          )}
          <button
            type="button"
            aria-expanded={open}
            data-ops-tasks-toggle="true"
            onClick={handleToggle}
            className="btn-secondary h-10 md:h-8 px-3 text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <span>{open ? '收起活动' : '展开查看'}</span>
            {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {open && (
        <div className="border-t border-[var(--border)] pt-3 space-y-2.5 text-xs">
          {abortError && (
            <div
              role="alert"
              className="rounded-[var(--radius-control)] bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2 text-[var(--danger)]"
            >
              中止失败：{abortError}
            </div>
          )}

          {loading && !loaded ? (
            <div className="inline-flex items-center gap-2 text-[var(--text-secondary)] py-1">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>正在读取后台任务…</span>
            </div>
          ) : error ? (
            <div
              role="alert"
              data-ops-tasks-error="true"
              className="rounded-[var(--radius-control)] bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[var(--danger)]"
            >
              <span>后台任务加载失败：{error}</span>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadTasks()}
                className="btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                <span>重试</span>
              </button>
            </div>
          ) : tasks.length === 0 ? (
            <p data-ops-tasks-empty="true" className="text-[var(--text-secondary)] py-1">
              暂无近期后台任务
            </p>
          ) : (
            <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-[var(--radius-control)] bg-[var(--bg-soft)] overflow-hidden">
              {tasks.map((task) => {
                const statusMeta = describeTaskStatus(task.status);
                const tokens = formatTaskTokens(task.prompt_tokens, task.completion_tokens);
                const duration = formatTaskDuration(task.duration_ms);
                const summaryText = resolveTaskSummaryText(task);
                const canAbort = isAbortableTaskStatus(task.status);
                const isAborting = Boolean(abortingIds[task.id]);

                return (
                  <div
                    key={task.id}
                    data-ops-task-row={task.id}
                    data-ops-task-status={task.status}
                    className="px-3 py-2.5 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <CopyableTaskId id={task.id} />
                        <span className="px-1.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] border border-[var(--border)] font-mono text-[10.5px] text-[var(--text-secondary)]">
                          {formatTaskModeLabel(task.mode)}
                        </span>
                        {task.parent_task_id && (
                          <span
                            title={`父任务：${task.parent_task_id}`}
                            className="px-1.5 py-0.5 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] border border-[var(--border)] text-[10.5px] text-[var(--text-secondary)]"
                          >
                            子任务
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded-[var(--radius-pill)] text-[10.5px] font-medium ${statusMeta.toneClass}`}
                        >
                          {statusMeta.label}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 shrink-0 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                        <span title="步数 / 上限">
                          步数 {task.step_count}/{task.max_steps}
                        </span>
                        <span title="耗时">耗时 {duration}</span>
                        <span title={tokens.title ?? 'Token 用量'}>Token {tokens.label}</span>
                        {canAbort && (
                          <button
                            type="button"
                            disabled={isAborting}
                            data-ops-task-abort={task.id}
                            onClick={() => void handleAbort(task.id)}
                            className="btn-danger-outline h-7 px-2 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            {isAborting ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Square className="h-2.5 w-2.5 fill-current" />
                            )}
                            <span>{isAborting ? '中止中' : '中止'}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                      <p
                        title={summaryText}
                        className="min-w-0 flex-1 truncate text-[var(--text-secondary)]"
                      >
                        {summaryText}
                      </p>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                        {formatDateTime24(task.created_at)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
