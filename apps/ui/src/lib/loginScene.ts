export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface Quad2D {
  readonly tl: Point2D;
  readonly tr: Point2D;
  readonly br: Point2D;
  readonly bl: Point2D;
}

/**
 * v9 animated login scene geometry (percentage coordinates on source canvas):
 * - Landscape 16:9 (2560x1440 layers & 1280x720 VP9 videos)
 * - Portrait 9:16 (1440x2560 poster_9x16)
 */
export const CANVAS_16X9_RATIO = 2560 / 1440;
export const CANVAS_9X16_RATIO = 1440 / 2560;

export const LOGIN_SCREEN_BG = '#221F1D';

export const SCREEN_QUAD_16X9: Quad2D = {
  tl: { x: 44.67, y: 47.95 },
  tr: { x: 51.58, y: 46.2 },
  br: { x: 52.75, y: 65.36 },
  bl: { x: 46.15, y: 70.64 },
};

export const SCREEN_QUAD_9X16: Quad2D = {
  tl: { x: 39.07, y: 46.09 },
  tr: { x: 54.45, y: 44.85 },
  br: { x: 57.04, y: 58.33 },
  bl: { x: 42.37, y: 62.04 },
};

/** Generous touch hotspot over CRT monitor + keyboard on legacy 9:16 canvas. */
export const PORTRAIT_HIT_QUAD_9X16: Quad2D = {
  tl: { x: 24, y: 40 },
  tr: { x: 64, y: 39 },
  br: { x: 66, y: 70 },
  bl: { x: 22, y: 70 },
};

/**
 * Generous touch hotspot over CRT monitor + keyboard on unified 16:9 stage in portrait mobile
 * (~157px x 150px on 375x667, well above the 48px mobile touch target minimum).
 */
export const PORTRAIT_HIT_QUAD_16X9: Quad2D = {
  tl: { x: 32, y: 40 },
  tr: { x: 56, y: 39 },
  br: { x: 58, y: 84 },
  bl: { x: 32, y: 84 },
};

/**
 * Portrait 16:9 video & poster cover-crop framing:
 * - Visible horizontal span = 62% of the 16:9 frame (`31.92% .. 93.92%`).
 * - `object-position: 84% 100%` anchors the full subject group:
 *   CRT monitor (32.6%..54.0%), Kuku (50.9%..69.4%), plant, yarn ball, and Koukou (73.0%..92.6%).
 * - Exact same 16:9 coordinate space is shared by `poster_16x9.webp`, `ambient_loop.webm`,
 *   `turn_segment.webm`, and the 2560x1440 push-in layers so poster -> video -> push-in has zero jump.
 */
export const PORTRAIT_VIDEO_SUBJECT_SPAN = 0.62;
export const PORTRAIT_VIDEO_ANCHOR_X = 0.84;
export const PORTRAIT_MEDIA_OBJECT_POSITION = '84% 100%';
export const LANDSCAPE_MEDIA_OBJECT_POSITION = '50% 50%';

/** Legacy 9:16 crop bias constants kept exported for reference. */
export const PORTRAIT_CROP_BIAS_X = 0.8;
export const PORTRAIT_CROP_BIAS_Y = 0.92;

export const BRAND_LOCKUP_ASPECT = 1503 / 571;
export const FRAMED_PHOTO_ASPECT = 1740 / 1380;

/**
 * Exact inset quadrilateral of the wooden picture frame inside `framed-photo.png`
 * (clips out the light-grey wall cutout border without altering the original PNG).
 */
export const FRAMED_PHOTO_CLIP_QUAD: Quad2D = {
  tl: { x: 2.5, y: 11.1 },
  tr: { x: 93.3, y: 4.9 },
  br: { x: 97.2, y: 92.9 },
  bl: { x: 6.1, y: 98.3 },
};

export const LOGIN_BRAND_URLS = {
  lockup: '/brand/coco-logo-lockup.png',
  icon: '/brand/coco-logo-icon.png',
  favicon64: '/brand/favicon-64.png',
  framedPhoto: '/brand/framed-photo.png',
} as const;

