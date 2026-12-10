import { type CSSProperties, type RefObject, useEffect, useRef } from 'react';
import { LOGIN_TIMINGS } from '../../lib/loginCamera';
import {
  computeQuadClipPath,
  LOGIN_ASSET_URLS,
  type LoginScenePhase,
  type StageCameraLayout,
} from '../../lib/loginScene';

interface LoginStageLayersProps {
  layout: StageCameraLayout;
  phase: LoginScenePhase;
  posterUrl: string;
  posterFailed: boolean;
  onPosterError: () => void;
  isStaticMode: boolean;
  isPortraitMobile: boolean;
  layersReady: boolean;
  showVideoLayer: boolean;
  showTurnVideo: boolean;
  screenGlowActive: boolean;
  canClickScreen: boolean;
  onClickScreen: () => void;
  onTurnPushReady: () => void;
  onVideoError: () => void;
  kukuLayerRef: RefObject<HTMLImageElement | null>;
  screenGlowRef: RefObject<HTMLDivElement | null>;
}

/**
 * v9 login stage layers rendered inside `.login-stage-canvas` (origin pinned to screen quad center):
 * 1. Base poster (`poster_16x9.webp` or `poster_9x16.webp`) for instant first paint & portrait/static modes.
 * 2. Crisp 2560x1440 static layers (`1_room_bg`, `fx_lamp_glow`, `2_midground`, `fx_screen_glow`,
 *    `5_koukou_yarn`, `4_kuku_turn`) revealed via crossfade the instant push-in begins.
 * 3. Landscape video deck: dual `<video>` seamless 0.6s crossfade loop on `ambient_loop.webm` +
 *    `turn_segment.webm` (120ms crossfade on trigger, hands off to dolly push-in at ~4.5s) +
 *    bottom-right corner vignette covering faint watermark without cropping Koukou.
 * 4. Exact slanted quadrilateral click hit-zone (`clip-path: polygon(...)`).
 */
