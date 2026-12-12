import type { TaskDto, TaskMode, TaskStatus } from '@my-agent/shared';

const ABORTABLE_STATUSES = new Set<TaskStatus>([
  'PENDING',
  'RUNNING',
  'WAITING_APPROVAL',
  'WAITING_CONTINUE',
]);

export function isAbortableTaskStatus(status: TaskStatus): boolean {
  return ABORTABLE_STATUSES.has(status);
}

export function formatShortTaskId(id: string): string {
  if (id.length <= 12) return id;
  return `${id.slice(0, 12)}…`;
}

export function formatTaskDuration(durationMs: number | null | undefined): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return '—';
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  if (durationMs < 59_950) {
    return `${(Math.round(durationMs / 100) / 10).toFixed(1)}s`;
  }
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

export function formatTaskTokens(
  promptTokens: number | null | undefined,
  completionTokens: number | null | undefined
): { label: string; title?: string } {
  const hasPrompt = typeof promptTokens === 'number' && Number.isFinite(promptTokens) && promptTokens >= 0;
  const hasCompletion =
    typeof completionTokens === 'number' && Number.isFinite(completionTokens) && completionTokens >= 0;
  if (!hasPrompt && !hasCompletion) {
    return { label: '—' };
  }
  const p = hasPrompt ? Math.trunc(promptTokens) : 0;
  const c = hasCompletion ? Math.trunc(completionTokens) : 0;
  const total = p + c;
  return {
    label: `${total.toLocaleString('en-US')} (${p}+${c})`,
    title: `输入 ${p.toLocaleString('en-US')} + 输出 ${c.toLocaleString('en-US')}`,
  };
}

export function formatTaskModeLabel(mode: TaskMode): string {
  switch (mode) {
    case 'ops':
      return 'ops';
    case 'assistant':
      return 'assistant';
    case 'pet_social':
      return 'pet';
    case 'dream':
      return 'dream';
  }
}

export function describeTaskStatus(status: TaskStatus): { label: string; toneClass: string } {
  switch (status) {
    case 'RUNNING':
      return {
        label: '运行中',
        toneClass: 'bg-[var(--thinking-soft)] text-[var(--thinking)] border border-[var(--thinking-border)]',
      };
    case 'PENDING':
      return {
        label: '排队中',
        toneClass: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)] border border-[var(--border)]',
      };
    case 'WAITING_APPROVAL':
      return {
        label: '待审批',
        toneClass: 'bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]',
      };
    case 'WAITING_CONTINUE':
      return {
        label: '待继续',
        toneClass: 'bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]',
      };
    case 'COMPLETED':
      return {
        label: '已完成',
        toneClass: 'bg-[var(--success-soft)] text-[var(--success)] border border-[var(--success-border)]',
      };
    case 'FAILED':
      return {
        label: '失败',
        toneClass: 'bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]',
      };
    case 'ABORTED':
      return {
        label: '已中止',
        toneClass: 'bg-[var(--neutral-bg)] text-[var(--text-muted)] border border-[var(--border)]',
      };
  }
}

export function resolveTaskSummaryText(task: Pick<TaskDto, 'result_summary' | 'goal'>): string {
  const summary = task.result_summary?.trim();
  if (summary) return summary;
  return task.goal.trim() || '—';
}
