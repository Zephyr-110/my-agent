import { useEffect, useRef, useState } from 'react';
import { PET_STATE_LABELS, type PetAvatarState } from '../lib/petState';

export type { PetAvatarState };

interface PetAvatarProps {
  state?: PetAvatarState;
  /**
   * Tiered mascot sizing:
   * - `badge` (xs/sm/md): crisp simplified circular Coco icon (never blurry at 24-36px)
   * - `hero` (md/lg/xl): full transparent cutout `/pet-avatar.png` for Chat Header (52px), Empty States (112px) & Login (152px)
   */
  variant?: 'hero' | 'badge';
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  animated?: boolean;
  interactive?: boolean;
  className?: string;
}

const BADGE_SIZE_MAP: Record<NonNullable<PetAvatarProps['size']>, number> = {
  xs: 28,
  sm: 34,
  md: 42,
  lg: 112,
  xl: 152,
};

const HERO_SIZE_MAP: Record<NonNullable<PetAvatarProps['size']>, number> = {
  xs: 36,
  sm: 44,
  md: 52,
  lg: 112,
  xl: 152,
};

const COCO_QUOTES = [
  '内存还够，别乱花！',
  '星星金币看好咯 ✨',
  '2C4G 省着点用嘛~',
  '电费挺贵的，少开个进程吧',
  '这枚金币绝对不借！',
  '摸一下不收费，两下要扣金币！',
];

