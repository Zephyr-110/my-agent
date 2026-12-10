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
  type LoginScenePhase,
  type LoginSceneVariant,
  markLoginIntroSeenInSession,
  preloadImageAsset,
  SCREEN_RECT_16X9,
  SCREEN_RECT_9X16,
  toHumanLoginError,
} from '../lib/loginScene';
import { usePrefersReducedMotion } from '../lib/mediaHooks';
import { isPasskeySupported, loginWithPasskey } from '../lib/webauthn';
import { LoginStageLayers } from './login/LoginStageLayers';
import { LoginTerminalScreen } from './login/LoginTerminalScreen';

interface LoginGateProps {
  onAuthenticated: () => void;
  exiting?: boolean;
}

const IGNORED_SKIP_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'Tab', 'CapsLock']);

/**
 * Login Plan A — "一镜到底，屏幕即界面":
 * - Replaces the legacy cream card completely (single unified dark cinema login gate).
 * - Poster-first rendering with 8-layer desktop WebP diorama, 16:9 / 9:16 frozen CRT alignment,
 *   <=6s full / <=1s same-session revisit / instant static fallback, and zero-dropped-keystroke input.
 */
export function LoginGate({ onAuthenticated, exiting = false }: LoginGateProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));
  const [seenInSession] = useState(() => hasSeenLoginIntroInSession());
  const [assetStatus, setAssetStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [posterFailed, setPosterFailed] = useState(false);

  const [timelinePhase, setTimelinePhase] = useState<LoginScenePhase>(() =>
    seenInSession ? 'turn' : 'dark'
  );
  const [skipped, setSkipped] = useState(false);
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
  const effectivePhase: LoginScenePhase =
    authSucceeded || exiting ? 'success' : isStaticMode || skipped ? 'ready' : timelinePhase;
  const isInstant = isStaticMode || skipped || exiting;
  const liveReady = !isStaticMode && !exiting && assetStatus === 'ready';

  const focusTokenInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      tokenInputRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const skipToReady = useCallback(() => {
    setSkipped(true);
    focusTokenInput();
  }, [focusTokenInput]);

  // Track viewport size for responsive 16:9 / 9:16 cover alignment
  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Mark login intro as seen for this browser session + focus real token input at t=0
  useEffect(() => {
    markLoginIntroSeenInSession();
    if (!exiting) {
      tokenInputRef.current?.focus({ preventScroll: true });
    }
    return () => {
      if (successTimerRef.current !== null) {
        window.clearTimeout(successTimerRef.current);
      }
    };
  }, [exiting]);

  // Passkey availability check (unchanged)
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

  // Preload all 8 live desktop diorama layers; any 404/decode failure drops cleanly to static mode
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

  // Desktop choreography timeline: Full (5.70s <= 6s) or Short revisit (0.90s <= 1s)
  useEffect(() => {
    if (exiting || authSucceeded || isStaticMode || skipped || variant === 'static') return;
    const timers: number[] = [];
    const schedule = (ms: number, next: LoginScenePhase) => {
      timers.push(window.setTimeout(() => setTimelinePhase(next), ms));
    };

    if (variant === 'short') {
      schedule(120, 'zoom');
      schedule(770, 'boot');
      schedule(900, 'ready');
    } else {
      schedule(50, 'light');
      schedule(1000, 'ambient');
      schedule(3000, 'turn');
      schedule(3350, 'zoom');
      schedule(5050, 'boot');
      schedule(5700, 'ready');
    }

    return () => {
      for (const id of timers) window.clearTimeout(id);
    };
  }, [authSucceeded, exiting, isStaticMode, skipped, variant]);

  // Hard UX baseline: Esc never closes anything; any key skips intro & never drops keystrokes
  useEffect(() => {
    if (exiting) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        return;
      }
      if (IGNORED_SKIP_KEYS.has(e.key)) return;

      if (effectivePhase !== 'ready' && effectivePhase !== 'success') {
        setSkipped(true);
        const active = document.activeElement;
        const inKnownInput =
          active === tokenInputRef.current || active === nodeUrlInputRef.current;
        if (!inKnownInput) {
          tokenInputRef.current?.focus({ preventScroll: true });
          if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault();
            setToken((prev) => `${prev}${e.key}`);
            if (error) setError('');
          } else if (e.key === 'Backspace') {
            e.preventDefault();
            setToken((prev) => prev.slice(0, -1));
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [effectivePhase, error, exiting]);

  const finishAuthSuccess = useCallback(() => {
    setAuthSucceeded(true);
    const delayMs = prefersReducedMotion ? 0 : 260;
    if (delayMs === 0) {
      onAuthenticated();
      return;
    }
    successTimerRef.current = window.setTimeout(() => {
      onAuthenticated();
    }, delayMs);
  }, [onAuthenticated, prefersReducedMotion]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim() || loading || authSucceeded || exiting) return;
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

  const landscape = computeLandscapeStageLayout(viewport.width, viewport.height);
  const portrait = computePortraitStageLayout(viewport.width, viewport.height);

  const stageStyle: CSSProperties = isPortraitMobile
    ? { width: `${portrait.stageWidth}px`, height: `${portrait.stageHeight}px` }
    : ({
        width: `${landscape.stageWidth}px`,
        height: `${landscape.stageHeight}px`,
        '--login-turn-tx': `${landscape.turnTx}px`,
        '--login-turn-ty': `${landscape.turnTy}px`,
        '--login-turn-scale': `${landscape.turnScale}`,
        '--login-zoom-tx': `${landscape.zoomTx}px`,
        '--login-zoom-ty': `${landscape.zoomTy}px`,
        '--login-zoom-scale': `${landscape.zoomScale}`,
      } as CSSProperties);

  const { isLit, isTurned, isZoomed, screenGlowLit } = deriveLoginStageFlags(
    effectivePhase,
    isStaticMode
  );

  const posterUrl = isPortraitMobile ? LOGIN_ASSET_URLS.poster9x16 : LOGIN_ASSET_URLS.poster16x9;
  const activeScreenRect = isPortraitMobile ? SCREEN_RECT_9X16 : SCREEN_RECT_16X9;

  return (
    <div
      data-login-scene="plan-a"
      data-login-phase={effectivePhase}
      data-login-variant={variant}
      data-login-orientation={isPortraitMobile ? 'portrait' : 'landscape'}
      data-login-live-ready={liveReady ? 'true' : 'false'}
      data-login-asset-status={assetStatus}
      data-glow-blend="screen"
      data-handover={exiting ? 'exiting' : undefined}
      onClick={() => {
        if (effectivePhase !== 'ready' && effectivePhase !== 'success') {
          skipToReady();
        }
      }}
      className="login-cinema-root"
    >
      <div className="login-stage-viewport">
        <div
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
            veilInstant={isInstant || variant === 'short'}
          />

          {/* Embedded CRT Terminal UI (moves & scales inside the exact same stage coordinate space) */}
          <LoginTerminalScreen
            rect={activeScreenRect}
            phase={effectivePhase}
            instant={isInstant}
            token={token}
            onTokenChange={(next) => {
              if (effectivePhase !== 'ready' && effectivePhase !== 'success') {
                setSkipped(true);
              }
              setToken(next);
              if (error) setError('');
            }}
            baseUrl={baseUrl}
            onBaseUrlChange={setBaseUrl}
            showAdvanced={showAdvanced}
            onToggleAdvanced={() => setShowAdvanced((v) => !v)}
            loading={loading}
            error={error}
            errorSeq={errorSeq}
            passkeyEnabled={passkeyEnabled}
            isLocalDev={isLocalDev}
            tokenInputRef={tokenInputRef}
            nodeUrlInputRef={nodeUrlInputRef}
            onSubmit={handleSubmit}
            onPasskey={() => void handlePasskey()}
          />
        </div>
      </div>

      {/* Subtle 2% neutral film grain + foreground bezel vignette */}
      <div aria-hidden="true" className="login-film-grain" />
      <div aria-hidden="true" data-zoomed={isZoomed ? 'true' : 'false'} className="login-vignette" />
    </div>
  );
}
