import { ErrorDetails } from './ErrorDetails';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  Clock,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  PowerOff,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  DEFAULT_SCHEDULED_TASK_TARGET,
  type OpsScheduledTaskCreate,
  type OpsScheduledTaskUpdate,
  type PetScheduledTaskCreate,
  type PetScheduledTaskUpdate,
  type ScheduledTaskDto,
  type ScheduledTaskLastStatus,
  type ScheduledTaskPersona,
  type ScheduledTaskSchedule,
  type SessionDto,
} from '@my-agent/shared';
import { api } from '../lib/api';
import { formatDateTime24, sanitizeRawSystemIds } from '../lib/formatDisplay';

export interface ScheduledTasksPanelProps {
  mode: 'ops' | 'pet';
  isActive?: boolean;
}

type ScheduleKind = ScheduledTaskSchedule['kind'];
type OnceInputMode = 'delay' | 'datetime';

interface FormState {
  title: string;
  prompt: string;
  schedule_kind: ScheduleKind;
  hour: string;
  minute: string;
  hours: string;
  onceMode: OnceInputMode;
  delay_minutes: string;
  run_at_local: string;
  persona: ScheduledTaskPersona;
  target_session_id: string;
  enabled: boolean;
}

function isSessionCompatibleWithPersona(
  session: Pick<SessionDto, 'kind'>,
  persona: ScheduledTaskPersona
): boolean {
  return persona === 'pet'
    ? session.kind === 'pet'
    : session.kind === 'main' || session.kind === 'heartbeat';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function toLocalDateTimeInput(epochMs: number): string {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function defaultFormState(mode: 'ops' | 'pet'): FormState {
  return {
    title: '',
    prompt: '',
    schedule_kind: 'daily_at',
    hour: '9',
    minute: '0',
    hours: '6',
    onceMode: 'delay',
    delay_minutes: '30',
    run_at_local: toLocalDateTimeInput(Date.now() + 30 * 60_000),
    persona: mode === 'ops' ? 'ops' : 'pet',
    target_session_id: DEFAULT_SCHEDULED_TASK_TARGET,
    enabled: true,
  };
}

function formStateFromTask(task: ScheduledTaskDto): FormState {
  const s = task.schedule;
  return {
    title: task.title,
    prompt: task.prompt,
    schedule_kind: s.kind,
    hour: s.kind === 'daily_at' ? String(s.hour) : '9',
    minute: s.kind === 'daily_at' ? String(s.minute) : '0',
    hours: s.kind === 'every_n_hours' ? String(s.hours) : '6',
    onceMode: s.kind === 'once' ? 'datetime' : 'delay',
    delay_minutes: '30',
    run_at_local:
      s.kind === 'once'
        ? toLocalDateTimeInput(s.run_at)
        : toLocalDateTimeInput(Date.now() + 30 * 60_000),
    persona: task.persona,
    target_session_id: task.target_session_id ?? '',
    enabled: task.enabled,
  };
}

function describeSchedule(schedule: ScheduledTaskSchedule): string {
  if (schedule.kind === 'daily_at') {
    return `每天 ${pad2(schedule.hour)}:${pad2(schedule.minute)}`;
  }
  if (schedule.kind === 'every_n_hours') {
    return `每 ${schedule.hours} 小时`;
  }
  return `一次性 · ${formatDateTime24(schedule.run_at)}`;
}

function describeLastStatus(status: ScheduledTaskLastStatus): { label: string; className: string } {
  switch (status) {
    case 'never':
      return {
        label: '尚未运行',
        className: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]',
      };
    case 'running':
      return {
        label: '运行中',
        className: 'bg-[var(--primary-soft)] text-[var(--primary)] border border-[var(--primary-border)]',
      };
    case 'completed':
      return {
        label: '已完成',
        className: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)] border border-[var(--border)]',
      };
    case 'failed':
      return {
        label: '执行失败',
        className: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)] border border-[var(--border)]',
      };
    case 'aborted':
      return {
        label: '已中止',
        className: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]',
      };
    case 'waiting_approval':
      return {
        label: '等待审批',
        className: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)] border border-[var(--border)]',
      };
    case 'waiting_continue':
      return {
        label: '等待继续',
        className: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)] border border-[var(--border)]',
      };
    case 'skipped':
      return {
        label: '已跳过（配额暂停）',
        className: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)] border border-[var(--border)]',
      };
  }
}

