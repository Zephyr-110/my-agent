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
 * Computes fullscreen cover stage geometry and exact screen-quad landing parameters
 * for both landscape 16:9 and portrait 9:16 viewports.
 */
export function computeStageLayout(
  viewportWidth: number,
  viewportHeight: number,
  isPortrait: boolean
): StageCameraLayout {
  const vw = Math.max(isPortrait ? 280 : 320, viewportWidth);
  const vh = Math.max(isPortrait ? 360 : 240, viewportHeight);
  const ratio = isPortrait ? CANVAS_9X16_RATIO : CANVAS_16X9_RATIO;
  const quadPct = isPortrait ? SCREEN_QUAD_9X16 : SCREEN_QUAD_16X9;
  const originPct = isPortrait ? SCREEN_CENTER_9X16 : SCREEN_CENTER_16X9;

  const stageWidth = isPortrait ? Math.max(vw, vh * ratio) : Math.max(vw, vh * ratio);
  const stageHeight = stageWidth / ratio;
  const stageLeft = (vw - stageWidth) / 2;
  const stageTop = (vh - stageHeight) / 2;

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
    ? Math.max(4.5, Math.min(7.5, Math.max(scaleToFillWidth, scaleToFillHeight) * 1.05))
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
