import type { ApprovalDto } from '@my-agent/shared';
import { getExplicitDefaultPersona, getStoredDefaultPersona } from './petStateBackground.ts';
import type { ChatPersonaMode } from './sessionIsolation.ts';
import type { AppTheme } from './theme.ts';

const LAST_PERSONA_STORAGE_KEY = 'my_agent_last_persona_mode_v1';

export function getStoredLastPersonaMode(): ChatPersonaMode | null {
  try {
    const raw = window.localStorage.getItem(LAST_PERSONA_STORAGE_KEY);
    if (raw === 'main' || raw === 'pet') return raw;
  } catch {
    // Ignore storage failures in restricted WebViews
  }
  return null;
}

/**
 * Resolves the target persona for login transition and post-login landing:
 * 1. Explicit Settings default persona (when user explicitly pinned one)
 * 2. Last used / exited persona (remembered across logout/login)
 * 3. First-time default: `'main'` (酷酷)
 */
export function resolveLoginTargetPersona(): ChatPersonaMode {
  return getExplicitDefaultPersona() ?? getStoredLastPersonaMode() ?? 'main';
}

export function getStoredChatPersonaMode(): ChatPersonaMode {
  return getStoredLastPersonaMode() ?? getStoredDefaultPersona();
}

export function setStoredChatPersonaMode(mode: ChatPersonaMode): void {
  try {
    window.localStorage.setItem(LAST_PERSONA_STORAGE_KEY, mode);
  } catch {
    // Ignore storage failures
  }
}

/**
 * Delivery order for Home SubmissionCard:
 * L3 high-risk approvals ALWAYS first, then oldest created_at first (FIFO within tier).
 */
export function sortPendingApprovalsForDelivery(approvals: readonly ApprovalDto[]): ApprovalDto[] {
  return approvals
    .filter((a) => a.status === 'PENDING')
    .sort((a, b) => {
      const rankA = a.risk_level === 'L3' ? 0 : 1;
      const rankB = b.risk_level === 'L3' ? 0 : 1;
      if (rankA !== rankB) return rankA - rankB;
      return a.created_at - b.created_at;
    });
}

/**
 * Strict persona attribution for SubmissionCard:
 * - Koukou drafts (social_promo / social_reply) are ALWAYS delivered by Koukou (`pet`), never by Kuku.
 * - Ops / L3 system approvals are ALWAYS delivered by Kuku (`ops`).
 */
export function resolveApprovalDeliverer(approval: Pick<ApprovalDto, 'category'>): AppTheme {
  if (approval.category === 'social_promo' || approval.category === 'social_reply') {
    return 'pet';
  }
  return 'ops';
}

export interface SubmissionCardCopy {
  deliverer: AppTheme;
  delivererName: string;
  delivererVerb: string;
  riskTag: string;
  summary: string;
  suggestion: string;
  rawLabel: string;
  rawText: string;
  isCommand: boolean;
}

/**
 * Resolves human summary, suggestion & raw payload preview with graceful fallback
 * for legacy/pre-Cut1 approvals where `summary` or `suggestion` may be null.
 */
export function resolveSubmissionCopy(approval: ApprovalDto): SubmissionCardCopy {
  const deliverer = resolveApprovalDeliverer(approval);
  const isPet = deliverer === 'pet';
  const platform =
    approval.payload.platform === 'douyin'
      ? '抖音'
      : approval.payload.platform === 'x'
        ? 'X'
        : '社媒';

  const commandStr = typeof approval.payload.command === 'string' ? approval.payload.command : '';
  const draftText = typeof approval.payload.text === 'string' ? approval.payload.text : '';
  const payloadReason =
    typeof approval.payload.reason === 'string' ? approval.payload.reason.trim() : '';

  const fallbackSummary = isPet
    ? `${approval.title || `抠抠起草了一条 ${platform} 草稿`}`
    : `${approval.title || '主机有一条待确认运维操作'}`;

  const fallbackSuggestion = isPet
    ? `确认后将以「抠抠 Coco」账号公开发布到 ${platform}；建议先展开看看草稿全文，合适再点批准。`
    : payloadReason
      ? `触发说明：${payloadReason}。建议先展开核对原始命令与影响范围后再决定放行。`
      : '将在主机执行需要人工确认的高危命令，建议展开核对命令内容与影响面后再批准。';

  const summary = approval.summary?.trim() || fallbackSummary;
  const suggestion = approval.suggestion?.trim() || fallbackSuggestion;
  const isCommand = !isPet && Boolean(commandStr);
  const rawText = isCommand
    ? commandStr
    : draftText || JSON.stringify(approval.payload, null, 2);

  return {
    deliverer,
    delivererName: isPet ? '抠抠' : '酷酷',
    delivererVerb: isPet ? '抠抠递来一条草稿' : '酷酷递来一件待批',
    riskTag: approval.risk_level === 'L3' ? 'L3 高危' : 'L2 外发',
    summary,
    suggestion,
    rawLabel: isCommand ? '原始命令' : isPet ? '草稿全文' : '原始参数',
    rawText,
    isCommand,
  };
}
