import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { LOGIN_TIMINGS } from '../../lib/loginCamera';
import {
  type LoginScenePhase,
  type LoginSceneVariant,
  shouldEnterSkipLoginAnimation,
} from '../../lib/loginScene';

const IGNORED_TRIGGER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'Tab', 'CapsLock']);

interface UseLoginChoreographyOptions {
  exiting: boolean;
  authSucceeded: boolean;
  isStaticMode: boolean;
  isPortraitMobile: boolean;
  seenInSession: boolean;
  variant: LoginSceneVariant;
  loading: boolean;
  token: string;
  error: string;
  onAppendTokenChar: (ch: string) => void;
  onBackspaceToken: () => void;
  tokenInputRef: RefObject<HTMLInputElement | null>;
  nodeUrlInputRef: RefObject<HTMLInputElement | null>;
  focusTokenInput: () => void;
  progressRef: RefObject<number>;
  animateTo: (
    targetT: number,
    fullDurationMs: number,
    direction: 'push' | 'pull',
    onComplete?: () => void
  ) => void;
  snapTo: (targetT: number) => void;
}

/**
 * v9 login choreography state machine:
 * - Full visit (desktop): starts in `ambient` (10s seamless dual-video loop) -> click screen or any key
 *   triggers `turn` (120ms fade into turn_segment.webm) -> at ~4.5s starts 2.8s dolly `zoom` -> `boot` -> `ready`.
 * - Full visit (portrait mobile): starts in `ambient` (poster_9x16) -> tap screen or type -> 2.8s dolly `zoom` -> `ready`.
 * - Return (Esc, click outside console, or 30s idle): 2.4s reverse dolly `returning` -> `ambient`, preserving password.
 * - Same-session revisit (`short`): <= 1.0s smooth push-in straight to `ready`.
 * - Zero dropped keys: every keystroke typed in ambient/turn/zoom is captured into the password input.
 */