function buildPayload(
  form: FormState,
  mode: 'ops' | 'pet',
  preserveDeletedTargetId: string | null
): { error: string } | { payload: PetScheduledTaskCreate | OpsScheduledTaskCreate } {
  const title = form.title.trim();
  const prompt = form.prompt.trim();
  if (!title) return { error: '请填写任务标题' };
  if (title.length > 120) return { error: '任务标题不能超过 120 个字符' };
  if (!prompt) return { error: '请填写执行提示词' };
  if (prompt.length > 4000) return { error: '执行提示词不能超过 4000 个字符' };

  const trimmedTarget = form.target_session_id.trim();
  const omitTarget = Boolean(preserveDeletedTargetId && trimmedTarget === preserveDeletedTargetId);

  const base: PetScheduledTaskCreate = {
    title,
    prompt,
    schedule_kind: form.schedule_kind,
    enabled: form.enabled,
    ...(omitTarget ? {} : { target_session_id: trimmedTarget ? trimmedTarget : null }),
  };

  if (form.schedule_kind === 'daily_at') {
    const hour = Number(form.hour);
    const minute = Number(form.minute);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      return { error: '小时需为 0–23 的整数' };
    }
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
      return { error: '分钟需为 0–59 的整数' };
    }
    base.hour = hour;
    base.minute = minute;
  } else if (form.schedule_kind === 'every_n_hours') {
    const hours = Number(form.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) {
      return { error: '间隔小时数需为 1–168 的整数' };
    }
    base.hours = hours;
  } else if (form.onceMode === 'delay') {
    const delayMinutes = Number(form.delay_minutes);
    if (!Number.isFinite(delayMinutes) || delayMinutes <= 0 || delayMinutes > 525_600) {
      return { error: '延后分钟数需大于 0 且不超过 525600' };
    }
    base.delay_minutes = delayMinutes;
  } else {
    const parsedMs = Date.parse(form.run_at_local);
    if (!form.run_at_local.trim() || Number.isNaN(parsedMs) || parsedMs <= 0) {
      return { error: '请选择有效的触发时间' };
    }
    base.run_at = Math.floor(parsedMs);
  }

  if (mode === 'ops') {
    const opsPayload: OpsScheduledTaskCreate = {
      ...base,
      persona: form.persona,
    };
    return { payload: opsPayload };
  }

  return { payload: base };
}

