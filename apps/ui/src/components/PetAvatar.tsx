import { useEffect, useRef, useState } from 'react';

export type PetAvatarState = 'idle' | 'working' | 'waiting_approval' | 'alert';

interface PetAvatarProps {
  state?: PetAvatarState;
  /**
   * Tiered mascot sizing:
   * - `badge` (xs/sm/md): crisp simplified circular Coco icon (never blurry at 24-36px)
   * - `hero` (lg/xl): full transparent cutout `/pet-avatar.png` for Login (152px) & Empty States (112px)
   */
  variant?: 'hero' | 'badge';
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  animated?: boolean;
  interactive?: boolean;
  className?: string;
}

const SIZE_MAP: Record<NonNullable<PetAvatarProps['size']>, number> = {
  xs: 28,
  sm: 34,
  md: 42,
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
      ? '#C83E39'
      : state === 'waiting_approval'
        ? '#D4564A'
        : state === 'working'
          ? '#D4564A'
          : '#E4D4C1';

  return (
    <svg
      viewBox="0 0 40 40"
      width={px}
      height={px}
      className="block shrink-0"
      aria-hidden="true"
    >
      {/* Crisp warm circular badge */}
      <circle cx="20" cy="20" r="18.5" fill="#FFF7EC" stroke={ringColor} strokeWidth="2" />
      {/* Tiny golden antenna dot */}
      <line x1="20" y1="6.5" x2="20" y2="10.5" stroke="#C59D73" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="20" cy="5.5" r="2.2" fill="#E8A938" />
      {/* Friendly eyes */}
      <circle cx="14.2" cy="19.8" r="2.5" fill="#241B15" />
      <circle cx="13.4" cy="18.9" r="0.85" fill="#FFFFFF" />
      <circle cx="25.8" cy="19.8" r="2.5" fill="#241B15" />
      <circle cx="25.0" cy="18.9" r="0.85" fill="#FFFFFF" />
      {/* Rosy cheeks */}
      <ellipse cx="10.6" cy="23.2" rx="2.4" ry="1.35" fill="#F29F95" opacity="0.7" />
      <ellipse cx="29.4" cy="23.2" rx="2.4" ry="1.35" fill="#F29F95" opacity="0.7" />
      {/* Gentle smile */}
      <path
        d="M17.2 22.8 Q20 25.3 22.8 22.8"
        fill="none"
        stroke="#5A4539"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      {/* Mini star coin hint at bottom */}
      <circle cx="20" cy="30.6" r="4.1" fill="#F2B84B" stroke="#C78A1F" strokeWidth="1" />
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
  const px = SIZE_MAP[size];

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
        aria-label="抠抠 Coco"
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
      : state === 'alert'
        ? 'coco-alert'
        : 'coco-idle';

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 select-none ${
        interactive ? 'cursor-pointer' : ''
      } ${className}`}
      style={{ width: px, height: px }}
      aria-label="抠抠 Coco"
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
          height: size === 'xl' ? 12 : 9,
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

      {quote && (
        <span
          role="status"
          className="coco-bubble-pop pointer-events-none absolute bottom-full left-1/2 mb-2 z-50 whitespace-nowrap rounded-full bg-white border border-[var(--border-strong)] px-3.5 py-1 text-xs font-medium text-[var(--text-primary)] shadow-md"
        >
          {quote}
        </span>
      )}
    </span>
  );
}
