import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { LOGIN_TIMINGS } from '../../lib/loginCamera';
import type { LoginScenePhase, LoginSceneVariant } from '../../lib/loginScene';

const IGNORED_TRIGGER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'Tab', 'CapsLock']);

interface UseLoginChoreographyOptions {
  exiting: boolean;
  authSucceeded: boolean;
  isStaticMode: boolean;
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
 * Interactive login state machine & staged keyboard/idle choreography:
 * - Full visit: dark -> light (1s) -> stays alive in `ambient` indefinitely
 * - Trigger (click CRT or any key): 400ms turn -> 300ms pause -> 2.8s over-shoulder arc -> boot -> ready
 * - Return (click outside CRT, Esc once landed, or 30s idle): 2.4s reverse arc -> 160ms beat -> ambient (preserves token)
 * - Short revisit: <= 1s smooth glide straight into `ready`
 */
export function useLoginChoreography({
  exiting,
  authSucceeded,
  isStaticMode,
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
    seenInSession ? 'turn' : 'dark'
  );
  const [idleResetSeq, setIdleResetSeq] = useState(0);

  const tokenRef = useRef(token);
  const phaseRef = useRef<LoginScenePhase>(exiting ? 'success' : seenInSession ? 'turn' : 'dark');
  const timersRef = useRef<number[]>([]);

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

  const triggerEnterLogin = useCallback(() => {
    if (exiting || authSucceeded || isStaticMode) return;
    const cur = phaseRef.current;
    if (
      cur === 'turn' ||
      cur === 'pause' ||
      cur === 'zoom' ||
      cur === 'boot' ||
      cur === 'ready' ||
      cur === 'success'
    ) {
      return;
    }
    clearTimers();
    focusTokenInput();

    if (progressRef.current > 0.02) {
      phaseRef.current = 'zoom';
      setTimelinePhase('zoom');
      animateTo(1, LOGIN_TIMINGS.pushDurationMs, 'push', finishLandingToReady);
      return;
    }

    phaseRef.current = 'turn';
    setTimelinePhase('turn');
    scheduleTimer(LOGIN_TIMINGS.turnFadeMs, () => {
      phaseRef.current = 'pause';
      setTimelinePhase('pause');
    });
    scheduleTimer(LOGIN_TIMINGS.turnFadeMs + LOGIN_TIMINGS.turnPauseMs, () => {
      phaseRef.current = 'zoom';
      setTimelinePhase('zoom');
      animateTo(1, LOGIN_TIMINGS.pushDurationMs, 'push', finishLandingToReady);
    });
  }, [
    animateTo,
    authSucceeded,
    clearTimers,
    exiting,
    finishLandingToReady,
    focusTokenInput,
    isStaticMode,
    progressRef,
    scheduleTimer,
  ]);

  const triggerReturnToRoom = useCallback(() => {
    if (exiting || authSucceeded || isStaticMode || loading || phaseRef.current === 'returning') {
      return;
    }
    clearTimers();
    phaseRef.current = 'returning';
    setTimelinePhase('returning');
    animateTo(0, LOGIN_TIMINGS.pullDurationMs, 'pull', () => {
      scheduleTimer(LOGIN_TIMINGS.returnTurnBeatMs, () => {
        phaseRef.current = 'ambient';
        setTimelinePhase('ambient');
        focusTokenInput();
      });
    });
  }, [
    animateTo,
    authSucceeded,
    clearTimers,
    exiting,
    focusTokenInput,
    isStaticMode,
    loading,
    scheduleTimer,
  ]);

  // Mount choreography: full lights up and stays in ambient; short revisit glides <= 1s to ready
  useEffect(() => {
    if (exiting || isStaticMode) return;
    clearTimers();

    if (variant === 'short') {
      scheduleTimer(LOGIN_TIMINGS.shortTurnMs, () => {
        phaseRef.current = 'zoom';
        setTimelinePhase('zoom');
        animateTo(1, LOGIN_TIMINGS.shortZoomMs, 'push', () => {
          phaseRef.current = 'boot';
          setTimelinePhase('boot');
          const bootRemain = Math.max(
            40,
            LOGIN_TIMINGS.shortReadyMs - LOGIN_TIMINGS.shortTurnMs - LOGIN_TIMINGS.shortZoomMs
          );
          scheduleTimer(bootRemain, () => {
            phaseRef.current = 'ready';
            setTimelinePhase('ready');
            focusTokenInput();
          });
        });
      });
    } else {
      scheduleTimer(LOGIN_TIMINGS.lightStartMs, () => {
        phaseRef.current = 'light';
        setTimelinePhase('light');
      });
      scheduleTimer(LOGIN_TIMINGS.lightStartMs + LOGIN_TIMINGS.lightDurationMs, () => {
        phaseRef.current = 'ambient';
        setTimelinePhase('ambient');
      });
    }

    return clearTimers;
  }, [animateTo, clearTimers, exiting, focusTokenInput, isStaticMode, scheduleTimer, variant]);

  // 30s idle drift-back once landed on CRT (preserves typed token!)
  useEffect(() => {
    if (exiting || authSucceeded || isStaticMode || loading || effectivePhase !== 'ready') return;
    const timer = window.setTimeout(() => {
      triggerReturnToRoom();
    }, LOGIN_TIMINGS.idleDriftMs);
    return () => window.clearTimeout(timer);
  }, [authSucceeded, effectivePhase, exiting, idleResetSeq, isStaticMode, loading, triggerReturnToRoom]);

  // Staged keyboard handler: Esc returns ONLY once landed; typing triggers entry with zero dropped keys
  useEffect(() => {
    if (exiting || authSucceeded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (effectivePhase === 'ready' && !isStaticMode && !loading) {
          triggerReturnToRoom();
        }
        return;
      }
      if (IGNORED_TRIGGER_KEYS.has(e.key)) return;

      bumpIdleActivity();

      if (
        effectivePhase === 'dark' ||
        effectivePhase === 'light' ||
        effectivePhase === 'ambient' ||
        effectivePhase === 'returning'
      ) {
        triggerEnterLogin();
      } else if (
        e.key === 'Enter' &&
        tokenRef.current.trim().length > 0 &&
        (effectivePhase === 'turn' ||
          effectivePhase === 'pause' ||
          effectivePhase === 'zoom' ||
          effectivePhase === 'boot')
      ) {
        clearTimers();
        snapTo(1);
        phaseRef.current = 'ready';
        setTimelinePhase('ready');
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
    clearTimers,
    effectivePhase,
    error,
    exiting,
    isStaticMode,
    loading,
    nodeUrlInputRef,
    onAppendTokenChar,
    onBackspaceToken,
    snapTo,
    tokenInputRef,
    triggerEnterLogin,
    triggerReturnToRoom,
  ]);

  return {
    effectivePhase,
    bumpIdleActivity,
    clearTimers,
    triggerEnterLogin,
    triggerReturnToRoom,
  };
}
