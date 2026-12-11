import { getPersonaIdentity } from '../../lib/persona';
import type { PetAvatarState } from '../../lib/petState';
import type { AppTheme } from '../../lib/theme';
import { PetAvatar } from '../PetAvatar';

interface ChatEmptyStateProps {
  petName?: string;
  persona: AppTheme;
  petState: PetAvatarState;
  onQuickSend: (text: string) => void;
}

/**
 * Mode-aware empty state for ChatView:
 * - Ops mode: clean flagship welcome with zero redundant avatar (Kuku is already alive in the living stage)
 * - Pet mode: warm Koukou plushie hero avatar + peach halo + Pet-focused prompt
 */
export function ChatEmptyState({ persona, petState, onQuickSend, petName }: ChatEmptyStateProps) {
  const isOps = persona === 'ops';
  const identity = getPersonaIdentity(persona);

  return (
    <div
      data-chat-empty-state={persona}
      className="my-auto py-8 px-4 rounded-[var(--radius-card-lg)] flex flex-col items-center text-center"
      style={{ backgroundImage: 'var(--deco-warm-empty-halo)' }}
    >
      <PetAvatar
        persona={persona}
        name={petName}
        variant="hero"
        size="lg"
        interactive={!petName}
        state={petState}
      />
      <h2 className="pet-display-title mt-4 text-[18px] font-bold text-[var(--text-primary)]">
        {petName ? `${petName}在等你` : identity.readyHeadline}
      </h2>
      <p className="mt-1.5 text-[13px] text-[var(--text-secondary)] max-w-md">
        {petName ? '和你的猫咪打个招呼，聊聊今天发生了什么。' : isOps
          ? '可以直接聊天排障、巡检或执行运维任务，高危操作会自动送审确认。'
          : '当前处于隔离营业模式，只读人设与接单名片，绝不碰主机配置。'}
      </p>
      <div className="flex flex-wrap justify-center gap-2 mt-5">
        {isOps ? (
          <>
            <button
              type="button"
              onClick={() => onQuickSend('帮我做一次主机健康巡检')}
              className="btn-secondary ops-chat-pill px-4 py-2 text-xs cursor-pointer"
            >
              做一次主机健康巡检
            </button>
            <button
              type="button"
              onClick={() => onQuickSend('/shell echo ok')}
              className="btn-secondary ops-chat-pill px-4 py-2 text-xs cursor-pointer"
            >
              试试本机终端
            </button>
            <button
              type="button"
              onClick={() =>
                onQuickSend('/shell echo "/etc/ssh/sshd_config" | Out-Null; echo "L3_APPROVED"')
              }
              className="btn-secondary ops-chat-pill px-4 py-2 text-xs cursor-pointer"
            >
              触发 L3 审批卡片
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => onQuickSend(petName ? '你好，今天过得怎么样？' : '帮我去发个广子吐槽我一下')}
            className="btn-secondary px-4 py-2 text-xs cursor-pointer"
          >
            {petName ? '打个招呼' : '写一条吐槽软广'}
          </button>
        )}
      </div>
    </div>
  );
}
