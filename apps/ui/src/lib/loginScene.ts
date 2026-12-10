export interface PercentRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Frozen geometry measured by Hark on v1 assets (DO NOT alter numbers or crop assets):
 * - 16:9 landscape canvas (2560x1440): CRT inner screen rect + zoom origin (50.10%, 30.92%)
 * - 9:16 portrait poster (1440x2560): CRT inner screen rect
 */
export const CANVAS_16X9_RATIO = 2560 / 1440;
export const CANVAS_9X16_RATIO = 1440 / 2560;

export const SCREEN_RECT_16X9: PercentRect = {
  x: 35.83,
  y: 9.44,
  w: 28.54,
  h: 42.96,
};

export const SCREEN_CENTER_16X9 = {
  x: 50.1,
  y: 30.92,
} as const;

export const SCREEN_RECT_9X16: PercentRect = {
  x: 18.29,
  y: 19.01,
  w: 63.43,
  h: 30.21,
};

export const TARGET_HEIGHT_ZOOM_SCALE = 2.33;
export const PRE_PUSH_ZOOM_SCALE = 1.06;

export const LOGIN_ASSET_URLS = {
  poster16x9: '/login-scene/poster_16x9.webp',
  poster9x16: '/login-scene/poster_9x16.webp',
  l1Room: '/login-scene/L1_room.webp',
  l2LampGlow: '/login-scene/L2_lamp_glow.webp',
  l3ScreenGlow: '/login-scene/L3_screen_glow.webp',
  l4KukuTyping: '/login-scene/L4_kuku_typing.webp',
  l5KukuTurn: '/login-scene/L5_kuku_turn.webp',
  l6KoukouPlay: '/login-scene/L6_koukou_play.webp',
  l6bYarn: '/login-scene/L6b_yarn.webp',
  l7KoukouLook: '/login-scene/L7_koukou_look.webp',
} as const;

export const DESKTOP_STAGE_LAYER_URLS: readonly string[] = [
  LOGIN_ASSET_URLS.l1Room,
  LOGIN_ASSET_URLS.l2LampGlow,
  LOGIN_ASSET_URLS.l3ScreenGlow,
  LOGIN_ASSET_URLS.l4KukuTyping,
  LOGIN_ASSET_URLS.l5KukuTurn,
  LOGIN_ASSET_URLS.l6KoukouPlay,
  LOGIN_ASSET_URLS.l6bYarn,
  LOGIN_ASSET_URLS.l7KoukouLook,
];

export type LoginScenePhase =
  | 'dark'
  | 'light'
  | 'ambient'
  | 'turn'
  | 'zoom'
  | 'boot'
  | 'ready'
  | 'success';

export type LoginSceneVariant = 'full' | 'short' | 'static';

export interface StageCameraLayout {
  stageWidth: number;
  stageHeight: number;
  turnTx: number;
  turnTy: number;
  turnScale: number;
  zoomTx: number;
  zoomTy: number;
  zoomScale: number;
}

/**
 * Computes exact 16:9 cover box dimensions and camera transforms so that:
 * - All layered images & the embedded CRT screen DOM share one exact coordinate space.
 * - During `zoom` / `ready`, screen center (50.10%, 30.92%) translates cleanly to viewport center
 *   and scales up to ~2.33x (clamped safely on ultrawide/narrow viewports so the CRT screen never clips).
 */
export function computeLandscapeStageLayout(
  viewportWidth: number,
  viewportHeight: number
): StageCameraLayout {
  const vw = Math.max(320, viewportWidth);
  const vh = Math.max(240, viewportHeight);
  const stageWidth = Math.max(vw, vh * CANVAS_16X9_RATIO);
  const stageHeight = stageWidth / CANVAS_16X9_RATIO;

  // Offset required to move screen center (50.10%, 30.92%) to stage/viewport center (50%, 50%)
  const centerShiftX = (0.5 - SCREEN_CENTER_16X9.x / 100) * stageWidth;
  const centerShiftY = (0.5 - SCREEN_CENTER_16X9.y / 100) * stageHeight;

  const screenBaseW = (SCREEN_RECT_16X9.w / 100) * stageWidth;
  const screenBaseH = (SCREEN_RECT_16X9.h / 100) * stageHeight;

  // Target ~2.33x height fill while guaranteeing CRT inner area stays inside viewport with bezel breathing room
  const maxByHeight = (vh * 0.985) / screenBaseH;
  const maxByWidth = (vw * 0.92) / screenBaseW;
  const zoomScale = Math.max(1, Math.min(TARGET_HEIGHT_ZOOM_SCALE, maxByHeight, maxByWidth));

  // Subtle lean-in during character turn (1 -> 1.06) while keeping both Kuku & Koukou cleanly framed
  const turnScale = Math.min(PRE_PUSH_ZOOM_SCALE, zoomScale);
  const turnBlend = 0.16;

  return {
    stageWidth,
    stageHeight,
    turnTx: centerShiftX * turnBlend,
    turnTy: centerShiftY * turnBlend,
    turnScale,
    zoomTx: centerShiftX,
    zoomTy: centerShiftY,
    zoomScale,
  };
}

/**
 * Computes exact 9:16 cover box dimensions for portrait mobile (<768px & portrait)
 * so poster_9x16 and its frozen CRT screen rectangle stay locked in one coordinate space.
 */
export function computePortraitStageLayout(
  viewportWidth: number,
  viewportHeight: number
): { stageWidth: number; stageHeight: number; screenPixelW: number; screenPixelH: number } {
  const vw = Math.max(280, viewportWidth);
  const vh = Math.max(360, viewportHeight);
  const stageHeight = Math.max(vh, vw / CANVAS_9X16_RATIO);
  const stageWidth = stageHeight * CANVAS_9X16_RATIO;
  return {
    stageWidth,
    stageHeight,
    screenPixelW: (SCREEN_RECT_9X16.w / 100) * stageWidth,
    screenPixelH: (SCREEN_RECT_9X16.h / 100) * stageHeight,
  };
}

export function deriveLoginStageFlags(phase: LoginScenePhase, isStaticMode: boolean) {
  const isLit = isStaticMode || phase !== 'dark';
  const isTurned =
    isStaticMode || phase === 'turn' || phase === 'zoom' || phase === 'boot' || phase === 'ready' || phase === 'success';
  const isZoomed =
    isStaticMode || phase === 'zoom' || phase === 'boot' || phase === 'ready' || phase === 'success';
  const screenGlowLit = isZoomed || phase === 'ambient' || phase === 'turn';
  return { isLit, isTurned, isZoomed, screenGlowLit };
}

export function isPortraitMobileViewport(width: number, height: number): boolean {
  return width < 768 && height > width;
}

const LOGIN_INTRO_SESSION_KEY = 'my_agent_login_intro_seen_v1';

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
