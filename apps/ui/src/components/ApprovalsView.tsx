import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Edit3,
  Loader2,
  RefreshCw,
  Send,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import type { ApprovalDto, ApprovalExecutionDto } from '@my-agent/shared';
import { api } from '../lib/api';
import { formatDateTime24 } from '../lib/formatDisplay';
import { useOnceSeenStagger, useScrollEdgeFade } from '../lib/scrollMotion';
import type { AppTheme } from '../lib/theme';
import { LoadError } from './LoadError';
import { CopyIdTag } from './CopyIdTag';
import { PageHeader, PageSelect } from './PageHeader';
import { PetAvatar } from './PetAvatar';

interface ApprovalsViewProps {
  activeTheme?: AppTheme;
  skipMotion: boolean;
  refreshSignal: number;
  focusApprovalId?: string | null;
  onChanged: () => void;
}

function getImpactDescription(item: ApprovalDto, isSocial: boolean, platformLabel: string): string {
  if (isSocial) {
    return `将以「抠抠 Coco」账号公开发布到 ${platformLabel}，外部用户可见`;
  }
  if (item.category === 'ops_shell') {
    return '将在服务器主机直接执行高危终端命令，可能修改系统服务或安全配置';
  }
  return '将执行需要人工确认的敏感变更操作';
}

function formatStatusLabel(status: ApprovalDto['status'], isL3: boolean): { text: string; tone: string } {
  switch (status) {
    case 'PENDING':
      return {
        text: '待审批',
        tone: isL3
          ? 'bg-[var(--danger-soft)] text-[var(--danger)]'
          : 'bg-[var(--warning-soft)] text-[var(--warning)]',
      };
    case 'APPROVED':
    case 'EDITED':
      return {
        text: status === 'EDITED' ? '改后通过' : '已通过',
        tone: 'bg-[var(--neutral-bg)] text-[var(--text-secondary)] border border-[var(--border)]',
      };
    case 'REJECTED':
      return {
        text: '已拒绝',
        tone: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]',
      };
    default:
      return {
        text: '已过期',
        tone: 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]',
      };
  }
}

function ExecutionResult({ approvalId, refreshAt }: { approvalId: string; refreshAt: number }) {
  const [result, setResult] = useState<ApprovalExecutionDto | null | 'error'>();
  useEffect(() => {
    let current = true;
    void api.getApproval(approvalId).then((detail) => {
      if (current) setResult(detail.execution ?? null);
    }).catch(() => {
      if (current) setResult('error');
    });
    return () => { current = false; };
  }, [approvalId, refreshAt]);

  if (result === undefined) return <p role="status">正在读取执行结果…</p>;
  if (result === 'error') return <p role="status">执行结果读取失败。</p>;
  if (result === null) return <p>暂无执行记录。</p>;

  return (
    <div className="space-y-2" data-approval-execution="true">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium text-[var(--text-primary)]">执行结果</span>
        {result.exit_code !== null && <span>退出码 {result.exit_code}</span>}
        {result.duration_ms !== null && <span>耗时 {result.duration_ms} ms</span>}
        <span>{formatDateTime24(result.created_at)}</span>
      </div>
      {result.output_tail && (
        <pre className="max-h-64 overflow-y-auto rounded-[var(--radius-control)] bg-[var(--terminal-bg)] p-3 text-sm text-[var(--terminal-text)] whitespace-pre-wrap [overflow-wrap:anywhere]">
          {result.output_tail}
        </pre>
      )}
    </div>
  );
}

function ApprovalDetails({ item, fullCommand, refreshAt }: {
  item: ApprovalDto;
  fullCommand: string | null;
  refreshAt: number;
}) {
  const [open, setOpen] = useState(false);
  const hasExecution = item.status === 'APPROVED' || item.status === 'EDITED';
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)} className="text-sm text-[var(--text-secondary)]">
      <summary className="cursor-pointer select-none hover:text-[var(--text-primary)]">
        {fullCommand ? '详情 · 完整命令' : '详情'}
      </summary>
      <div className="mt-2 min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-1">
          <span>审批编号</span>
          <CopyIdTag id={item.id} showRaw />
        </div>
        {fullCommand && (
          <pre className="max-h-64 overflow-y-auto rounded-[var(--radius-control)] bg-[var(--terminal-bg)] p-3 text-sm text-[var(--terminal-text)] whitespace-pre-wrap [overflow-wrap:anywhere]">
            {fullCommand}
          </pre>
        )}
        {open && hasExecution && <ExecutionResult approvalId={item.id} refreshAt={refreshAt} />}
      </div>
    </details>
  );
}

