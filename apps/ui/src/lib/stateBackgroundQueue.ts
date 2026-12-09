import type { TurnPhase } from './turnStateMachine.ts';

export interface StateBackgroundManifestEntry {
  ambient: boolean;
  intro: string | null;
  introDuration: number | null;
  loop: string | null;
  loopDuration: number | null;
  loopMode: 'loop' | 'pingpong' | null;
  crossfadeMs?: number;
  wink?: string | null;
  winkDuration?: number | null;
}

export interface StateBackgroundManifest {
  persona?: string;
  displayName?: string;
  role?: string;
  format: string;
  resolution: string;
  fps: number;
  audio: boolean;
  states: Record<string, StateBackgroundManifestEntry>;
}

export interface QueuedStateClip {
  /** Monotonic unique id for this playback instance */
  id: string;
  stateName: string;
  part: 'intro' | 'wink' | 'loop';
  file: string;
  /** True only for continuous ambient loops; false for one-shots and single-cycle done-loop */
  loop: boolean;
}

export type ActiveBgGroup = 'idle' | 'sleeping' | 'wake' | 'thinking' | 'working' | 'done';

export interface StateBgQueueState {
  current: QueuedStateClip | null;
  queue: QueuedStateClip[];
  activeGroup: ActiveBgGroup;
  lastTurnPhase: TurnPhase;
  lastIsSleeping: boolean;
  seq: number;
}

export interface StateBgInput {
  turnPhase: TurnPhase;
  isSleeping: boolean;
}

export function resolveManifestClipUrl(manifestUrl: string, fileName: string): string {
  const slashIdx = manifestUrl.lastIndexOf('/');
  const baseDir = slashIdx >= 0 ? manifestUrl.slice(0, slashIdx + 1) : '/';
  return `${baseDir}${fileName}`;
}

function makeClip(
  seq: number,
  stateName: string,
  part: QueuedStateClip['part'],
  file: string,
  loop: boolean
): QueuedStateClip {
  return {
    id: `${seq}:${stateName}:${part}:${file}`,
    stateName,
    part,
    file,
    loop,
  };
}

function buildAmbientClips(
  manifest: StateBackgroundManifest,
  stateName: string,
  startSeq: number
): { clips: QueuedStateClip[]; nextSeq: number } {
  const entry = manifest.states[stateName];
  if (!entry || !entry.ambient) {
    return { clips: [], nextSeq: startSeq };
  }
  const clips: QueuedStateClip[] = [];
  let seq = startSeq;
  if (entry.intro) {
    seq += 1;
    clips.push(makeClip(seq, stateName, 'intro', entry.intro, false));
  }
  if (entry.loop) {
    seq += 1;
    clips.push(makeClip(seq, stateName, 'loop', entry.loop, true));
  }
  return { clips, nextSeq: seq };
}

function buildWakeToThinkingClips(
  manifest: StateBackgroundManifest,
  startSeq: number
): { clips: QueuedStateClip[]; nextSeq: number } {
  const clips: QueuedStateClip[] = [];
  let seq = startSeq;
  const wakeEntry = manifest.states.wake;
  if (wakeEntry?.intro) {
    seq += 1;
    clips.push(makeClip(seq, 'wake', 'intro', wakeEntry.intro, false));
  }
  const thinking = buildAmbientClips(manifest, 'thinking', seq);
  clips.push(...thinking.clips);
  return { clips, nextSeq: thinking.nextSeq };
}

function buildDoneToIdleClips(
  manifest: StateBackgroundManifest,
  startSeq: number
): { clips: QueuedStateClip[]; nextSeq: number } {
  const clips: QueuedStateClip[] = [];
  let seq = startSeq;
  const doneEntry = manifest.states.done;
  if (doneEntry?.intro) {
    seq += 1;
    clips.push(makeClip(seq, 'done', 'intro', doneEntry.intro, false));
  }
  if (doneEntry?.wink) {
    seq += 1;
    clips.push(makeClip(seq, 'done', 'wink', doneEntry.wink, false));
  }
  if (doneEntry?.loop) {
    // Play exactly one full cycle of done-loop, then transition to idle-loop
    seq += 1;
    clips.push(makeClip(seq, 'done', 'loop', doneEntry.loop, false));
  }
  const idle = buildAmbientClips(manifest, 'idle', seq);
  clips.push(...idle.clips);
  return { clips, nextSeq: idle.nextSeq };
}