export function computeQuadCenter(quad: Quad2D): Point2D {
  return {
    x: (quad.tl.x + quad.tr.x + quad.br.x + quad.bl.x) / 4,
    y: (quad.tl.y + quad.tr.y + quad.br.y + quad.bl.y) / 4,
  };
}

export const SCREEN_CENTER_16X9: Point2D = computeQuadCenter(SCREEN_QUAD_16X9);
export const SCREEN_CENTER_9X16: Point2D = computeQuadCenter(SCREEN_QUAD_9X16);

export function computeQuadClipPath(quad: Quad2D): string {
  return `polygon(${quad.tl.x}% ${quad.tl.y}%, ${quad.tr.x}% ${quad.tr.y}%, ${quad.br.x}% ${quad.br.y}%, ${quad.bl.x}% ${quad.bl.y}%)`;
}

export const LOGIN_ASSET_URLS = {
  poster16x9: '/login-scene-v9/poster_16x9.webp',
  poster9x16: '/login-scene-v9/poster_9x16.webp',
  ambientLoopVideo: '/login-scene-v9/ambient_loop.webm',
  turnSegmentVideo: '/login-scene-v9/turn_segment.webm',
  roomBg: '/login-scene-v9/1_room_bg.webp',
  midground: '/login-scene-v9/2_midground.webp',
  kukuTyping: '/login-scene-v9/3_kuku_typing.webp',
  kukuTurn: '/login-scene-v9/4_kuku_turn.webp',
  koukouYarn: '/login-scene-v9/5_koukou_yarn.webp',
  fxLampGlow: '/login-scene-v9/fx_lamp_glow.webp',
  fxScreenGlow: '/login-scene-v9/fx_screen_glow.webp',
} as const;

/**
 * 2560x1440 crisp layered static assets preloaded in background so the
 * video -> static crossfade at dolly push-in start has zero decode hitch.
 */
export const DESKTOP_STAGE_LAYER_URLS: readonly string[] = [
  LOGIN_ASSET_URLS.roomBg,
  LOGIN_ASSET_URLS.midground,
  LOGIN_ASSET_URLS.kukuTurn,
  LOGIN_ASSET_URLS.koukouYarn,
  LOGIN_ASSET_URLS.fxLampGlow,
  LOGIN_ASSET_URLS.fxScreenGlow,
];

export type LoginScenePhase =
  | 'ambient'
  | 'turn'
  | 'zoom'
  | 'boot'
  | 'ready'
  | 'returning'
  | 'success';

export type LoginSceneVariant = 'full' | 'short' | 'static';

export interface StageCameraLayout {
  viewportWidth: number;
  viewportHeight: number;
  stageWidth: number;
  stageHeight: number;
  stageLeft: number;
  stageTop: number;
  originPct: Point2D;
  originStagePx: Point2D;
  originViewportPx: Point2D;
  quadPct: Quad2D;
  quadStagePx: Quad2D;
  quadViewportPx: Quad2D;
  zoomTx: number;
  zoomTy: number;
  sceneZoomScale: number;
  mediaObjectPosition: string;
  isPortrait: boolean;
}

function mapQuad(quad: Quad2D, fn: (pt: Point2D) => Point2D): Quad2D {
  return {
    tl: fn(quad.tl),
    tr: fn(quad.tr),
    br: fn(quad.br),
    bl: fn(quad.bl),
  };
}

/**
 * Computes cover stage geometry and exact screen-quad landing parameters for both
 * landscape 16:9 and portrait mobile viewports (unified 16:9 media canvas so poster,
 * `ambient_loop.webm`, `turn_segment.webm`, and push-in layers align with zero jump).
 */
