import { SCENE_EXIT_MS } from '../lib/motionTimings';
import { type ReactNode, useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useDocumentVisible, usePrefersReducedMotion } from '../lib/mediaHooks';
import {
  createInitialStateBgQueue,
  loadStateBackgroundManifest,
  type QueuedStateClip,
  reduceStateBgOnClipEnded,
  reduceStateBgOnInput,
  resolveManifestClipUrl,
  resolveReducedMotionClipFile,
  type StateBackgroundManifest,
  type StateBgEventPulse,
  type StateBgQueueState,
} from '../lib/stateBackgroundQueue';
import type { TurnPhase } from '../lib/turnStateMachine';
import { FullFrameStateOverlay } from './FullFrameStateOverlay';

const fadeIn = 'opacity var(--motion-duration-scene) var(--motion-ease-signature)';
const fadeOut = 'opacity var(--motion-duration-scene-exit) var(--motion-ease-exit)';
const dimScene = 'filter var(--motion-duration-scene) var(--motion-ease-signature)';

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
      targetState?: string | null;
      eventPulse?: StateBgEventPulse | null;
    }
  | {
      type: 'sync_input';
      turnPhase: TurnPhase;
      isSleeping: boolean;
      targetState?: string | null;
      eventPulse?: StateBgEventPulse | null;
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
        targetState: action.targetState,
        eventPulse: action.eventPulse,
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
        {
          turnPhase: action.turnPhase,
          isSleeping: action.isSleeping,
          targetState: action.targetState,
          eventPulse: action.eventPulse,
        },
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

export type StateBackgroundMode = 'nook' | 'pure-black' | 'off';

export type StateBackgroundSurfaceContext = 'chat-desktop-split' | 'chat-full' | 'panel';

export interface StateBackgroundStageBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface StateBackgroundPlayerProps {
  /** Path to persona animation manifest.json (strictly decoupled from any specific persona name) */
  manifestUrl: string;
  /** Optional panoramic cozy scene image rendered beneath the blended state animation */
  sceneUrl?: string;
  /** Visual backdrop mode: nook (3-layer scene + video), pure-black (faint static glow + video), or off */
  mode?: StateBackgroundMode;
  /** Read-only output of turnStateMachine */
  turnPhase: TurnPhase;
  /** True when idle sleep timer has fired */
  isSleeping: boolean;
  /** Legacy boolean gate; false forces mode='off' */
  enabled: boolean;
  /** True only when the hosting surface is visible in foreground */
  isActiveSurface: boolean;
  /** Determines localized readability gradient geometry (replaces uniform full-screen dark scrim) */
  surfaceContext?: StateBackgroundSurfaceContext;
  /** Optional viewport-relative rect constraining the nook+character stage (used by desktop split living zone) */
  stageBounds?: StateBackgroundStageBounds | null;
  /** Compositing style: dark-cutout blend (default), full-frame warm vignette, or full-frame dark scene */
  presentation?: 'blend-dark' | 'full-frame-vignette' | 'full-frame-dark';
  /** Optional mapped continuous state name for personas with custom state vocabularies */
  targetState?: string | null;
  /** Optional monotonic one-shot event pulse (plays once then returns to idle) */
  eventPulse?: StateBgEventPulse | null;
  /** Invoked when manifest fetch or video playback fails so caller can degrade gracefully */
  onPlaybackError?: () => void;
  /** Optional state-coupled foreground overlay rendered above the video layer */
  overlay?: ReactNode;
}

// Calibrated compositing constants (A/B visually verified against screen vs lighten on real preview;
// see WORKORDER-NOTES for full rationale):
// - `lighten` (max(bg, fg)) + black-point crush eliminates the video's #081218 backdrop cleanly while
//   preventing `screen`'s additive over-brightening on the doll's lower body over the lamp-lit rug.
// - `opacity: 0.88` keeps the character instantly recognizable at idle without overpowering chat text.
const VIDEO_LAYER_OPACITY = 0.88;
const VIDEO_BLEND_MODE: React.CSSProperties['mixBlendMode'] = 'lighten';
const VIDEO_BLACK_POINT_FILTER = 'contrast(1.12) brightness(0.94)';
const VIDEO_EDGE_MASK = 'radial-gradient(ellipse 38% 54% at 50% 50%, #000 66%, transparent 92%)';
const SCENE_VERTICAL_MASK =
  'linear-gradient(to bottom, transparent 0%, #000 16%, #000 88%, transparent 100%)';
const SCENE_SPLIT_FOUR_WAY_MASK =
  'linear-gradient(to bottom, transparent 0%, #000 22%, #000 78%, transparent 100%), linear-gradient(to right, transparent 0%, #000 10%, #000 90%, transparent 100%)';
const DARK_FULL_FRAME_WATERMARK_VIGNETTE =
  'radial-gradient(ellipse 22% 28% at 91% 85%, rgba(12, 11, 10, 0.98) 0%, rgba(12, 11, 10, 0.96) 44%, rgba(12, 11, 10, 0.72) 68%, rgba(12, 11, 10, 0) 100%)';
const WARM_FULL_FRAME_WATERMARK_VIGNETTE =
  'radial-gradient(ellipse 26% 32% at 94% 88%, rgba(248, 242, 234, 1) 0%, rgba(248, 242, 234, 1) 54%, rgba(248, 242, 234, 0.84) 72%, rgba(248, 242, 234, 0.34) 88%, rgba(248, 242, 234, 0) 100%)';
const PURE_BLACK_STATIC_GLOW =
  'radial-gradient(ellipse 56% 48% at 50% 52%, rgba(242, 239, 233, 0.045) 0%, rgba(255, 214, 165, 0.032) 38%, rgba(12, 11, 10, 0) 74%)';

/**
 * Personality-agnostic 3-layer dual-<video> state background player:
 * - Layer 1 (Bottom): Panoramic nook scene image (brightness 0.7 during sleeping, 1.0 otherwise)
 *   OR a faint static radial ambient glow in `pure-black` mode (zero animation).
 * - Layer 2 (Middle): Alternating dual <video> layers crossfading strictly via `opacity`
 *   using `mix-blend-mode: screen` + black-point crush + elliptical edge feathering so the character
 *   blends naturally into the scene instead of floating on a dark slab.
 * - Layer 3 (Top): Localized pure-black readability gradient strictly over text regions.
 * - Always `muted`, `playsInline`, zero audio tracks; pauses on hidden tab / reduced motion.
 */
export function StateBackgroundPlayer({
  manifestUrl,
  sceneUrl,
  mode,
  turnPhase,
  isSleeping,
  enabled,
  isActiveSurface,
  surfaceContext = 'panel',
  stageBounds = null,
  presentation = 'blend-dark',
  targetState,
  eventPulse,
  onPlaybackError,
  overlay,
}: StateBackgroundPlayerProps) {
  const isFullFrame = presentation === 'full-frame-vignette';
  const isFullFrameDark = presentation === 'full-frame-dark';
  const resolvedMode: StateBackgroundMode = !enabled ? 'off' : (mode ?? 'nook');
  const isPlayerEnabled = resolvedMode !== 'off';
  const showNookScene = !isFullFrame && !isFullFrameDark && resolvedMode === 'nook' && Boolean(sceneUrl);
  const showDarkFallbackScene = isFullFrameDark && resolvedMode === 'nook' && Boolean(sceneUrl);

  const pageVisible = useDocumentVisible();
  const prefersReducedMotion = usePrefersReducedMotion();
  const [state, dispatch] = useReducer(reduceDualPlayer, INITIAL_PLAYER_STATE);
  const [hasFirstFrame, setHasFirstFrame] = useState(false);

  const videoRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const stagedClipIdRef = useRef<string | null>(null);
  const pauseOldTimerRef = useRef<number | null>(null);
  const latestInputRef = useRef({ turnPhase, isSleeping, targetState, eventPulse });

  useEffect(() => {
    latestInputRef.current = { turnPhase, isSleeping, targetState, eventPulse };
  }, [turnPhase, isSleeping, targetState, eventPulse]);

  const shouldPlay = isPlayerEnabled && isActiveSurface && pageVisible && !prefersReducedMotion;
  const shouldPlayRef = useRef(shouldPlay);
  useEffect(() => {
    shouldPlayRef.current = shouldPlay;
  }, [shouldPlay]);

  // 1. Load manifest once per manifestUrl while enabled
  useEffect(() => {
    if (!isPlayerEnabled) return;
    let cancelled = false;
    void loadStateBackgroundManifest(manifestUrl).then((manifest) => {
      if (cancelled) return;
      if (!manifest) {
        onPlaybackError?.();
        return;
      }
      dispatch({
        type: 'manifest_loaded',
        manifest,
        ...latestInputRef.current,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [isPlayerEnabled, manifestUrl, onPlaybackError]);

  // 2. Sync real turn state transitions into the playback queue
  useEffect(() => {
    if (!isPlayerEnabled) return;
    dispatch({ type: 'sync_input', turnPhase, isSleeping, targetState, eventPulse });
  }, [isPlayerEnabled, turnPhase, isSleeping, targetState, eventPulse]);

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
        }, SCENE_EXIT_MS + 40);
      }
    },
    [prefersReducedMotion]
  );

  // Reset staged ref when disabled so re-enabling restarts cleanly
  useEffect(() => {
    if (!isPlayerEnabled) {
      stagedClipIdRef.current = null;
      if (pauseOldTimerRef.current !== null) {
        window.clearTimeout(pauseOldTimerRef.current);
        pauseOldTimerRef.current = null;
      }
    }
  }, [isPlayerEnabled]);

  // 3. Stage each new clip into the inactive <video> slot for zero-flash opacity crossfade
  useEffect(() => {
    if (!isPlayerEnabled || !targetClip || !targetSrc) return;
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
    isPlayerEnabled,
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

  if (!isPlayerEnabled) return null;

  const isSleepingActive =
    state.queue?.activeGroup === 'sleeping' || (turnPhase === 'idle' && isSleeping);
  const isSplitStage = Boolean(
    surfaceContext === 'chat-desktop-split' && stageBounds && stageBounds.width > 0
  );

  // Localized warm-black readability gradient over text regions only (matches #0c0b0a Ops canvas)
  const localReadabilityGradient = isSplitStage
    ? 'linear-gradient(to top, rgba(12, 11, 10, 0.76) 0%, rgba(12, 11, 10, 0) 32%), linear-gradient(to right, var(--bg-canvas) 0%, rgba(12, 11, 10, 0.44) 4%, rgba(12, 11, 10, 0) 12%)'
    : surfaceContext === 'chat-full'
      ? 'linear-gradient(to top, rgba(12, 11, 10, 0.92) 0%, rgba(12, 11, 10, 0.64) 28%, rgba(12, 11, 10, 0.24) 58%, rgba(12, 11, 10, 0.46) 100%)'
      : 'var(--ops-panel-stage-scrim, radial-gradient(ellipse 68% 82% at 50% 50%, rgba(12, 11, 10, 0.52) 0%, rgba(12, 11, 10, 0.28) 66%, rgba(12, 11, 10, 0.14) 100%))';

  const stageStyle: React.CSSProperties = isSplitStage && stageBounds
    ? {
        left: `${stageBounds.left}px`,
        top: `${stageBounds.top}px`,
        width: `${stageBounds.width}px`,
        height: `${stageBounds.height}px`,
      }
    : {
        inset: 0,
      };

  // Shared panoramic diorama container keeps character anchored onto the open warm rug space
  // across desktop full-screen, desktop right living zone, and portrait mobile viewports.
  const dioramaStyle: React.CSSProperties = isSplitStage
    ? {
        width: '100%',
        aspectRatio: '1024 / 438',
        left: '50%',
        top: '55%',
        transform: 'translate(-50%, -50%)',
      }
    : surfaceContext === 'chat-full'
      ? {
          width: 'max(100%, 76vh)',
          aspectRatio: '1024 / 438',
          left: '50%',
          top: '38%',
          transform: 'translate(-54%, -50%)',
        }
      : {
          width: 'max(100%, 92vh)',
          aspectRatio: '1024 / 438',
          left: '50%',
          top: '56%',
          transform: 'translate(-52%, -50%)',
        };

  return (
    <div
      aria-hidden="true"
      data-state-bg-group={state.queue?.activeGroup ?? 'idle'}
      data-state-bg-clip={state.queue?.current?.stateName ?? ''}
      data-state-bg-mode={resolvedMode}
      data-state-bg-surface={surfaceContext}
      data-state-bg-playing={shouldPlay ? 'true' : 'false'}
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden bg-[var(--bg-canvas)]"
    >
      <div className="absolute overflow-hidden" style={stageStyle}>
        {isFullFrameDark ? (
          <>
            <div
              className="absolute overflow-hidden"
              style={
                isSplitStage
                  ? {
                      width: '100%',
                      aspectRatio: '16 / 9',
                      left: '50%',
                      top: '52%',
                      transform: 'translate(-50%, -50%)',
                      maskImage: SCENE_SPLIT_FOUR_WAY_MASK,
                      WebkitMaskImage: SCENE_SPLIT_FOUR_WAY_MASK,
                      maskComposite: 'intersect',
                      WebkitMaskComposite: 'source-in',
                    }
                  : {
                      inset: 0,
                      maskImage: SCENE_VERTICAL_MASK,
                      WebkitMaskImage: SCENE_VERTICAL_MASK,
                    }
              }
            >
              {showDarkFallbackScene && (
                <img
                  src={sceneUrl}
                  alt=""
                  decoding="async"
                  className="absolute inset-0 h-full w-full object-cover object-center select-none"
                  style={{
                    filter: isSleepingActive ? 'brightness(0.72)' : 'brightness(1)',
                    transition: prefersReducedMotion ? 'none' : dimScene,
                  }}
                />
              )}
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
                    onError={() => {
                      if (slot.src) onPlaybackError?.();
                    }}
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
                    className={
                      isSplitStage
                        ? 'absolute inset-0 h-full w-full object-cover object-center'
                        : 'absolute inset-0 h-full w-full object-cover object-[56%_50%]'
                    }
                    style={{
                      opacity: isActiveSlot ? 1 : 0,
                      filter: isSleepingActive ? 'brightness(0.72)' : 'brightness(1)',
                      transition: prefersReducedMotion
                        ? 'none'
                        : `${isActiveSlot ? fadeIn : fadeOut}, ${dimScene}`,
                    }}
                  />
                );
              })}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{ background: DARK_FULL_FRAME_WATERMARK_VIGNETTE }}
              />
            </div>
            <div className="absolute inset-0" style={{ background: localReadabilityGradient }} />
          </>
        ) : (
        <>
        {/* Isolated compositing layer so Layer 2 `mix-blend-mode: screen` blends directly onto Layer 1 */}
        <div
          className="absolute"
          style={
            showNookScene
              ? { ...dioramaStyle, isolation: 'isolate' }
              : { inset: 0, isolation: 'isolate' }
          }
        >
          {/* Layer 1: Cozy Nook panoramic scene (sleeping dims to 0.7) OR faint static ambient glow in pure-black */}
          {showNookScene ? (
            <img
              src={sceneUrl}
              alt=""
              decoding="async"
              className="absolute inset-0 h-full w-full object-cover select-none"
              style={{
                filter: isSleepingActive ? 'brightness(0.7)' : 'brightness(1)',
                transition: prefersReducedMotion ? 'none' : dimScene,
                maskImage: isSplitStage ? SCENE_SPLIT_FOUR_WAY_MASK : SCENE_VERTICAL_MASK,
                WebkitMaskImage: isSplitStage ? SCENE_SPLIT_FOUR_WAY_MASK : SCENE_VERTICAL_MASK,
                ...(isSplitStage
                  ? { maskComposite: 'intersect', WebkitMaskComposite: 'source-in' }
                  : {}),
              }}
            />
          ) : !isFullFrame ? (
            <div className="absolute inset-0" style={{ background: PURE_BLACK_STATIC_GLOW }} />
          ) : null}

          {/* Layer 2: Dual <video> state animation (lighten-blended cutout OR full-frame cover) */}
          <div
            className="absolute"
            style={
              isFullFrame
                ? isSplitStage
                  ? {
                      width: '100%',
                      aspectRatio: '16 / 9',
                      left: '50%',
                      top: '52%',
                      transform: 'translate(-50%, -50%)',
                      maskImage: SCENE_SPLIT_FOUR_WAY_MASK,
                      WebkitMaskImage: SCENE_SPLIT_FOUR_WAY_MASK,
                      maskComposite: 'intersect',
                      WebkitMaskComposite: 'source-in',
                    }
                  : { inset: 0 }
                : showNookScene
                  ? {
                      left: '63%',
                      bottom: '15%',
                      width: '48%',
                      aspectRatio: '16 / 9',
                      transform: 'translateX(-50%)',
                      mixBlendMode: VIDEO_BLEND_MODE,
                    }
                  : {
                      left: '50%',
                      top: '50%',
                      width: isSplitStage ? '84%' : 'min(80%, 600px)',
                      aspectRatio: '16 / 9',
                      transform: 'translate(-50%, -50%)',
                      mixBlendMode: VIDEO_BLEND_MODE,
                    }
            }
          >
            {isFullFrame && sceneUrl && (
              <img src={sceneUrl} alt="" className="absolute inset-0 h-full w-full object-cover object-center" />
            )}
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
                  onError={() => {
                    if (slot.src) onPlaybackError?.();
                  }}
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
                  className={
                    isFullFrame
                      ? 'absolute inset-0 h-full w-full object-cover object-center'
                      : `absolute inset-0 h-full w-full object-contain ${
                          showNookScene ? 'object-bottom' : 'object-center'
                        }`
                  }
                  style={
                    isFullFrame
                      ? {
                          opacity: isActiveSlot ? 1 : 0,
                          transition: prefersReducedMotion ? 'none' : isActiveSlot ? fadeIn : fadeOut,
                        }
                      : {
                          opacity: isActiveSlot ? VIDEO_LAYER_OPACITY : 0,
                          filter: VIDEO_BLACK_POINT_FILTER,
                          maskImage: VIDEO_EDGE_MASK,
                          WebkitMaskImage: VIDEO_EDGE_MASK,
                          transition: prefersReducedMotion ? 'none' : isActiveSlot ? fadeIn : fadeOut,
                        }
                  }
                />
              );
            })}
            {isFullFrame && isSplitStage && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{ background: WARM_FULL_FRAME_WATERMARK_VIGNETTE }}
              />
            )}
          </div>
        </div>

        {/* Layer 3: Localized readability scrim (full-frame vignette or Ops pure-black gradient) */}
        {isFullFrame ? (
          <FullFrameStateOverlay surfaceContext={surfaceContext} overlay={overlay} />
        ) : (
          <div className="absolute inset-0" style={{ background: localReadabilityGradient }} />
        )}
        </>
        )}
      </div>
    </div>
  );
}
