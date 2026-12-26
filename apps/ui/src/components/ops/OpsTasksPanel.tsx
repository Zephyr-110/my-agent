import { ErrorDetails } from '../ErrorDetails';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Layers,
  Loader2,
  RefreshCw,
  Square,
} from 'lucide-react';
import type { TaskDto } from '@my-agent/shared';
import { AnimatedDisclosure } from '../AnimatedDisclosure';
import { api } from '../../lib/api';
import { COPY_FEEDBACK_MS, copyPlainText } from '../../lib/clipboard';
import { formatDateTime24, sanitizeRawSystemIds } from '../../lib/formatDisplay';
import {
  describeTaskStatus,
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
      aria-label={copied ? `已复制 ${id}` : `复制编号 ${id}`}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--neutral-bg)] hover:bg-[var(--bg-surface-hover)] font-mono text-sm leading-tight text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums cursor-pointer transition-colors shrink-0"
    >
      <span className="break-all">{copied ? '已复制' : id}</span>
      {copied ? (
        <Check className="h-3 w-3 text-[var(--text-secondary)] shrink-0" strokeWidth={2.25} />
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
      className="muse-card px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0 flex-wrap">
          <Layers className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
          <span className="text-sm font-medium text-[var(--text-primary)]">后台任务活动</span>
          <span className="text-xs text-[var(--text-muted)]">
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
              className="btn-secondary h-10 md:h-8 px-3 text-sm inline-flex items-center gap-1 cursor-pointer"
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
            className="btn-secondary h-10 md:h-8 px-3 text-sm inline-flex items-center gap-1 cursor-pointer"
          >
            <span>{open ? '收起活动' : '展开查看'}</span>
            <ChevronDown className="disclosure-chevron h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <AnimatedDisclosure open={open}>
        <div className="mt-3 border-t border-[var(--border)] pt-3 space-y-3 text-sm">
          {abortError && (
            <div
              className="rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-3 py-2 text-[var(--text-secondary)]"
            >
              <ErrorDetails key={abortError} raw={abortError} fallback="未能中止后台任务，请稍后重试。" />
            </div>
          )}

          {loading && !loaded ? (
            <div role="status" aria-label="正在读取后台任务" className="space-y-2 py-1">
              <div className="skeleton h-4 w-3/4 rounded-[var(--radius-control)]" />
              <div className="skeleton h-4 w-1/2 rounded-[var(--radius-control)]" />
            </div>
          ) : error ? (
            <div
              data-ops-tasks-error="true"
              className="rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-3 py-3 flex flex-wrap items-center justify-between gap-2 text-[var(--text-secondary)]"
            >
              <ErrorDetails key={error} raw={error} fallback="后台任务加载失败，请稍后重试。" />
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadTasks()}
                className="btn-secondary h-7 px-3 text-sm inline-flex items-center gap-1 cursor-pointer"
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
            <div className="divide-y divide-[var(--border)] rounded-[var(--radius-control)] bg-[var(--bg-soft)] overflow-hidden">
              {tasks.map((task) => {
                const statusMeta = describeTaskStatus(task.status);
                const tokens = formatTaskTokens(task.prompt_tokens, task.completion_tokens);
                const duration = formatTaskDuration(task.duration_ms);
                const summaryText = resolveTaskSummaryText(task);
                const displaySummary = sanitizeRawSystemIds(summaryText);
                const canAbort = isAbortableTaskStatus(task.status);
                const isAborting = Boolean(abortingIds[task.id]);

                return (
                  <div
                    key={task.id}
                    data-ops-task-row={task.id}
                    data-ops-task-status={task.status}
                    className="px-3 py-3 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] font-mono text-xs text-[var(--text-secondary)]">
                          {formatTaskModeLabel(task.mode)}
                        </span>
                        {task.parent_task_id && (
                          <span
                            title="由主对话派发的后台子任务"
                            className="px-2 py-1 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)]"
                          >
                            子任务
                          </span>
                        )}
                        <span
                          className={`px-2 py-1 rounded-[var(--radius-pill)] text-xs font-medium ${statusMeta.toneClass}`}
                        >
                          {statusMeta.label}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 shrink-0 font-mono text-xs text-[var(--text-secondary)] tabular-nums">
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
                            className="btn-secondary h-7 px-2 text-sm inline-flex items-center gap-1 cursor-pointer"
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

                    <div className="flex flex-wrap items-start justify-between gap-2 text-sm">
                      {task.status === 'FAILED' ? (
                        <div className="min-w-0 flex-1 text-[var(--text-secondary)]">
                          <ErrorDetails
                            key={`${task.id}:${summaryText}`}
                            raw={summaryText}
                            fallback="后台任务执行失败，请展开查看原始信息。"
                          />
                        </div>
                      ) : (
                        <p
                          title={displaySummary}
                          className="min-w-0 flex-1 truncate text-[var(--text-secondary)]"
                        >
                          {displaySummary}
                        </p>
                      )}
                      <span className="shrink-0 font-mono text-xs text-[var(--text-muted)] tabular-nums">
                        {formatDateTime24(task.created_at)}
                      </span>
                    </div>

                    <details className="text-xs text-[var(--text-muted)]">
                      <summary className="cursor-pointer select-none hover:text-[var(--text-primary)]">
                        任务详情
                      </summary>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-[var(--text-secondary)]">任务编号：</span>
                        <CopyableTaskId id={task.id} />
                        {task.status !== 'FAILED' && displaySummary !== summaryText && (
                          <span className="basis-full break-all">{summaryText}</span>
                        )}
                        {task.parent_task_id && (
                          <>
                            <span className="text-[var(--text-secondary)]">父任务：</span>
                            <CopyableTaskId id={task.parent_task_id} />
                          </>
                        )}
                        {task.session_id && (
                          <>
                            <span className="text-[var(--text-secondary)]">所属会话：</span>
                            <CopyableTaskId id={task.session_id} />
                          </>
                        )}
                      </div>
                    </details>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </AnimatedDisclosure>
    </section>
  );
}