export function computeStageLayout(
  viewportWidth: number,
  viewportHeight: number,
  isPortrait: boolean
): StageCameraLayout {
  const vw = Math.max(isPortrait ? 280 : 320, viewportWidth);
  const vh = Math.max(isPortrait ? 360 : 240, viewportHeight);
  const ratio = CANVAS_16X9_RATIO;
  const quadPct = SCREEN_QUAD_16X9;
  const originPct = SCREEN_CENTER_16X9;

  const stageWidth = isPortrait
    ? vw / PORTRAIT_VIDEO_SUBJECT_SPAN
    : Math.max(vw, vh * ratio);
  const stageHeight = stageWidth / ratio;
  const stageLeft = isPortrait
    ? (vw - stageWidth) * PORTRAIT_VIDEO_ANCHOR_X
    : (vw - stageWidth) / 2;
  const stageTop = isPortrait ? vh - stageHeight : (vh - stageHeight) / 2;
  const mediaObjectPosition = isPortrait
    ? PORTRAIT_MEDIA_OBJECT_POSITION
    : LANDSCAPE_MEDIA_OBJECT_POSITION;

  const originStagePx: Point2D = {
    x: (originPct.x / 100) * stageWidth,
    y: (originPct.y / 100) * stageHeight,
  };
  const originViewportPx: Point2D = {
    x: stageLeft + originStagePx.x,
    y: stageTop + originStagePx.y,
  };

  const quadStagePx = mapQuad(quadPct, (pt) => ({
    x: (pt.x / 100) * stageWidth,
    y: (pt.y / 100) * stageHeight,
  }));

  const quadViewportPx = mapQuad(quadStagePx, (pt) => ({
    x: stageLeft + pt.x,
    y: stageTop + pt.y,
  }));

  // Translate screen quad center dead-on to viewport center (vw/2, vh/2)
  const zoomTx = vw / 2 - originViewportPx.x;
  const zoomTy = vh / 2 - originViewportPx.y;

  const avgQuadH =
    (quadStagePx.bl.y - quadStagePx.tl.y + (quadStagePx.br.y - quadStagePx.tr.y)) / 2;
  const avgQuadW =
    (quadStagePx.tr.x - quadStagePx.tl.x + (quadStagePx.br.x - quadStagePx.bl.x)) / 2;

  const scaleToFillHeight = vh / Math.max(1, avgQuadH);
  const scaleToFillWidth = vw / Math.max(1, avgQuadW);

  // Scale scene enough to push CRT frame past vertical edges while keeping 2560x1440 crisp
  const sceneZoomScale = isPortrait
    ? Math.max(5.5, Math.min(10.5, Math.max(scaleToFillWidth, scaleToFillHeight) * 0.92))
    : Math.max(5.0, Math.min(7.2, scaleToFillHeight * 1.18));

  return {
    viewportWidth: vw,
    viewportHeight: vh,
    stageWidth,
    stageHeight,
    stageLeft,
    stageTop,
    originPct,
    originStagePx,
    originViewportPx,
    quadPct,
    quadStagePx,
    quadViewportPx,
    zoomTx,
    zoomTy,
    sceneZoomScale,
    mediaObjectPosition,
    isPortrait,
  };
}

export function computeLandscapeStageLayout(
  viewportWidth: number,
  viewportHeight: number
): StageCameraLayout {
  return computeStageLayout(viewportWidth, viewportHeight, false);
}

export function computePortraitStageLayout(
  viewportWidth: number,
  viewportHeight: number
): StageCameraLayout {
  return computeStageLayout(viewportWidth, viewportHeight, true);
}

export interface BrandLogoLayout {
  left: number;
  centerX: number;
  top: number;
  width: number;
  height: number;
}

export interface WallPhotoLayout {
  left: number;
  centerX: number;
  top: number;
  width: number;
  height: number;
  rotateDeg: number;
  visible: boolean;
}

export type WallGalleryArrangement = 'left-wall-stack' | 'upper-left-row' | 'portrait-pair';

export interface WallGalleryLayout {
  arrangement: WallGalleryArrangement;
  logo: BrandLogoLayout;
  photo: WallPhotoLayout;
}

