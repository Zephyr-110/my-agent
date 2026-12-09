import { useEffect, type CSSProperties } from 'react';
import { usePrefersReducedMotion } from '../../lib/mediaHooks';

interface SendSparklesProps {
  burstId: number;
  onComplete: (burstId: number) => void;
}

const SPARKLE_SPECS = [
  { id: 'left', dx: '-16px', dy: '-24px', size: 8, delayMs: 0 },
  { id: 'center', dx: '2px', dy: '-30px', size: 10, delayMs: 35 },
  { id: 'right', dx: '18px', dy: '-20px', size: 7, delayMs: 65 },
] as const;

/**
 * Purely decorative Pet-mode pixel stars emitted above the send button on message dispatch.
 * - Renders at most one active burst (keyed by burstId, never stacks on rapid re-clicks).
 * - Unmounts completely once the final star finishes animating (plus safety timeout fallback).
 * - Renders nothing under `prefers-reduced-motion: reduce`.
 */
export function SendSparkles({ burstId, onComplete }: SendSparklesProps) {
  const prefersReducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    if (burstId <= 0) return;
    if (prefersReducedMotion) {
      onComplete(burstId);
      return;
    }
    const fallbackTimer = window.setTimeout(() => {
      onComplete(burstId);
    }, 520);
    return () => {
      window.clearTimeout(fallbackTimer);
    };
  }, [burstId, onComplete, prefersReducedMotion]);

  if (burstId <= 0 || prefersReducedMotion) return null;

  return (
    <span
      key={burstId}
      aria-hidden="true"
      data-pet-send-sparkles={burstId}
      className="pointer-events-none absolute -top-1 left-1/2 -translate-x-1/2 z-20"
    >
      {SPARKLE_SPECS.map((s, idx) => (
        <svg
          key={s.id}
          width={s.size}
          height={s.size}
          viewBox="0 0 5 5"
          shapeRendering="crispEdges"
          className="pet-send-sparkle text-[var(--deco-warm-peach)] drop-shadow-[0_1px_2px_rgba(212,86,74,0.28)]"
          style={
            {
              left: 0,
              top: 0,
              animationDelay: `${s.delayMs}ms`,
              ['--sparkle-dx' as string]: s.dx,
              ['--sparkle-dy' as string]: s.dy,
            } as CSSProperties
          }
          onAnimationEnd={idx === SPARKLE_SPECS.length - 1 ? () => onComplete(burstId) : undefined}
        >
          <rect x="2" y="0" width="1" height="5" fill="currentColor" />
          <rect x="0" y="2" width="5" height="1" fill="currentColor" />
          <rect x="2" y="2" width="1" height="1" fill="var(--primary-fg)" />
        </svg>
      ))}
    </span>
  );
}
