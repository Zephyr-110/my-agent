import { useEffect, useRef, useState } from 'react';
import { PET_STATE_LABELS, type PetAvatarState } from '../lib/petState';

export type { PetAvatarState };

interface PetAvatarProps {
  state?: PetAvatarState;
  /**
   * Tiered mascot sizing:
   * - `badge` (xs/sm/md): crisp simplified circular Coco SVG with 7 distinct expressions (28-42px)
   * - `hero` (xs/sm/md/lg/xl): full transparent cutout `/pet-avatar*.png` matching-style 7-pose plushie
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

const PET_HERO_IMAGES: Record<PetAvatarState, string> = {
  idle: '/pet-avatar.png',
  awake: '/pet-avatar-awake.png',
  thinking: '/pet-avatar-thinking.png',
  working: '/pet-avatar-working.png',
  waiting_approval: '/pet-avatar-waiting.png',
  alert: '/pet-avatar-alert.png',
  sleeping: '/pet-avatar-sleeping.png',
};

let preloadedHeroSprites = false;

function preloadHeroSpritesOnce(): void {
  if (preloadedHeroSprites || typeof window === 'undefined') return;
  preloadedHeroSprites = true;
  for (const src of Object.values(PET_HERO_IMAGES)) {
    const img = new window.Image();
    img.decoding = 'async';
    img.src = src;
  }
}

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
            : state === 'awake'
              ? 'var(--primary)'
              : state === 'sleeping'
                ? 'var(--sleeping)'
                : '#E4D4C1';

  const isSleeping = state === 'sleeping';
  const isThinking = state === 'thinking';
  const isAlert = state === 'alert';
  const isWaiting = state === 'waiting_approval';
  const isWorking = state === 'working';
  const isAwake = state === 'awake';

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
        fill={isSleeping ? '#F3ECE4' : isAlert ? '#F8F1EA' : '#FFF7EC'}
        stroke={ringColor}
        strokeWidth={state === 'idle' ? '2' : '2.4'}
        strokeDasharray={isThinking ? '4 2.5' : undefined}
      />

      {/* Golden antenna — droopy/bent when wilted (alert), perked with spark when awake/working */}
      {isAlert ? (
        <>
          <path
            d="M20 11 Q19.2 6.8 14.8 7.5"
            fill="none"
            stroke="#B9946F"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="14.2" cy="8" r="2" fill="#D59E45" />
        </>
      ) : isSleeping ? (
        <>
          <path
            d="M20 11 Q19.5 8 17.5 6.8"
            fill="none"
            stroke="#C59D73"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          <circle cx="17.2" cy="6.4" r="1.9" fill="#C9A86A" />
        </>
      ) : (
        <>
          <line
            x1="20"
            y1="6.8"
            x2="20"
            y2="10.8"
            stroke="#C59D73"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx="20" cy="5.8" r="2.1" fill="#E8A938" />
          {(isAwake || isWorking) && (
            <>
              <line x1="15.2" y1="6.4" x2="16.4" y2="7.2" stroke="#E8A938" strokeWidth="1.1" strokeLinecap="round" />
              <line x1="24.8" y1="6.4" x2="23.6" y2="7.2" stroke="#E8A938" strokeWidth="1.1" strokeLinecap="round" />
            </>
          )}
        </>
      )}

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
          <circle cx="14.6" cy="19.1" r="2.4" fill="#241B15" />
          <circle cx="15.3" cy="18.2" r="0.85" fill="#FFFFFF" />
          <circle cx="26.2" cy="19.1" r="2.4" fill="#241B15" />
          <circle cx="26.9" cy="18.2" r="0.85" fill="#FFFFFF" />
        </>
      ) : isWaiting ? (
        <>
          {/* Expectant pleading puppy eyes ("眼巴巴看你") */}
          <path d="M11.4 16.2 Q14 14.8 16.2 15.8" fill="none" stroke="#8C6248" strokeWidth="1.2" strokeLinecap="round" />
          <path d="M28.6 16.2 Q26 14.8 23.8 15.8" fill="none" stroke="#8C6248" strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="14.1" cy="19.9" r="3" fill="#241B15" />
          <circle cx="13.2" cy="18.8" r="1.05" fill="#FFFFFF" />
          <circle cx="15.1" cy="20.8" r="0.55" fill="#FFFFFF" />
          <circle cx="25.9" cy="19.9" r="3" fill="#241B15" />
          <circle cx="25" cy="18.8" r="1.05" fill="#FFFFFF" />
          <circle cx="26.9" cy="20.8" r="0.55" fill="#FFFFFF" />
        </>
      ) : isAlert ? (
        <>
          {/* Wilted droopy sad watery eyes ("蔫了") */}
          <path d="M11.2 17.6 Q13.8 16.4 16.2 16" fill="none" stroke="#8C594F" strokeWidth="1.3" strokeLinecap="round" />
          <path d="M28.8 17.6 Q26.2 16.4 23.8 16" fill="none" stroke="#8C594F" strokeWidth="1.3" strokeLinecap="round" />
          <ellipse cx="14.2" cy="20.4" rx="2.4" ry="1.8" fill="#241B15" />
          <circle cx="13.6" cy="20" r="0.7" fill="#FFFFFF" />
          <ellipse cx="25.8" cy="20.4" rx="2.4" ry="1.8" fill="#241B15" />
          <circle cx="25.2" cy="20" r="0.7" fill="#FFFFFF" />
          {/* Tiny watery tear shimmer at outer eye corner */}
          <ellipse cx="11.6" cy="21.9" rx="1.1" ry="0.65" fill="#A8D4EC" opacity="0.9" />
          <ellipse cx="28.4" cy="21.9" rx="1.1" ry="0.65" fill="#A8D4EC" opacity="0.9" />
        </>
      ) : isWorking ? (
        <>
          {/* Energetic determined busy eyes ("忙碌脸") */}
          <line x1="12" y1="16.2" x2="16.2" y2="17.2" stroke="#6E4E3A" strokeWidth="1.35" strokeLinecap="round" />
          <line x1="28" y1="16.2" x2="23.8" y2="17.2" stroke="#6E4E3A" strokeWidth="1.35" strokeLinecap="round" />
          <circle cx="14.2" cy="19.9" r="2.55" fill="#241B15" />
          <circle cx="13.4" cy="19" r="0.9" fill="#FFFFFF" />
          <circle cx="25.8" cy="19.9" r="2.55" fill="#241B15" />
          <circle cx="25" cy="19" r="0.9" fill="#FFFFFF" />
        </>
      ) : isAwake ? (
        <>
          {/* Wide attentive sparkling eyes ("醒来看你") */}
          <circle cx="14.2" cy="19.6" r="2.85" fill="#241B15" />
          <circle cx="13.3" cy="18.6" r="1" fill="#FFFFFF" />
          <circle cx="15.1" cy="20.4" r="0.5" fill="#FFFFFF" />
          <circle cx="25.8" cy="19.6" r="2.85" fill="#241B15" />
          <circle cx="24.9" cy="18.6" r="1" fill="#FFFFFF" />
          <circle cx="26.7" cy="20.4" r="0.5" fill="#FFFFFF" />
        </>
      ) : (
        <>
          {/* Calm idle friendly eyes */}
          <circle cx="14.2" cy="19.8" r="2.5" fill="#241B15" />
          <circle cx="13.4" cy="18.9" r="0.85" fill="#FFFFFF" />
          <circle cx="25.8" cy="19.8" r="2.5" fill="#241B15" />
          <circle cx="25.0" cy="18.9" r="0.85" fill="#FFFFFF" />
        </>
      )}

      {/* Rosy cheeks */}
      <ellipse
        cx="10.4"
        cy="23.3"
        rx="2.3"
        ry="1.3"
        fill="#F29F95"
        opacity={isWaiting ? '0.88' : isSleeping || isAlert ? '0.38' : '0.7'}
      />
      <ellipse
        cx="29.6"
        cy="23.3"
        rx="2.3"
        ry="1.3"
        fill="#F29F95"
        opacity={isWaiting ? '0.88' : isSleeping || isAlert ? '0.38' : '0.7'}
      />

      {/* Mouth per state */}
      {isSleeping ? (
        <path
          d="M18.2 23.4 Q20 24.7 21.8 23.4"
          fill="none"
          stroke="#7D6F66"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      ) : isThinking ? (
        <path
          d="M17.8 24.1 Q20 23.1 22.1 23.7"
          fill="none"
          stroke="#5A4539"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      ) : isWaiting ? (
        <ellipse cx="20" cy="23.9" rx="1.6" ry="1.4" fill="#D97A73" stroke="#5A4539" strokeWidth="1" />
      ) : isAlert ? (
        <path
          d="M17.3 25 Q20 22.8 22.7 25"
          fill="none"
          stroke="#7D544B"
          strokeWidth="1.65"
          strokeLinecap="round"
        />
      ) : isAwake || isWorking ? (
        <path
          d="M17.6 22.8 Q20 25.6 22.4 22.8 Z"
          fill="#E58B84"
          stroke="#5A4539"
          strokeWidth="1.15"
          strokeLinejoin="round"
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
        fill={isSleeping || isAlert ? '#DFC289' : '#F2B84B'}
        stroke="#C78A1F"
        strokeWidth="1"
      />

      {/* Subtle graphic-only cue (zero text letters) for thinking dots */}
      {isThinking && (
        <g opacity="0.9">
          <circle cx="30.2" cy="10.2" r="1.2" fill="var(--thinking)" />
          <circle cx="32.8" cy="7.9" r="1.55" fill="var(--thinking)" />
          <circle cx="35.6" cy="5.8" r="1.85" fill="var(--thinking)" />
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
    preloadHeroSpritesOnce();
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
  const spriteSrc = PET_HERO_IMAGES[state] ?? PET_HERO_IMAGES.idle;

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
        src={spriteSrc}
        alt={`抠抠 Coco（${PET_STATE_LABELS[state]}）`}
        width={px}
        height={px}
        decoding="sync"
        fetchPriority="high"
        draggable={false}
        className={`coco-sprite relative z-10 h-full w-full object-contain drop-shadow-[0_6px_14px_rgba(110,80,56,0.16)] ${stateAnimClass} ${
          jellyActive ? 'coco-jelly' : ''
        }`}
      />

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