/**
 * Places the Coco brand lockup and the framed Kuku+Koukou photo together on the left wall
 * inside `.login-stage-canvas` so both zoom & fade in lockstep with the room scene:
 * - Standard desktop landscape: stacked gallery on the left wall directly above the sofa
 *   and cleanly left of the desk lamp (never centered, never overlapping sofa/lamp/CRT).
 * - Narrow/short landscape (e.g. 4:3 or landscape mobile): upper-left lockup with framed photo
 *   beside it on the upper empty wall above the lamp & monitor.
 * - Portrait mobile (375x667 / 390x844 / 430x932): lockup anchored to upper-left empty wall,
 *   paired with a scaled framed photo to its right/lower-right above the lamp & characters.
 */
export function computeWallGalleryLayout(layout: StageCameraLayout): WallGalleryLayout {
  const vw = layout.viewportWidth;
  const vh = layout.viewportHeight;
  const sw = layout.stageWidth;
  const sh = layout.stageHeight;
  const visLeft = Math.max(0, -layout.stageLeft);
  const visRight = Math.min(sw, vw - layout.stageLeft);
  const visTop = Math.max(0, -layout.stageTop);

  if (layout.isPortrait) {
    // In portrait unified 16:9 mode, stageTop > 0 extends the upper wall above y=0 in stage coordinates.
    const portraitVisTop = -layout.stageTop;
    const upperWallSafeBottom = sh * 0.35;
    const availWallH = Math.max(96, upperWallSafeBottom - portraitVisTop);
    const padX = Math.max(16, vw * 0.048);

    const logoW = Math.max(132, Math.min(vw * 0.44, 184));
    const logoH = logoW / BRAND_LOCKUP_ASPECT;
    const logoLeft = visLeft + padX;
    const logoTop = portraitVisTop + Math.max(36, Math.min(132, availWallH * 0.22));

    const gap = Math.max(14, vw * 0.04);
    const maxPhotoW = visRight - padX - (logoLeft + logoW + gap);
    const photoW = Math.max(0, Math.min(maxPhotoW, vw * 0.34, 146));
    const photoH = photoW / FRAMED_PHOTO_ASPECT;
    const photoTop = Math.min(logoTop + logoH * 0.28, upperWallSafeBottom - photoH - 16);
    const photoLeft = visRight - padX - photoW;
    const photoVisible =
      photoW >= 88 && photoTop >= portraitVisTop + 8 && photoTop + photoH <= upperWallSafeBottom;

    return {
      arrangement: 'portrait-pair',
      logo: {
        left: logoLeft,
        centerX: logoLeft + logoW / 2,
        top: logoTop,
        width: logoW,
        height: logoH,
      },
      photo: {
        left: photoLeft,
        centerX: photoLeft + photoW / 2,
        top: photoTop,
        width: photoW,
        height: photoH,
        rotateDeg: 1.5,
        visible: photoVisible,
      },
    };
  }

  const marginX = Math.max(18, Math.min(48, vw * 0.032));
  const lampSafeRight = sw * 0.252;
  const sofaSafeBottom = sh * 0.515;
  const upperWallSafeBottom = sh * 0.365;

  const leftWallMinX = visLeft + marginX;
  const leftWallMaxX = lampSafeRight - Math.max(12, sw * 0.01);
  const leftWallW = leftWallMaxX - leftWallMinX;
  const leftWallTopMin = visTop + Math.max(18, Math.min(48, vh * 0.055));
  const leftWallH = sofaSafeBottom - leftWallTopMin;

  if (leftWallW >= 185 && leftWallH >= 200) {
    const centerX = leftWallMinX + leftWallW * 0.5;
    const logoW = Math.max(150, Math.min(leftWallW * 0.96, vw * 0.22, 340));
    const logoH = logoW / BRAND_LOCKUP_ASPECT;
    const gap = Math.max(14, Math.min(26, leftWallH * 0.065));
    const availPhotoH = Math.max(0, leftWallH - logoH - gap);

    const photoW = Math.max(
      0,
      Math.min(leftWallW * 0.84, availPhotoH * FRAMED_PHOTO_ASPECT, vw * 0.175, 290)
    );
    const photoH = photoW / FRAMED_PHOTO_ASPECT;
    const groupH = logoH + gap + photoH;

    const logoTop = leftWallTopMin + Math.max(0, (leftWallH - groupH) * 0.42);
    const logoLeft = centerX - logoW / 2;
    const photoTop = logoTop + logoH + gap;
    const photoLeft = centerX - photoW / 2;
    const photoVisible = photoW >= 100 && photoTop + photoH <= sofaSafeBottom;

    return {
      arrangement: 'left-wall-stack',
      logo: {
        left: logoLeft,
        centerX,
        top: logoTop,
        width: logoW,
        height: logoH,
      },
      photo: {
        left: photoLeft,
        centerX,
        top: photoTop,
        width: photoW,
        height: photoH,
        rotateDeg: 1.2,
        visible: photoVisible,
      },
    };
  }

  // Narrow or short landscape: keep logo in upper-left wall, pair framed photo to its right above lamp/CRT
  const availUpperH = Math.max(56, upperWallSafeBottom - visTop);
  const topPad = Math.max(14, Math.min(28, availUpperH * 0.16));
  const maxLogoH = Math.max(42, (availUpperH - topPad - 10) * 0.72);
  const logoW = Math.max(128, Math.min(vw * 0.26, 260, maxLogoH * BRAND_LOCKUP_ASPECT));
  const logoH = logoW / BRAND_LOCKUP_ASPECT;
  const logoLeft = visLeft + marginX;
  const logoTop = visTop + topPad;

  const gap = Math.max(16, vw * 0.025);
  const maxPhotoH = Math.max(0, availUpperH - topPad - 10);
  const photoW = Math.max(0, Math.min(vw * 0.16, 190, maxPhotoH * FRAMED_PHOTO_ASPECT));
  const photoH = photoW / FRAMED_PHOTO_ASPECT;
  const photoLeft = logoLeft + logoW + gap;
  const photoTop = Math.min(logoTop + 4, upperWallSafeBottom - photoH - 8);
  const photoVisible =
    photoW >= 84 &&
    photoLeft + photoW <= visLeft + vw * 0.62 &&
    photoTop >= visTop + 6 &&
    photoTop + photoH <= upperWallSafeBottom;

  return {
    arrangement: 'upper-left-row',
    logo: {
      left: logoLeft,
      centerX: logoLeft + logoW / 2,
      top: logoTop,
      width: logoW,
      height: logoH,
    },
    photo: {
      left: photoLeft,
      centerX: photoLeft + photoW / 2,
      top: photoTop,
      width: photoW,
      height: photoH,
      rotateDeg: 1.4,
      visible: photoVisible,
    },
  };
}

