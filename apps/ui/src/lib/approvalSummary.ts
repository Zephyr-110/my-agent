import type { ApprovalDto } from '@my-agent/shared';

export function isPetSocialApproval({ category }: Pick<ApprovalDto, 'category'>): boolean {
  return category === 'social_promo' || category === 'social_reply';
}

export type ApprovalAlertTone = 'none' | 'warning' | 'danger';

export interface PendingApprovalSummary {
  /** Ops persona (酷酷): ops_shell or L3 high-risk approvals */
  opsCount: number;
  /** Pet persona (抠抠): social_promo / social_reply L2 approvals */
  petCount: number;
  /** Defensive fallback for any other non-L3 pending approval */
  otherCount: number;
  /** Aggregate total strictly for turnStateMachine / sleep guard (never shown as mixed UI copy) */
  total: number;
  /** Ops-only copy (uses "高危" strictly for L3 / ops_shell); null when opsCount === 0 */
  opsLabel: string | null;
  /** Pet-only copy (never uses "高危"); null when petCount === 0 */
  petLabel: string | null;
  /** Fallback copy for non-L3 `other` items; null when otherCount === 0 */
  otherLabel: string | null;
  /** Overall semantic tone: `danger` ONLY when opsCount > 0; `warning` for pure L2; `none` when empty */
  tone: ApprovalAlertTone;
}

export const EMPTY_APPROVAL_SUMMARY: PendingApprovalSummary = {
  opsCount: 0,
  petCount: 0,
  otherCount: 0,
  total: 0,
  opsLabel: null,
  petLabel: null,
  otherLabel: null,
  tone: 'none',
};

export interface ApprovalNavBadge {
  key: 'ops' | 'pet' | 'other';
  persona: '酷酷' | '抠抠' | '其他';
  count: number;
  label: string;
  tone: 'danger' | 'warning';
  title: string;
}

/**
 * Aggregates pending approvals by persona & risk level so Ops (酷酷 L3/ops_shell)
 * and Pet (抠抠 L2/social_*) never merge into one blurred count or misleading "高危" alert.
 */
export function summarizePendingApprovals(
  approvals: readonly ApprovalDto[]
): PendingApprovalSummary {
  let opsCount = 0;
  let petCount = 0;
  let otherCount = 0;

  for (const item of approvals) {
    if (item.status !== 'PENDING') continue;
    if (item.category === 'ops_shell' || item.risk_level === 'L3') {
      opsCount += 1;
    } else if (item.category === 'social_promo' || item.category === 'social_reply') {
      petCount += 1;
    } else {
      otherCount += 1;
    }
  }

  const total = opsCount + petCount + otherCount;
  const opsLabel = opsCount > 0 ? `${opsCount} 项高危运维操作待审批` : null;
  const petLabel = petCount > 0 ? `${petCount} 条社媒外发待确认` : null;
  const otherLabel = otherCount > 0 ? `${otherCount} 项操作待确认` : null;
  const tone: ApprovalAlertTone =
    opsCount > 0 ? 'danger' : petCount > 0 || otherCount > 0 ? 'warning' : 'none';

  return {
    opsCount,
    petCount,
    otherCount,
    total,
    opsLabel,
    petLabel,
    otherLabel,
    tone,
  };
}

/**
 * Produces per-persona summary entries shared by top-bar pill, sidebar nav badges,
 * and right-rail OpsLivingPanel so Ops (danger) and Pet (warning) never merge.
 */
export function getApprovalNavBadges(summary: PendingApprovalSummary): ApprovalNavBadge[] {
  const badges: ApprovalNavBadge[] = [];
  if (summary.opsCount > 0 && summary.opsLabel) {
    badges.push({
      key: 'ops',
      persona: '酷酷',
      count: summary.opsCount,
      label: summary.opsLabel,
      tone: 'danger',
      title: `酷酷 · ${summary.opsLabel}`,
    });
  }
  if (summary.petCount > 0 && summary.petLabel) {
    badges.push({
      key: 'pet',
      persona: '抠抠',
      count: summary.petCount,
      label: summary.petLabel,
      tone: 'warning',
      title: `抠抠 · ${summary.petLabel}`,
    });
  }
  if (summary.otherCount > 0 && summary.otherLabel) {
    badges.push({
      key: 'other',
      persona: '其他',
      count: summary.otherCount,
      label: summary.otherLabel,
      tone: 'warning',
      title: summary.otherLabel,
    });
  }
  return badges;
}
