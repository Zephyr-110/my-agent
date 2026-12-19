import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import {
  computeQuadClipPath,
  computeWallGalleryLayout,
  FRAMED_PHOTO_CLIP_QUAD,
  LOGIN_ASSET_URLS,
  LOGIN_BRAND_URLS,
  type LoginScenePhase,
  PORTRAIT_HIT_QUAD_16X9,
  type StageCameraLayout,
} from '../../lib/loginScene';
import { LoginVideoDeck } from './LoginVideoDeck';

interface LoginStageLayersProps {
  layout: StageCameraLayout;
  phase: LoginScenePhase;
  posterUrl: string;
  posterFailed: boolean;
  onPosterError: () => void;
  isStaticMode: boolean;
  isPortraitMobile: boolean;
  handoverEndpoint: boolean;
  showVideoLayer: boolean;
  showTurnVideo: boolean;
  skipInstant: boolean;
  screenGlowActive: boolean;
  canClickScreen: boolean;
  onClickScreen: () => void;
  onTurnPushReady: () => void;
  onVideoError: () => void;
  kukuLayerRef: RefObject<HTMLImageElement | null>;
  screenGlowRef: RefObject<HTMLDivElement | null>;
  brandLogoRef: RefObject<HTMLDivElement | null>;
}

/**
 * v9 login stage layers rendered inside `.login-stage-canvas` (unified 16:9 coordinate space,
 * origin pinned to screen quad center across desktop landscape & portrait mobile):
 * 1. Base poster (`poster_16x9.webp`) for instant first paint, autoplay-blocked fallback & degraded static mode.
 * 2. Crisp 2560x1440 static layers (`1_room_bg`, `fx_lamp_glow`, `2_midground`, `fx_screen_glow`,
 *    `5_koukou_yarn`, `4_kuku_turn`) revealed via crossfade the instant push-in begins.
 * 3. Unified video deck (`LoginVideoDeck`): dual crossfade on desktop, single-video loop on portrait mobile.
 * 4. Left-wall brand gallery (Coco lockup + framed Kuku & Koukou photo) inside the stage canvas
 *    so both zoom & fade in lockstep with the room scene (never floating separately).
 * 5. Exact slanted quadrilateral click hotspot on desktop; generous CRT+keyboard touch zone on portrait mobile.
 */
export function LoginStageLayers({
  layout,
  phase,
  posterUrl,
  posterFailed,
  onPosterError,
  isStaticMode,
  isPortraitMobile,
  handoverEndpoint,
  showVideoLayer,
  showTurnVideo,
  skipInstant,
  screenGlowActive,
  canClickScreen,
  onClickScreen,
  onTurnPushReady,
  onVideoError,
  kukuLayerRef,
  screenGlowRef,
  brandLogoRef,
}: LoginStageLayersProps) {
  const useAnimatedScene = !isStaticMode;
  const layers = useRef<HTMLDivElement>(null);
  const [layerState, setLayerState] = useState<'loading' | 'decoded' | 'ready'>(
    handoverEndpoint ? 'ready' : 'loading'
  );

  // Decode the mounted images once. A late decode must never swap the room
  // under a moving camera. The poster covers the whole shot on a cold entry.
  useEffect(() => {
    if (!layers.current || handoverEndpoint || layerState !== 'loading') return;
    let cancelled = false;
    const images = Array.from(layers.current.querySelectorAll('img'));
    void Promise.all(images.map(image => image.decode()))
      .then(() => { if (!cancelled) setLayerState('decoded'); })
      .catch(() => { /* Keep the poster if an optional layer fails. */ });
    return () => { cancelled = true; };
  }, [handoverEndpoint, layerState, useAnimatedScene]);

  if (layerState === 'decoded' && phase !== 'zoom' && phase !== 'returning' && phase !== 'success') {
    setLayerState('ready');
  }

  const originStyle: CSSProperties = {
    transformOrigin: `${layout.originPct.x.toFixed(3)}% ${layout.originPct.y.toFixed(3)}%`,
  };
  const wallGallery = computeWallGalleryLayout(layout);
  const framedPhotoClipPath = computeQuadClipPath(FRAMED_PHOTO_CLIP_QUAD);
  const hitQuad = isPortraitMobile ? PORTRAIT_HIT_QUAD_16X9 : layout.quadPct;

  return (
    <>
      <div className="login-scene-media">
        {/* Base poster: instant first paint, autoplay-blocked fallback & degraded static source */}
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

        {/* Crisp 2560x1440 layered static composition (revealed smoothly on push-in across desktop & mobile) */}
        {useAnimatedScene && (
          <div
            aria-hidden="true"
            ref={layers}
            data-layers-ready={layerState === 'ready' && (posterFailed || phase !== 'ambient') ? 'true' : 'false'}
            data-skip-instant={skipInstant ? 'true' : undefined}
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

        {/* Unified video deck: dual-video crossfade on desktop, single-video loop on portrait mobile */}
        {useAnimatedScene && !handoverEndpoint && (
          <LoginVideoDeck
            phase={phase}
            isPortraitMobile={isPortraitMobile}
            showVideoLayer={showVideoLayer}
            showTurnVideo={showTurnVideo}
            skipInstant={skipInstant}
            onTurnPushReady={onTurnPushReady}
            onVideoError={onVideoError}
          />
        )}
      </div>

      {/* Ambient left-wall gallery (Coco lockup + framed Kuku & Koukou photo): inside stage canvas so both scale & fade together */}
      {!isStaticMode && (
        <div
          ref={brandLogoRef}
          data-login-wall-gallery="true"
          data-gallery-arrangement={wallGallery.arrangement}
          aria-hidden="true"
          className="login-wall-gallery"
        >
          <div
            data-login-wall-brand="true"
            className="login-wall-brand"
            style={{
              left: `${wallGallery.logo.left.toFixed(1)}px`,
              top: `${wallGallery.logo.top.toFixed(1)}px`,
              width: `${wallGallery.logo.width.toFixed(1)}px`,
            }}
          >
            <div className="login-wall-brand-halo" />
            <img
              src={LOGIN_BRAND_URLS.lockup}
              alt="Coco"
              decoding="async"
              fetchPriority="high"
              className="login-wall-brand-img"
            />
          </div>

          {wallGallery.photo.visible && (
            <div
              data-login-wall-photo="true"
              className="login-wall-photo"
              style={{
                left: `${wallGallery.photo.left.toFixed(1)}px`,
                top: `${wallGallery.photo.top.toFixed(1)}px`,
                width: `${wallGallery.photo.width.toFixed(1)}px`,
                transform: `rotate(${wallGallery.photo.rotateDeg.toFixed(2)}deg)`,
              }}
            >
              <img
                src={LOGIN_BRAND_URLS.framedPhoto}
                alt=""
                decoding="async"
                className="login-wall-photo-img"
                style={{ clipPath: framedPhotoClipPath }}
              />
            </div>
          )}
        </div>
      )}

      {/* Click/tap hotspot: exact slanted CRT quad on desktop, generous monitor+keyboard zone on portrait mobile */}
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
          style={{ clipPath: computeQuadClipPath(hitQuad) }}
        />
      )}
    </>
  );
}
