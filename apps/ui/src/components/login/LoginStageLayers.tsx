import { LOGIN_ASSET_URLS } from '../../lib/loginScene';

interface LoginStageLayersProps {
  posterUrl: string;
  posterFailed: boolean;
  onPosterError: () => void;
  isStaticMode: boolean;
  liveReady: boolean;
  isLit: boolean;
  screenGlowLit: boolean;
  isTurned: boolean;
  veilInstant: boolean;
}

/**
 * Stacked diorama layers inside `.login-stage-canvas` (identical 2560x1440 / 1440x2560 coordinate box):
 * - Poster-first base guarantees zero blank/white frame while WebPs decode
 * - Strict workorder layer order: L1 -> L2 -> L3 -> L4/L5 -> L6+L6b/L7
 * - Dark blackout veil fades out over 0-1s on full intro, while L2 lamp glow blooms out of dark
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
  veilInstant,
}: LoginStageLayersProps) {
  return (
    <>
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

      {!isStaticMode && (
        <>
          <div
            aria-hidden="true"
            data-live-ready={liveReady ? 'true' : 'false'}
            className="login-live-layers"
          >
            <img src={LOGIN_ASSET_URLS.l1Room} alt="" className="login-layer" />
            <img
              src={LOGIN_ASSET_URLS.l2LampGlow}
              alt=""
              data-lit={isLit ? 'true' : 'false'}
              className="login-layer login-glow-layer login-layer-lamp"
            />
            <img
              src={LOGIN_ASSET_URLS.l3ScreenGlow}
              alt=""
              data-lit={screenGlowLit ? 'true' : 'false'}
              className="login-layer login-glow-layer login-layer-screen-glow"
            />
            <img
              src={LOGIN_ASSET_URLS.l4KukuTyping}
              alt=""
              data-turned={isTurned ? 'true' : 'false'}
              className="login-layer login-char-layer login-layer-kuku-back"
            />
            <img
              src={LOGIN_ASSET_URLS.l5KukuTurn}
              alt=""
              data-turned={isTurned ? 'true' : 'false'}
              className="login-layer login-char-layer login-layer-kuku-turn"
            />
            <img
              src={LOGIN_ASSET_URLS.l6KoukouPlay}
              alt=""
              data-turned={isTurned ? 'true' : 'false'}
              className="login-layer login-char-layer login-layer-koukou-play"
            />
            <img
              src={LOGIN_ASSET_URLS.l6bYarn}
              alt=""
              data-turned={isTurned ? 'true' : 'false'}
              className="login-layer login-char-layer login-layer-yarn"
            />
            <img
              src={LOGIN_ASSET_URLS.l7KoukouLook}
              alt=""
              data-turned={isTurned ? 'true' : 'false'}
              className="login-layer login-char-layer login-layer-koukou-look"
            />
          </div>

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
