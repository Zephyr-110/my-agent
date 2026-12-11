import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SessionDto, WsServerEvent } from '@my-agent/shared';
import {
  type DefaultPersonaMode,
  getStoredDefaultPersona,
  getStoredPetStateBgMode,
  type PetStateBackgroundMode,
  setStoredDefaultPersona,
  setStoredPetStateBgMode,
} from './petStateBackground';
import {
  type KoukouEventPulse,
  type KoukouEventState,
  parseKoukouDebugStateParam,
  resolveKoukouContinuousState,
} from './petStateMapper';
import { resolveSessionTarget } from './sessionIsolation';
import type { TurnMachineState } from './turnStateMachine';
import type { WsSubscribeFn } from './ws';

interface UsePetBackgroundSignalsInput {
  authed: boolean;
  turnState: TurnMachineState;
  isSleeping: boolean;
  chatMode: 'main' | 'pet';
  sessions: SessionDto[];
  pendingPetApprovalCount: number;
  petDraftingActive: boolean;
  petHappyTriggerCount: number;
  subscribeWs: WsSubscribeFn;
}

export interface PetBackgroundSignals {
  targetState: string;
  eventPulse: KoukouEventPulse | null;
  isKoukouSleeping: boolean;
  defaultPersona: DefaultPersonaMode;
  setDefaultPersona: (next: DefaultPersonaMode) => void;
  petStateBgMode: PetStateBackgroundMode;
  setPetStateBgMode: (next: PetStateBackgroundMode) => void;
}

const ONE_SHOT_EVENT_STATES = new Set<string>(['happy', 'wake', 'error']);

/**
 * Derives Koukou's 8-state playback inputs (`targetState` + one-shot `eventPulse`) purely from
 * real WebSocket events, pending L2 Pet approvals, PetView drafting actions, and idle sleep state,
 * without touching Kuku's `turnStateMachine` or `PetAvatarState` semantics.
 */
export function usePetBackgroundSignals({
  authed,
  turnState,
  isSleeping,
  chatMode,
  sessions,
  pendingPetApprovalCount,
  petDraftingActive,
  petHappyTriggerCount,
  subscribeWs,
}: UsePetBackgroundSignalsInput): PetBackgroundSignals {
  const [defaultPersona, setDefaultPersonaState] = useState<DefaultPersonaMode>(() =>
    getStoredDefaultPersona()
  );
  const [petStateBgMode, setPetStateBgModeState] = useState<PetStateBackgroundMode>(() =>
    getStoredPetStateBgMode()
  );
  const [activeToolName, setActiveToolName] = useState<string | null>(null);
  const [eventPulse, setEventPulse] = useState<KoukouEventPulse | null>(null);
  const pulseSeqRef = useRef(0);
  const prevPhaseRef = useRef(turnState.phase);
  const prevHappyCountRef = useRef(petHappyTriggerCount);

  const setDefaultPersona = useCallback((next: DefaultPersonaMode) => {
    setDefaultPersonaState(next);
    setStoredDefaultPersona(next);
  }, []);

  const setPetStateBgMode = useCallback((next: PetStateBackgroundMode) => {
    setPetStateBgModeState(next);
    setStoredPetStateBgMode(next);
  }, []);

  const debugState = useMemo(() => {
    if (typeof window === 'undefined') return null;
    return parseKoukouDebugStateParam(window.location.search);
  }, []);

  // Track real active tool name for distinguishing `diary` tools vs general `thinking`
  useEffect(() => {
    if (!authed) return;
    return subscribeWs((event: WsServerEvent) => {
      if (event.type === 'chat.tool_call') {
        if (event.payload.status === 'started') {
          setActiveToolName(event.payload.tool);
        } else {
          setActiveToolName(null);
        }
      } else if (
        event.type === 'task.status' &&
        (event.payload.status === 'COMPLETED' ||
          event.payload.status === 'FAILED' ||
          event.payload.status === 'ABORTED')
      ) {
        setActiveToolName(null);
      }
    });
  }, [authed, subscribeWs]);

  const isPetTurn = useMemo(() => {
    if (turnState.activeSessionId) {
      const target = resolveSessionTarget(sessions, turnState.activeSessionId);
      if (target) return target.mode === 'pet';
    }
    return chatMode === 'pet';
  }, [chatMode, sessions, turnState.activeSessionId]);

  const emitPulse = (stateName: KoukouEventState) => {
    pulseSeqRef.current += 1;
    setEventPulse({ stateName, seq: pulseSeqRef.current });
  };

  // Emit one-shot `happy` when a Pet draft/approval is approved or published
  useEffect(() => {
    if (petHappyTriggerCount > prevHappyCountRef.current) {
      prevHappyCountRef.current = petHappyTriggerCount;
      emitPulse('happy');
    }
  }, [petHappyTriggerCount]);

  // Emit one-shot `wake` (user returns first message) and `error` (Pet task failed)
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = turnState.phase;
    if (!isPetTurn || prev === turnState.phase) return;
    if (turnState.phase === 'received' && prev === 'idle') {
      emitPulse('wake');
    } else if (turnState.phase === 'error') {
      emitPulse('error');
    }
  }, [isPetTurn, turnState.phase]);

  // Optional `?koukou_state=<state>` visual inspection hook for local QA
  const debugPulse = useMemo<KoukouEventPulse | null>(() => {
    if (debugState && ONE_SHOT_EVENT_STATES.has(debugState)) {
      return { stateName: debugState as KoukouEventState, seq: 999999 };
    }
    return null;
  }, [debugState]);

  const targetState = useMemo(() => {
    if (debugState) {
      return ONE_SHOT_EVENT_STATES.has(debugState) ? 'idle' : debugState;
    }
    return resolveKoukouContinuousState({
      turnPhase: turnState.phase,
      isPetTurn,
      isSleeping,
      activeToolName,
      isDraftingInPetView: petDraftingActive,
      hasPendingPetApproval: pendingPetApprovalCount > 0,
    });
  }, [
    activeToolName,
    debugState,
    isPetTurn,
    isSleeping,
    pendingPetApprovalCount,
    petDraftingActive,
    turnState.phase,
  ]);

  return {
    targetState,
    eventPulse: debugPulse ?? eventPulse,
    isKoukouSleeping: targetState === 'sleeping',
    defaultPersona,
    setDefaultPersona,
    petStateBgMode,
    setPetStateBgMode,
  };
}
