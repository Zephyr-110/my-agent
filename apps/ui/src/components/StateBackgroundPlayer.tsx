import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useDocumentVisible, usePrefersReducedMotion } from '../lib/mediaHooks';
import {
  createInitialStateBgQueue,
  type QueuedStateClip,
  reduceStateBgOnClipEnded,
  reduceStateBgOnInput,
  resolveManifestClipUrl,
  resolveReducedMotionClipFile,
  type StateBackgroundManifest,
  type StateBgQueueState,
} from '../lib/stateBackgroundQueue';
import type { TurnPhase } from '../lib/turnStateMachine';

const CROSSFADE_MS = 360;

// Module-level manifest cache so tab switches never re-fetch JSON
const manifestCache = new Map<string, StateBackgroundManifest>();
const manifestInFlight = new Map<string, Promise<StateBackgroundManifest | null>>();

async function loadStateBackgroundManifest(
  manifestUrl: string
): Promise<StateBackgroundManifest | null> {
  const cached = manifestCache.get(manifestUrl);
  if (cached) return cached;
  const pending = manifestInFlight.get(manifestUrl);
  if (pending) return pending;

  const task = fetch(manifestUrl)
    .then((res) => {
      if (!res.ok) return null;
      return res.json() as Promise<StateBackgroundManifest>;
    })
    .then((data) => {
      if (data && typeof data === 'object' && data.states && typeof data.states === 'object') {
        manifestCache.set(manifestUrl, data);
        return data;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      manifestInFlight.delete(manifestUrl);
    });

  manifestInFlight.set(manifestUrl, task);
  return task;
}

interface VideoSlotState {
  src: string | null;
  clipId: string | null;
  loop: boolean;
}

interface DualPlayerState {
  manifest: StateBackgroundManifest | null;
  queue: StateBgQueueState | null;
  activeSlot: 0 | 1;
  slots: [VideoSlotState, VideoSlotState];
}

type DualPlayerAction =
  | {
      type: 'manifest_loaded';
      manifest: StateBackgroundManifest;
      turnPhase: TurnPhase;
      isSleeping: boolean;
    }
  | {
      type: 'sync_input';
      turnPhase: TurnPhase;
      isSleeping: boolean;
    }
  | {
      type: 'clip_ended';
      clipId: string;
    }
  | {
      type: 'stage_slot';
      slot: 0 | 1;
      src: string;
      clipId: string;
      loop: boolean;
    }
  | {
      type: 'activate_slot';
      slot: 0 | 1;
    };

const EMPTY_SLOT: VideoSlotState = { src: null, clipId: null, loop: false };

const INITIAL_PLAYER_STATE: DualPlayerState = {
  manifest: null,
  queue: null,
  activeSlot: 0,
  slots: [EMPTY_SLOT, EMPTY_SLOT],
};

function reduceDualPlayer(state: DualPlayerState, action: DualPlayerAction): DualPlayerState {
  switch (action.type) {
    case 'manifest_loaded': {
      const queue = createInitialStateBgQueue(action.manifest, {
        turnPhase: action.turnPhase,
        isSleeping: action.isSleeping,
      });
      return {
        ...state,
        manifest: action.manifest,
        queue,
      };
    }

    case 'sync_input': {
      if (!state.manifest || !state.queue) return state;
      const nextQueue = reduceStateBgOnInput(
        state.queue,
        { turnPhase: action.turnPhase, isSleeping: action.isSleeping },
        state.manifest
      );
      if (nextQueue === state.queue) return state;
      return { ...state, queue: nextQueue };
    }

    case 'clip_ended': {
      if (!state.queue || state.queue.current?.id !== action.clipId) return state;
      const nextQueue = reduceStateBgOnClipEnded(state.queue);
      if (nextQueue === state.queue) return state;
      return { ...state, queue: nextQueue };
    }

    case 'stage_slot': {
      const prevSlot = state.slots[action.slot];
      if (
        prevSlot.src === action.src &&
        prevSlot.clipId === action.clipId &&
        prevSlot.loop === action.loop
      ) {
        return state;
      }
      const nextSlots: [VideoSlotState, VideoSlotState] = [state.slots[0], state.slots[1]];
      nextSlots[action.slot] = {
        src: action.src,
        clipId: action.clipId,
        loop: action.loop,
      };
      return { ...state, slots: nextSlots };
    }

    case 'activate_slot': {
      if (state.activeSlot === action.slot) return state;
      return { ...state, activeSlot: action.slot };
    }
  }
}

export interface StateBackgroundPlayerProps {
  /** Path to persona animation manifest.json (strictly decoupled from any specific persona name) */
  manifestUrl: string;
  /** Read-only output of turnStateMachine */
  turnPhase: TurnPhase;
  /** True when idle sleep timer has fired */
  isSleeping: boolean;
  /** User setting toggle; false renders nothing (pure solid theme canvas) */
  enabled: boolean;
  /** True only when the hosting chat surface is visible in foreground */
  isActiveSurface: boolean;
  /** Dark readability scrim overlay matching current canvas theme */
  scrimColor?: string;
}

/**
 * Personality-agnostic dual-<video> state background player:
 * - Alternating dual <video> layers crossfade strictly via `opacity` (360ms).
 * - Always `muted`, `playsInline`, zero audio tracks.
 * - Automatically pauses when document is hidden or chat is not in foreground.
 * - Under `prefers-reduced-motion: reduce`, freezes on static first-frame poster without playback.
 */
export function StateBackgroundPlayer({
  manifestUrl,
  turnPhase,
  isSleeping,
  enabled,
  isActiveSurface,
  scrimColor = 'rgba(11, 15, 20, 0.54)',
}: StateBackgroundPlayerProps) {
  const pageVisible = useDocumentVisible();
  const prefersReducedMotion = usePrefersReducedMotion();
  const [state, dispatch] = useReducer(reduceDualPlayer, INITIAL_PLAYER_STATE);
  const [hasFirstFrame, setHasFirstFrame] = useState(false);

  const videoRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const stagedClipIdRef = useRef<string | null>(null);
  const pauseOldTimerRef = useRef<number | null>(null);
  const latestInputRef = useRef({ turnPhase, isSleeping });

  useEffect(() => {
    latestInputRef.current = { turnPhase, isSleeping };
  }, [turnPhase, isSleeping]);

  const shouldPlay = enabled && isActiveSurface && pageVisible && !prefersReducedMotion;
  const shouldPlayRef = useRef(shouldPlay);
  useEffect(() => {
    shouldPlayRef.current = shouldPlay;
  }, [shouldPlay]);

  // 1. Load manifest once per manifestUrl while enabled
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void loadStateBackgroundManifest(manifestUrl).then((manifest) => {
      if (cancelled || !manifest) return;
      dispatch({
        type: 'manifest_loaded',
        manifest,
        turnPhase: latestInputRef.current.turnPhase,
        isSleeping: latestInputRef.current.isSleeping,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, manifestUrl]);

  // 2. Sync real turn state transitions into the playback queue
  useEffect(() => {
    if (!enabled) return;
    dispatch({ type: 'sync_input', turnPhase, isSleeping });
  }, [enabled, turnPhase, isSleeping]);

  // Resolve target clip (reduced motion uses static first-frame poster of active ambient state)
  let targetClip: QueuedStateClip | null = null;
  if (state.manifest && state.queue) {
    if (prefersReducedMotion) {
      const posterFile = resolveReducedMotionClipFile(state.queue, state.manifest);
      if (posterFile) {
        targetClip = {
          id: `reduced:${posterFile}`,
          stateName: state.queue.activeGroup,
          part: 'loop',
          file: posterFile,
          loop: false,
        };
      }
    } else {
      targetClip = state.queue.current;
    }
  }

  const targetSrc = targetClip ? resolveManifestClipUrl(manifestUrl, targetClip.file) : null;

  const commitSlotActivation = useCallback(
    (slotIndex: 0 | 1) => {
      const nextEl = videoRefs.current[slotIndex];
      const oldSlot: 0 | 1 = slotIndex === 0 ? 1 : 0;
      const oldEl = videoRefs.current[oldSlot];

      if (nextEl) {
        if (prefersReducedMotion) {
          nextEl.pause();
          try {
            nextEl.currentTime = 0;
          } catch {
            // ignore seek failures before metadata
          }
        } else if (shouldPlayRef.current) {
          void nextEl.play().catch(() => {});
        } else {
          nextEl.pause();
        }
      }

      setHasFirstFrame(true);
      dispatch({ type: 'activate_slot', slot: slotIndex });

      if (pauseOldTimerRef.current !== null) {
        window.clearTimeout(pauseOldTimerRef.current);
      }
      if (oldEl && oldSlot !== slotIndex) {
        pauseOldTimerRef.current = window.setTimeout(() => {
          oldEl.pause();
        }, CROSSFADE_MS + 40);
      }
    },
    [prefersReducedMotion]
  );

  // Reset staged ref when disabled so re-enabling restarts cleanly
  useEffect(() => {
    if (!enabled) {
      stagedClipIdRef.current = null;
      if (pauseOldTimerRef.current !== null) {
        window.clearTimeout(pauseOldTimerRef.current);
        pauseOldTimerRef.current = null;
      }
    }
  }, [enabled]);

  // 3. Stage each new clip into the inactive <video> slot for zero-flash opacity crossfade
  useEffect(() => {
    if (!enabled || !targetClip || !targetSrc) return;
    if (stagedClipIdRef.current === targetClip.id) return;

    stagedClipIdRef.current = targetClip.id;
    const isInitialLoad = !state.slots[0].src && !state.slots[1].src;
    const nextSlot: 0 | 1 = isInitialLoad ? 0 : state.activeSlot === 0 ? 1 : 0;
    const existingSlot = state.slots[nextSlot];
    const nextEl = videoRefs.current[nextSlot];

    dispatch({
      type: 'stage_slot',
      slot: nextSlot,
      src: targetSrc,
      clipId: targetClip.id,
      loop: !prefersReducedMotion && targetClip.loop,
    });

    // If the inactive slot already buffered this exact URL, rewind & crossfade immediately
    if (existingSlot.src === targetSrc && nextEl && nextEl.readyState >= 2) {
      try {
        nextEl.currentTime = 0;
      } catch {
        // ignore
      }
      nextEl.loop = !prefersReducedMotion && targetClip.loop;
      window.requestAnimationFrame(() => {
        commitSlotActivation(nextSlot);
      });
    }
  }, [
    commitSlotActivation,
    enabled,
    prefersReducedMotion,
    state.activeSlot,
    state.slots,
    targetClip,
    targetSrc,
  ]);

  // 4. Pause both <video> elements when page is hidden, chat is backgrounded, disabled, or reduced-motion
  useEffect(() => {
    const activeEl = videoRefs.current[state.activeSlot];
    const hiddenEl = videoRefs.current[state.activeSlot === 0 ? 1 : 0];

    if (!shouldPlay) {
      activeEl?.pause();
      hiddenEl?.pause();
      if (prefersReducedMotion && activeEl && activeEl.readyState >= 2) {
        try {
          activeEl.currentTime = 0;
        } catch {
          // ignore
        }
      }
      return;
    }

    if (activeEl && activeEl.readyState >= 2) {
      void activeEl.play().catch(() => {});
    }
  }, [prefersReducedMotion, shouldPlay, state.activeSlot]);

  useEffect(() => {
    return () => {
      if (pauseOldTimerRef.current !== null) {
        window.clearTimeout(pauseOldTimerRef.current);
      }
    };
  }, []);

  if (!enabled) return null;

  return (
    <div
      aria-hidden="true"
      data-state-bg-group={state.queue?.activeGroup ?? 'idle'}
      data-state-bg-playing={shouldPlay ? 'true' : 'false'}
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[var(--bg-canvas)]"
    >
      {([0, 1] as const).map((slotIdx) => {
        const slot = state.slots[slotIdx];
        const isActiveSlot = hasFirstFrame && state.activeSlot === slotIdx;
        return (
          <video
            key={slotIdx}
            ref={(el) => {
              videoRefs.current[slotIdx] = el;
            }}
            src={slot.src ?? undefined}
            muted
            playsInline
            loop={slot.loop}
            preload="auto"
            disablePictureInPicture
            disableRemotePlayback
            onLoadedData={() => {
              if (slot.clipId && slot.clipId === stagedClipIdRef.current) {
                commitSlotActivation(slotIdx);
              }
            }}
            onEnded={() => {
              if (prefersReducedMotion || slot.loop || !slot.clipId) return;
              if (state.activeSlot === slotIdx) {
                dispatch({ type: 'clip_ended', clipId: slot.clipId });
              }
            }}
            className="absolute inset-0 h-full w-full object-contain object-center"
            style={{
              opacity: isActiveSlot ? 1 : 0,
              transition: prefersReducedMotion ? 'none' : `opacity ${CROSSFADE_MS}ms ease`,
            }}
          />
        );
      })}

      {/* Soft edge feather blending video backdrop seamlessly into theme canvas on all aspect ratios */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 72% 72% at 50% 50%, transparent 52%, var(--bg-canvas) 100%)',
        }}
      />

      {/* Dark readability scrim above video so text & bubble contrast stays >= baseline */}
      <div className="absolute inset-0" style={{ backgroundColor: scrimColor }} />
    </div>
  );
}