export function ScheduledTasksPanel({ mode, isActive = true }: ScheduledTasksPanelProps) {
  const isOps = mode === 'ops';
  const [tasks, setTasks] = useState<ScheduledTaskDto[]>([]);
  const [sessions, setSessions] = useState<SessionDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingOriginalTargetId, setEditingOriginalTargetId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => defaultFormState(mode));
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);

  const sessionTitleById = useMemo(
    () => new Map(sessions.map((s) => [s.id, s.title])),
    [sessions]
  );

  const activeFormPersona: ScheduledTaskPersona = isOps ? form.persona : 'pet';
  const eligibleSessions = useMemo(
    () => sessions.filter((s) => isSessionCompatibleWithPersona(s, activeFormPersona)),
    [sessions, activeFormPersona]
  );
  const deletedEditingTargetId =
    editingOriginalTargetId &&
    editingOriginalTargetId !== DEFAULT_SCHEDULED_TASK_TARGET &&
    !eligibleSessions.some((s) => s.id === editingOriginalTargetId)
      ? editingOriginalTargetId
      : null;

  const refreshTasks = useCallback(async () => {
    setRefreshing(true);
    setError('');
    try {
      const [list, sessionList] = await Promise.all([
        isOps ? api.listOpsScheduledTasks() : api.listPetScheduledTasks(),
        api.listSessions().catch(() => [] as SessionDto[]),
      ]);
      setTasks(list);
      setSessions(sessionList);
    } catch (err) {
      setError(err instanceof Error ? err.message : '定时任务加载失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [isOps]);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    const fetchInitial = async () => {
      try {
        const [list, sessionList] = await Promise.all([
          isOps ? api.listOpsScheduledTasks() : api.listPetScheduledTasks(),
          api.listSessions().catch(() => [] as SessionDto[]),
        ]);
        if (!cancelled) {
          setTasks(list);
          setSessions(sessionList);
          setError('');
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : '定时任务加载失败');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void fetchInitial();
    return () => {
      cancelled = true;
    };
  }, [isActive, isOps]);

  const openCreateForm = () => {
    setEditingId(null);
    setEditingOriginalTargetId(null);
    setForm(defaultFormState(mode));
    setFormError('');
    setFormOpen(true);
  };

  const openEditForm = (task: ScheduledTaskDto) => {
    setEditingId(task.id);
    setEditingOriginalTargetId(task.target_session_id ?? null);
    setForm(formStateFromTask(task));
    setFormError('');
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setEditingOriginalTargetId(null);
    setFormError('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError('');
    const built = buildPayload(form, mode, deletedEditingTargetId);
    if ('error' in built) {
      setFormError(built.error);
      return;
    }

    setSubmitting(true);
    try {
      let saved: ScheduledTaskDto;
      if (editingId) {
        if (isOps) {
          saved = await api.updateOpsScheduledTask(editingId, built.payload as OpsScheduledTaskUpdate);
        } else {
          saved = await api.updatePetScheduledTask(editingId, built.payload as PetScheduledTaskUpdate);
        }
        setTasks((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
      } else {
        if (isOps) {
          saved = await api.createOpsScheduledTask(built.payload as OpsScheduledTaskCreate);
        } else {
          saved = await api.createPetScheduledTask(built.payload as PetScheduledTaskCreate);
        }
        setTasks((prev) => [saved, ...prev]);
      }
      closeForm();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败，请检查输入');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleEnabled = async (task: ScheduledTaskDto) => {
    setBusyTaskId(task.id);
    setError('');
    try {
      const updated = isOps
        ? await api.updateOpsScheduledTask(task.id, { enabled: !task.enabled })
        : await api.updatePetScheduledTask(task.id, { enabled: !task.enabled });
      setTasks((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      setError(err instanceof Error ? err.message : '状态切换失败');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleDisable = async (task: ScheduledTaskDto) => {
    setBusyTaskId(task.id);
    setError('');
    try {
      const disabled = isOps
        ? await api.deleteOpsScheduledTask(task.id)
        : await api.deletePetScheduledTask(task.id);
      setTasks((prev) => prev.map((item) => (item.id === disabled.id ? disabled : item)));
      if (editingId === task.id) closeForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : '停用失败');
    } finally {
      setBusyTaskId(null);
    }
  };

  const enabledCount = tasks.filter((t) => t.enabled).length;
  const inputClass =
    'w-full rounded-[var(--radius-control)] bg-[var(--bg-input)] border border-[var(--border-strong)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:bg-[var(--bg-input-focus)] focus:border-[var(--primary)]';

  return (
    <section
      aria-label={isOps ? '定时任务管理' : '定时提醒管理'}
      className="space-y-4"
    >
      {/* Quiet panel header */}
      <div className="muse-card p-[var(--density-card-pad)] flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-[var(--primary)] shrink-0" />
            <h3 className="text-sm font-bold text-[var(--text-primary)]">
              {isOps ? '定时任务' : '定时提醒'}
            </h3>
            {!loading && (
              <span className={`text-xs text-[var(--text-muted)] tabular-nums ${isOps ? 'font-mono' : ''}`}>
                共 {tasks.length} 项 · 启用 {enabledCount} 项
              </span>
            )}
          </div>
          <p className="text-sm text-[var(--text-secondary)]">
            {isOps
              ? '按计划自动创建酷酷或抠抠会话执行提示词任务，支持每日、定时间隔与一次性调度。'
              : '设置你的专属宠物提醒，到点后会自动在对话里为你执行。'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refreshTasks()}
            className="btn-secondary h-9 px-3 text-sm inline-flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="btn-primary h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            {isOps ? '新建任务' : '新建提醒'}
          </button>
        </div>
      </div>

      {error && (
        <div
          className="rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-secondary)]"
        >
          <ErrorDetails key={error} raw={error} fallback="定时任务操作失败，请稍后重试。" />
        </div>
      )}

      {/* Create / Edit form */}
      {formOpen && (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="muse-card p-[var(--density-card-pad)] space-y-4 border-[var(--border-strong)]"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-[var(--text-primary)]">
              {editingId ? (isOps ? '编辑定时任务' : '编辑提醒') : isOps ? '新建定时任务' : '新建提醒'}
            </h4>
            <button
              type="button"
              onClick={closeForm}
              aria-label="关闭表单"
              className="btn-icon h-8 w-8 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className={isOps ? '' : 'sm:col-span-2'}>
              <label htmlFor={`sched-title-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                标题
              </label>
              <input
                id={`sched-title-${mode}`}
                type="text"
                maxLength={120}
                required
                value={form.title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
                placeholder={isOps ? '例如：早间主机巡检' : '例如：晚上喝水提醒'}
                className={inputClass}
              />
            </div>

            {isOps && (
              <div>
                <label htmlFor="sched-persona-ops" className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  执行人格
                </label>
                <select
                  id="sched-persona-ops"
                  value={form.persona}
                  onChange={(e) => {
                    const nextPersona = e.target.value as ScheduledTaskPersona;
                    setForm((prev) => {
                      const currentTarget = sessions.find((s) => s.id === prev.target_session_id);
                      const keepTarget =
                        prev.target_session_id === '' ||
                        (currentTarget && isSessionCompatibleWithPersona(currentTarget, nextPersona));
                      return {
                        ...prev,
                        persona: nextPersona,
                        target_session_id: keepTarget ? prev.target_session_id : DEFAULT_SCHEDULED_TASK_TARGET,
                      };
                    });
                  }}
                  className={inputClass}
                >
                  <option value="ops">酷酷（ops 运维）</option>
                  <option value="pet">抠抠（pet 宠物）</option>
                </select>
              </div>
            )}

            <div className="sm:col-span-2">
              <label
                htmlFor={`sched-target-session-${mode}`}
                className="block text-sm font-medium text-[var(--text-secondary)] mb-1"
              >
                目标会话
              </label>
              <select
                id={`sched-target-session-${mode}`}
                value={form.target_session_id}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, target_session_id: e.target.value }))
                }
                className={inputClass}
              >
                <option value={DEFAULT_SCHEDULED_TASK_TARGET}>同人格默认会话</option>
                <option value="">每次执行新建会话（[定时任务]）</option>
                {deletedEditingTargetId && (
                  <option value={deletedEditingTargetId}>
                    原会话不可用（执行时使用同人格默认会话）
                  </option>
                )}
                {eligibleSessions.map((sess) => (
                  <option key={sess.id} value={sess.id}>
                    {sanitizeRawSystemIds(sess.title)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor={`sched-prompt-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              {isOps ? '执行提示词（Prompt）' : '提醒内容'}
            </label>
            <textarea
              id={`sched-prompt-${mode}`}
              rows={3}
              maxLength={4000}
              required
              value={form.prompt}
              onChange={(e) => setForm((prev) => ({ ...prev, prompt: e.target.value }))}
              placeholder={
                isOps
                  ? '到点后发送给酷酷/抠抠的指令，例如：检查磁盘与内存并汇报异常'
                  : '到点后让猫咪提醒你的内容，例如：温柔提醒我早点休息喝温水'
              }
              className={`${inputClass} resize-y`}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label htmlFor={`sched-kind-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                调度方式
              </label>
              <select
                id={`sched-kind-${mode}`}
                value={form.schedule_kind}
                onChange={(e) =>
                  setForm((prev) => ({ ...prev, schedule_kind: e.target.value as ScheduleKind }))
                }
                className={inputClass}
              >
                <option value="daily_at">每天固定时间</option>
                <option value="every_n_hours">每隔 N 小时</option>
                <option value="once">一次性任务</option>
              </select>
            </div>

            {form.schedule_kind === 'daily_at' && (
              <>
                <div>
                  <label htmlFor={`sched-hour-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    小时（0–23）
                  </label>
                  <input
                    id={`sched-hour-${mode}`}
                    type="number"
                    min={0}
                    max={23}
                    value={form.hour}
                    onChange={(e) => setForm((prev) => ({ ...prev, hour: e.target.value }))}
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
                <div>
                  <label htmlFor={`sched-minute-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    分钟（0–59）
                  </label>
                  <input
                    id={`sched-minute-${mode}`}
                    type="number"
                    min={0}
                    max={59}
                    value={form.minute}
                    onChange={(e) => setForm((prev) => ({ ...prev, minute: e.target.value }))}
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
              </>
            )}

            {form.schedule_kind === 'every_n_hours' && (
              <div className="sm:col-span-2">
                <label htmlFor={`sched-hours-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  间隔小时数（1–168）
                </label>
                <input
                  id={`sched-hours-${mode}`}
                  type="number"
                  min={1}
                  max={168}
                  value={form.hours}
                  onChange={(e) => setForm((prev) => ({ ...prev, hours: e.target.value }))}
                  className={`${inputClass} tabular-nums`}
                />
              </div>
            )}

            {form.schedule_kind === 'once' && (
              <>
                <div>
                  <label htmlFor={`sched-once-mode-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    一次性定时方式
                  </label>
                  <select
                    id={`sched-once-mode-${mode}`}
                    value={form.onceMode}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, onceMode: e.target.value as OnceInputMode }))
                    }
                    className={inputClass}
                  >
                    <option value="delay">多少分钟后</option>
                    <option value="datetime">指定日期时间</option>
                  </select>
                </div>

                {form.onceMode === 'delay' ? (
                  <div>
                    <label htmlFor={`sched-delay-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      延后分钟数
                    </label>
                    <input
                      id={`sched-delay-${mode}`}
                      type="number"
                      min={1}
                      max={525_600}
                      step="any"
                      value={form.delay_minutes}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, delay_minutes: e.target.value }))
                      }
                      className={`${inputClass} tabular-nums`}
                    />
                  </div>
                ) : (
                  <div>
                    <label htmlFor={`sched-runat-${mode}`} className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      触发日期时间
                    </label>
                    <input
                      id={`sched-runat-${mode}`}
                      type="datetime-local"
                      value={form.run_at_local}
                      onChange={(e) =>
                        setForm((prev) => ({ ...prev, run_at_local: e.target.value }))
                      }
                      className={`${inputClass} tabular-nums`}
                    />
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-sm text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm((prev) => ({ ...prev, enabled: e.target.checked }))}
                className="accent-[var(--primary)] h-4 w-4"
              />
              <span>保存后立即启用</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={closeForm}
                className="btn-secondary h-9 px-4 text-sm cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="btn-primary h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submitting ? '正在保存…' : editingId ? '保存修改' : '确认创建'}
              </button>
            </div>
          </div>

          {formError && (
            <ErrorDetails key={formError} raw={formError} fallback="保存定时任务失败，请检查输入后重试。" />
          )}
        </form>
      )}

      {/* Task list */}
      {loading ? (
        <div className="space-y-3">
          <div className="skeleton h-20 w-full rounded-[var(--radius-card)]" />
          <div className="skeleton h-20 w-full rounded-[var(--radius-card)]" />
        </div>
      ) : tasks.length === 0 ? (
        <div className="muse-card p-6 text-center space-y-2">
          <p className="text-sm font-medium text-[var(--text-primary)]">
            {isOps ? '还没有配置定时任务' : '还没有设置定时提醒'}
          </p>
          <p className="text-sm text-[var(--text-secondary)]">
            {isOps
              ? '点击右上角「新建任务」即可添加每日巡检或定时提示。'
              : '点击右上角「新建提醒」，也可以直接在聊天里让猫咪帮你定闹钟。'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {tasks.map((task) => {
            const statusMeta = describeLastStatus(task.last_status);
            const isBusy = busyTaskId === task.id;
            return (
              <article
                key={task.id}
                className={`muse-card p-[var(--density-card-pad)] space-y-3 transition-opacity ${
                  task.enabled ? '' : 'opacity-75'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-semibold text-[var(--text-primary)] break-words">
                        {task.title}
                      </h4>
                      {isOps && (
                        <span className="px-2 py-1 rounded-[var(--radius-pill)] text-xs font-mono bg-[var(--bg-soft)] text-[var(--text-secondary)]">
                          {task.persona === 'pet' ? '抠抠 · pet' : '酷酷 · ops'}
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center px-2 py-1 rounded-[var(--radius-pill)] text-xs font-medium ${statusMeta.className}`}
                      >
                        {statusMeta.label}
                      </span>
                    </div>
                    <p className="text-sm text-[var(--text-secondary)] line-clamp-2 break-words">
                      {task.prompt}
                    </p>
                  </div>

                  {/* Controls: toggle + edit + disable */}
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={task.enabled}
                      aria-label={`${task.enabled ? '关闭' : '启用'}定时任务 ${task.title}`}
                      disabled={isBusy}
                      onClick={() => void handleToggleEnabled(task)}
                      className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                        task.enabled
                          ? 'bg-[var(--primary)] border-[var(--primary)]'
                          : 'bg-[var(--bg-soft)] border-[var(--border-strong)]'
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        data-switch-thumb=""
                        className={`inline-block h-4 w-4 transform rounded-full transition-transform ${
                          task.enabled
                            ? 'translate-x-5 bg-[var(--primary-fg)]'
                            : 'translate-x-1 bg-[var(--text-muted)]'
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openEditForm(task)}
                      aria-label={`编辑 ${task.title}`}
                      className="btn-secondary h-8 px-3 text-sm inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>编辑</span>
                    </button>

                    <button
                      type="button"
                      disabled={isBusy || !task.enabled}
                      onClick={() => void handleDisable(task)}
                      aria-label={`停用 ${task.title}`}
                      className="btn-secondary h-8 px-3 text-sm inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
                    >
                      <PowerOff className="h-3.5 w-3.5" />
                      <span>{task.enabled ? '停用' : '已停用'}</span>
                    </button>
                  </div>
                </div>

                <div
                  className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)] pt-1 border-t border-[var(--border)] tabular-nums ${
                    isOps ? 'font-mono' : ''
                  }`}
                >
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3 text-[var(--text-muted)] shrink-0" />
                    <span>规则：{describeSchedule(task.schedule)}</span>
                  </span>
                  <span className="inline-flex items-center gap-1 max-w-[260px]">
                    <MessageSquare className="h-3 w-3 text-[var(--text-muted)] shrink-0" />
                    <span className="truncate">
                      目标会话：
                      {task.target_session_id === DEFAULT_SCHEDULED_TASK_TARGET
                        ? '同人格默认会话'
                        : !task.target_session_id
                        ? '每次新建会话'
                        : sanitizeRawSystemIds(task.target_session_title ??
                          sessionTitleById.get(task.target_session_id) ??
                          '原会话已删除（执行时使用同人格默认会话）')}
                    </span>
                  </span>
                  <span>
                    下次运行：
                    {task.enabled && task.next_run_at
                      ? formatDateTime24(task.next_run_at)
                      : '已停用'}
                  </span>
                  {task.last_run_at && (
                    <span className="text-[var(--text-muted)]">
                      上次运行：{formatDateTime24(task.last_run_at)}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
