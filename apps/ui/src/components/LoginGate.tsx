import { type CSSProperties, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api, getStoredBaseUrl, setStoredBaseUrl } from '../lib/api';
import {
  computeLandscapeStageLayout,
  computePortraitStageLayout,
  deriveLoginStageFlags,
  DESKTOP_STAGE_LAYER_URLS,
  hasSeenLoginIntroInSession,
  isPortraitMobileViewport,
  LOGIN_ASSET_URLS,
  type LoginSceneVariant,
  markLoginIntroSeenInSession,
  preloadImageAsset,
  SCREEN_RECT_16X9,
  SCREEN_RECT_9X16,
  supportsWebmVp9Alpha,
  toHumanLoginError,
} from '../lib/loginScene';
import { usePrefersReducedMotion } from '../lib/mediaHooks';
import { isPasskeySupported, loginWithPasskey } from '../lib/webauthn';
import { LoginStageLayers } from './login/LoginStageLayers';
import { LoginTerminalScreen } from './login/LoginTerminalScreen';
import { useLoginCameraRig } from './login/useLoginCameraRig';
import { useLoginChoreography } from './login/useLoginChoreography';

interface LoginGateProps {
  onAuthenticated: () => void;
  exiting?: boolean;
}

/**
 * Login Plan A (2026-12-10 Revision) — Living Home + Over-the-Shoulder Dolly + Returnable Terminal:
 * - First visit lights the room and stays alive in `ambient` (VP9+alpha character loops).
 * - Clicking CRT or typing any key runs causal chain: 400ms turn -> 300ms pause -> 2.8s over-shoulder push-in.
 * - Clicking outside CRT, pressing Esc once landed, or 30s idle glides smoothly back to `ambient` without losing token.
 * - Same-session revisit keeps <= 1s short cut; reduced-motion / portrait / 404 drop cleanly to instant static mode.
 */
