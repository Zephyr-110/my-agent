import { useEffect, useRef, useState } from 'react';

export type PetAvatarState = 'idle' | 'working' | 'waiting_approval' | 'alert';

interface PetAvatarProps {
  state?: PetAvatarState;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showBadge?: boolean;
  animated?: boolean;
  interactive?: boolean;
  bubblePlacement?: 'top' | 'bottom' | 'right';
  className?: string;
}

const SIZE_MAP: Record<NonNullable<PetAvatarProps['size']>, number> = {
  xs: 30,
  sm: 42,
  md: 58,
  lg: 108,
};

const COCO_QUOTES = [
  '内存还够，别乱花！',
  '星星金币看好咯 ✨',
  '2C4G 省着点用嘛~',
  '电费挺贵的，少开个进程吧',
  '这枚金币绝对不借！',
  '摸一下不收费，两下要扣金币！',
  'CPU 稳稳省电中，放心吧',
  '我在认真抠内存，别戳我呀~',
];

export function PetAvatar({
  state = 'idle',
  size = 'sm',
  showBadge = true,
  animated = true,
  interactive = true,
  bubblePlacement = 'top',
  className = '',
}: PetAvatarProps) {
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

  const triggerEasterEgg = (showQuoteBubble: boolean) => {
    if (!interactive) return;
    setJellyActive(false);
    // Force restart of one-shot jelly animation on rapid clicks
    window.requestAnimationFrame(() => {
      setJellyKey((k) => k + 1);
      setJellyActive(true);
    });
    if (jellyTimerRef.current !== null) window.clearTimeout(jellyTimerRef.current);
    jellyTimerRef.current = window.setTimeout(() => {
      setJellyActive(false);
    }, 640);

    if (showQuoteBubble) {
      const nextQuote =
        COCO_QUOTES[(quoteIdxRef.current + Math.floor(Math.random() * 3) + 1) % COCO_QUOTES.length]!;
      quoteIdxRef.current += 1;
      setQuote(nextQuote);
      if (quoteTimerRef.current !== null) window.clearTimeout(quoteTimerRef.current);
      quoteTimerRef.current = window.setTimeout(() => {
        setQuote(null);
      }, 2400);
    }
  };

  const stateAnimClass = !animated
    ? ''
    : state === 'working'
      ? 'coco-working'
      : state === 'waiting_approval'
        ? 'coco-waiting'
        : state === 'alert'
          ? 'coco-alert'
          : 'coco-idle';

  const bubblePosClass =
    bubblePlacement === 'bottom'
      ? 'top-full left-1/2 mt-1.5'
      : bubblePlacement === 'right'
        ? 'top-1/2 left-full ml-2 -translate-y-1/2'
        : 'bottom-full left-1/2 mb-1.5';

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 select-none ${
        interactive ? 'cursor-pointer' : ''
      } ${className}`}
      style={{ width: px, height: px }}
      aria-label={`抠抠 Coco 状态: ${state}`}
      onMouseEnter={() => triggerEasterEgg(size === 'md' || size === 'lg')}
      onClick={(e) => {
        if (!interactive) return;
        e.stopPropagation();
        triggerEasterEgg(true);
      }}
    >
      {/* Subtle grounded contact shadow for larger Coco sitting directly on canvas */}
      {(size === 'md' || size === 'lg') && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-0.5 left-1/2 -translate-x-1/2 rounded-full"
          style={{
            width: Math.round(px * 0.62),
            height: size === 'lg' ? 10 : 6,
            background:
              'radial-gradient(ellipse at center, rgba(140, 102, 72, 0.22) 0%, rgba(140, 102, 72, 0) 72%)',
          }}
        />
      )}

      {/* Working: 3 minimalist golden starlight particles floating around Coco */}
      {state === 'working' && size !== 'xs' && (
        <span aria-hidden="true" className="pointer-events-none absolute -inset-1.5 z-20">
          <svg
            viewBox="0 0 16 16"
            className="coco-sparkle absolute -top-0.5 right-0 h-3 w-3 text-[var(--gold)]"
            style={{ animationDelay: '0ms' }}
            fill="currentColor"
          >
            <path d="M8 0l1.9 5.3L15 7.2l-5.1 1.9L8 14.5 6.1 9.1 1 7.2l5.1-1.9L8 0z" />
          </svg>
          <svg
            viewBox="0 0 16 16"
            className="coco-sparkle absolute top-2 -left-1 h-2.5 w-2.5 text-[var(--coral)]"
            style={{ animationDelay: '420ms' }}
            fill="currentColor"
          >
            <path d="M8 0l1.9 5.3L15 7.2l-5.1 1.9L8 14.5 6.1 9.1 1 7.2l5.1-1.9L8 0z" />
          </svg>
          <svg
            viewBox="0 0 16 16"
            className="coco-sparkle absolute bottom-1 -right-0.5 h-2 w-2 text-[var(--gold)]"
            style={{ animationDelay: '820ms' }}
            fill="currentColor"
          >
            <path d="M8 0l1.9 5.3L15 7.2l-5.1 1.9L8 14.5 6.1 9.1 1 7.2l5.1-1.9L8 0z" />
          </svg>
        </span>
      )}

      {/* Waiting Approval: cute pulsing attention bubble at top-right */}
      {showBadge && state === 'waiting_approval' && (
        <span
          aria-hidden="true"
          className="coco-pill-pulse pointer-events-none absolute -top-1 -right-1 z-20 px-1.5 min-w-[16px] h-[16px] rounded-full bg-[var(--coral)] text-white text-[10px] font-bold flex items-center justify-center shadow-[0_2px_8px_rgba(238,126,115,0.45)] border border-white"
        >
          !
        </span>
      )}

      {/* Alert: vermilion warning dot */}
      {showBadge && state === 'alert' && (
        <span
          aria-hidden="true"
          className="coco-pill-pulse pointer-events-none absolute -top-0.5 -right-0.5 z-20 h-3 w-3 rounded-full bg-[var(--danger)] border-2 border-white shadow-sm"
        />
      )}

      {/* Transparent cutout Coco sprite — sits directly on canvas with zero circular box */}
      <img
        key={jellyActive ? `jelly-${jellyKey}` : 'base'}
        src="/pet-avatar.png"
        alt="抠抠 Coco"
        draggable={false}
        className={`coco-sprite relative z-10 h-full w-full object-contain drop-shadow-[0_4px_10px_rgba(140,102,72,0.18)] ${stateAnimClass} ${
          jellyActive ? 'coco-jelly' : ''
        }`}
      />

      {/* Interactive Easter Egg Quote Bubble */}
      {quote && (
        <span
          role="status"
          className={`pointer-events-none absolute z-50 whitespace-nowrap rounded-full bg-white border border-[var(--gold-border)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)] shadow-[0_6px_18px_rgba(140,102,72,0.15)] ${bubblePosClass} ${
            bubblePlacement === 'right' ? '' : 'coco-bubble-pop'
          }`}
        >
          {quote}
        </span>
      )}
    </span>
  );
}
