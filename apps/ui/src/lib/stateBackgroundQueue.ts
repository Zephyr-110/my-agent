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

export type ActiveBgGroup =
  | 'idle'
  | 'sleeping'
  | 'wake'
  | 'thinking'
  | 'working'
  | 'done'
  | (string & {});

export interface StateBgEventPulse {
  stateName: string;
  seq: number;
}

export interface StateBgQueueState {
  current: QueuedStateClip | null;
  queue: QueuedStateClip[];
  activeGroup: ActiveBgGroup;
  lastTurnPhase: TurnPhase;
  lastIsSleeping: boolean;
  lastTargetState?: string | null;
  lastEventSeq?: number;
  seq: number;
}

export interface StateBgInput {
  turnPhase: TurnPhase;
  isSleeping: boolean;
  /** Optional persona-mapped continuous state name; when set, bypasses default turnPhase mapping */
  targetState?: string | null;
  /** Optional monotonic one-shot event pulse (plays once then queue returns to `idle`) */
  eventPulse?: StateBgEventPulse | null;
}

export function resolveManifestClipUrl(manifestUrl: string, fileName: string): string {
  const slashIdx = manifestUrl.lastIndexOf('/');
  const baseDir = slashIdx >= 0 ? manifestUrl.slice(0, slashIdx + 1) : '/';
  return `${baseDir}${fileName}`;
}

const manifestCache = new Map<string, StateBackgroundManifest>();
const manifestInFlight = new Map<string, Promise<StateBackgroundManifest | null>>();

export async function loadStateBackgroundManifest(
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
  const wakeFile = wakeEntry?.intro ?? wakeEntry?.loop ?? null;
  if (wakeFile) {
    seq += 1;
    clips.push(makeClip(seq, 'wake', wakeEntry?.intro ? 'intro' : 'loop', wakeFile, false));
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

function buildAnyStateLoopClips(
  manifest: StateBackgroundManifest,
  stateName: string,
  startSeq: number
): { clips: QueuedStateClip[]; nextSeq: number } {
  const entry = manifest.states[stateName] ?? manifest.states.idle;
  const resolvedName = manifest.states[stateName] ? stateName : 'idle';
  if (!entry) return { clips: [], nextSeq: startSeq };
  const clips: QueuedStateClip[] = [];
  let seq = startSeq;
  if (entry.intro) {
    seq += 1;
    clips.push(makeClip(seq, resolvedName, 'intro', entry.intro, false));
  }
  if (entry.loop) {
    seq += 1;
    clips.push(makeClip(seq, resolvedName, 'loop', entry.loop, true));
  }
  return { clips, nextSeq: seq };
}

function buildOneShotToIdleClips(
  manifest: StateBackgroundManifest,
  stateName: string,
  startSeq: number,
  followUpState = 'idle'
): { clips: QueuedStateClip[]; nextSeq: number } {
  const entry = manifest.states[stateName];
  const clips: QueuedStateClip[] = [];
  let seq = startSeq;
  const oneShotFile = entry?.intro ?? entry?.loop ?? null;
  if (oneShotFile) {
    seq += 1;
    clips.push(makeClip(seq, stateName, entry?.intro ? 'intro' : 'loop', oneShotFile, false));
  }
  const followUp = buildAnyStateLoopClips(manifest, followUpState, seq);
  clips.push(...followUp.clips);
  return { clips, nextSeq: followUp.nextSeq };
}

function activateClips(
  prev: StateBgQueueState,
  group: ActiveBgGroup,
  clips: QueuedStateClip[],
  nextSeq: number,
  input: StateBgInput
): StateBgQueueState {
  const eventSeq = input.eventPulse ? input.eventPulse.seq : prev.lastEventSeq;
  if (clips.length === 0) {
    return {
      ...prev,
      lastTurnPhase: input.turnPhase,
      lastIsSleeping: input.isSleeping,
      lastTargetState: input.targetState ?? prev.lastTargetState,
      lastEventSeq: eventSeq,
    };
  }
  return {
    current: clips[0]!,
    queue: clips.slice(1),
    activeGroup: group,
    lastTurnPhase: input.turnPhase,
    lastIsSleeping: input.isSleeping,
    lastTargetState: input.targetState ?? null,
    lastEventSeq: eventSeq,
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
    lastTargetState: input.targetState ?? null,
    lastEventSeq: input.eventPulse?.seq ?? 0,
    seq: 0,
  };

  if (input.targetState !== undefined || input.eventPulse !== undefined) {
    if (input.eventPulse && input.eventPulse.seq > 0 && manifest.states[input.eventPulse.stateName]) {
      const built = buildOneShotToIdleClips(manifest, input.eventPulse.stateName, 0);
      if (built.clips.length > 0) {
        return activateClips(empty, input.eventPulse.stateName, built.clips, built.nextSeq, input);
      }
    }
    const desired = input.targetState && manifest.states[input.targetState] ? input.targetState : 'idle';
    const built = buildAnyStateLoopClips(manifest, desired, 0);
    return activateClips(empty, desired, built.clips, built.nextSeq, input);
  }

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
  if (input.targetState !== undefined || input.eventPulse !== undefined) {
    const prevEventSeq = state.lastEventSeq ?? 0;
    const incomingPulse = input.eventPulse ?? null;
    const desired = input.targetState && manifest.states[input.targetState] ? input.targetState : 'idle';

    if (incomingPulse && incomingPulse.seq > prevEventSeq && manifest.states[incomingPulse.stateName]) {
      const built = buildOneShotToIdleClips(manifest, incomingPulse.stateName, state.seq);
      return activateClips(state, incomingPulse.stateName, built.clips, built.nextSeq, input);
    }

    if (state.current && state.lastTargetState === desired) {
      return state;
    }

    const isOneShotInFlight = Boolean(state.current && !state.current.loop && state.queue.length > 0);
    if (isOneShotInFlight) {
      if (desired === 'idle') {
        return { ...state, lastTurnPhase: input.turnPhase, lastIsSleeping: input.isSleeping, lastTargetState: desired };
      }
      if (state.current?.stateName === 'wake' && desired === 'thinking') {
        const followUp = buildAnyStateLoopClips(manifest, 'thinking', state.seq);
        return {
          ...state,
          queue: followUp.clips,
          seq: followUp.nextSeq,
          lastTurnPhase: input.turnPhase,
          lastIsSleeping: input.isSleeping,
          lastTargetState: desired,
        };
      }
    }

    if (state.activeGroup === desired && state.current) {
      return { ...state, lastTurnPhase: input.turnPhase, lastIsSleeping: input.isSleeping, lastTargetState: desired };
    }
    const built = buildAnyStateLoopClips(manifest, desired, state.seq);
    return activateClips(state, desired, built.clips, built.nextSeq, input);
  }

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
  return {
    ...state,
    current: next!,
    queue: rest,
    activeGroup: next!.stateName,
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
