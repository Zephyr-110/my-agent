import { platform } from '../platform/index.ts';
import { type CSSProperties, type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { api, getBaseUrlOverride, setStoredBaseUrl } from '../lib/api';
import {
  computeStageLayout,
  deriveLoginStageFlags,
  DESKTOP_STAGE_LAYER_URLS,
  hasSeenLoginIntroInSession,
  LOGIN_ASSET_URLS,
  type LoginSceneVariant,
  markLoginIntroSeenInSession,
  preloadImageAsset,
  supportsWebmVideo,
  toHumanLoginError,
} from '../lib/loginScene';
import {
  LOGIN_HANDOVER_TIMINGS,
  type LoginTargetPersona,
  parseLoginCloseupPreviewParam,
} from '../lib/loginHandover';
import { usePrefersReducedMotion } from '../lib/mediaHooks';
import { accountLoginError, type AccountRole } from '../lib/tenant';
import { isPasskeySupported, loginWithPasskey } from '../lib/webauthn';
import { LoginStageLayers } from './login/LoginStageLayers';
import { LoginTerminalScreen, type LoginMode } from './login/LoginTerminalScreen';
import { useLoginCameraRig } from './login/useLoginCameraRig';
import { useLoginChoreography } from './login/useLoginChoreography';
import { useLoginVisualViewport } from './login/useLoginVisualViewport';

interface LoginGateProps {
  onAuthenticated: (role: AccountRole) => void;
  sessionNotice?: string;
  exiting?: boolean;
  targetPersona?: LoginTargetPersona;
}

/**
 * Login Scene v9 (Animated Short-Fur Kuku & Koukou) + Homography Dolly into Fullscreen Terminal:
 * - Ambient: `ambient_loop.webm` cover playback with 0.6s dual-video crossfade loop + bottom-right vignette.
 * - Trigger: clicking slanted CRT quad or typing any key crossfades (120ms) into `turn_segment.webm`.
 * - Dolly Push-in: at ~4.5s (after paw touches screen), 2.8s cubic-bezier(0.16,1,0.3,1) push-in
 *   crossfades video -> crisp 2560x1440 layered scene, slides Kuku right out of frame, expands
 *   `fx_screen_glow`, and straightens the terminal `matrix3d` homography into fullscreen login.
 * - Return: Esc, clicking outside terminal console, or 30s idle glides smoothly back (2.4s), preserving token.
 * - Degraded mode: prefers-reduced-motion, video failure, or non-WebM Safari -> poster + direct terminal.
 */
export function LoginGate({
  onAuthenticated,
  sessionNotice,
  exiting = false,
  targetPersona = 'main',
}: LoginGateProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const viewport = useLoginVisualViewport();
  const [previewCloseup] = useState<LoginTargetPersona | null>(() =>
    typeof window !== 'undefined' ? parseLoginCloseupPreviewParam(window.location.search) : null
  );
  const resolvedPersona: LoginTargetPersona = previewCloseup ?? targetPersona;
  const isCloseupEndpointMode = Boolean(previewCloseup) || exiting;
  const [seenInSession] = useState(() => hasSeenLoginIntroInSession());
  const [webmSupported] = useState(() => supportsWebmVideo());
  const [layersReady, setLayersReady] = useState(isCloseupEndpointMode);
  const [failedPosterUrl, setFailedPosterUrl] = useState<string | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const [authSucceeded, setAuthSucceeded] = useState(isCloseupEndpointMode);
  const [mode, setMode] = useState<LoginMode>('owner');

  // Preserved auth form state (100% identical semantics to previous LoginGate)
  const [token, setToken] = useState('');
  const [baseUrl, setBaseUrl] = useState(getBaseUrlOverride);
  const [showAdvanced, setShowAdvanced] = useState(() => Boolean(getBaseUrlOverride()));
  const [loading, setLoading] = useState(false);
  const [passkeyEnabled, setPasskeyEnabled] = useState(false);
  const [error, setError] = useState('');
  const [errorSeq, setErrorSeq] = useState(0);

  const tokenInputRef = useRef<HTMLInputElement>(null);
  const nodeUrlInputRef = useRef<HTMLInputElement>(null);
  const successTimerRef = useRef<number | null>(null);

  const isPortraitMobile = viewport.isPortraitMobile;
  const isStaticMode =
    !isCloseupEndpointMode && (prefersReducedMotion || !webmSupported || videoFailed);
  const variant: LoginSceneVariant = isStaticMode ? 'static' : seenInSession ? 'short' : 'full';
  const isInstant = isStaticMode || isCloseupEndpointMode;

  const layout = computeStageLayout(viewport.layoutWidth, viewport.layoutHeight, isPortraitMobile);

  const focusTokenInput = useCallback(() => {
    if (!platform.allowsAutoFocus) return;
    window.requestAnimationFrame(() => {
      tokenInputRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const rig = useLoginCameraRig({
    layout,
    isStaticMode,
    isInstant,
    handoverEndpointPersona: isCloseupEndpointMode ? resolvedPersona : null,
  });

  const handleAppendTokenChar = useCallback((ch: string) => {
    setToken((prev) => `${prev}${ch}`);
    setError('');
  }, []);

  const handleBackspaceToken = useCallback(() => {
    setToken((prev) => prev.slice(0, -1));
  }, []);

  const {
    effectivePhase,
    skippedToReady,
    bumpIdleActivity,
    clearTimers,
    triggerEnterLogin,
    triggerReturnToRoom,
    skipToTerminalReady,
    notifyTurnPushReady,
  } = useLoginChoreography({
    exiting: isCloseupEndpointMode,
    authSucceeded,
    isStaticMode,
    seenInSession,
    variant,
    loading,
    captureTokenKeys: mode === 'owner',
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

  // Unified 16:9 poster matches ambient_loop.webm & turn_segment.webm pixel-for-pixel across landscape & portrait
  const posterUrl = LOGIN_ASSET_URLS.poster16x9;
  const posterFailed = failedPosterUrl === posterUrl;

  useEffect(() => {
    if (sessionNotice && !isStaticMode && !exiting) skipToTerminalReady();
  }, [exiting, isStaticMode, sessionNotice, skipToTerminalReady]);

  useEffect(() => {
    markLoginIntroSeenInSession();
    if (!exiting && platform.allowsAutoFocus) tokenInputRef.current?.focus({ preventScroll: true });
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

  // Preload crisp 2560x1440 layered assets lazily so initial poster + entry CTA paint uncontested
  useEffect(() => {
    if (isStaticMode || layersReady) return;
    let cancelled = false;
    const startPreload = () => {
      void Promise.all(DESKTOP_STAGE_LAYER_URLS.map((url) => preloadImageAsset(url)))
        .then(() => {
          if (!cancelled) setLayersReady(true);
        })
        .catch(() => {
          // Poster remains underneath even if an optional layer fails
        });
    };
    if (effectivePhase !== 'ambient') {
      startPreload();
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setTimeout(startPreload, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [effectivePhase, isStaticMode, layersReady]);

  const finishAuthSuccess = useCallback((role: AccountRole) => {
    clearTimers();
    setAuthSucceeded(true);
    if (prefersReducedMotion || isStaticMode) {
      onAuthenticated(role);
      return;
    }
    rig.animateHandover(role === 'user' ? 'pet' : resolvedPersona, LOGIN_HANDOVER_TIMINGS.dollyDurationMs, () => {
      successTimerRef.current = window.setTimeout(
        () => onAuthenticated(role),
        LOGIN_HANDOVER_TIMINGS.settleHoldMs
      );
    });
  }, [clearTimers, isStaticMode, onAuthenticated, prefersReducedMotion, resolvedPersona, rig]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (effectivePhase !== 'ready' || loading || authSucceeded || exiting) return;
    if (mode === 'owner' && !token.trim()) return;
    const form = new FormData(e.currentTarget as HTMLFormElement);
    bumpIdleActivity();
    setError('');
    setLoading(true);
    try {
      setStoredBaseUrl(baseUrl);
      if (mode === 'owner') {
        await api.login(token.trim());
        finishAuthSuccess('owner');
      } else {
        const credentials = { username: String(form.get('username')).trim(), password: String(form.get('password')) };
        if (mode === 'register') await api.register({ ...credentials, invite_code: String(form.get('invite_code')).trim() });
        else await api.loginUser(credentials);
        finishAuthSuccess('user');
      }
    } catch (err) {
      setError(mode === 'owner' ? toHumanLoginError(err) : accountLoginError(err, mode === 'register'));
      if (mode === 'owner') {
        setErrorSeq((n) => n + 1);
        setToken('');
        focusTokenInput();
      }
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
      finishAuthSuccess('owner');
    } catch (err) {
      setError(toHumanLoginError(err));
      setErrorSeq((n) => n + 1);
      focusTokenInput();
    } finally {
      setLoading(false);
    }
  };


  const stageStyle = {
    left: `${layout.stageLeft.toFixed(2)}px`,
    top: `${layout.stageTop.toFixed(2)}px`,
    width: `${layout.stageWidth}px`,
    height: `${layout.stageHeight}px`,
    transformOrigin: `${layout.originPct.x.toFixed(3)}% ${layout.originPct.y.toFixed(3)}%`,
    '--login-media-object-position': layout.mediaObjectPosition,
  } as CSSProperties;

  const rootViewportStyle = {
    '--login-vvh': `${viewport.visualHeight}px`,
    '--login-vvt': `${viewport.visualOffsetTop}px`,
  } as CSSProperties;

  const { showTurnVideo, showVideoLayer, isZoomed, screenGlowActive, canClickScreen } =
    deriveLoginStageFlags(effectivePhase, isStaticMode);

  const terminalInstant = isInstant || skippedToReady;
  const terminalLanded =
    isStaticMode ||
    effectivePhase === 'boot' ||
    effectivePhase === 'ready' ||
    effectivePhase === 'success';

  return (
    <div
      data-login-scene="v9"
      data-login-phase={effectivePhase}
      data-login-target-persona={resolvedPersona}
      data-login-handover-endpoint={isCloseupEndpointMode ? 'true' : undefined}
      data-login-variant={variant}
      data-login-orientation={isPortraitMobile ? 'portrait' : 'landscape'}
      data-login-static-mode={isStaticMode ? 'true' : 'false'}
      data-login-webm={webmSupported ? 'supported' : 'unsupported'}
      data-login-skipped={skippedToReady ? 'true' : undefined}
      data-handover={exiting ? 'exiting' : undefined}
      style={rootViewportStyle}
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
          data-camera-moving={rig.cameraMoving ? 'true' : undefined}
          data-instant={terminalInstant ? 'true' : undefined}
          className="login-stage-canvas"
          style={stageStyle}
        >
          <LoginStageLayers
            layout={layout}
            phase={effectivePhase}
            posterUrl={posterUrl}
            posterFailed={posterFailed}
            onPosterError={() => setFailedPosterUrl(posterUrl)}
            isStaticMode={isStaticMode}
            isPortraitMobile={isPortraitMobile}
            layersReady={layersReady}
            showVideoLayer={showVideoLayer}
            showTurnVideo={showTurnVideo}
            skipInstant={skippedToReady}
            screenGlowActive={screenGlowActive}
            canClickScreen={canClickScreen}
            onClickScreen={triggerEnterLogin}
            onTurnPushReady={notifyTurnPushReady}
            onVideoError={() => setVideoFailed(true)}
            kukuLayerRef={rig.kukuLayerRef}
            screenGlowRef={rig.screenGlowRef}
            brandLogoRef={rig.brandLogoRef}
          />
        </div>
      </div>

      {/* Subtle standby prompt mapped onto the exact slanted CRT screen homography plane */}
      {!isStaticMode && !isCloseupEndpointMode && (
        <div
          ref={rig.crtIdleHintRef}
          aria-hidden="true"
          data-login-crt-idle-hint="true"
          data-visible={canClickScreen ? 'true' : 'false'}
          className="login-crt-idle-plane"
        >
          <div className="login-crt-idle-prompt">
            <span className="login-crt-idle-line">&gt; CLICK SCREEN</span>
            <span className="login-crt-idle-sub">
              PRESS ANY KEY
              <span className="login-crt-idle-cursor" />
            </span>
          </div>
        </div>
      )}

      {/* Desktop/landscape top-right translucent ghost actions (never overlap photo/characters) */}
      {canClickScreen && !isCloseupEndpointMode && !authSucceeded && !isPortraitMobile && (
        <div className="login-top-right-actions">
          {!platform.isNative && (
            <a
              href="/downloads/coco.apk"
              download="coco.apk"
              data-login-apk-download="true"
              onClick={(e) => e.stopPropagation()}
              className="login-ghost-download-btn"
            >
              <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0 opacity-80" />
              <span>安卓版下载</span>
            </a>
          )}
          <button
            type="button"
            data-login-ghost-enter="true"
            onClick={(e) => {
              e.stopPropagation();
              triggerEnterLogin();
            }}
            className="login-ghost-enter-btn"
          >
            <span className="login-ghost-enter-primary">进入终端</span>
            <span aria-hidden="true" className="login-ghost-enter-sep">·</span>
            <span className="login-ghost-enter-sub">登录 / 邀请注册</span>
          </button>
        </div>
      )}

      {/* Portrait mobile bottom safe-area explicit primary entry CTA + restrained APK download */}
      {canClickScreen && !isCloseupEndpointMode && !authSucceeded && isPortraitMobile && (
        <div className="login-mobile-enter-dock">
          <button
            type="button"
            data-login-mobile-enter="true"
            onClick={(e) => {
              e.stopPropagation();
              triggerEnterLogin();
            }}
            className="login-mobile-enter-btn"
          >
            <span>进入登录</span>
            <span aria-hidden="true" className="login-mobile-enter-arrow">→</span>
          </button>
          {!platform.isNative && (
            <a
              href="/downloads/coco.apk"
              download="coco.apk"
              data-login-apk-download="true"
              onClick={(e) => e.stopPropagation()}
              className="login-ghost-download-btn login-mobile-download-btn"
            >
              <Download aria-hidden="true" className="h-3.5 w-3.5 shrink-0 opacity-80" />
              <span>安卓版下载</span>
            </a>
          )}
        </div>
      )}

      {/* Perspective-mapped fullscreen terminal plane (matrix3d homography -> identity at p=1) */}
      <div
        ref={rig.terminalPlaneRef}
        data-login-terminal-plane="true"
        data-static-mode={isStaticMode ? 'true' : undefined}
        data-terminal-landed={terminalLanded ? 'true' : undefined}
        data-camera-moving={rig.cameraMoving ? 'true' : undefined}
        className="login-terminal-plane"
      >
        <LoginTerminalScreen
          mode={mode}
          sessionNotice={sessionNotice}
          onModeChange={(next) => {
            setMode(next);
            setError('');
            if (next === 'owner') focusTokenInput();
          }}
          phase={effectivePhase}
          instant={terminalInstant}
          isStaticMode={isStaticMode}
          token={token}
          onTokenChange={(next) => {
            bumpIdleActivity();
            if (effectivePhase === 'ambient' || effectivePhase === 'returning') {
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
          isLocalDev={platform.showLocalLoginHint}
          tokenInputRef={tokenInputRef}
          nodeUrlInputRef={nodeUrlInputRef}
          onUserActivity={bumpIdleActivity}
          onSubmit={handleSubmit}
          onPasskey={() => void handlePasskey()}
        />
      </div>

      {/* Subtle room-edge vignette (camera-coupled) */}
      <div
        ref={rig.vignetteRef}
        aria-hidden="true"
        data-zoomed={isZoomed ? 'true' : 'false'}
        className="login-vignette"
      />
    </div>
  );
}