export function computeBrandLogoLayout(layout: StageCameraLayout): BrandLogoLayout {
  return computeWallGalleryLayout(layout).logo;
}

/**
 * Returns true when pressing Enter should immediately skip all remaining login animations
 * and snap cleanly into the focused terminal ready state (without submitting the form).
 */
export function shouldEnterSkipLoginAnimation(
  phase: LoginScenePhase,
  isStaticMode: boolean
): boolean {
  if (isStaticMode) return false;
  return (
    phase === 'ambient' ||
    phase === 'returning' ||
    phase === 'turn' ||
    phase === 'zoom' ||
    phase === 'boot'
  );
}

export function deriveLoginStageFlags(phase: LoginScenePhase, isStaticMode: boolean) {
  // Keep turn video opaque during zoom fade-out so ambient_loop never flashes through the 240ms crossfade
  const showTurnVideo = !isStaticMode && (phase === 'turn' || phase === 'zoom');
  const showVideoLayer = !isStaticMode && (phase === 'ambient' || phase === 'turn');
  const isZoomed =
    isStaticMode || phase === 'zoom' || phase === 'boot' || phase === 'ready' || phase === 'success';
  const screenGlowActive = !isStaticMode && (phase === 'zoom' || phase === 'returning' || phase === 'turn');
  const canClickScreen = !isStaticMode && (phase === 'ambient' || phase === 'returning');
  return {
    showTurnVideo,
    showVideoLayer,
    isZoomed,
    screenGlowActive,
    canClickScreen,
  };
}

