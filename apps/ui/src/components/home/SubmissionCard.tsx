import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Loader2,
  Terminal,
  X,
} from 'lucide-react';
import type { ApprovalDto } from '@my-agent/shared';
import { api } from '../../lib/api';
import {
  resolveSubmissionCopy,
  sortPendingApprovalsForDelivery,
} from '../../lib/submissionQueue';
import type { AppTheme } from '../../lib/theme';
import { PetAvatar } from '../PetAvatar';

export interface SubmissionDecisionInfo {
  decision: 'approve' | 'reject';
  deliverer: AppTheme;
}

interface SubmissionCardProps {
  pendingApprovals: ApprovalDto[];
  focusApprovalId?: string | null;
  instantFocus?: boolean;
  onDecided: (info?: SubmissionDecisionInfo) => void | Promise<void>;
  onFallbackToHistory?: (approvalId: string) => void;
  onClearFocus?: () => void;
}

/**
 * Foreground Submission Card placed at the top of Home's chat area:
 * - Delivers strictly ONE pending item at a time (L3 high-risk first, then oldest created_at)
 * - Strict persona attribution (Kuku delivers Ops items; Koukou delivers her own social drafts)
 * - Amber (`--warning`) accent is reserved exclusively for this card
 * - Completely invisible (returns null, zero placeholder, zero badge count) when queue is empty
 * - Deep link `/approvals/:id` expands raw details immediately and skips entrance motion
 */