function SimplifiedCocoBadge({ px, state }: { px: number; state: PetAvatarState }) {
  const ringColor =
    state === 'alert'
      ? 'var(--danger)'
      : state === 'waiting_approval'
        ? 'var(--warning)'
        : state === 'working'
          ? 'var(--primary)'
          : state === 'thinking'
            ? 'var(--thinking)'
            : state === 'sleeping'
              ? 'var(--sleeping)'
              : '#E4D4C1';

  const isSleeping = state === 'sleeping';
  const isThinking = state === 'thinking';
  const isAlert = state === 'alert';
  const isWaiting = state === 'waiting_approval';
  const isWorking = state === 'working';

  return (
    <svg
      viewBox="0 0 40 40"
      width={px}
      height={px}
      className="block shrink-0"
      aria-hidden="true"
    >
      {/* Crisp circular badge with semantic state ring */}
      <circle
        cx="20"
        cy="20"
        r="18"
        fill={isSleeping ? '#F3ECE4' : '#FFF7EC'}
        stroke={ringColor}
        strokeWidth={state === 'idle' ? '2' : '2.4'}
        strokeDasharray={isThinking ? '4 2.5' : undefined}
      />
      {/* Tiny golden antenna dot */}
      <line
        x1="20"
        y1="6.8"
        x2="20"
        y2="10.8"
        stroke="#C59D73"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle cx="20" cy="5.8" r="2.1" fill={isSleeping ? '#C9A86A' : '#E8A938'} />

      {/* Eyes per state */}
      {isSleeping ? (
        <>
          {/* Closed peaceful sleeping arcs */}
          <path
            d="M11.6 20 Q14.2 22.3 16.8 20"
            fill="none"
            stroke="#4A3F38"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M23.2 20 Q25.8 22.3 28.4 20"
            fill="none"
            stroke="#4A3F38"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </>
      ) : isThinking ? (
        <>
          {/* Upward-right thinking gaze */}
          <circle cx="14.5" cy="19.2" r="2.4" fill="#241B15" />
          <circle cx="15.2" cy="18.3" r="0.85" fill="#FFFFFF" />
          <circle cx="26.1" cy="19.2" r="2.4" fill="#241B15" />
          <circle cx="26.8" cy="18.3" r="0.85" fill="#FFFFFF" />
        </>
      ) : isAlert ? (
        <>
          {/* Alert eyebrows + wide eyes */}
          <line x1="11.6" y1="15.8" x2="16.4" y2="17.1" stroke="#C83E39" strokeWidth="1.6" strokeLinecap="round" />
          <line x1="28.4" y1="15.8" x2="23.6" y2="17.1" stroke="#C83E39" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="14.2" cy="20" r="2.4" fill="#241B15" />
          <circle cx="13.5" cy="19.2" r="0.8" fill="#FFFFFF" />
          <circle cx="25.8" cy="20" r="2.4" fill="#241B15" />
          <circle cx="25.1" cy="19.2" r="0.8" fill="#FFFFFF" />
        </>
      ) : (
        <>
          {/* Friendly eyes */}
          <circle cx="14.2" cy="19.8" r="2.5" fill="#241B15" />
          <circle cx="13.4" cy="18.9" r="0.85" fill="#FFFFFF" />
          <circle cx="25.8" cy="19.8" r="2.5" fill="#241B15" />
          <circle cx="25.0" cy="18.9" r="0.85" fill="#FFFFFF" />
        </>
      )}

      {/* Rosy cheeks */}
      <ellipse
        cx="10.6"
        cy="23.2"
        rx="2.3"
        ry="1.3"
        fill="#F29F95"
        opacity={isSleeping ? '0.42' : '0.7'}
      />
      <ellipse
        cx="29.4"
        cy="23.2"
        rx="2.3"
        ry="1.3"
        fill="#F29F95"
        opacity={isSleeping ? '0.42' : '0.7'}
      />

      {/* Mouth per state */}
      {isSleeping ? (
        <circle cx="20" cy="24.1" r="1.2" fill="#7D6F66" />
      ) : isThinking ? (
        <line
          x1="18"
          y1="23.8"
          x2="22"
          y2="23.4"
          stroke="#5A4539"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      ) : isAlert ? (
        <path
          d="M17.4 24.8 Q20 22.8 22.6 24.8"
          fill="none"
          stroke="#C83E39"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      ) : (
        <path
          d="M17.2 22.8 Q20 25.3 22.8 22.8"
          fill="none"
          stroke="#5A4539"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      )}

      {/* Mini star coin hint at bottom */}
      <circle
        cx="20"
        cy="30.6"
        r="4"
        fill={isSleeping ? '#DFC289' : '#F2B84B'}
        stroke="#C78A1F"
        strokeWidth="1"
      />

      {/* Distinct top-right status marker */}
      {isSleeping && (
        <g>
          <circle cx="32.5" cy="8.5" r="6.2" fill="#7C726B" stroke="#FFF7EC" strokeWidth="1.3" />
          <text
            x="32.5"
            y="11.3"
            textAnchor="middle"
            fontSize="8.2"
            fontWeight="700"
            fill="#FFFFFF"
            fontFamily="ui-monospace, monospace"
          >
            Z
          </text>
        </g>
      )}
      {isThinking && (
        <g>
          <circle cx="32.5" cy="8.5" r="6" fill="#6D5BD0" stroke="#FFF7EC" strokeWidth="1.3" />
          <circle cx="29.9" cy="8.5" r="1" fill="#FFFFFF" />
          <circle cx="32.5" cy="8.5" r="1" fill="#FFFFFF" />
          <circle cx="35.1" cy="8.5" r="1" fill="#FFFFFF" />
        </g>
      )}
      {isWorking && (
        <circle cx="33.5" cy="7.5" r="4.2" fill="var(--primary)" stroke="#FFF7EC" strokeWidth="1.4" />
      )}
      {isWaiting && (
        <g>
          <circle cx="32.8" cy="8.2" r="5.6" fill="var(--warning)" stroke="#FFF7EC" strokeWidth="1.3" />
          <text
            x="32.8"
            y="11"
            textAnchor="middle"
            fontSize="8.2"
            fontWeight="700"
            fill="#FFFFFF"
            fontFamily="ui-monospace, monospace"
          >
            !
          </text>
        </g>
      )}
      {isAlert && (
        <g>
          <circle cx="32.8" cy="8.2" r="5.6" fill="var(--danger)" stroke="#FFF7EC" strokeWidth="1.3" />
          <text
            x="32.8"
            y="11"
            textAnchor="middle"
            fontSize="8.2"
            fontWeight="700"
            fill="#FFFFFF"
            fontFamily="ui-monospace, monospace"
          >
            !
          </text>
        </g>
      )}
    </svg>
  );
}

