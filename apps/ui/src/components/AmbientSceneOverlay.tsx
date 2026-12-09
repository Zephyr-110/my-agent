import type { CSSProperties } from 'react';
import type { OpsBackgroundMode } from '../lib/opsStateBackground';
import type { AppTheme } from '../lib/theme';
import type { StateBackgroundStageBounds } from './StateBackgroundPlayer';

interface AmbientSceneOverlayProps {
  theme: AppTheme;
  opsBgMode: OpsBackgroundMode;
  opsStageBounds: StateBackgroundStageBounds | null;
  opsSurfaceContext: 'chat-desktop-split' | 'chat-full' | 'panel';
  /** True only when Pet theme is on its built-in default canvas (never stacked over custom backgrounds) */
  isPetDefaultBg: boolean;
}

/**
 * Independent ambient breathing overlay layered strictly ABOVE scene backdrops (z-0)
 * and strictly BELOW interactive content (z-10), without modifying scene compositing.
 * - Uses only wide soft glows (no brittle CRT box alignment across varying aspect ratios)
 * - Ops mode: keeps warm lamp glow constrained to the lamp region & preserves pure-black floor;
 *   renders nothing when Ops background mode is `off` or `pure-black` (no lamp scene).
 * - Pet mode: warmer, wider ambient light & gentle diagonal light sweep.
 */
export function AmbientSceneOverlay({
  theme,
  opsBgMode,
  opsStageBounds,
  opsSurfaceContext,
  isPetDefaultBg,
}: AmbientSceneOverlayProps) {
  if (theme === 'ops' && opsBgMode !== 'nook') {
    return null;
  }

  const isSplitOps =
    theme === 'ops' &&
    opsSurfaceContext === 'chat-desktop-split' &&
    Boolean(opsStageBounds && opsStageBounds.width > 0);

  const containerStyle: CSSProperties =
    isSplitOps && opsStageBounds
      ? {
          left: `${opsStageBounds.left}px`,
          top: `${opsStageBounds.top}px`,
          width: `${opsStageBounds.width}px`,
          height: `${opsStageBounds.height}px`,
          ['--ambient-lamp-x' as string]: '43%',
          ['--ambient-lamp-y' as string]: '46%',
        }
      : theme === 'ops'
        ? {
            inset: 0,
            ['--ambient-lamp-x' as string]: opsSurfaceContext === 'chat-full' ? '40%' : '42%',
            ['--ambient-lamp-y' as string]: opsSurfaceContext === 'chat-full' ? '34%' : '48%',
          }
        : { inset: 0 };

  return (
    <div
      aria-hidden="true"
      data-ambient-overlay="true"
      data-ambient-theme={theme}
      data-ambient-split={isSplitOps ? 'true' : 'false'}
      data-deco-pet-default={theme === 'pet' && isPetDefaultBg ? 'true' : 'false'}
      className="pointer-events-none absolute z-[1] overflow-hidden"
      style={containerStyle}
    >
      {theme === 'pet' && isPetDefaultBg && (
        <div data-deco-pet-warm-corners="true" className="deco-pet-warm-corners" />
      )}
      <div className="ambient-lamp-glow" />
      <div className="ambient-light-sweep" />
    </div>
  );
}
