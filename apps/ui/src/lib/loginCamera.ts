import type { Point2D, Quad2D, StageCameraLayout } from './loginScene';
import { CONTROL_MS, PANEL_MS, SCENE_MS } from './motionTimings.ts';

/**
 * v9 animated login timings:
 * - Ambient loop: 10s VP9 with 0.6s dual-video crossfade covering loop seam
 * - Trigger: 120ms crossfade into turn_segment.webm -> push-in starts at ~4.5s (after paw touch)
 * - Push-in dolly: 2.8s with signature cubic-bezier(0.16, 1, 0.3, 1)
 * - Return dolly: 2.4s smooth reverse, 30s idle auto-return preserving password
 * - Same-session revisit: <= 1.0s short cut straight into fullscreen terminal
 */
export const LOGIN_TIMINGS = {
  ambientLoopFallbackSec: 10.0,
  ambientCrossfadeSec: 0.6,
  turnCrossfadeMs: CONTROL_MS,
  turnPushTriggerSec: 4.5,
  turnPushFallbackMs: 4700,
  videoToStaticCrossfadeMs: PANEL_MS,
  // These two shots are synchronized with the full-length room intro.
  pushDurationMs: 2800,
  pullDurationMs: 2400,
  bootDurationMs: SCENE_MS,
  quickZoomMs: SCENE_MS,
  shortZoomMs: SCENE_MS,
  shortReadyMs: SCENE_MS + SCENE_MS,
  idleDriftMs: 30_000,
} as const;

export type Matrix3d16 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface SceneTransform {
  tx: number;
  ty: number;
  scale: number;
}

export interface ForegroundSlideTransform {
  tx: number;
  ty: number;
  scale: number;
  opacity: number;
}

export interface GlowTransform {
  scale: number;
  opacity: number;
}

export interface DollyCameraFrame {
  rawT: number;
  easedP: number;
  straightenWeight: number;
  scene: SceneTransform;
  kuku: ForegroundSlideTransform;
  screenGlow: GlowTransform;
  brandLogoOpacity: number;
  terminalQuad: Quad2D;
  terminalMatrix3d: Matrix3d16;
  terminalIsIdentity: boolean;
  terminalOpacity: number;
  vignetteOpacity: number;
}

const IDENTITY_MATRIX3D: Matrix3d16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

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
  for (let i = 0; i < 8; i += 1) {
    const err = sampleX(u) - clamped;
    if (Math.abs(err) < 1e-7) break;
    const d = sampleDX(u);
    if (Math.abs(d) < 1e-7) break;
    u -= err / d;
  }
  u = Math.max(0, Math.min(1, u));
  return sampleY(u);
}

/** Signature easing required by v9 spec: cubic-bezier(0.16, 1, 0.3, 1). */
export function easeSignature(t: number): number {
  return evalCubicBezier(t, 0.16, 1, 0.3, 1);
}

// Interpolate from the displayed position. Re-easing the previous shot's
// raw time with the opposite curve would jump on an interrupted pull-back.
export function interpolateDollyProgress(start: number, target: number, fraction: number) {
  return start + (target - start) * easeSignature(fraction);
}

/**
 * Exact closed-form 2D projective homography mapping rectangle (0,0)-(srcW,srcH)
 * onto destination quadrilateral (tl, tr, br, bl), returned in CSS column-major matrix3d order.
 * Must be paired with `transform-origin: 0 0`.
 */
