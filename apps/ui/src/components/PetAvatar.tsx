import { useEffect, useRef, useState } from 'react';
import { getPersonaIdentity } from '../lib/persona';
import { PET_STATE_LABELS, type PetAvatarState } from '../lib/petState';
import type { AppTheme } from '../lib/theme';

export type { PetAvatarState };

interface PetAvatarProps {
  name?: string;
  persona?: AppTheme;
  state?: PetAvatarState;
  /**
   * Tiered persona portrait sizing:
   * - `badge` (xs/sm/md): crisp circular character portrait framed with semantic state ring (28-42px)
   * - `hero` (xs/sm/md/lg/xl): full-body 7-pose persona portrait (Kuku half-lidded smirk / Koukou starry eyes)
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

const PERSONA_SPRITES: Record<AppTheme, Record<PetAvatarState, string>> = {
  pet: {
    idle: '/pet-avatar.png',
    awake: '/pet-avatar-awake.png',
    thinking: '/pet-avatar-thinking.png',
    working: '/pet-avatar-working.png',
    waiting_approval: '/pet-avatar-waiting.png',
    alert: '/pet-avatar-alert.png',
    sleeping: '/pet-avatar-sleeping.png',
  },
  ops: {
    idle: '/kuku-avatar.png',
    awake: '/kuku-avatar-awake.png',
    thinking: '/kuku-avatar-thinking.png',
    working: '/kuku-avatar-working.png',
    waiting_approval: '/kuku-avatar-waiting.png',
    alert: '/kuku-avatar-alert.png',
    sleeping: '/kuku-avatar-sleeping.png',
  },
};

const preloadedPersonas = new Set<AppTheme>();

function preloadPersonaSpritesOnce(persona: AppTheme): void {
  if (preloadedPersonas.has(persona) || typeof window === 'undefined') return;
  preloadedPersonas.add(persona);
  for (const src of Object.values(PERSONA_SPRITES[persona])) {
    const img = new window.Image();
    img.decoding = 'async';
    img.src = src;
  }
}

function getBadgeRingStyle(state: PetAvatarState): {
  borderColor: string;
  borderStyle: 'solid' | 'dashed';
} {
  switch (state) {
    case 'alert':
      return { borderColor: 'var(--danger)', borderStyle: 'solid' };
    case 'waiting_approval':
      return { borderColor: 'var(--warning)', borderStyle: 'solid' };
    case 'working':
    case 'awake':
      return { borderColor: 'var(--primary)', borderStyle: 'solid' };
    case 'thinking':
      return { borderColor: 'var(--thinking)', borderStyle: 'dashed' };
    case 'sleeping':
      return { borderColor: 'var(--sleeping)', borderStyle: 'solid' };
    default:
      return { borderColor: 'var(--border-strong)', borderStyle: 'solid' };
  }
}

const OPS_HERO_MASK = 'radial-gradient(circle at 50% 50%, #000 62%, transparent 96%)';

export function PetAvatar({
  name,
  persona = 'pet',
  state = 'idle',
  variant,
  size = 'sm',
  animated = true,
  interactive = false,
  className = '',
}: PetAvatarProps) {
  const resolvedVariant = variant ?? (size === 'lg' || size === 'xl' ? 'hero' : 'badge');
  const px = resolvedVariant === 'hero' ? HERO_SIZE_MAP[size] : BADGE_SIZE_MAP[size];
  const identity = getPersonaIdentity(persona);
  const spriteSrc = PERSONA_SPRITES[persona][state] ?? PERSONA_SPRITES[persona].idle;
  const label = `${name ?? identity.fullLabel}（${PET_STATE_LABELS[state]}）`;

  const [jellyKey, setJellyKey] = useState(0);
  const [jellyActive, setJellyActive] = useState(false);
  const [quote, setQuote] = useState<string | null>(null);
  const jellyTimerRef = useRef<number | null>(null);
  const quoteTimerRef = useRef<number | null>(null);
  const quoteIdxRef = useRef(0);

  useEffect(() => {
    preloadPersonaSpritesOnce(persona);
    return () => {
      if (jellyTimerRef.current !== null) window.clearTimeout(jellyTimerRef.current);
      if (quoteTimerRef.current !== null) window.clearTimeout(quoteTimerRef.current);
    };
  }, [persona]);

  if (resolvedVariant === 'badge') {
    const ring = getBadgeRingStyle(state);
    return (
      <span
        className={`relative inline-flex items-center justify-center shrink-0 select-none rounded-full overflow-hidden border-2 bg-[var(--bg-soft)] ${className}`}
        style={{
          width: px,
          height: px,
          borderColor: ring.borderColor,
          borderStyle: ring.borderStyle,
        }}
        data-avatar-persona={persona}
        data-avatar-state={state}
        aria-label={label}
      >
        <img
          src={spriteSrc}
          alt={label}
          width={px}
          height={px}
          decoding="sync"
          draggable={false}
          className={
            persona === 'ops'
              ? 'h-full w-full object-cover object-[50%_24%] scale-[1.16]'
              : 'h-full w-full object-cover object-[50%_38%] scale-[1.04]'
          }
        />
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
      const quotes = identity.quotes;
      const nextQuote =
        quotes[(quoteIdxRef.current + Math.floor(Math.random() * 2) + 1) % quotes.length]!;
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

  return (
    <span
      className={`relative inline-flex items-center justify-center shrink-0 select-none ${
        interactive ? 'cursor-pointer' : ''
      } ${className}`}
      style={{ width: px, height: px }}
      data-avatar-persona={persona}
      data-avatar-state={state}
      aria-label={label}
      onClick={(e) => {
        if (!interactive) return;
        e.stopPropagation();
        triggerEasterEgg(true);
      }}
    >
      <img
        key={jellyActive ? `jelly-${jellyKey}` : `${persona}-base`}
        src={spriteSrc}
        alt={label}
        width={px}
        height={px}
        decoding="sync"
        fetchPriority="high"
        draggable={false}
        style={
          persona === 'ops'
            ? { maskImage: OPS_HERO_MASK, WebkitMaskImage: OPS_HERO_MASK }
            : undefined
        }
        className={`coco-sprite relative z-10 h-full w-full object-cover rounded-full ${
          persona === 'pet'
            ? 'border-2 border-[var(--border-strong)] shadow-[var(--shadow-card)]'
            : ''
        } ${stateAnimClass} ${jellyActive ? 'coco-jelly' : ''}`}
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
