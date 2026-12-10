import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef } from 'react';
import { LAMP_DUST_PARTICLES } from '../../lib/loginCamera';
import { LOGIN_ASSET_URLS, SCREEN_RECT_16X9 } from '../../lib/loginScene';

interface LoginStageLayersProps {
  posterUrl: string;
  posterFailed: boolean;
  onPosterError: () => void;
  isStaticMode: boolean;
  liveReady: boolean;
  isLit: boolean;
  screenGlowLit: boolean;
  isTurned: boolean;
  ambientDriftActive: boolean;
  cameraMoving: boolean;
  veilInstant: boolean;
  canClickCrt: boolean;
  onClickCrt: () => void;
  useKukuVideo: boolean;
  useKoukouVideo: boolean;
  onKukuVideoError: () => void;
  onKoukouVideoError: () => void;
  crtPlaneRef: RefObject<HTMLDivElement | null>;
  dustPlaneRef: RefObject<HTMLDivElement | null>;
  midPlaneRef: RefObject<HTMLDivElement | null>;
  fgPlaneRef: RefObject<HTMLDivElement | null>;
  terminalSlot: ReactNode;
}

/**
 * 4-plane diorama stage inside `.login-stage-canvas`:
 * 1) CRT Landing Plane (1.00x): L1 room, L2 lamp breath (8.2s), L3 CRT flicker (4.7s),
 *    interactive CRT hotspot, and embedded `LoginTerminalScreen` locked 1:1 in the exact same plane.
 * 2) Lamp-Cone Dust Plane (1.08x): 10 restrained warm motes bound inside the table-lamp light cone.
 * 3) Midground Plane (1.20x): L6 Koukou VP9+alpha loop (hiding v1 L6b yarn, zero CSS sway)
 *    or v1 static fallback (L6 + counter-period L6b yarn), crossfading 400ms to L7 look frame.
 * 4) Foreground Plane (1.52x): L4 Kuku v3 VP9+alpha typing loop (zero CSS breathing)
 *    or v1 static fallback (dual-period breathing), crossfading 400ms to L5 v3 turn frame.
 */