export function useLoginChoreography({
  exiting,
  authSucceeded,
  isStaticMode,
  isPortraitMobile,
  seenInSession,
  variant,
  loading,
  token,
  error,
  onAppendTokenChar,
  onBackspaceToken,
  tokenInputRef,
  nodeUrlInputRef,
  focusTokenInput,
  progressRef,
  animateTo,
  snapTo,
}: UseLoginChoreographyOptions) {
  const [timelinePhase, setTimelinePhase] = useState<LoginScenePhase>(() =>
    seenInSession ? 'zoom' : 'ambient'
  );
  const [skippedToReady, setSkippedToReady] = useState(false);
  const [idleResetSeq, setIdleResetSeq] = useState(0);

  const tokenRef = useRef(token);
  const phaseRef = useRef<LoginScenePhase>(exiting ? 'success' : seenInSession ? 'zoom' : 'ambient');
  const timersRef = useRef<number[]>([]);
  const pushStartedForTurnRef = useRef(false);

  const effectivePhase: LoginScenePhase =
    authSucceeded || exiting ? 'success' : isStaticMode ? 'ready' : timelinePhase;

  useEffect(() => {
    tokenRef.current = token;
    phaseRef.current = effectivePhase;
  }, [effectivePhase, token]);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  }, []);

  const scheduleTimer = useCallback((ms: number, fn: () => void) => {
    timersRef.current.push(window.setTimeout(fn, ms));
  }, []);

  const bumpIdleActivity = useCallback(() => {
    setIdleResetSeq((n) => n + 1);
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const finishLandingToReady = useCallback(() => {
    if (tokenRef.current.length > 0) {
      phaseRef.current = 'ready';
      setTimelinePhase('ready');
      focusTokenInput();
      return;
    }
    phaseRef.current = 'boot';
    setTimelinePhase('boot');
    scheduleTimer(LOGIN_TIMINGS.bootDurationMs, () => {
      phaseRef.current = 'ready';
      setTimelinePhase('ready');
      focusTokenInput();
    });
  }, [focusTokenInput, scheduleTimer]);

  const startDollyPush = useCallback(() => {
    if (exiting || authSucceeded || isStaticMode) return;
    if (pushStartedForTurnRef.current) return;
    pushStartedForTurnRef.current = true;
    clearTimers();
    phaseRef.current = 'zoom';
    setTimelinePhase('zoom');
    animateTo(1, LOGIN_TIMINGS.pushDurationMs, 'push', finishLandingToReady);
  }, [animateTo, authSucceeded, clearTimers, exiting, finishLandingToReady, isStaticMode]);

  const notifyTurnPushReady = useCallback(() => {
    if (phaseRef.current !== 'turn') return;
    startDollyPush();
  }, [startDollyPush]);

  const triggerEnterLogin = useCallback(() => {
    if (exiting || authSucceeded || isStaticMode) return;
    const cur = phaseRef.current;
    if (cur === 'turn' || cur === 'zoom' || cur === 'boot' || cur === 'ready' || cur === 'success') {
      return;
    }
    clearTimers();
    focusTokenInput();
    pushStartedForTurnRef.current = false;

    // Interrupting a reverse pull-back or running portrait (poster_9x16) pushes in directly
    if (progressRef.current > 0.02 || isPortraitMobile) {
      startDollyPush();
      return;
    }

    // Desktop landscape: 120ms crossfade into turn_segment.webm, push starts at ~4.5s (with fallback guard)
    phaseRef.current = 'turn';
    setTimelinePhase('turn');
    scheduleTimer(LOGIN_TIMINGS.turnPushFallbackMs, () => {
      if (phaseRef.current === 'turn') {
        startDollyPush();
      }
    });
  }, [
    authSucceeded,
    clearTimers,
    exiting,
    focusTokenInput,
    isPortraitMobile,
    isStaticMode,
    progressRef,
    scheduleTimer,
    startDollyPush,
  ]);

  const skipToTerminalReady = useCallback(() => {
    if (exiting || authSucceeded || isStaticMode) return;
    clearTimers();
    pushStartedForTurnRef.current = true;
    setSkippedToReady(true);
    snapTo(1);
    phaseRef.current = 'ready';
    setTimelinePhase('ready');
    focusTokenInput();
  }, [authSucceeded, clearTimers, exiting, focusTokenInput, isStaticMode, snapTo]);

  const triggerReturnToRoom = useCallback(() => {
    if (exiting || authSucceeded || isStaticMode || loading || phaseRef.current === 'returning') {
      return;
    }
    clearTimers();
    setSkippedToReady(false);
    pushStartedForTurnRef.current = false;
    phaseRef.current = 'returning';
    setTimelinePhase('returning');
    animateTo(0, LOGIN_TIMINGS.pullDurationMs, 'pull', () => {
      phaseRef.current = 'ambient';
      setTimelinePhase('ambient');
      focusTokenInput();
    });
  }, [animateTo, authSucceeded, clearTimers, exiting, focusTokenInput, isStaticMode, loading]);

  // If device rotates into portrait mid-turn (where desktop turn video unmounts), proceed smoothly to dolly push
  useEffect(() => {
    if (isPortraitMobile && phaseRef.current === 'turn') {
      startDollyPush();
    }
  }, [isPortraitMobile, startDollyPush]);

  // Mount choreography: short revisit glides <= 1s straight into ready; full visit stays alive in ambient
  useEffect(() => {
    if (exiting || isStaticMode) return;
    clearTimers();

    if (variant === 'short') {
      phaseRef.current = 'zoom';
      scheduleTimer(16, () => {
        setTimelinePhase('zoom');
        animateTo(1, LOGIN_TIMINGS.shortZoomMs, 'push', () => {
          phaseRef.current = 'boot';
          setTimelinePhase('boot');
          const bootRemain = Math.max(40, LOGIN_TIMINGS.shortReadyMs - LOGIN_TIMINGS.shortZoomMs);
          scheduleTimer(bootRemain, () => {
            phaseRef.current = 'ready';
            setTimelinePhase('ready');
            focusTokenInput();
          });
        });
      });
    } else {
      phaseRef.current = 'ambient';
    }

    return clearTimers;
  }, [animateTo, clearTimers, exiting, focusTokenInput, isStaticMode, scheduleTimer, variant]);

  // 30s idle auto-return back to ambient room (preserves typed password!)
  useEffect(() => {
    if (exiting || authSucceeded || isStaticMode || loading || effectivePhase !== 'ready') return;
    const timer = window.setTimeout(() => {
      triggerReturnToRoom();
    }, LOGIN_TIMINGS.idleDriftMs);
    return () => window.clearTimeout(timer);
  }, [authSucceeded, effectivePhase, exiting, idleResetSeq, isStaticMode, loading, triggerReturnToRoom]);

  // Global keyboard handler:
  // - Esc returns once landed
  // - Enter during ambient/returning/turn/zoom/boot immediately skips cleanly to focused terminal ready state
  //   (without submitting or inserting Enter into the password input, preserving all prior keystrokes)
  // - Enter during ready preserves native form submit behavior
  // - All other printable keys trigger entry with zero dropped keys
  useEffect(() => {
    if (exiting || authSucceeded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const curPhase = phaseRef.current;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (curPhase === 'ready' && !isStaticMode && !loading) {
          triggerReturnToRoom();
        }
        return;
      }
      if (IGNORED_TRIGGER_KEYS.has(e.key)) return;

      bumpIdleActivity();

      if (e.key === 'Enter' && shouldEnterSkipLoginAnimation(curPhase, isStaticMode)) {
        e.preventDefault();
        skipToTerminalReady();
        return;
      }

      if (curPhase === 'ambient' || curPhase === 'returning') {
        triggerEnterLogin();
      }

      const active = document.activeElement;
      const inKnownInput = active === tokenInputRef.current || active === nodeUrlInputRef.current;
      if (!inKnownInput) {
        tokenInputRef.current?.focus({ preventScroll: true });
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          onAppendTokenChar(e.key);
        } else if (e.key === 'Backspace') {
          e.preventDefault();
          onBackspaceToken();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    authSucceeded,
    bumpIdleActivity,
    error,
    exiting,
    isStaticMode,
    loading,
    nodeUrlInputRef,
    onAppendTokenChar,
    onBackspaceToken,
    skipToTerminalReady,
    tokenInputRef,
    triggerEnterLogin,
    triggerReturnToRoom,
  ]);

  return {
    effectivePhase,
    skippedToReady,
    bumpIdleActivity,
    clearTimers,
    triggerEnterLogin,
    triggerReturnToRoom,
    skipToTerminalReady,
    notifyTurnPushReady,
  };
}