export function SubmissionCard({
  pendingApprovals,
  focusApprovalId = null,
  instantFocus = false,
  onDecided,
  onFallbackToHistory,
  onClearFocus,
}: SubmissionCardProps) {
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [fetchedFocus, setFetchedFocus] = useState<{
    id: string;
    item: ApprovalDto | null;
  } | null>(null);

  const sortedPending = useMemo(
    () => sortPendingApprovalsForDelivery(pendingApprovals),
    [pendingApprovals]
  );

  const focusedInQueue = useMemo(
    () => (focusApprovalId ? sortedPending.find((item) => item.id === focusApprovalId) ?? null : null),
    [focusApprovalId, sortedPending]
  );

  // When deep-linked `/approvals/:id` is not in the live PENDING list (cold load or already decided),
  // fetch it directly so PENDING items render immediately and historical items route to Console history.
  useEffect(() => {
    if (!focusApprovalId || focusedInQueue) return;
    let cancelled = false;
    api
      .getApproval(focusApprovalId)
      .then((item) => {
        if (cancelled) return;
        if (item.status === 'PENDING') {
          setFetchedFocus({ id: focusApprovalId, item });
        } else {
          setFetchedFocus({ id: focusApprovalId, item: null });
          onFallbackToHistory?.(focusApprovalId);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setFetchedFocus({ id: focusApprovalId, item: null });
        onFallbackToHistory?.(focusApprovalId);
      });
    return () => {
      cancelled = true;
    };
  }, [focusApprovalId, focusedInQueue, onFallbackToHistory]);

  const activeItem: ApprovalDto | null =
    focusedInQueue ??
    (focusApprovalId && fetchedFocus?.id === focusApprovalId ? fetchedFocus.item : null) ??
    sortedPending[0] ??
    null;

  if (!activeItem) return null;

  const copy = resolveSubmissionCopy(activeItem);
  const isL3 = activeItem.risk_level === 'L3';
  const isFocused = Boolean(focusApprovalId && focusApprovalId === activeItem.id);
  const skipMotion = Boolean(instantFocus && isFocused);
  const isExpanded = expandedMap[activeItem.id] ?? isFocused;

  const toggleExpanded = () => {
    setExpandedMap((prev) => ({
      ...prev,
      [activeItem.id]: !isExpanded,
    }));
  };

  const handleDecision = async (decision: 'approve' | 'reject') => {
    if (deciding) return;
    setDeciding(decision);
    setDecisionError(null);
    try {
      await api.decideApproval(activeItem.id, { decision });
      if (isFocused) {
        onClearFocus?.();
      }
      await onDecided({ decision, deliverer: copy.deliverer });
    } catch (err) {
      setDecisionError(
        err instanceof Error && err.message.trim()
          ? err.message
          : '处理失败，请检查网络连接后重试'
      );
    } finally {
      setDeciding(null);
    }
  };

  return (
    <section
      aria-label={copy.delivererVerb}
      data-submission-card="true"
      data-approval-id={activeItem.id}
      data-deliverer={copy.deliverer}
      data-risk-level={activeItem.risk_level}
      data-skip-motion={skipMotion ? 'true' : undefined}
      className={`${
        skipMotion ? '' : 'submission-card-enter'
      } muse-card overflow-hidden border ${
        isL3 ? 'border-[var(--danger-border)]' : 'border-[var(--warning-border)]'
      }`}
    >
      <div
        aria-hidden="true"
        className={`h-0.5 w-full ${isL3 ? 'bg-[var(--danger)]' : 'bg-[var(--warning)]'}`}
      />

      <div className="p-3.5 md:p-4 space-y-2.5">
        {/* Header: Strict Persona Attribution + Risk Badge */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <PetAvatar
              persona={copy.deliverer}
              variant="badge"
              size="xs"
              state="waiting_approval"
            />
            <span
              data-submission-deliverer={copy.deliverer}
              className="text-xs font-semibold text-[var(--text-primary)] truncate"
            >
              {copy.delivererVerb}
            </span>
          </div>

          <span
            className={`inline-flex items-center gap-1 text-[11px] font-mono px-2 py-0.5 rounded-[var(--radius-pill)] shrink-0 ${
              isL3
                ? 'bg-[var(--danger-soft)] text-[var(--danger)] border border-[var(--danger-border)]'
                : 'bg-[var(--warning-soft)] text-[var(--warning)] border border-[var(--warning-border)]'
            }`}
          >
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>{copy.riskTag}</span>
          </span>
        </div>

        {/* Human Summary */}
        <div
          data-submission-summary="true"
          className="text-[13.5px] font-semibold text-[var(--text-primary)] leading-snug break-words"
        >
          {copy.summary}
        </div>

        {/* Persona Suggestion & Rationale */}
        <div
          data-submission-suggestion="true"
          className="rounded-[var(--radius-control)] bg-[var(--bg-soft)] border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-secondary)] leading-relaxed break-words"
        >
          <span className="font-semibold text-[var(--text-primary)] mr-1.5">
            {copy.deliverer === 'pet' ? '抠抠的说明：' : '酷酷的建议：'}
          </span>
          <span>{copy.suggestion}</span>
        </div>

        {/* Expandable Raw Command / Draft Full Text */}
        <div>
          <button
            type="button"
            aria-expanded={isExpanded}
            data-submission-raw-toggle="true"
            onClick={toggleExpanded}
            className="btn-tactile inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] py-1 cursor-pointer"
          >
            {copy.isCommand && <Terminal className="h-3.5 w-3.5 text-[var(--text-muted)]" />}
            <span>{isExpanded ? `收起${copy.rawLabel}` : `展开查看${copy.rawLabel}`}</span>
            {isExpanded ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>

          {isExpanded && (
            <div data-submission-raw-content="true" className="mt-1.5">
              {copy.isCommand ? (
                <pre className="rounded-[var(--radius-control)] bg-[var(--terminal-bg)] border border-[var(--terminal-border)] px-3.5 py-2.5 font-mono text-xs text-[var(--terminal-text)] whitespace-pre-wrap break-all overflow-x-auto max-h-56">
                  $ {copy.rawText}
                </pre>
              ) : (
                <div className="rounded-[var(--radius-control)] bg-[var(--bg-surface)] border border-[var(--border)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed max-h-56 overflow-y-auto">
                  {copy.rawText}
                </div>
              )}
            </div>
          )}
        </div>

        {decisionError && (
          <div
            role="alert"
            className="rounded-[var(--radius-control)] bg-[var(--danger-soft)] border border-[var(--danger-border)] px-3 py-1.5 text-xs text-[var(--danger)] break-words"
          >
            {decisionError}
          </div>
        )}

        {/* Single-Item One-Click Actions (NO batch approve) */}
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            disabled={deciding !== null}
            data-loading={deciding === 'approve' ? 'true' : undefined}
            data-submission-approve="true"
            onClick={() => void handleDecision('approve')}
            className="btn-approve ops-chat-pill h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            {deciding === 'approve' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Check className="h-3.5 w-3.5" />
            )}
            <span>批准</span>
          </button>

          <button
            type="button"
            disabled={deciding !== null}
            data-loading={deciding === 'reject' ? 'true' : undefined}
            data-submission-reject="true"
            onClick={() => void handleDecision('reject')}
            className="btn-danger-outline ops-chat-pill h-9 px-4 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            {deciding === 'reject' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <X className="h-3.5 w-3.5" />
            )}
            <span>拒绝</span>
          </button>
        </div>
      </div>
    </section>
  );
}
