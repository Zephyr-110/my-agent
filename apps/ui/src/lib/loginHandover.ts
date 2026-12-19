import {
  easeSignature,
  type ForegroundSlideTransform,
  type GlowTransform,
  type SceneTransform,
} from './loginCamera.ts';
import type { Point2D, StageCameraLayout } from './loginScene.ts';
import type { ChatPersonaMode } from './sessionIsolation.ts';
import { CONTROL_MS, SCENE_MS } from './motionTimings.ts';

export type LoginTargetPersona = ChatPersonaMode;

export interface PersonaCloseupPreset {
  readonly scale: number;
  readonly focusPct: Point2D;
  readonly targetViewportPct: Point2D;
}

export interface HandoverCameraFrame {
  readonly rawT: number;
  readonly easedP: number;
  readonly persona: LoginTargetPersona;
  readonly scene: SceneTransform;
  readonly kuku: ForegroundSlideTransform;
  readonly screenGlow: GlowTransform;
  readonly brandLogoOpacity: number;
  readonly terminalOpacity: number;
  readonly vignetteOpacity: number;
}

export const LOGIN_HANDOVER_TIMINGS = {
  dollyDurationMs: SCENE_MS,
  settleHoldMs: CONTROL_MS,
} as const;

/**
 * Separately calibrated post-auth closeup endpoints for each persona on the 2560x1440 room stage:
 * - `main` (酷酷): pulled back into a balanced medium closeup framing Kuku at his CRT desk
 *   with generous headroom and desk/lamp context (farther out than tight CRT zoom).
 * - `pet` (抠抠): pulled back and panned right & down to center Koukou with her yarn ball
 *   and cushion cleanly inside the frame (clamped so zero black edges ever appear).
 */
export const PERSONA_CLOSEUP_LANDSCAPE: Record<LoginTargetPersona, PersonaCloseupPreset> = {
  main: {
    scale: 1.82,
    focusPct: { x: 50.5, y: 65.0 },
    targetViewportPct: { x: 50, y: 50 },
  },
  pet: {
    scale: 2.38,
    focusPct: { x: 83.5, y: 83.5 },
    targetViewportPct: { x: 50, y: 50 },
  },
};

export const PERSONA_CLOSEUP_PORTRAIT: Record<LoginTargetPersona, PersonaCloseupPreset> = {
  main: {
    scale: 1.55,
    focusPct: { x: 57.5, y: 68.0 },
    targetViewportPct: { x: 50, y: 54 },
  },
  pet: {
    scale: 1.95,
    focusPct: { x: 83.0, y: 84.5 },
    targetViewportPct: { x: 50, y: 56 },
  },
};

function clamp(v: number, lo: number, hi: number): number {
  if (lo > hi) return (lo + hi) / 2;
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Computes the exact stage `(tx, ty, scale)` transform for the persona closeup endpoint,
 * clamping translation so the scaled 16:9 stage always covers the viewport cleanly.
 */
export function computePersonaCloseupEndpoint(
  layout: StageCameraLayout,
  persona: LoginTargetPersona
): SceneTransform {
  const preset = layout.isPortrait
    ? PERSONA_CLOSEUP_PORTRAIT[persona]
    : PERSONA_CLOSEUP_LANDSCAPE[persona];

  const scale = preset.scale;
  const focusStageX = (preset.focusPct.x / 100) * layout.stageWidth;
  const focusStageY = (preset.focusPct.y / 100) * layout.stageHeight;
  const targetVpX = (preset.targetViewportPct.x / 100) * layout.viewportWidth;
  const targetVpY = (preset.targetViewportPct.y / 100) * layout.viewportHeight;

  const rawTx =
    targetVpX - layout.originViewportPx.x - scale * (focusStageX - layout.originStagePx.x);
  const rawTy =
    targetVpY - layout.originViewportPx.y - scale * (focusStageY - layout.originStagePx.y);

  // Clamp horizontal pan so scaled stage left <= 0 and right >= viewportWidth
  const maxTx = scale * layout.originStagePx.x - layout.originViewportPx.x;
  const minTx =
    layout.viewportWidth -
    layout.originViewportPx.x -
    scale * (layout.stageWidth - layout.originStagePx.x);
  const tx = clamp(rawTx, minTx, maxTx);

  // On landscape, clamp vertical pan tightly inside viewport; on portrait keep floor grounded
  const maxTy = layout.isPortrait
    ? layout.viewportHeight * 0.28
    : scale * layout.originStagePx.y - layout.originViewportPx.y;
  const minTy =
    layout.viewportHeight -
    layout.originViewportPx.y -
    scale * (layout.stageHeight - layout.originStagePx.y);
  const ty = clamp(rawTy, minTy, maxTy);

  return { tx, ty, scale };
}

/**
 * Evaluates a single frame of the post-auth CRT -> Persona Closeup dolly transition (`rawT` in [0, 1]).
 * - `rawT = 0`: fullscreen CRT terminal landed state.
 * - `0 < rawT < 1`: terminal dissolves cleanly while camera pulls back / pans to target persona.
 * - `rawT = 1`: target persona closeup composition ready for seamless App handover.
 */
export function evaluateHandoverFrame(
  rawT: number,
  layout: StageCameraLayout,
  persona: LoginTargetPersona
): HandoverCameraFrame {
  const clampedT = Math.max(0, Math.min(1, rawT));
  const easedP = easeSignature(clampedT);
  const endpoint = computePersonaCloseupEndpoint(layout, persona);

  const scene: SceneTransform = {
    tx: lerp(layout.zoomTx, endpoint.tx, easedP),
    ty: lerp(layout.zoomTy, endpoint.ty, easedP),
    scale: lerp(layout.sceneZoomScale, endpoint.scale, easedP),
  };

  // Terminal surface dissolves rapidly so the camera reveal feels immediate and unobstructed
  const terminalOpacity = easedP <= 0.3 ? Math.max(0, 1 - easedP / 0.3) : 0;

  // For Kuku closeup, restore Kuku cleanly to his natural desk pose; for Koukou, keep Kuku clear of frame
  const kuku: ForegroundSlideTransform =
    persona === 'main'
      ? {
          tx: lerp(layout.stageWidth * 0.06, 0, easedP),
          ty: lerp(layout.stageHeight * 0.012, 0, easedP),
          scale: lerp(1.06, 1, easedP),
          opacity: Math.min(1, easedP / 0.35),
        }
      : {
          tx: 0,
          ty: 0,
          scale: 1,
          opacity: 0,
        };

  const screenGlow: GlowTransform = {
    scale: 1,
    opacity: Math.max(0, 0.24 * (1 - easedP)),
  };

  return {
    rawT: clampedT,
    easedP,
    persona,
    scene,
    kuku,
    screenGlow,
    brandLogoOpacity: 0,
    terminalOpacity,
    vignetteOpacity: lerp(0.18, 0.24, easedP),
  };
}

/**
 * Optional local QA preview param (`?login_closeup=main|pet`) to inspect either persona's
 * exact login-transition closeup endpoint frame deterministically.
 */
export function parseLoginCloseupPreviewParam(search: string): LoginTargetPersona | null {
  try {
    const params = new URLSearchParams(search);
    const val = params.get('login_closeup');
    if (val === 'main' || val === 'pet') return val;
  } catch {
    // Ignore malformed query strings
  }
  return null;
}