/**
 * Detects browser support for VP9 WebM `<video>`.
 * Returns false when WebM/VP9 is unavailable (e.g., older Safari/WebKit)
 * so the login page degrades cleanly to poster + direct terminal.
 */
export function supportsWebmVideo(): boolean {
  if (typeof document === 'undefined' || typeof navigator === 'undefined') return false;
  try {
    const video = document.createElement('video');
    const vp9 = video.canPlayType('video/webm; codecs="vp9"');
    if (vp9 === 'probably' || vp9 === 'maybe') return true;
    const generic = video.canPlayType('video/webm');
    return generic === 'probably';
  } catch {
    return false;
  }
}

export type LoginVideoDeckMode = 'portrait-single-loop' | 'desktop-dual-crossfade';

/**
 * Selects the video decode topology for the current orientation:
 * - Portrait mobile uses single-video `<video loop>` for `ambient_loop.webm` + on-demand `turn_segment.webm`
 *   (max 2 `<video>` elements, 1 active steady-state decoder, never 3 concurrent decoders on mobile SoCs).
 * - Desktop landscape uses dual-video 0.6s crossfade loop + preloaded `turn_segment.webm`.
 */
export function getLoginVideoDeckMode(isPortraitMobile: boolean): LoginVideoDeckMode {
  return isPortraitMobile ? 'portrait-single-loop' : 'desktop-dual-crossfade';
}

export type VideoPlayErrorKind = 'aborted' | 'autoplay-blocked';

/**
 * Classifies an HTMLMediaElement.play() rejection:
 * - `AbortError` occurs when pause()/phase-change interrupts a pending play() and is benign.
 * - `NotAllowedError` (or any other rejection while ambient should play) indicates browser autoplay
 *   blocking (e.g. Android Chrome / Low Power Mode) -> keep poster visible and retry on user gesture.
 */
export function classifyVideoPlayError(err: unknown): VideoPlayErrorKind {
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name?: unknown }).name);
    if (name === 'AbortError') return 'aborted';
  }
  return 'autoplay-blocked';
}

export function isPortraitMobileViewport(width: number, height: number): boolean {
  return width < 768 && height > width;
}

const LOGIN_INTRO_SESSION_KEY = 'my_agent_login_intro_seen_v9';

export function hasSeenLoginIntroInSession(): boolean {
  try {
    return window.sessionStorage.getItem(LOGIN_INTRO_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function markLoginIntroSeenInSession(): void {
  try {
    window.sessionStorage.setItem(LOGIN_INTRO_SESSION_KEY, '1');
  } catch {
    // Ignore restricted WebView sessionStorage failures
  }
}

export function toHumanLoginError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/UNAUTHORIZED|Invalid Master Token|401/i.test(raw)) {
    return '口令不对，请再试一次';
  }
  if (/Failed to fetch|NetworkError|ECONNREFUSED|Load failed/i.test(raw)) {
    return '无法连接到服务端，请检查网络或 --options 中的节点地址';
  }
  if (/502|503|504/.test(raw)) {
    return '服务正在启动或暂不可用，请稍后再试';
  }
  return raw || '登录失败，请稍后重试';
}

export function preloadImageAsset(url: string, timeoutMs = 4500): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let settled = false;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Timeout loading ${url}`));
    }, timeoutMs);

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (ok) resolve();
      else reject(new Error(`Failed loading ${url}`));
    };

    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(
          () => finish(true),
          () => finish(img.naturalWidth > 0)
        );
      } else {
        finish(img.naturalWidth > 0);
      }
    };
    img.onerror = () => finish(false);
    img.src = url;
  });
}