export function computeHomographyMatrix3d(
  srcWidth: number,
  srcHeight: number,
  dst: Quad2D
): Matrix3d16 {
  const w = Math.max(1, srcWidth);
  const h = Math.max(1, srcHeight);

  const x0 = dst.tl.x;
  const y0 = dst.tl.y;
  const x1 = dst.tr.x;
  const y1 = dst.tr.y;
  const x2 = dst.br.x;
  const y2 = dst.br.y;
  const x3 = dst.bl.x;
  const y3 = dst.bl.y;

  const dx1 = x1 - x2;
  const dy1 = y1 - y2;
  const dx2 = x3 - x2;
  const dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;

  let aU: number;
  let bU: number;
  let dU: number;
  let eU: number;
  let gU: number;
  let hU: number;

  if (Math.abs(sx) < 1e-9 && Math.abs(sy) < 1e-9) {
    // Affine / rectangular case (including fullscreen straightened endpoint)
    gU = 0;
    hU = 0;
    aU = x1 - x0;
    bU = x3 - x0;
    dU = y1 - y0;
    eU = y3 - y0;
  } else {
    const det = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(det) < 1e-9) {
      return IDENTITY_MATRIX3D;
    }
    gU = (sx * dy2 - sy * dx2) / det;
    hU = (dx1 * sy - dy1 * sx) / det;
    aU = x1 - x0 + gU * x1;
    bU = x3 - x0 + hU * x3;
    dU = y1 - y0 + gU * y1;
    eU = y3 - y0 + hU * y3;
  }

  const a = aU / w;
  const b = bU / h;
  const c = x0;
  const d = dU / w;
  const e = eU / h;
  const f = y0;
  const g = gU / w;
  const hh = hU / h;

  // CSS matrix3d is column-major: col1(a,d,0,g), col2(b,e,0,h), col3(0,0,1,0), col4(c,f,0,1)
  return [a, d, 0, g, b, e, 0, hh, 0, 0, 1, 0, c, f, 0, 1];
}

/** Projects a source point (x, y) through a column-major CSS matrix3d for geometric verification. */
export function applyHomographyPoint(m: Matrix3d16, x: number, y: number): Point2D {
  const px = m[0] * x + m[4] * y + m[12];
  const py = m[1] * x + m[5] * y + m[13];
  const pw = m[3] * x + m[7] * y + m[15];
  return { x: px / pw, y: py / pw };
}

export function formatMatrix3d(m: Matrix3d16): string {
  return `matrix3d(${m.map((v) => (Math.abs(v) < 1e-10 ? '0' : Number(v.toFixed(8)))).join(',')})`;
}

export function formatSceneTransform(scene: SceneTransform): string {
  return `translate3d(${scene.tx.toFixed(2)}px, ${scene.ty.toFixed(2)}px, 0) scale(${scene.scale.toFixed(5)})`;
}

export function formatForegroundTransform(fg: ForegroundSlideTransform): string {
  return `translate3d(${fg.tx.toFixed(2)}px, ${fg.ty.toFixed(2)}px, 0) scale(${fg.scale.toFixed(5)})`;
}

