import type { ReactNode } from 'react';
import type { StateBackgroundSurfaceContext } from './StateBackgroundPlayer';

interface FullFrameStateOverlayProps {
  surfaceContext: StateBackgroundSurfaceContext;
  overlay?: ReactNode;
}

/**
 * Persona-agnostic full-frame vignette + readability overlay used when a state background
 * plays full-bleed warm/lit footage rather than dark-cutout `mix-blend-mode: lighten` video:
 * 1. Bottom-right radial vignette + gentle perimeter lens falloff cleanly conceals any
 *    corner watermark inside warm natural sofa/room shadow across 16:9 and 16:10 viewports.
 * 2. Subtle localized light scrim keeps chat text, composer, and top header crisp and readable.
 * 3. Renders optional state-coupled overlays (e.g. pure-CSS floating Zzz while sleeping).
 */
export function FullFrameStateOverlay({
  surfaceContext,
  overlay,
}: FullFrameStateOverlayProps) {
  const readabilityVeil =
    surfaceContext === 'chat-desktop-split'
      ? 'linear-gradient(to top, rgba(250, 246, 240, 0.72) 0%, rgba(250, 246, 240, 0) 28%), linear-gradient(to right, var(--bg-canvas) 0%, rgba(250, 246, 240, 0.44) 4%, rgba(250, 246, 240, 0) 12%)'
      : surfaceContext === 'chat-full'
        ? 'linear-gradient(to top, rgba(250, 246, 240, 0.72) 0%, rgba(250, 246, 240, 0.24) 26%, rgba(250, 246, 240, 0.14) 68%, rgba(250, 246, 240, 0.44) 100%)'
        : 'radial-gradient(ellipse 74% 82% at 50% 50%, rgba(250, 246, 240, 0.46) 0%, rgba(250, 246, 240, 0.24) 70%, rgba(250, 246, 240, 0.14) 100%)';

  return (
    <>
      {/* Watermark-covering warm cream vignette (opaque core across 16:9 & 16:10 corner) + soft perimeter fade into #FAF6F0 */}
      <div
        data-state-bg-vignette="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background: [
            'radial-gradient(ellipse 26% 32% at 94% 88%, rgba(248, 242, 234, 1) 0%, rgba(248, 242, 234, 1) 54%, rgba(248, 242, 234, 0.84) 72%, rgba(248, 242, 234, 0.34) 88%, rgba(248, 242, 234, 0) 100%)',
            'radial-gradient(ellipse 84% 80% at 50% 45%, rgba(250, 246, 240, 0) 56%, rgba(250, 246, 240, 0.56) 100%)',
          ].join(', '),
        }}
      />
      {/* Localized cream readability veil for light-theme foreground legibility */}
      <div
        data-state-bg-readability="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: readabilityVeil }}
      />
      {overlay}
    </>
  );
}