function activateClips(
  prev: StateBgQueueState,
  group: ActiveBgGroup,
  clips: QueuedStateClip[],
  nextSeq: number,
  input: StateBgInput
): StateBgQueueState {
  if (clips.length === 0) {
    return {
      ...prev,
      lastTurnPhase: input.turnPhase,
      lastIsSleeping: input.isSleeping,
    };
  }
  return {
    current: clips[0]!,
    queue: clips.slice(1),
    activeGroup: group,
    lastTurnPhase: input.turnPhase,
    lastIsSleeping: input.isSleeping,
    seq: nextSeq,
  };
}

function isActiveTurnPhase(phase: TurnPhase): boolean {
  return (
    phase === 'received' ||
    phase === 'thinking' ||
    phase === 'streaming' ||
    phase === 'working'
  );
}

/**
 * Creates the initial background playback queue from the current turn state & manifest.
 * Purely personality-agnostic: driven strictly by manifest entries and their `ambient` flags.
 */
export function createInitialStateBgQueue(
  manifest: StateBackgroundManifest,
  input: StateBgInput
): StateBgQueueState {
  const empty: StateBgQueueState = {
    current: null,
    queue: [],
    activeGroup: 'idle',
    lastTurnPhase: input.turnPhase,
    lastIsSleeping: input.isSleeping,
    seq: 0,
  };

  if (input.turnPhase === 'received') {
    const built = buildWakeToThinkingClips(manifest, 0);
    if (built.clips.length > 0) {
      return activateClips(empty, 'wake', built.clips, built.nextSeq, input);
    }
  }
  if (input.turnPhase === 'thinking') {
    const built = buildAmbientClips(manifest, 'thinking', 0);
    if (built.clips.length > 0) {
      return activateClips(empty, 'thinking', built.clips, built.nextSeq, input);
    }
  }
  if (input.turnPhase === 'working' || input.turnPhase === 'streaming') {
    const built = buildAmbientClips(manifest, 'working', 0);
    if (built.clips.length > 0) {
      return activateClips(empty, 'working', built.clips, built.nextSeq, input);
    }
  }
  if (input.turnPhase === 'idle' && input.isSleeping) {
    const built = buildAmbientClips(manifest, 'sleeping', 0);
    if (built.clips.length > 0) {
      return activateClips(empty, 'sleeping', built.clips, built.nextSeq, input);
    }
  }

  // Default ambient baseline (including cold boot during waiting_approval / error attention states)
  const idle = buildAmbientClips(manifest, 'idle', 0);
  return activateClips(empty, 'idle', idle.clips, idle.nextSeq, input);
}

/**
 * Transitions the playback queue strictly according to manifest `ambient` flags and turn lifecycle:
 * - waiting_approval / error (non-ambient attention states): preserve current ambient background
 * - received: wake-intro (once) -> thinking-intro -> thinking-loop
 * - thinking: thinking-intro -> thinking-loop (does not interrupt an in-flight wake-intro)
 * - working / streaming: working-intro -> working-loop
 * - sleeping (idle + isSleeping): sleeping-intro -> sleeping-loop
 * - turn completed (active turn -> idle): done-intro -> done-wink -> done-loop (1 cycle) -> idle-loop
 * - idle: idle-loop (allows in-flight done sequence to complete naturally)
 */