export function LoginStageLayers({
  posterUrl,
  posterFailed,
  onPosterError,
  isStaticMode,
  liveReady,
  isLit,
  screenGlowLit,
  isTurned,
  ambientDriftActive,
  cameraMoving,
  veilInstant,
  canClickCrt,
  onClickCrt,
  useKukuVideo,
  useKoukouVideo,
  onKukuVideoError,
  onKoukouVideoError,
  crtPlaneRef,
  dustPlaneRef,
  midPlaneRef,
  fgPlaneRef,
  terminalSlot,
}: LoginStageLayersProps) {
  const kukuVideoRef = useRef<HTMLVideoElement>(null);
  const koukouVideoRef = useRef<HTMLVideoElement>(null);

  // Play VP9 character loops while idle in room; pause cleanly after 400ms turn crossfade completes
  useEffect(() => {
    if (isStaticMode) return;
    const videos = [kukuVideoRef.current, koukouVideoRef.current].filter(
      (el): el is HTMLVideoElement => Boolean(el)
    );
    if (videos.length === 0) return;

    if (!isTurned) {
      for (const v of videos) {
        void v.play().catch(() => {});
      }
      return;
    }

    const pauseTimer = window.setTimeout(() => {
      for (const v of videos) v.pause();
    }, 440);
    return () => window.clearTimeout(pauseTimer);
  }, [isStaticMode, isTurned, useKukuVideo, useKoukouVideo]);

  const movingAttr = cameraMoving ? 'true' : undefined;
  const driftAttr = ambientDriftActive ? 'true' : 'false';

  return (
    <>
      {/* Plane 1: CRT Landing Plane (1.00x) — Poster + Room + Lamp/CRT Glow + Embedded Terminal */}
      <div
        ref={crtPlaneRef}
        data-depth-plane="crt"
        data-camera-moving={movingAttr}
        className="login-depth-plane login-depth-plane-crt"
      >
        {!posterFailed && (
          <img
            src={posterUrl}
            alt=""
            aria-hidden="true"
            decoding="async"
            fetchPriority="high"
            data-live-ready={liveReady ? 'true' : 'false'}
            onError={onPosterError}
            className="login-layer login-poster-layer"
          />
        )}

        <div
          data-drift-active={driftAttr}
          className="login-drift-wrap login-drift-bg"
        >
          {!isStaticMode && (
            <div
              data-live-ready={liveReady ? 'true' : 'false'}
              className="login-live-layers"
            >
              <img src={LOGIN_ASSET_URLS.l1Room} alt="" aria-hidden="true" className="login-layer" />
              <img
                src={LOGIN_ASSET_URLS.l2LampGlow}
                alt=""
                aria-hidden="true"
                data-lit={isLit ? 'true' : 'false'}
                className="login-layer login-glow-layer login-layer-lamp"
              />
              <img
                src={LOGIN_ASSET_URLS.l3ScreenGlow}
                alt=""
                aria-hidden="true"
                data-lit={screenGlowLit ? 'true' : 'false'}
                className="login-layer login-glow-layer login-layer-screen-glow"
              />

              {canClickCrt && (
                <button
                  type="button"
                  data-login-crt-hit="true"
                  aria-label="点击电脑屏幕进入登录终端"
                  title="点击电脑屏幕登录"
                  onClick={(e) => {
                    e.stopPropagation();
                    onClickCrt();
                  }}
                  className="login-crt-hit-zone"
                  style={{
                    left: `${SCREEN_RECT_16X9.x}%`,
                    top: `${SCREEN_RECT_16X9.y}%`,
                    width: `${SCREEN_RECT_16X9.w}%`,
                    height: `${SCREEN_RECT_16X9.h}%`,
                  }}
                />
              )}
            </div>
          )}

          {/* Single stable mount position so 404/static transitions never unmount or drop focus */}
          {terminalSlot}
        </div>
      </div>

      {!isStaticMode && (
        <>
          {/* Plane 2: Lamp-Cone Dust Plane (1.08x) — 10 warm motes inside lamp glow */}
          <div
            ref={dustPlaneRef}
            aria-hidden="true"
            data-depth-plane="dust"
            data-camera-moving={movingAttr}
            className="login-depth-plane login-depth-plane-dust"
          >
            <div data-live-ready={liveReady ? 'true' : 'false'} className="login-live-layers">
              <div data-lit={isLit ? 'true' : 'false'} className="login-dust-field">
                {LAMP_DUST_PARTICLES.map((p) => (
                  <span
                    key={p.id}
                    data-login-dust-mote="true"
                    className="login-dust-mote"
                    style={
                      {
                        left: `${p.leftPct}%`,
                        top: `${p.topPct}%`,
                        width: `${p.sizePx}px`,
                        height: `${p.sizePx}px`,
                        animationDuration: `${p.durationSec}s`,
                        animationDelay: `${p.delaySec}s`,
                        '--dust-dx': `${p.dxPx}px`,
                        '--dust-dy': `${p.dyPx}px`,
                        '--dust-peak': String(p.peakOpacity),
                      } as CSSProperties
                    }
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Plane 3: Midground Plane (1.20x) — Koukou on sofa (VP9+alpha video OR v1 static + yarn) */}
          <div
            ref={midPlaneRef}
            aria-hidden="true"
            data-depth-plane="mid"
            data-camera-moving={movingAttr}
            className="login-depth-plane login-depth-plane-mid"
          >
            <div data-live-ready={liveReady ? 'true' : 'false'} className="login-live-layers">
              <div data-drift-active={driftAttr} className="login-drift-wrap login-drift-mid">
                {useKoukouVideo ? (
                  <video
                    ref={koukouVideoRef}
                    src={LOGIN_ASSET_URLS.l6KoukouPlayVideo}
                    autoPlay
                    loop
                    muted
                    playsInline
                    preload="auto"
                    data-login-video="koukou"
                    data-turned={isTurned ? 'true' : 'false'}
                    onError={onKoukouVideoError}
                    className="login-layer login-char-layer login-layer-koukou-play"
                  />
                ) : (
                  <>
                    <img
                      src={LOGIN_ASSET_URLS.l6KoukouPlay}
                      alt=""
                      data-static-fallback="true"
                      data-turned={isTurned ? 'true' : 'false'}
                      className="login-layer login-char-layer login-layer-koukou-play"
                    />
                    <img
                      src={LOGIN_ASSET_URLS.l6bYarn}
                      alt=""
                      data-static-fallback="true"
                      data-turned={isTurned ? 'true' : 'false'}
                      className="login-layer login-char-layer login-layer-yarn"
                    />
                  </>
                )}

                <img
                  src={LOGIN_ASSET_URLS.l7KoukouLook}
                  alt=""
                  data-turned={isTurned ? 'true' : 'false'}
                  className="login-layer login-char-layer login-layer-koukou-look"
                />
              </div>
            </div>
          </div>

          {/* Plane 4: Foreground Plane (1.52x) — Kuku seated in front of desk (over-the-shoulder star) */}
          <div
            ref={fgPlaneRef}
            aria-hidden="true"
            data-depth-plane="fg"
            data-camera-moving={movingAttr}
            className="login-depth-plane login-depth-plane-fg"
          >
            <div data-live-ready={liveReady ? 'true' : 'false'} className="login-live-layers">
              <div data-drift-active={driftAttr} className="login-drift-wrap login-drift-fg">
                {useKukuVideo ? (
                  <video
                    ref={kukuVideoRef}
                    src={LOGIN_ASSET_URLS.l4KukuTypingVideo}
                    autoPlay
                    loop
                    muted
                    playsInline
                    preload="auto"
                    data-login-video="kuku"
                    data-turned={isTurned ? 'true' : 'false'}
                    onError={onKukuVideoError}
                    className="login-layer login-char-layer login-layer-kuku-back"
                  />
                ) : (
                  <img
                    src={LOGIN_ASSET_URLS.l4KukuTyping}
                    alt=""
                    data-static-fallback="true"
                    data-turned={isTurned ? 'true' : 'false'}
                    className="login-layer login-char-layer login-layer-kuku-back"
                  />
                )}

                <img
                  src={LOGIN_ASSET_URLS.l5KukuTurn}
                  alt=""
                  data-turned={isTurned ? 'true' : 'false'}
                  className="login-layer login-char-layer login-layer-kuku-turn"
                />
              </div>
            </div>
          </div>

          {/* 0-1s Lighting Blackout Veil + Lamp-First Warm Pulse */}
          <div
            aria-hidden="true"
            data-lit={isLit ? 'true' : 'false'}
            data-instant={veilInstant ? 'true' : undefined}
            className="login-black-veil"
          />
          <img
            src={LOGIN_ASSET_URLS.l2LampGlow}
            alt=""
            aria-hidden="true"
            data-lit={isLit && liveReady ? 'true' : 'false'}
            className="login-layer login-glow-layer login-layer-lamp-ignite"
          />
        </>
      )}
    </>
  );
}
