import type { StageCameraLayout } from './loginScene';

/**
 * Revised Plan A cinema timings (2026-12-10):
 * - Slower, deliberate pacing: 400ms character turn crossfade -> 300ms pause beat -> 2800ms over-shoulder push-in
 * - Smooth reverse pull-back (2400ms, never snaps), 30s idle drift-back preserving typed token
 * - Same-session revisit short cut stays strictly <= 1000ms (880ms total)
 */
export const LOGIN_TIMINGS = {
  lightStartMs: 50,
  lightDurationMs: 950,
  turnFadeMs: 400,
  turnPauseMs: 300,
  pushDurationMs: 2800,
  pullDurationMs: 2400,
  returnTurnBeatMs: 160,
  bootDurationMs: 420,
  shortTurnMs: 120,
  shortZoomMs: 640,
  shortReadyMs: 880,
  idleDriftMs: 30_000,
} as const;

export const DEPTH_MULTIPLIERS = {
  crtLanding: 1.0,
  lampDust: 1.08,
  midKoukou: 1.2,
  fgKuku: 1.52,
} as const;

export interface PlaneTransform {
  tx: number;
  ty: number;
  scale: number;
  opacity: number;
}

export interface OverShoulderCameraFrame {
  rawT: number;
  easedP: number;
  crt: PlaneTransform;
  dust: PlaneTransform;
  mid: PlaneTransform;
  fg: PlaneTransform;
  vignetteOpacity: number;
}

export interface LampDustParticle {
  readonly id: number;
  readonly leftPct: number;
  readonly topPct: number;
  readonly sizePx: number;
  readonly durationSec: number;
  readonly delaySec: number;
  readonly dxPx: number;
  readonly dyPx: number;
  readonly peakOpacity: number;
}

/**
 * 10 restrained warm dust motes strictly bound inside the left table-lamp glow cone
 * (x: 16.5%..32.5%, y: 40%..68% on 2560x1440 stage — zero decorative room-wide snow).
 */
export const LAMP_DUST_PARTICLES: readonly LampDustParticle[] = [
  { id: 1, leftPct: 18.2, topPct: 58.0, sizePx: 2.5, durationSec: 13.5, delaySec: -2.1, dxPx: 10, dyPx: -26, peakOpacity: 0.30 },
  { id: 2, leftPct: 21.4, topPct: 48.5, sizePx: 3.0, durationSec: 16.2, delaySec: -7.4, dxPx: -8, dyPx: -30, peakOpacity: 0.26 },
  { id: 3, leftPct: 24.1, topPct: 62.0, sizePx: 2.0, durationSec: 11.8, delaySec: -4.8, dxPx: 12, dyPx: -22, peakOpacity: 0.32 },
  { id: 4, leftPct: 26.8, topPct: 51.0, sizePx: 3.5, durationSec: 18.4, delaySec: -11.0, dxPx: -11, dyPx: -28, peakOpacity: 0.24 },
  { id: 5, leftPct: 29.3, topPct: 57.5, sizePx: 2.5, durationSec: 14.6, delaySec: -6.2, dxPx: 9, dyPx: -24, peakOpacity: 0.28 },
  { id: 6, leftPct: 20.0, topPct: 65.5, sizePx: 2.0, durationSec: 12.9, delaySec: -9.5, dxPx: 7, dyPx: -25, peakOpacity: 0.25 },
  { id: 7, leftPct: 23.2, topPct: 44.0, sizePx: 2.5, durationSec: 15.7, delaySec: -1.3, dxPx: -6, dyPx: -20, peakOpacity: 0.31 },
  { id: 8, leftPct: 27.9, topPct: 64.0, sizePx: 3.0, durationSec: 17.1, delaySec: -13.2, dxPx: -9, dyPx: -29, peakOpacity: 0.22 },
  { id: 9, leftPct: 31.2, topPct: 49.5, sizePx: 2.0, durationSec: 13.2, delaySec: -5.5, dxPx: 8, dyPx: -21, peakOpacity: 0.24 },
  { id: 10, leftPct: 25.4, topPct: 55.5, sizePx: 2.8, durationSec: 19.0, delaySec: -8.7, dxPx: 6, dyPx: -32, peakOpacity: 0.29 },
];

function evalCubicBezier(t: number, x1: number, y1: number, x2: number, y2: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped === 0) return 0;
  if (clamped === 1) return 1;

  const sampleX = (u: number) =>
    ((3 * x1 - 3 * x2 + 1) * u + (3 * x2 - 6 * x1)) * u * u + 3 * x1 * u;
  const sampleDX = (u: number) =>
    (3 * (3 * x1 - 3 * x2 + 1) * u + 2 * (3 * x2 - 6 * x1)) * u + 3 * x1;
  const sampleY = (u: number) =>
    ((3 * y1 - 3 * y2 + 1) * u + (3 * y2 - 6 * y1)) * u * u + 3 * y1 * u;

  let u = clamped;
  for (let i = 0; i < 6; i += 1) {
    const err = sampleX(u) - clamped;
    if (Math.abs(err) < 1e-6) break;
    const d = sampleDX(u);
    if (Math.abs(d) < 1e-6) break;
    u -= err / d;
  }
  u = Math.max(0, Math.min(1, u));
  return sampleY(u);
}