export function LoginGate({ onAuthenticated, exiting = false }: LoginGateProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));
  const [seenInSession] = useState(() => hasSeenLoginIntroInSession());
  const [vp9Supported] = useState(() => supportsWebmVp9Alpha());
  const [assetStatus, setAssetStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [posterFailed, setPosterFailed] = useState(false);
  const [kukuVideoFailed, setKukuVideoFailed] = useState(false);
  const [koukouVideoFailed, setKoukouVideoFailed] = useState(false);
  const [authSucceeded, setAuthSucceeded] = useState(exiting);

  // Preserved auth form state (100% identical semantics to previous LoginGate)
  const [token, setToken] = useState('');
  const [baseUrl, setBaseUrl] = useState(getStoredBaseUrl);
  const [showAdvanced, setShowAdvanced] = useState(() => Boolean(getStoredBaseUrl()));
  const [loading, setLoading] = useState(false);
  const [passkeyEnabled, setPasskeyEnabled] = useState(false);
  const [error, setError] = useState('');
  const [errorSeq, setErrorSeq] = useState(0);

  const tokenInputRef = useRef<HTMLInputElement>(null);
  const nodeUrlInputRef = useRef<HTMLInputElement>(null);
  const successTimerRef = useRef<number | null>(null);

  const isPortraitMobile = isPortraitMobileViewport(viewport.width, viewport.height);
  const isStaticMode = prefersReducedMotion || isPortraitMobile || assetStatus === 'failed';
  const variant: LoginSceneVariant = isStaticMode ? 'static' : seenInSession ? 'short' : 'full';
  const isInstant = isStaticMode || exiting;
  const liveReady = !isStaticMode && !exiting && assetStatus === 'ready';
  const useKukuVideo = !isStaticMode && vp9Supported && !kukuVideoFailed;
  const useKoukouVideo = !isStaticMode && vp9Supported && !koukouVideoFailed;

  const landscape = computeLandscapeStageLayout(viewport.width, viewport.height);
  const portrait = computePortraitStageLayout(viewport.width, viewport.height);

  const focusTokenInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      tokenInputRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const rig = useLoginCameraRig({ layout: landscape, isPortraitMobile, isInstant });

  const handleAppendTokenChar = useCallback((ch: string) => {
    setToken((prev) => `${prev}${ch}`);
    setError('');
  }, []);

  const handleBackspaceToken = useCallback(() => {
    setToken((prev) => prev.slice(0, -1));
  }, []);

  const { effectivePhase, bumpIdleActivity, clearTimers, triggerEnterLogin, triggerReturnToRoom } =
    useLoginChoreography({
      exiting,
      authSucceeded,
      isStaticMode,
      seenInSession,
      variant,
      loading,
      token,
      error,
      onAppendTokenChar: handleAppendTokenChar,
      onBackspaceToken: handleBackspaceToken,
      tokenInputRef,
      nodeUrlInputRef,
      focusTokenInput,
      progressRef: rig.progressRef,
      animateTo: rig.animateTo,
      snapTo: rig.snapTo,
    });

  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    markLoginIntroSeenInSession();
    if (!exiting) tokenInputRef.current?.focus({ preventScroll: true });
    return () => {
      if (successTimerRef.current !== null) window.clearTimeout(successTimerRef.current);
    };
  }, [exiting]);

  useEffect(() => {
    if (exiting || !isPasskeySupported()) return;
    let cancelled = false;
    api
      .passkeyStatus()
      .then((res) => {
        if (!cancelled) setPasskeyEnabled(res.enabled);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [exiting]);

  useEffect(() => {
    if (exiting || prefersReducedMotion || isPortraitMobile) return;
    let cancelled = false;
    Promise.all(DESKTOP_STAGE_LAYER_URLS.map((url) => preloadImageAsset(url)))
      .then(() => {
        if (!cancelled) setAssetStatus('ready');
      })
      .catch(() => {
        if (!cancelled) setAssetStatus('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [exiting, isPortraitMobile, prefersReducedMotion]);

  const finishAuthSuccess = useCallback(() => {
    clearTimers();
    setAuthSucceeded(true);
    const delayMs = prefersReducedMotion ? 0 : 260;
    if (delayMs === 0) {
      onAuthenticated();
      return;
    }
    successTimerRef.current = window.setTimeout(() => onAuthenticated(), delayMs);
  }, [clearTimers, onAuthenticated, prefersReducedMotion]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim() || loading || authSucceeded || exiting) return;
    bumpIdleActivity();
    setError('');
    setLoading(true);
    try {
      setStoredBaseUrl(baseUrl);
      await api.login(token.trim());
      finishAuthSuccess();
    } catch (err) {
      setError(toHumanLoginError(err));
      setErrorSeq((n) => n + 1);
      setToken('');
      focusTokenInput();
    } finally {
      setLoading(false);
    }
  };

  const handlePasskey = async () => {
    if (loading || authSucceeded || exiting) return;
    bumpIdleActivity();
    setError('');
    setLoading(true);
    try {
      setStoredBaseUrl(baseUrl);
      await loginWithPasskey();
      finishAuthSuccess();
    } catch (err) {
      setError(toHumanLoginError(err));
      setErrorSeq((n) => n + 1);
      focusTokenInput();
    } finally {
      setLoading(false);
    }
  };

  const isLocalDev =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

  const stageStyle: CSSProperties = isPortraitMobile
    ? { width: `${portrait.stageWidth}px`, height: `${portrait.stageHeight}px` }
    : { width: `${landscape.stageWidth}px`, height: `${landscape.stageHeight}px` };

  const { isLit, isTurned, isZoomed, screenGlowLit, ambientDriftActive } = deriveLoginStageFlags(
    effectivePhase,
    isStaticMode
  );

  const posterUrl = isPortraitMobile ? LOGIN_ASSET_URLS.poster9x16 : LOGIN_ASSET_URLS.poster16x9;
  const activeScreenRect = isPortraitMobile ? SCREEN_RECT_9X16 : SCREEN_RECT_16X9;
  const canClickCrt =
    !isStaticMode &&
    (effectivePhase === 'ambient' || effectivePhase === 'light' || effectivePhase === 'returning');

  return (
    <div
      data-login-scene="plan-a"
      data-login-phase={effectivePhase}
      data-login-variant={variant}
      data-login-orientation={isPortraitMobile ? 'portrait' : 'landscape'}
      data-login-live-ready={liveReady ? 'true' : 'false'}
      data-login-asset-status={assetStatus}
      data-login-kuku-media={useKukuVideo ? 'video' : 'static'}
      data-login-koukou-media={useKoukouVideo ? 'video' : 'static'}
      data-glow-blend="screen"
      data-handover={exiting ? 'exiting' : undefined}
      onClick={() => {
        if (effectivePhase === 'ready' && !isStaticMode && !loading && !authSucceeded) {
          triggerReturnToRoom();
        }
      }}
      className="login-cinema-root"
    >
      <div className="login-stage-viewport">
        <div
          ref={rig.stageRef}
          data-login-stage="true"
          data-phase={effectivePhase}
          data-variant={variant}
          data-orientation={isPortraitMobile ? 'portrait' : 'landscape'}
          data-instant={isInstant ? 'true' : undefined}
          className="login-stage-canvas"
          style={stageStyle}
        >
          <LoginStageLayers
            posterUrl={posterUrl}
            posterFailed={posterFailed}
            onPosterError={() => setPosterFailed(true)}
            isStaticMode={isStaticMode}
            liveReady={liveReady}
            isLit={isLit}
            screenGlowLit={screenGlowLit}
            isTurned={isTurned}
            ambientDriftActive={ambientDriftActive}
            cameraMoving={rig.cameraMoving}
            veilInstant={isInstant || variant === 'short'}
            canClickCrt={canClickCrt}
            onClickCrt={triggerEnterLogin}
            useKukuVideo={useKukuVideo}
            useKoukouVideo={useKoukouVideo}
            onKukuVideoError={() => setKukuVideoFailed(true)}
            onKoukouVideoError={() => setKoukouVideoFailed(true)}
            crtPlaneRef={rig.crtPlaneRef}
            dustPlaneRef={rig.dustPlaneRef}
            midPlaneRef={rig.midPlaneRef}
            fgPlaneRef={rig.fgPlaneRef}
            terminalSlot={
              <LoginTerminalScreen
                rect={activeScreenRect}
                phase={effectivePhase}
                instant={isInstant}
                token={token}
                onTokenChange={(next) => {
                  bumpIdleActivity();
                  if (
                    effectivePhase === 'dark' ||
                    effectivePhase === 'light' ||
                    effectivePhase === 'ambient' ||
                    effectivePhase === 'returning'
                  ) {
                    triggerEnterLogin();
                  }
                  setToken(next);
                  if (error) setError('');
                }}
                baseUrl={baseUrl}
                onBaseUrlChange={(next) => {
                  bumpIdleActivity();
                  setBaseUrl(next);
                }}
                showAdvanced={showAdvanced}
                onToggleAdvanced={() => {
                  bumpIdleActivity();
                  setShowAdvanced((v) => !v);
                }}
                loading={loading}
                error={error}
                errorSeq={errorSeq}
                passkeyEnabled={passkeyEnabled}
                isLocalDev={isLocalDev}
                tokenInputRef={tokenInputRef}
                nodeUrlInputRef={nodeUrlInputRef}
                onUserActivity={bumpIdleActivity}
                onSubmit={handleSubmit}
                onPasskey={() => void handlePasskey()}
              />
            }
          />
        </div>
      </div>

      {/* Subtle 2% neutral film grain + camera-coupled vignette */}
      <div aria-hidden="true" className="login-film-grain" />
      <div
        ref={rig.vignetteRef}
        aria-hidden="true"
        data-zoomed={isZoomed ? 'true' : 'false'}
        data-camera-moving={rig.cameraMoving ? 'true' : undefined}
        className="login-vignette"
      />
    </div>
  );
}
