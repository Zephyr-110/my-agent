import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit3,
  Inbox,
  RefreshCw,
  Send,
  Star,
  Terminal,
  X,
} from 'lucide-react';
import type { ApprovalDto, ApprovalStatus } from '@my-agent/shared';
import { api } from '../lib/api';
import { PetAvatar } from './PetAvatar';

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
      setFeedback(`已处理审批单 ${item.id}`);
      setManualReload((n) => n + 1);
      onChanged();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 md:px-8 py-6">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-[var(--text-primary)]">审批箱</h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              高危命令等你拍板，抠抠文案支持原地改字一键发
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-full bg-[var(--bg-sidebar)] border border-[var(--border)] p-1 text-xs">
              <button
                type="button"
                onClick={() => setFilter('PENDING')}
                className={`px-3.5 py-1 rounded-full transition cursor-pointer ${
                  filter === 'PENDING'
                    ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                待拍板
              </button>
              <button
                type="button"
                onClick={() => setFilter('ALL')}
                className={`px-3.5 py-1 rounded-full transition cursor-pointer ${
                  filter === 'ALL'
                    ? 'bg-white text-[var(--text-primary)] font-semibold shadow-sm'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                全部记录
              </button>
            </div>
            <button
              type="button"
              onClick={() => setManualReload((n) => n + 1)}
              aria-label="刷新"
              className="h-9 w-9 rounded-full bg-white hover:bg-[var(--bg-soft)] border border-[var(--border)] text-[var(--text-secondary)] flex items-center justify-center shadow-sm transition cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {feedback && (
          <div className="rounded-2xl bg-[var(--mint-soft)] border border-[var(--mint-border)] px-4 py-2.5 text-xs text-[var(--mint)] font-medium">
            {feedback}
          </div>
        )}

        {items.length === 0 ? (
          <div className="muse-card rounded-[24px] py-16 flex flex-col items-center text-center">
            <Inbox className="h-8 w-8 text-[var(--text-muted)] mb-2.5 opacity-60" />
            <p className="text-sm font-medium text-[var(--text-secondary)]">
              {filter === 'PENDING' ? '太棒了，现在没有等待拍板的事项！' : '暂无审批记录'}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {items.map((item) => {
              const isL3 = item.risk_level === 'L3';
              const isSocial =
                item.category === 'social_promo' ||
                item.category === 'social_reply' ||
                typeof item.payload.post_id === 'string';
              const isPending = item.status === 'PENDING';
              const isEditing = editingId === item.id;
              const isFocused = focusApprovalId === item.id;
              const matchedRule =
                typeof item.payload.rule === 'string' ? item.payload.rule : null;
              const platformLabel = item.payload.platform === 'douyin' ? '抖音' : 'X (Twitter)';
              const postTypeLabel =
                item.payload.post_type === 'promo'
                  ? '吐槽软广'
                  : item.payload.post_type === 'reply'
                    ? '外网互动'
                    : '抠抠日常';

              const preview =
                typeof item.payload.command === 'string'
                  ? item.payload.command
                  : typeof item.payload.text === 'string'
                    ? item.payload.text
                    : JSON.stringify(item.payload, null, 2);

              return (
                <article
                  key={item.id}
                  className={`muse-card rounded-[22px] overflow-hidden transition ${
                    isFocused ? 'ring-2 ring-[var(--coral)]' : ''
                  }`}
                >
                  {/* Top visual hierarchy bar */}
                  <div
                    className={`h-1.5 w-full ${
                      isL3
                        ? 'bg-[var(--danger)]'
                        : isSocial
                          ? 'bg-gradient-to-r from-[#EE7E73] to-[#F2B84B]'
                          : 'bg-[var(--gold)]'
                    }`}
                  />

                  <div className="p-5 space-y-4">
                    {/* Card Header */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        {isL3 ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--danger-soft)] border border-[var(--danger-border)] text-[var(--danger)] text-[11px] font-mono font-semibold">
                            <AlertTriangle className="h-3 w-3" />
                            L3 高危运维
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--gold-soft)] border border-[var(--gold-border)] text-[var(--gold-deep)] text-[11px] font-semibold">
                            <Star className="h-3 w-3 fill-current" />
                            {isSocial ? `${platformLabel} · ${postTypeLabel}` : 'L2 确认'}
                          </span>
                        )}

                        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                          {item.title}
                        </h3>

                        {matchedRule && (
                          <span className="px-2 py-0.5 rounded-full bg-[var(--bg-sidebar)] border border-[var(--border)] text-[11px] font-mono text-[var(--text-secondary)]">
                            {matchedRule}
                          </span>
                        )}
                      </div>

                      <span className="text-[11px] font-mono px-2.5 py-0.5 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] text-[var(--text-secondary)]">
                        {item.status}
                      </span>
                    </div>

                    {/* Body: Social Preview Card vs L3 Deep Cocoa Mini-Terminal */}
                    {isSocial ? (
                      <div className="rounded-2xl bg-[var(--bg-soft)] border border-[var(--border)] p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <PetAvatar
                              state="idle"
                              size="sm"
                              animated={false}
                              showBadge={false}
                              interactive={false}
                            />
                            <div>
                              <div className="text-xs font-bold text-[var(--text-primary)]">
                                抠抠 Coco · @coco_2c4g
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)]">
                                {platformLabel}
                              </div>
                            </div>
                          </div>
                          <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-white border border-[var(--border)] text-[var(--text-secondary)] tabular-nums">
                            {(isEditing ? editText : preview).length} 字
                          </span>
                        </div>

                        {typeof item.payload.source_mention === 'string' && (
                          <div className="rounded-xl bg-white border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                            <span className="text-[var(--text-muted)]">回复原评论：</span>
                            {item.payload.source_mention}
                          </div>
                        )}

                        {isEditing ? (
                          <textarea
                            rows={4}
                            value={editText}
                            onChange={(e) => setEditText(e.target.value)}
                            className="w-full rounded-xl bg-white border border-[var(--coral)] p-3 text-[13.5px] leading-relaxed text-[var(--text-primary)] focus:outline-none"
                          />
                        ) : (
                          <p className="text-[14px] leading-[1.7] text-[var(--text-primary)] whitespace-pre-wrap">
                            {preview}
                          </p>
                        )}
                      </div>
                    ) : isEditing ? (
                      <textarea
                        rows={3}
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        className="w-full rounded-xl bg-[var(--terminal-bg)] border border-[var(--coral)] p-3.5 font-mono text-xs text-[var(--terminal-text)] focus:outline-none"
                      />
                    ) : (
                      <div className="rounded-2xl bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
                        <div className="px-3.5 py-2 bg-[var(--terminal-header)] border-b border-[var(--terminal-border)] flex items-center gap-1.5">
                          <span className="h-2 w-2 rounded-full bg-[#EE7E73]/80" />
                          <span className="h-2 w-2 rounded-full bg-[#F2B84B]/80" />
                          <span className="h-2 w-2 rounded-full bg-[#3EAD7B]/80" />
                          <Terminal className="h-3 w-3 ml-2 text-[var(--terminal-muted)]" />
                          <span className="text-[11px] font-mono text-[var(--terminal-muted)]">
                            shell.exec
                          </span>
                        </div>
                        <pre className="p-4 text-xs font-mono text-[var(--terminal-text)] whitespace-pre-wrap overflow-x-auto leading-relaxed">
                          $ {preview}
                        </pre>
                      </div>
                    )}

                    {/* Meta & Pill Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <div className="text-[11px] font-mono text-[var(--text-muted)] flex items-center gap-2 flex-wrap">
                        <span>{item.id}</span>
                        {item.task_id && <span>· {item.task_id}</span>}
                        <span>· {new Date(item.created_at).toLocaleString()}</span>
                      </div>

                      {isPending && (
                        <div className="flex items-center gap-2">
                          {!isEditing ? (
                            <>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => void handleDecide(item, 'reject')}
                                className="h-9 px-4 rounded-full bg-[var(--bg-soft)] hover:bg-[var(--bg-hover)] border border-[var(--border)] text-[var(--text-secondary)] text-xs font-medium inline-flex items-center gap-1 transition cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" />
                                拒绝
                              </button>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => startEdit(item)}
                                className="h-9 px-4 rounded-full bg-white hover:bg-[var(--bg-soft)] border border-[var(--border)] text-[var(--text-primary)] text-xs font-medium inline-flex items-center gap-1 transition cursor-pointer"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                {isSocial ? '原地改字' : '修改命令'}
                              </button>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => void handleDecide(item, 'approve')}
                                className="h-9 px-4.5 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] text-white font-semibold text-xs inline-flex items-center gap-1.5 shadow-[0_4px_14px_rgba(238,126,115,0.28)] transition cursor-pointer"
                              >
                                {isSocial ? (
                                  <Send className="h-3.5 w-3.5" />
                                ) : (
                                  <Check className="h-3.5 w-3.5" />
                                )}
                                {isSocial ? '一键发布' : '批准执行'}
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="h-9 px-4 rounded-full bg-[var(--bg-soft)] border border-[var(--border)] text-[var(--text-secondary)] text-xs cursor-pointer"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => void handleDecide(item, 'edit_and_approve')}
                                className="h-9 px-4.5 rounded-full bg-[var(--coral)] hover:bg-[var(--coral-hover)] text-white font-semibold text-xs inline-flex items-center gap-1.5 shadow-[0_4px_14px_rgba(238,126,115,0.28)] transition cursor-pointer"
                              >
                                <Check className="h-3.5 w-3.5" />
                                {isSocial ? '修改并发布' : '修改并执行'}
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