/**
 * Push-in easing: slow deliberate start, brisk mid acceleration passing Kuku's shoulder,
 * gentle ~1.1% overshoot settle before landing dead-on at 1.000.
 */
export function easeOverShoulder(t: number): number {
  return evalCubicBezier(t, 0.46, 0.02, 0.24, 1.062);
}

/**
 * Pull-back easing: smooth decelerated glide back to full room view without overshoot.
 */
export function easeReturnCamera(t: number): number {
  return evalCubicBezier(t, 0.26, 0.06, 0.2, 1.0);
}

/**
 * Evaluates multi-depth over-the-shoulder camera transforms at normalized progress `rawT` in [0, 1].
 * - `rawT = 0`: full-room ambient view (all planes at identity 0px / scale 1).
 * - `0 < rawT < 1`: camera curves slightly right around Kuku's right shoulder (`arcShiftX < 0`),
 *   Kuku (foreground, 1.52x) looms largest and sweeps left-down out of frame past the viewer's shoulder;
 *   Koukou (midground, 1.20x) sweeps left with natural depth parallax; CRT landing plane (1.00x)
 *   arcs smoothly into dead-center framing.
 * - `rawT = 1`: exact landing (`crt` = zoomTx, zoomTy, zoomScale — 0.000px drift from frozen CRT rect).
 */
export function evaluateOverShoulderFrame(
  rawT: number,
  layout: StageCameraLayout,
  direction: 'push' | 'pull' | 'static' = 'push'
): OverShoulderCameraFrame {
  const clampedT = Math.max(0, Math.min(1, rawT));
  const easedP =
    direction === 'static'
      ? clampedT
      : direction === 'push'
        ? easeOverShoulder(clampedT)
        : 1 - easeReturnCamera(1 - clampedT);

  // Smooth lateral & subtle vertical arc strictly 0 at endpoints (rawT=0 and rawT=1)
  const arcSine = Math.sin(Math.PI * clampedT);
  const arcX = -layout.stageWidth * 0.046 * Math.pow(arcSine, 1.25) + 0;
  const arcY = layout.stageHeight * 0.013 * Math.pow(arcSine, 1.4) + 0;

  const deltaScale = layout.zoomScale - 1;
  const clampedP = Math.max(0, easedP);

  const crt: PlaneTransform = {
    tx: layout.zoomTx * easedP + arcX + 0,
    ty: layout.zoomTy * easedP + arcY + 0,
    scale: 1 + deltaScale * DEPTH_MULTIPLIERS.crtLanding * easedP,
    opacity: 1,
  };

  const dust: PlaneTransform = {
    tx: layout.zoomTx * easedP + arcX * 1.12 + 0,
    ty: layout.zoomTy * easedP + arcY * 1.08 + 0,
    scale: 1 + deltaScale * DEPTH_MULTIPLIERS.lampDust * easedP,
    opacity: clampedT < 0.78 ? 1 : Math.max(0, 1 - (clampedT - 0.78) / 0.22),
  };

  const mid: PlaneTransform = {
    tx: layout.zoomTx * easedP + arcX * 1.32 - layout.stageWidth * 0.055 * clampedP + 0,
    ty: layout.zoomTy * easedP + arcY * 1.22 + layout.stageHeight * 0.032 * clampedP + 0,
    scale: 1 + deltaScale * DEPTH_MULTIPLIERS.midKoukou * easedP,
    opacity: clampedT < 0.72 ? 1 : Math.max(0, 1 - (clampedT - 0.72) / 0.24),
  };

  const fg: PlaneTransform = {
    tx: layout.zoomTx * easedP + arcX * 1.72 - layout.stageWidth * 0.27 * Math.pow(clampedP, 0.92) + 0,
    ty: layout.zoomTy * easedP + arcY * 1.48 + layout.stageHeight * 0.23 * Math.pow(clampedP, 0.95) + 0,
    scale: 1 + deltaScale * DEPTH_MULTIPLIERS.fgKuku * easedP,
    opacity: clampedT < 0.68 ? 1 : Math.max(0, 1 - (clampedT - 0.68) / 0.26),
  };

  return {
    rawT: clampedT,
    easedP,
    crt,
    dust,
    mid,
    fg,
    vignetteOpacity: 0.24 + 0.76 * Math.min(1, clampedP),
  };
}

export function formatPlaneTransform(plane: PlaneTransform): string {
  return `translate3d(${plane.tx.toFixed(2)}px, ${plane.ty.toFixed(2)}px, 0) scale(${plane.scale.toFixed(5)})`;
}