export function LoginStageLayers({
  layout,
  phase,
  posterUrl,
  posterFailed,
  onPosterError,
  isStaticMode,
  isPortraitMobile,
  layersReady,
  showVideoLayer,
  showTurnVideo,
  screenGlowActive,
  canClickScreen,
  onClickScreen,
  onTurnPushReady,
  onVideoError,
  kukuLayerRef,
  screenGlowRef,
}: LoginStageLayersProps) {
  const ambientARef = useRef<HTMLVideoElement>(null);
  const ambientBRef = useRef<HTMLVideoElement>(null);
  const turnVideoRef = useRef<HTMLVideoElement>(null);
  const activeAmbientIdxRef = useRef<0 | 1>(0);
  const turnTriggeredRef = useRef(false);

  const useDesktopVideo = !isStaticMode && !isPortraitMobile;

  // Dual-video 0.6s seamless crossfade loop for ambient_loop.webm
  useEffect(() => {
    if (!useDesktopVideo) return;
    const vidA = ambientARef.current;
    const vidB = ambientBRef.current;
    if (!vidA || !vidB) return;

    const videos: [HTMLVideoElement, HTMLVideoElement] = [vidA, vidB];
    const shouldPlayAmbient = phase === 'ambient' || phase === 'returning';

    if (!shouldPlayAmbient) {
      // Delay pausing slightly during turn crossfade so the 120ms handoff stays live
      const delayMs = phase === 'turn' ? LOGIN_TIMINGS.turnCrossfadeMs + 60 : 280;
      const pauseTimer = window.setTimeout(() => {
        vidA.pause();
        vidB.pause();
      }, delayMs);
      return () => window.clearTimeout(pauseTimer);
    }

    const activeIdx = activeAmbientIdxRef.current;
    const standbyIdx: 0 | 1 = activeIdx === 0 ? 1 : 0;
    const active = videos[activeIdx];
    const standby = videos[standbyIdx];

    active.style.zIndex = '1';
    active.style.opacity = '1';
    standby.style.zIndex = '2';
    standby.style.opacity = '0';
    standby.pause();
    if (standby.readyState >= 1) {
      try {
        standby.currentTime = 0;
      } catch {
        // Ignore seek before metadata ready
      }
    }

    void active.play().catch(() => {});

    let rafId = 0;
    const tick = () => {
      const curIdx = activeAmbientIdxRef.current;
      const nextIdx: 0 | 1 = curIdx === 0 ? 1 : 0;
      const cur = videos[curIdx];
      const next = videos[nextIdx];

      const dur =
        Number.isFinite(cur.duration) && cur.duration > 1.2
          ? cur.duration
          : LOGIN_TIMINGS.ambientLoopFallbackSec;
      const fadeSec = LOGIN_TIMINGS.ambientCrossfadeSec;
      const remaining = dur - cur.currentTime;

      if (remaining <= fadeSec) {
        if (next.paused) {
          try {
            next.currentTime = 0;
          } catch {
            // Ignore seek failure
          }
          void next.play().catch(() => {});
        }
        const alpha = Math.max(0, Math.min(1, 1 - remaining / fadeSec));
        next.style.zIndex = '2';
        next.style.opacity = alpha.toFixed(3);
      } else if (next.style.opacity !== '0') {
        next.style.opacity = '0';
      }

      if (cur.ended || remaining <= 0.04) {
        // Promote incoming video to active underneath; reset outgoing to standby
        activeAmbientIdxRef.current = nextIdx;
        next.style.zIndex = '1';
        next.style.opacity = '1';
        cur.pause();
        try {
          cur.currentTime = 0;
        } catch {
          // Ignore seek failure
        }
        cur.style.zIndex = '2';
        cur.style.opacity = '0';
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [phase, useDesktopVideo]);

  // Turn segment video: 120ms fade-in on trigger, hand off to dolly push-in at ~4.5s (after paw touch)
  useEffect(() => {
    if (!useDesktopVideo) return;
    const turnEl = turnVideoRef.current;
    if (!turnEl) return;

    if (phase !== 'turn') {
      turnTriggeredRef.current = false;
      const pauseTimer = window.setTimeout(() => {
        turnEl.pause();
        if (turnEl.readyState >= 1) {
          try {
            turnEl.currentTime = 0;
          } catch {
            // Ignore seek failure
          }
        }
      }, LOGIN_TIMINGS.videoToStaticCrossfadeMs + 80);
      return () => window.clearTimeout(pauseTimer);
    }

    turnTriggeredRef.current = false;
    try {
      turnEl.currentTime = 0;
    } catch {
      // Ignore seek failure before metadata
    }

    const triggerPushOnce = () => {
      if (turnTriggeredRef.current) return;
      turnTriggeredRef.current = true;
      onTurnPushReady();
    };

    void turnEl.play().catch(() => {
      // If turn video cannot play, immediately proceed to crisp layered dolly push-in
      triggerPushOnce();
    });

    let rafId = 0;
    const watchTurnProgress = () => {
      if (
        turnEl.ended ||
        turnEl.currentTime >= LOGIN_TIMINGS.turnPushTriggerSec
      ) {
        triggerPushOnce();
        return;
      }
      rafId = window.requestAnimationFrame(watchTurnProgress);
    };
    rafId = window.requestAnimationFrame(watchTurnProgress);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [onTurnPushReady, phase, useDesktopVideo]);

  const originStyle: CSSProperties = {
    transformOrigin: `${layout.originPct.x.toFixed(3)}% ${layout.originPct.y.toFixed(3)}%`,
  };

  return (
    <>
      {/* Base poster: instant first paint & portrait/static source */}
      {!posterFailed && (
        <img
          src={posterUrl}
          alt=""
          aria-hidden="true"
          decoding="async"
          fetchPriority="high"
          onError={onPosterError}
          className="login-layer login-poster-layer"
        />
      )}

      {/* Landscape crisp 2560x1440 layered static composition (revealed smoothly on push-in) */}
      {useDesktopVideo && (
        <div
          aria-hidden="true"
          data-layers-ready={layersReady ? 'true' : 'false'}
          className="login-static-layers"
        >
          <img src={LOGIN_ASSET_URLS.roomBg} alt="" className="login-layer login-z-room" />
          <img
            src={LOGIN_ASSET_URLS.fxLampGlow}
            alt=""
            className="login-layer login-glow-layer login-z-lamp"
          />
          <img src={LOGIN_ASSET_URLS.midground} alt="" className="login-layer login-z-midground" />
          <div
            ref={screenGlowRef}
            data-glow-active={screenGlowActive ? 'true' : 'false'}
            className="login-screen-glow-wrap login-z-screen-glow"
            style={originStyle}
          >
            <img
              src={LOGIN_ASSET_URLS.fxScreenGlow}
              alt=""
              className="login-layer login-glow-layer"
            />
          </div>
          <img src={LOGIN_ASSET_URLS.koukouYarn} alt="" className="login-layer login-z-koukou" />
          <img
            ref={kukuLayerRef}
            src={LOGIN_ASSET_URLS.kukuTurn}
            alt=""
            className="login-layer login-z-kuku"
            style={originStyle}
          />
        </div>
      )}

      {/* Portrait 9:16 synchronous screen glow wrapper */}
      {!isStaticMode && isPortraitMobile && (
        <div
          ref={screenGlowRef}
          aria-hidden="true"
          data-glow-active={screenGlowActive ? 'true' : 'false'}
          className="login-screen-glow-wrap login-portrait-glow login-z-screen-glow"
          style={originStyle}
        />
      )}

      {/* Desktop landscape video deck: crossfades out over 240ms as soon as dolly push-in begins */}
      {useDesktopVideo && (
        <div
          aria-hidden="true"
          data-video-active={showVideoLayer ? 'true' : 'false'}
          className="login-video-deck"
        >
          <video
            ref={ambientARef}
            src={LOGIN_ASSET_URLS.ambientLoopVideo}
            muted
            playsInline
            preload="auto"
            data-login-video="ambient-a"
            onError={onVideoError}
            className="login-layer login-video-ambient"
          />
          <video
            ref={ambientBRef}
            src={LOGIN_ASSET_URLS.ambientLoopVideo}
            muted
            playsInline
            preload="auto"
            data-login-video="ambient-b"
            onError={onVideoError}
            className="login-layer login-video-ambient"
          />
          <video
            ref={turnVideoRef}
            src={LOGIN_ASSET_URLS.turnSegmentVideo}
            muted
            playsInline
            preload="auto"
            data-login-video="turn"
            data-turn-visible={showTurnVideo ? 'true' : 'false'}
            onError={() => {
              if (phase === 'turn') onTurnPushReady();
            }}
            className="login-layer login-video-turn"
          />
          {/* Targeted bottom-right vignette masks faint video watermark without cropping Koukou */}
          <div className="login-watermark-vignette" />
        </div>
      )}

      {/* Exact slanted screen quadrilateral click hotspot */}
      {canClickScreen && (
        <button
          type="button"
          data-login-crt-hit="true"
          aria-label="点击电脑屏幕进入登录终端"
          title="点击电脑屏幕进入登录终端"
          onClick={(e) => {
            e.stopPropagation();
            onClickScreen();
          }}
          className="login-crt-hit-zone"
          style={{ clipPath: computeQuadClipPath(layout.quadPct) }}
        />
      )}
    </>
  );
}