export function reduceStateBgOnInput(
  state: StateBgQueueState,
  input: StateBgInput,
  manifest: StateBackgroundManifest
): StateBgQueueState {
  if (
    state.current &&
    state.lastTurnPhase === input.turnPhase &&
    state.lastIsSleeping === input.isSleeping
  ) {
    return state;
  }

  // Attention states (waiting_approval / error) belong exclusively to top-bar avatar: keep ambient background
  if (input.turnPhase === 'waiting_approval' || input.turnPhase === 'error') {
    const mappedName = input.turnPhase === 'waiting_approval' ? 'waiting' : 'error';
    const isNonAmbient = manifest.states[mappedName]?.ambient !== true;
    if (isNonAmbient) {
      if (!state.current) {
        const idle = buildAmbientClips(manifest, 'idle', state.seq);
        return activateClips(state, 'idle', idle.clips, idle.nextSeq, input);
      }
      return {
        ...state,
        lastTurnPhase: input.turnPhase,
        lastIsSleeping: input.isSleeping,
      };
    }
  }

  if (input.turnPhase === 'received') {
    if (state.activeGroup === 'wake' && state.current?.stateName === 'wake') {
      return {
        ...state,
        lastTurnPhase: input.turnPhase,
        lastIsSleeping: input.isSleeping,
      };
    }
    const built = buildWakeToThinkingClips(manifest, state.seq);
    return activateClips(state, 'wake', built.clips, built.nextSeq, input);
  }

  if (input.turnPhase === 'thinking') {
    // Allow wake-intro to finish naturally because thinking-intro -> thinking-loop is already queued behind it
    if (state.activeGroup === 'wake' && state.current?.stateName === 'wake') {
      return {
        ...state,
        lastTurnPhase: input.turnPhase,
        lastIsSleeping: input.isSleeping,
      };
    }
    if (state.activeGroup === 'thinking' && state.current) {
      return {
        ...state,
        lastTurnPhase: input.turnPhase,
        lastIsSleeping: input.isSleeping,
      };
    }
    const built = buildAmbientClips(manifest, 'thinking', state.seq);
    return activateClips(state, 'thinking', built.clips, built.nextSeq, input);
  }

  if (input.turnPhase === 'working' || input.turnPhase === 'streaming') {
    if (state.activeGroup === 'working' && state.current) {
      return {
        ...state,
        lastTurnPhase: input.turnPhase,
        lastIsSleeping: input.isSleeping,
      };
    }
    const built = buildAmbientClips(manifest, 'working', state.seq);
    return activateClips(state, 'working', built.clips, built.nextSeq, input);
  }

  // TurnPhase === 'idle'
  if (input.isSleeping) {
    if (state.activeGroup === 'sleeping' && state.current) {
      return {
        ...state,
        lastTurnPhase: input.turnPhase,
        lastIsSleeping: input.isSleeping,
      };
    }
    const built = buildAmbientClips(manifest, 'sleeping', state.seq);
    return activateClips(state, 'sleeping', built.clips, built.nextSeq, input);
  }

  // Turn completed (active non-error turn -> idle): play done sequence -> back to idle-loop
  if (isActiveTurnPhase(state.lastTurnPhase)) {
    const built = buildDoneToIdleClips(manifest, state.seq);
    return activateClips(state, 'done', built.clips, built.nextSeq, input);
  }

  // Allow an in-flight done sequence to finish cleanly into idle-loop
  if (state.activeGroup === 'done' && state.current) {
    return {
      ...state,
      lastTurnPhase: input.turnPhase,
      lastIsSleeping: input.isSleeping,
    };
  }

  if (state.activeGroup === 'idle' && state.current) {
    return {
      ...state,
      lastTurnPhase: input.turnPhase,
      lastIsSleeping: input.isSleeping,
    };
  }

  const idle = buildAmbientClips(manifest, 'idle', state.seq);
  return activateClips(state, 'idle', idle.clips, idle.nextSeq, input);
}

/**
 * Advances to the next queued clip when a one-shot (or single-cycle done-loop) finishes playing.
 */
export function reduceStateBgOnClipEnded(state: StateBgQueueState): StateBgQueueState {
  if (state.queue.length === 0) return state;
  const [next, ...rest] = state.queue;
  let nextGroup: ActiveBgGroup = state.activeGroup;
  if (next!.stateName === 'thinking') {
    nextGroup = 'thinking';
  } else if (next!.stateName === 'idle') {
    nextGroup = 'idle';
  } else if (next!.stateName === 'working') {
    nextGroup = 'working';
  } else if (next!.stateName === 'sleeping') {
    nextGroup = 'sleeping';
  }
  return {
    ...state,
    current: next!,
    queue: rest,
    activeGroup: nextGroup,
  };
}

/**
 * Selects a static first-frame poster clip for `prefers-reduced-motion: reduce`.
 */
export function resolveReducedMotionClipFile(
  state: StateBgQueueState,
  manifest: StateBackgroundManifest
): string | null {
  const preferredState =
    state.activeGroup === 'wake'
      ? 'thinking'
      : state.activeGroup === 'done'
        ? 'idle'
        : state.activeGroup;
  const entry = manifest.states[preferredState] ?? manifest.states.idle;
  return entry?.loop ?? entry?.intro ?? manifest.states.idle?.loop ?? null;
}
