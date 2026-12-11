import { ArrowRight, Inbox, MessageSquare, Sparkles } from 'lucide-react';
import type { PendingApprovalSummary } from '../../lib/approvalSummary';

interface PetLivingBriefCardsProps {
  approvalSummary: PendingApprovalSummary;
  pendingDraftCount: number | null;
  onJumpApprovals: () => void;
  onJumpPetReviews: () => void;
  onJumpPetSocial: () => void;
}

const GLASS_CARD_STYLE: React.CSSProperties = {
  backgroundColor: 'color-mix(in srgb, var(--bg-card) 82%, transparent)',
  backdropFilter: 'blur(10px)',
  WebkitBackdropFilter: 'blur(10px)',
};

/**
 * Pet-scoped compact summary dock inside the shared desktop right living panel:
 * - Strictly pet-attributed items only (never mixes L3/ops counts or danger red).
 * - Mirrors OpsLivingPanel's 3-card skeleton with CSS variable theming for `[data-theme="pet"]`.
 */
export function PetLivingBriefCards({
  approvalSummary,
  pendingDraftCount,
  onJumpApprovals,
  onJumpPetReviews,
  onJumpPetSocial,
}: PetLivingBriefCardsProps) {
  const petApprovalCount = approvalSummary.petCount;

  return (
    <>
      <div
        data-pet-brief-header="true"
        className="flex items-center justify-between px-0.5 pb-1.5 text-[10.5px] text-[var(--text-muted)]"
      >
        <span className="font-semibold tracking-[0.06em]">营业动态</span>
        <span className="font-mono tracking-[0.08em]">PET BRIEF</span>
      </div>

      {/* 1. Pending Pet L2 Outbound Approvals */}
      <button
        type="button"
        onClick={onJumpApprovals}
        data-press-surface="card"
        className={`btn-tactile w-full text-left rounded-[var(--radius-card)] border px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer ${
          petApprovalCount > 0
            ? 'border-[var(--warning-border)] hover:border-[var(--warning)]'
            : 'border-[var(--border)] hover:border-[var(--border-strong)]'
        }`}
        style={GLASS_CARD_STYLE}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Inbox
            className={`h-4 w-4 shrink-0 ${
              petApprovalCount > 0 ? 'text-[var(--warning)]' : 'text-[var(--text-muted)]'
            }`}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-semibold text-[var(--text-primary)]">外发待批</span>
              <span
                data-approval-count="pet"
                className={`font-mono text-[10.5px] tabular-nums px-1.5 py-0.5 rounded-[var(--radius-pill)] ${
                  petApprovalCount > 0
                    ? 'bg-[var(--warning-soft)] text-[var(--warning)] font-bold'
                    : 'bg-[var(--neutral-bg)] text-[var(--text-muted)]'
                }`}
              >
                {petApprovalCount}
              </span>
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
              {petApprovalCount > 0
                ? `${petApprovalCount} 条社媒外发待你确认`
                : '暂无待确认的外发动态'}
            </div>
          </div>
        </div>
        <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
      </button>

      {/* 2. Pending Pet Drafts */}
      <button
        type="button"
        onClick={onJumpPetReviews}
        data-press-surface="card"
        className="btn-tactile w-full text-left rounded-[var(--radius-card)] border border-[var(--border)] hover:border-[var(--border-strong)] px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer"
        style={GLASS_CARD_STYLE}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <MessageSquare
            className={`h-4 w-4 shrink-0 ${
              (pendingDraftCount ?? 0) > 0 ? 'text-[var(--warning)]' : 'text-[var(--text-muted)]'
            }`}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-[var(--text-primary)]">待审草稿</span>
              <span
                className={`font-mono text-[10.5px] tabular-nums px-1.5 py-0.5 rounded-[var(--radius-pill)] ${
                  (pendingDraftCount ?? 0) > 0
                    ? 'bg-[var(--warning-soft)] text-[var(--warning)] font-bold'
                    : 'bg-[var(--neutral-bg)] text-[var(--text-muted)]'
                }`}
              >
                {pendingDraftCount === null ? '…' : pendingDraftCount}
              </span>
            </div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
              {(pendingDraftCount ?? 0) > 0
                ? `${pendingDraftCount} 条营业草稿等待初审`
                : '暂无待审营业草稿'}
            </div>
          </div>
        </div>
        <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
      </button>

      {/* 3. Pet Social Deck Quick Entry */}
      <button
        type="button"
        onClick={onJumpPetSocial}
        data-press-surface="card"
        className="btn-tactile w-full text-left rounded-[var(--radius-card)] border border-[var(--border)] hover:border-[var(--border-strong)] px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer"
        style={GLASS_CARD_STYLE}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <Sparkles className="h-4 w-4 text-[var(--primary)] shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--text-primary)]">抠抠营业台</div>
            <div className="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
              灵感动态、草稿审核与小本本
            </div>
          </div>
        </div>
        <ArrowRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
      </button>
    </>
  );
}