export function ApprovalsView({
  activeTheme = 'pet',
  skipMotion,
  refreshSignal,
  focusApprovalId,
  onChanged,
}: ApprovalsViewProps) {
  const [filter, setFilter] = useState<'PENDING' | 'ALL'>(focusApprovalId ? 'ALL' : 'PENDING');
  const [allItems, setAllItems] = useState<ApprovalDto[]>([]);
  const [fetchedAt, setFetchedAt] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [manualReload, setManualReload] = useState(0);
  const initialLoading = fetchedAt === 0 && loading;
  const initialLoadFailed = fetchedAt === 0 && loadFailed;

  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (!cancelled) setLoading(true);
        return api.listApprovals();
      })
      .then((list) => {
        if (!cancelled) {
          setLoadFailed(false);
          setAllItems(list);
          setFetchedAt(Date.now());
        }
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshSignal, manualReload]);

  const pendingItems = useMemo(
    () => allItems.filter((item) => item.status === 'PENDING'),
    [allItems]
  );

  const visibleItems = filter === 'PENDING' ? pendingItems : allItems;

  const stats7d = useMemo(() => {
    const cutoff = fetchedAt - 7 * 24 * 60 * 60 * 1000;
    const recent = allItems.filter((item) => item.created_at >= cutoff);
    const approved = recent.filter(
      (item) => item.status === 'APPROVED' || item.status === 'EDITED'
    ).length;
    const rejected = recent.filter((item) => item.status === 'REJECTED').length;
    return { total: recent.length, approved, rejected };
  }, [allItems, fetchedAt]);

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
    setFeedback(null);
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
        reason: decision === 'reject' ? '在控制台拒绝' : undefined,
      });
      setEditingId(null);
      setFeedback({
        error: false,
        text: decision === 'reject' ? `已拒绝「${item.title}」` : `已通过「${item.title}」`,
      });
      setManualReload((n) => n + 1);
      onChanged();
    } catch {
      setFeedback({ error: true, text: '审批操作失败，请刷新列表确认状态后重试。' });
    } finally {
      setBusyId(null);
    }
  };

  const scrollRef = useRef<HTMLDivElement>(null);
  const visibleIds = useMemo(() => visibleItems.map((i) => i.id), [visibleItems]);
  // Mark arrivals under the CRT as seen so they never stagger after the handoff.
  const staggerSlots = useOnceSeenStagger(visibleIds, !initialLoading, skipMotion ? 0 : undefined);
  const scrollFade = useScrollEdgeFade(scrollRef, `${visibleItems.length}:${filter}`);

  return (
    <div
      ref={scrollRef}
      data-scroll-fade={scrollFade}
      className="h-full overflow-y-auto px-4 md:px-6 py-[var(--density-page-y)]"
    >
      <div data-page-stagger-root="true" className="max-w-4xl mx-auto space-y-6">
        <PageHeader
          title="审批"
          description="高危主机命令经你确认后执行"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <PageSelect
                label="审批范围"
                activeKey={filter}
                onChange={setFilter}
                items={[
                  { key: 'PENDING', label: '待审批', badge: initialLoading ? '…' : initialLoadFailed ? null : pendingItems.length },
                  { key: 'ALL', label: '全部记录', badge: initialLoading ? '…' : initialLoadFailed ? null : allItems.length },
                ]}
              />
              <button
                type="button"
                disabled={loading}
                data-loading={loading ? 'true' : undefined}
                onClick={() => setManualReload((n) => n + 1)}
                className="btn-secondary h-10 md:h-9 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                刷新
              </button>
            </div>
          }
        />

        {feedback && (
          <div
            role={feedback.error ? 'alert' : 'status'}
            className="rounded-[var(--radius-card)] bg-[var(--neutral-bg)] px-4 py-3 text-sm text-[var(--text-primary)]"
          >
            {feedback.text}
          </div>
        )}

        {loadFailed && !initialLoadFailed && !loading && (
          <p role="status" className="text-sm text-[var(--text-secondary)]">刷新失败，当前显示上次加载的记录。</p>
        )}

        {initialLoading ? (
          <div className="space-y-4" aria-label="正在加载审批列表">
            <div className="muse-card p-[var(--density-card-pad)] space-y-3">
              <div className="skeleton h-5 w-48 rounded-[var(--radius-pill)]" />
              <div className="skeleton h-16 w-full rounded-[var(--radius-control)]" />
              <div className="flex gap-2">
                <div className="skeleton h-9 w-24 rounded-[var(--radius-pill)]" />
                <div className="skeleton h-9 w-20 rounded-[var(--radius-pill)]" />
              </div>
            </div>
          </div>
        ) : initialLoadFailed ? (
          <LoadError message="没能加载审批列表，请检查网络连接。" onRetry={() => setManualReload((n) => n + 1)} />
        ) : visibleItems.length === 0 ? (
          <div
            className="muse-card px-6 py-8 flex flex-col items-center text-center"
          >
            <PetAvatar persona={activeTheme} variant="hero" size="lg" interactive state="idle" />
            <h3 className="pet-display-title mt-4 text-base font-bold text-[var(--text-primary)]">
              {filter === 'PENDING' ? '当前没有待审批操作' : '还没有历史审批记录'}
            </h3>
            <p className="mt-2 text-sm text-[var(--text-secondary)] max-w-md">
              高危命令与外发文案会先停在这里，你只需点通过或拒绝，不会被后台悄悄执行。
            </p>

            {/* 7-day approval statistics */}
            <div className="mt-6 grid grid-cols-3 gap-3 w-full max-w-md">
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-3">
                <div className="text-sm text-[var(--text-secondary)]">近 7 天总计</div>
                <div className="mt-1 text-xl font-mono font-medium text-[var(--text-primary)] tabular-nums">
                  {stats7d.total}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-3">
                <div className="text-sm text-[var(--text-secondary)]">已通过</div>
                <div className="mt-1 text-xl font-mono font-medium text-[var(--text-secondary)] tabular-nums">
                  {stats7d.approved}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] px-3 py-3">
                <div className="text-sm text-[var(--text-secondary)]">已拒绝</div>
                <div className="mt-1 text-xl font-mono font-medium text-[var(--text-secondary)] tabular-nums">
                  {stats7d.rejected}
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div data-page-stagger-skip="true" data-mobile-solid-list="true" className="space-y-4">
            {visibleItems.map((item) => {
              const staggerIdx = staggerSlots.get(item.id);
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
              const statusMeta = formatStatusLabel(item.status, isL3);
              const impactText = getImpactDescription(item, isSocial, platformLabel);

              const preview =
                typeof item.payload.command === 'string'
                  ? item.payload.command
                  : typeof item.payload.text === 'string'
                    ? item.payload.text
                    : JSON.stringify(item.payload, null, 2);
              const foldCommand = !isPending && !isSocial && typeof item.payload.command === 'string' &&
                (preview.length > 160 || preview.split('\n').length > 2);
              const displayCommand = foldCommand ? `${preview.split('\n').slice(0, 2).join('\n').slice(0, 160).trimEnd()}…` : preview;

              return (
                <article
                  key={item.id}
                  data-approval-card={isL3 ? 'l3' : 'l2'}
                  data-stagger-item={staggerIdx !== undefined ? 'true' : undefined}
                  style={staggerIdx !== undefined ? ({ '--stagger-idx': staggerIdx } as CSSProperties) : undefined}
                  className={`muse-card overflow-hidden transition ${
                    staggerIdx !== undefined ? 'list-item-stagger' : ''
                  } ${isFocused ? 'ring-2 ring-[var(--primary)]' : ''}`}
                >
                  <div
                    data-approval-top-bar={isL3 ? 'l3' : 'l2'}
                    className={`${isL3 ? 'h-1 bg-[var(--danger)]' : isPending ? 'h-1 bg-[var(--warning)]' : 'h-1 bg-[var(--border)]'} w-full`}
                  />

                  <div className="p-[var(--density-card-pad)] space-y-4">
                    {/* First-screen priority: Risk Level + Title + Impact Scope */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-2 min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap min-w-0">
                          {isL3 ? (
                            <span className="inline-flex items-center gap-1 px-3 py-1 rounded-[var(--radius-pill)] bg-[var(--danger-soft)] text-[var(--danger)] text-xs font-medium">
                              <ShieldAlert className="h-3.5 w-3.5" />
                              高风险（L3）
                            </span>
                          ) : (
                            <span
                              data-l2-tag="true"
                              className={`inline-flex items-center gap-1 px-3 py-1 rounded-[var(--radius-pill)] text-xs font-medium ${
                                isPending ? 'bg-[var(--warning-soft)] text-[var(--warning)]' : 'bg-[var(--neutral-bg)] text-[var(--neutral-text)]'
                              }`}
                            >
                              <AlertTriangle className="h-3.5 w-3.5" />
                              外发确认（L2）
                            </span>
                          )}
                          <h3 className="text-base font-bold text-[var(--text-primary)] min-w-0 break-words [overflow-wrap:anywhere]">
                            {item.title}
                          </h3>
                        </div>
                        <p className="text-sm text-[var(--text-secondary)] break-words [overflow-wrap:anywhere]">
                          <span className="font-medium text-[var(--text-primary)]">影响范围：</span>
                          {impactText}
                          {matchedRule && (
                            <span className="ml-2 text-[var(--text-muted)] font-mono break-all">
                              （命中规则：{matchedRule}）
                            </span>
                          )}
                        </p>
                      </div>

                      {(isL3 || !isPending) && (
                        <span className={`text-xs px-3 py-1 rounded-[var(--radius-pill)] font-medium shrink-0 ${statusMeta.tone}`}>
                          {statusMeta.text}
                        </span>
                      )}
                    </div>

                    {/* Command or Social Post Content (L2 flattens nested inner box to avoid frame-in-frame noise) */}
                    {isSocial ? (
                      <div
                        className={
                          isL3
                            ? 'rounded-[var(--radius-card)] bg-[var(--bg-soft)] p-4 space-y-3'
                            : 'border-t border-[var(--border)]/70 pt-4 space-y-3'
                        }
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-3">
                            <PetAvatar variant="badge" size="sm" />
                            <div>
                              <div className="text-sm font-medium text-[var(--text-primary)]">
                                抠抠 Coco · @coco_2c4g
                              </div>
                              <div className="text-sm text-[var(--text-secondary)]">
                                发布渠道：{platformLabel}
                              </div>
                            </div>
                          </div>
                          <span className="text-xs font-mono px-3 py-1 rounded-[var(--radius-pill)] bg-[var(--bg-surface)] text-[var(--text-secondary)] tabular-nums">
                            {(isEditing ? editText : preview).length} 字
                          </span>
                        </div>

                        {typeof item.payload.source_mention === 'string' && (
                          <div className="rounded-[var(--radius-control)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-secondary)]">
                            <span className="text-[var(--text-muted)]">回复原评论：</span>
                            {item.payload.source_mention}
                          </div>
                        )}

                        {typeof item.payload.ops_review === 'object' &&
                          item.payload.ops_review !== null &&
                          !Array.isArray(item.payload.ops_review) && (() => {
                            const rev = item.payload.ops_review as {
                              status?: string;
                              comment?: string;
                              reviewer?: string;
                            };
                            const label =
                              rev.status === 'OPS_APPROVED'
                                ? '运维初审通过'
                                : rev.status === 'OPS_REJECTED'
                                  ? '运维建议拦截'
                                  : '运维建议修改';
                            return (
                              <div className="rounded-[var(--radius-control)] bg-[var(--neutral-bg)] px-3 py-2 text-sm text-[var(--text-secondary)] space-y-1">
                                <div className="font-medium">
                                  {label}
                                  {rev.reviewer ? `（${rev.reviewer}）` : ''}
                                </div>
                                {rev.comment && (
                                  <div className="text-[var(--text-primary)]">{rev.comment}</div>
                                )}
                              </div>
                            );
                          })()}

                        {isEditing ? (
                          <textarea
                            rows={4}
                            value={editText}
                            onChange={(e) => setEditText(e.target.value)}
                            className="w-full rounded-[var(--radius-control)] bg-[var(--bg-input-focus)] border border-[var(--primary)] p-3 text-sm leading-relaxed text-[var(--text-primary)] focus:outline-none"
                          />
                        ) : (
                          <p className="text-sm leading-[var(--leading-copy)] text-[var(--text-primary)] whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                            {preview}
                          </p>
                        )}
                      </div>
                    ) : isEditing ? (
                      <textarea
                        rows={3}
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        className="w-full rounded-[var(--radius-control)] bg-[var(--terminal-bg)] border border-[var(--primary)] p-4 font-mono text-sm text-[var(--terminal-text)] focus:outline-none"
                      />
                    ) : (
                      <div className="rounded-[var(--radius-card)] bg-[var(--terminal-bg)] border border-[var(--terminal-border)] overflow-hidden">
                        <div className="px-4 py-2 bg-[var(--terminal-header)] border-b border-[var(--terminal-border)] flex items-center gap-2">
                          <Terminal className="h-3 w-3 ml-2 text-[var(--terminal-muted)]" />
                          <span className="text-xs font-mono text-[var(--terminal-muted)]">
                            {isPending ? '即将执行的命令' : '审批命令'}
                          </span>
                        </div>
                        <pre data-command-preview={foldCommand ? 'folded' : undefined} className="p-4 text-sm font-mono text-[var(--terminal-text)] whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed">
                          $ {displayCommand}
                        </pre>
                      </div>
                    )}

                    {/* Prominent Solid Green Approve / Solid Red Reject Buttons */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <div className="text-xs font-mono text-[var(--text-muted)] flex items-center gap-2 flex-wrap tabular-nums">
                        <span>{formatDateTime24(item.created_at)}</span>
                      </div>

                      {isPending && (
                        <div className="flex flex-wrap items-center gap-2">
                          {!isEditing ? (
                            <>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                data-loading={busyId === item.id ? 'true' : undefined}
                                onClick={() => void handleDecide(item, 'approve')}
                                className="btn-primary h-10 px-6 text-sm inline-flex items-center gap-2 shadow-sm cursor-pointer"
                              >
                                {busyId === item.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : isSocial ? (
                                  <Send className="h-3.5 w-3.5" />
                                ) : (
                                  <Check className="h-4 w-4" />
                                )}
                                {isSocial ? '通过并发布' : '通过并执行'}
                              </button>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                data-loading={busyId === item.id ? 'true' : undefined}
                                onClick={() => void handleDecide(item, 'reject')}
                                className="btn-secondary h-10 px-6 text-sm inline-flex items-center gap-2 shadow-sm cursor-pointer"
                              >
                                {busyId === item.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <X className="h-4 w-4" />
                                )}
                                拒绝
                              </button>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => startEdit(item)}
                                className="btn-secondary h-10 px-4 text-sm inline-flex items-center gap-2 cursor-pointer"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                {isSocial ? '改字' : '修改命令'}
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                data-loading={busyId === item.id ? 'true' : undefined}
                                onClick={() => void handleDecide(item, 'edit_and_approve')}
                                className="btn-primary h-10 px-6 text-sm inline-flex items-center gap-2 cursor-pointer"
                              >
                                {busyId === item.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Check className="h-4 w-4" />
                                )}
                                {isSocial ? '保存修改并发布' : '保存修改并执行'}
                              </button>
                              <button
                                type="button"
                                disabled={busyId === item.id}
                                onClick={() => setEditingId(null)}
                                className="btn-secondary h-10 px-4 text-sm cursor-pointer"
                              >
                                取消
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                    <ApprovalDetails item={item} fullCommand={foldCommand ? preview : null} refreshAt={fetchedAt} />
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