export function PetAvatar({
  state = 'idle',
  variant,
  size = 'sm',
  animated = true,
  interactive = false,
  className = '',
}: PetAvatarProps) {
  const resolvedVariant = variant ?? (size === 'lg' || size === 'xl' ? 'hero' : 'badge');
  const px = resolvedVariant === 'hero' ? HERO_SIZE_MAP[size] : BADGE_SIZE_MAP[size];

  const [jellyKey, setJellyKey] = useState(0);
  const [jellyActive, setJellyActive] = useState(false);
  const [quote, setQuote] = useState<string | null>(null);
  const jellyTimerRef = useRef<number | null>(null);
  const quoteTimerRef = useRef<number | null>(null);
  const quoteIdxRef = useRef(0);

  useEffect(() => {
    return () => {
      if (jellyTimerRef.current !== null) window.clearTimeout(jellyTimerRef.current);
      if (quoteTimerRef.current !== null) window.clearTimeout(quoteTimerRef.current);
    };
  }, []);

  if (resolvedVariant === 'badge') {
    return (
      <span
        className={`relative inline-flex items-center justify-center shrink-0 select-none ${className}`}
        style={{ width: px, height: px }}
        data-avatar-state={state}
        aria-label={`抠抠 Coco（${PET_STATE_LABELS[state]}）`}
      >
        <SimplifiedCocoBadge px={px} state={state} />
      </span>
    );
  }

  const triggerEasterEgg = (showQuoteBubble: boolean) => {
    if (!interactive) return;
    setJellyActive(false);
    window.requestAnimationFrame(() => {
      setJellyKey((k) => k + 1);
      setJellyActive(true);
    });
    if (jellyTimerRef.current !== null) window.clearTimeout(jellyTimerRef.current);
    jellyTimerRef.current = window.setTimeout(() => setJellyActive(false), 620);

    if (showQuoteBubble) {
      const nextQuote =
        COCO_QUOTES[(quoteIdxRef.current + Math.floor(Math.random() * 2) + 1) % COCO_QUOTES.length]!;
      quoteIdxRef.current += 1;
      setQuote(nextQuote);
      if (quoteTimerRef.current !== null) window.clearTimeout(quoteTimerRef.current);
      quoteTimerRef.current = window.setTimeout(() => setQuote(null), 2400);
    }
  };

  const stateAnimClass = !animated
    ? ''
    : state === 'working'
      ? 'coco-working'
      : state === 'thinking'
        ? 'coco-thinking'
        : state === 'waiting_approval'
          ? 'coco-waiting'
          : state === 'alert'
            ? 'coco-alert'
            : state === 'sleeping'
              ? 'coco-sleeping'
              : 'coco-idle';

  const compactHero = px <= 56;

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 select-none ${
        interactive ? 'cursor-pointer' : ''
      } ${className}`}
      style={{ width: px, height: px }}
      data-avatar-state={state}
      aria-label={`抠抠 Coco（${PET_STATE_LABELS[state]}）`}
      onClick={(e) => {
        if (!interactive) return;
        e.stopPropagation();
        triggerEasterEgg(true);
      }}
    >
      {/* Subtle grounded shadow */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-0.5 left-1/2 -translate-x-1/2 rounded-full"
        style={{
          width: Math.round(px * 0.58),
          height: size === 'xl' ? 12 : compactHero ? 5 : 9,
          background:
            'radial-gradient(ellipse at center, rgba(110, 80, 56, 0.2) 0%, rgba(110, 80, 56, 0) 72%)',
        }}
      />

      <img
        key={jellyActive ? `jelly-${jellyKey}` : 'base'}
        src="/pet-avatar.png"
        alt="抠抠 Coco"
        width={px}
        height={px}
        decoding="sync"
        fetchPriority="high"
        draggable={false}
        className={`coco-sprite relative z-10 h-full w-full object-contain drop-shadow-[0_6px_14px_rgba(110,80,56,0.16)] ${stateAnimClass} ${
          jellyActive ? 'coco-jelly' : ''
        }`}
      />

      {/* State overlay cue on Hero variant */}
      {state === 'sleeping' && (
        <span
          aria-hidden="true"
          className={`coco-zzz pointer-events-none absolute -top-1 -right-1 z-20 font-mono font-bold text-[var(--sleeping)] bg-[var(--bg-surface)]/90 border border-[var(--sleeping-border)] rounded-full px-1.5 leading-tight shadow-xs ${
            compactHero ? 'text-[9px]' : 'text-xs'
          }`}
        >
          Zzz
        </span>
      )}
      {state === 'thinking' && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -top-1 -right-1 z-20 font-mono font-bold text-[var(--thinking)] bg-[var(--thinking-soft)] border border-[var(--thinking-border)] rounded-full px-1.5 leading-tight shadow-xs ${
            compactHero ? 'text-[9px]' : 'text-xs'
          }`}
        >
          …
        </span>
      )}
      {state === 'waiting_approval' && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -top-0.5 -right-0.5 z-20 font-mono font-bold text-[var(--warning)] bg-[var(--warning-soft)] border border-[var(--warning-border)] rounded-full px-1.5 leading-tight shadow-xs ${
            compactHero ? 'text-[9px]' : 'text-xs'
          }`}
        >
          !
        </span>
      )}
      {state === 'alert' && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute -top-0.5 -right-0.5 z-20 font-mono font-bold text-[var(--danger)] bg-[var(--danger-soft)] border border-[var(--danger-border)] rounded-full px-1.5 leading-tight shadow-xs ${
            compactHero ? 'text-[9px]' : 'text-xs'
          }`}
        >
          !
        </span>
      )}

      {quote && (
        <span
          role="status"
          className="coco-bubble-pop pointer-events-none absolute bottom-full left-1/2 mb-2 z-50 whitespace-nowrap rounded-full bg-[var(--bg-surface)] border border-[var(--border-strong)] px-3.5 py-1 text-xs font-medium text-[var(--text-primary)] shadow-md"
        >
          {quote}
        </span>
      )}
    </span>
  );
}