function lerpPoint(a: Point2D, b: Point2D, t: number): Point2D {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

/**
 * Evaluates a single frame of the v9 dolly push-in / pull-back transition at rawT in [0, 1].
 * - `rawT = 0`: unzoomed room, terminal mapped tightly onto the slanted CRT quadrilateral.
 * - `0 < rawT < 1`: scene scales up & centers around screen quad center; Kuku glides right
 *   out of frame; fx_screen_glow expands synchronously; terminal homography gradually straightens.
 * - `rawT = 1`: exact fullscreen terminal with zero perspective (`terminalIsIdentity = true`).
 */
export function evaluateDollyFrame(
  rawT: number,
  layout: StageCameraLayout,
  direction: 'push' | 'pull' | 'static' = 'push'
): DollyCameraFrame {
  const clampedT = Math.max(0, Math.min(1, rawT));
  const easedP =
    direction === 'static'
      ? clampedT
      : direction === 'push'
        ? easeSignature(clampedT)
        : 1 - easeSignature(1 - clampedT);

  const sceneScale = 1 + (layout.sceneZoomScale - 1) * easedP;
  const sceneTx = layout.zoomTx * easedP + 0;
  const sceneTy = layout.zoomTy * easedP + 0;

  // Kuku sits to the right of the monitor: apply local rightward foreground parallax + fade
  const kukuTx = layout.stageWidth * 0.14 * Math.pow(easedP, 0.85);
  const kukuTy = layout.stageHeight * 0.025 * easedP;
  const kukuScale = 1 + 0.16 * easedP;
  const kukuOpacity =
    easedP <= 0.42 ? 1 : Math.max(0, 1 - (easedP - 0.42) / 0.42);

  // fx_screen_glow expands synchronously around screen center during push-in to mask perspective seams
  const glowBloom = Math.sin(Math.PI * easedP);
  const terminalIsIdentity = easedP >= 0.9995;
  const screenGlow: GlowTransform = {
    scale: 1 + 0.52 * easedP,
    opacity: terminalIsIdentity
      ? 0
      : Math.min(1, 0.72 + 0.28 * glowBloom + 0.1 * easedP) * (1 - 0.85 * Math.pow(easedP, 5)),
  };

  // Wall brand lockup zooms with `.login-stage-canvas` and fades out smoothly as push-in begins
  const brandLogoOpacity =
    easedP <= 0.0005 ? 1 : Math.max(0, 1 - easedP / 0.34);

  // Compute where the oblique CRT screen corners sit in viewport space under scene transform
  const projectSceneCorner = (cornerStage: Point2D): Point2D => ({
    x:
      layout.originViewportPx.x +
      sceneTx +
      sceneScale * (cornerStage.x - layout.originStagePx.x),
    y:
      layout.originViewportPx.y +
      sceneTy +
      sceneScale * (cornerStage.y - layout.originStagePx.y),
  });

  const sceneQuadVp: Quad2D = {
    tl: projectSceneCorner(layout.quadStagePx.tl),
    tr: projectSceneCorner(layout.quadStagePx.tr),
    br: projectSceneCorner(layout.quadStagePx.br),
    bl: projectSceneCorner(layout.quadStagePx.bl),
  };

  const fullRect: Quad2D = {
    tl: { x: 0, y: 0 },
    tr: { x: layout.viewportWidth, y: 0 },
    br: { x: layout.viewportWidth, y: layout.viewportHeight },
    bl: { x: 0, y: layout.viewportHeight },
  };

  // Gradual perspective straightening: locked to slanted CRT early, reaching zero perspective at p=1
  const straightenWeight = Math.pow(easedP, 1.4);

  const terminalQuad: Quad2D = terminalIsIdentity
    ? fullRect
    : {
        tl: lerpPoint(sceneQuadVp.tl, fullRect.tl, straightenWeight),
        tr: lerpPoint(sceneQuadVp.tr, fullRect.tr, straightenWeight),
        br: lerpPoint(sceneQuadVp.br, fullRect.br, straightenWeight),
        bl: lerpPoint(sceneQuadVp.bl, fullRect.bl, straightenWeight),
      };

  const terminalMatrix3d = terminalIsIdentity
    ? IDENTITY_MATRIX3D
    : computeHomographyMatrix3d(layout.viewportWidth, layout.viewportHeight, terminalQuad);

  // Terminal surface wakes up quickly as push-in begins and recedes cleanly on reverse pull
  const terminalOpacity = terminalIsIdentity
    ? 1
    : Math.max(0, Math.min(1, easedP / 0.22));

  const vignetteOpacity = 0.36 - 0.18 * easedP;

  return {
    rawT: clampedT,
    easedP,
    straightenWeight,
    scene: { tx: sceneTx, ty: sceneTy, scale: sceneScale },
    kuku: { tx: kukuTx, ty: kukuTy, scale: kukuScale, opacity: kukuOpacity },
    screenGlow,
    brandLogoOpacity,
    terminalQuad,
    terminalMatrix3d,
    terminalIsIdentity,
    terminalOpacity,
    vignetteOpacity,
  };
}
