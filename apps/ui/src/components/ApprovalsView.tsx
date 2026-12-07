import { useEffect, useState } from 'react';
import { Check, Edit3, RefreshCw, ShieldAlert, X } from 'lucide-react';
import type { ApprovalDto, ApprovalStatus } from '@my-agent/shared';
import { api } from '../lib/api';

interface ApprovalsViewProps {
  refreshSignal: number;
  focusApprovalId?: string | null;
  onChanged: () => void;
}

export function ApprovalsView({
  refreshSignal,
  focusApprovalId,
  onChanged,
}: ApprovalsViewProps) {
  const [filter, setFilter] = useState<'PENDING' | 'ALL'>(focusApprovalId ? 'ALL' : 'PENDING');
  const [items, setItems] = useState<ApprovalDto[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [manualReload, setManualReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const status: ApprovalStatus | undefined = filter === 'PENDING' ? 'PENDING' : undefined;
    api
      .listApprovals(status)
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [filter, refreshSignal, manualReload]);

  const startEdit = (item: ApprovalDto) => {
    setEditingId(item.id);
    const val =
      typeof item.payload.text === 'string'
        ? item.payload.text
        : typeof item.payload.command === 'string'
          ? item.payload.command
          : JSON.stringify(item.payload, null, 2);
    setEditText(val);
  };

  const handleDecide = async (
    item: ApprovalDto,
    decision: 'approve' | 'edit_and_approve' | 'reject'
  ) => {
    setBusyId(item.id);
    setFeedback('');
    try {
      const editedPayload =
        decision === 'edit_and_approve'
          ? item.category === 'ops_shell'
            ? { command: editText, text: editText }
            : { text: editText }
          : undefined;
      await api.decideApproval(item.id, {
        decision,
        edited_payload: editedPayload,
        reason: decision === 'reject' ? 'Rejected from console' : undefined,
      });
      setEditingId(null);
      setFeedback(`审批单 ${item.id} 已处理 (${decision})`);
      setManualReload((n) => n + 1);
      onChanged();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 md:p-6 max-w-4xl mx-auto space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100 flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-amber-400" />
            审批箱（L3 高危运维 & 社媒草稿）
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            批准 L3 命令后自动签发 60 秒一次性 HMAC-SHA256 令牌并唤醒挂起任务
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-zinc-900 border border-zinc-800 p-1 text-xs">
            <button
              onClick={() => setFilter('PENDING')}
              className={`px-3 py-1 rounded-lg cursor-pointer ${
                filter === 'PENDING'
                  ? 'bg-zinc-800 text-zinc-100 font-medium'
                  : 'text-zinc-400'
              }`}
            >
              待审批
            </button>
            <button
              onClick={() => setFilter('ALL')}
              className={`px-3 py-1 rounded-lg cursor-pointer ${
                filter === 'ALL' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400'
              }`}
            >
              全部历史
            </button>
          </div>
          <button
            onClick={() => setManualReload((n) => n + 1)}
            className="p-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 cursor-pointer"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2 text-xs text-emerald-200">
          {feedback}
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-10 text-center text-sm text-zinc-500">
          当前没有{filter === 'PENDING' ? '待处理' : ''}审批单
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const isL3 = item.risk_level === 'L3';
            const isPending = item.status === 'PENDING';
            const isEditing = editingId === item.id;
            const isFocused = focusApprovalId === item.id;
            const preview =
              typeof item.payload.command === 'string'
                ? item.payload.command
                : typeof item.payload.text === 'string'
                  ? item.payload.text
                  : JSON.stringify(item.payload, null, 2);

            return (
              <div
                key={item.id}
                className={`rounded-2xl border p-4 space-y-3 transition ${
                  isFocused
                    ? 'ring-2 ring-emerald-400/70 border-emerald-400/60 bg-zinc-900/90'
                    : isL3
                      ? 'border-red-500/30 bg-red-950/15'
                      : 'border-amber-500/25 bg-zinc-900/60'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${
                        isL3
                          ? 'bg-red-500/20 text-red-300 border-red-500/40'
                          : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      }`}
                    >
                      {item.risk_level}
                    </span>
                    <span className="text-sm font-medium text-zinc-100">{item.title}</span>
                    <span className="text-[11px] text-zinc-500 font-mono">{item.category}</span>
                  </div>
                  <span className="text-[11px] px-2 py-0.5 rounded bg-zinc-800 text-zinc-300 font-mono">
                    {item.status}
                  </span>
                </div>

                {isEditing ? (
                  <textarea
                    rows={4}
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    className="w-full rounded-xl bg-zinc-950 border border-emerald-500/50 p-3 font-mono text-xs text-zinc-100 focus:outline-none"
                  />
                ) : (
                  <pre className="rounded-xl bg-zinc-950 border border-zinc-800/80 p-3 text-xs text-zinc-200 whitespace-pre-wrap font-mono overflow-x-auto">
                    {preview}
                  </pre>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
                  <span>
                    ID: <code className="text-zinc-400">{item.id}</code>
                    {item.task_id ? ` · Task: ${item.task_id}` : ''}
                  </span>
                  <span>{new Date(item.created_at).toLocaleString()}</span>
                </div>

                {isPending && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {!isEditing ? (
                      <>
                        <button
                          disabled={busyId === item.id}
                          onClick={() => void handleDecide(item, 'approve')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs cursor-pointer"
                        >
                          <Check className="h-3.5 w-3.5" />
                          批准放行
                        </button>
                        <button
                          disabled={busyId === item.id}
                          onClick={() => startEdit(item)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          修改后批准
                        </button>
                        <button
                          disabled={busyId === item.id}
                          onClick={() => void handleDecide(item, 'reject')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-xs cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                          拒绝
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          disabled={busyId === item.id}
                          onClick={() => void handleDecide(item, 'edit_and_approve')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs cursor-pointer"
                        >
                          <Check className="h-3.5 w-3.5" />
                          保存修改并放行
                        </button>
                        <button
                          onClick={() => setEditingId(null)}
                          className="px-3 py-1.5 rounded-xl bg-zinc-800 text-zinc-300 text-xs cursor-pointer"
                        >
                          取消编辑
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
