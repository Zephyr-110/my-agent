import type { TurnPhase } from './turnStateMachine.ts';

export type KoukouContinuousState = 'idle' | 'diary' | 'thinking' | 'waiting' | 'sleeping';
export type KoukouEventState = 'happy' | 'wake' | 'error';
export type KoukouStateName = KoukouContinuousState | KoukouEventState;

export interface KoukouEventPulse {
  stateName: KoukouEventState;
  seq: number;
}

/**
 * Real brain tool names that represent Koukou writing a diary/draft/copy.
 * Non-diary tools in Pet mode (e.g. `read_memory`, `list_pet_snippets`) have no separate
 * `working` animation in Koukou's 8-state set and map to `thinking`.
 */
export const KOUKOU_DIARY_TOOL_NAMES = new Set<string>([
  'draft_pet_daily',
  'draft_pet_promo',
  'record_daily_note',
]);

export function isKoukouDiaryTool(toolName: string | null | undefined): boolean {
  return Boolean(toolName && KOUKOU_DIARY_TOOL_NAMES.has(toolName));
}

export interface KoukouStateMapperInput {
  /** Active turn phase from real-event turnStateMachine */
  turnPhase: TurnPhase;
  /** True only when the active turn belongs to a Pet (Koukou) session */
  isPetTurn: boolean;
  /** True when real idle sleep threshold elapsed with no activity */
  isSleeping: boolean;
  /** Currently running tool name from `chat.tool_call` (null when idle) */
  activeToolName: string | null;
  /** True while PetView is triggering daily/reply draft generation */
  isDraftingInPetView: boolean;
  /** True when at least one L2 Pet draft approval (`social_promo`/`social_reply`) is pending */
  hasPendingPetApproval: boolean;
}

/**
 * Maps real UI/WebSocket signals into Koukou's continuous background states without modifying
 * Kuku's turnStateMachine or PetAvatarState semantics:
 * - Drafting diary / social copy (`draft_pet_daily` / `draft_pet_promo` / `record_daily_note`
 *   or PetView daily/reply drafting) -> `diary`
 * - Model generating / thinking (`thinking`, `streaming`, or non-diary Pet tool) -> `thinking`
 * - L2 draft awaiting review (`hasPendingPetApproval` or Pet `waiting_approval`) -> `waiting`
 * - Long inactivity (`isSleeping` while no Pet turn is running) -> `sleeping`
 * - Otherwise -> `idle`
 *
 * One-shot event states (`happy`, `wake`, `error`) are delivered separately via `KoukouEventPulse`
 * so the shared playback queue plays each once and returns cleanly to `idle`.
 */
export function resolveKoukouContinuousState(
  input: KoukouStateMapperInput
): KoukouContinuousState {
  if (
    input.isDraftingInPetView ||
    (input.isPetTurn && input.turnPhase === 'working' && isKoukouDiaryTool(input.activeToolName))
  ) {
    return 'diary';
  }

  if (
    input.isPetTurn &&
    (input.turnPhase === 'thinking' ||
      input.turnPhase === 'streaming' ||
      input.turnPhase === 'working')
  ) {
    return 'thinking';
  }

  if (input.hasPendingPetApproval || (input.isPetTurn && input.turnPhase === 'waiting_approval')) {
    return 'waiting';
  }

  if (input.isSleeping && (!input.isPetTurn || input.turnPhase === 'idle')) {
    return 'sleeping';
  }

  return 'idle';
}

/**
 * Optional dev/test visual verification override read from `?koukou_state=<state>` query param
 * (used strictly when inspecting all 8 states locally without mocking backend WS events).
 */
const VALID_KOUKOU_STATES = new Set<string>([
  'idle',
  'diary',
  'thinking',
  'waiting',
  'happy',
  'sleeping',
  'wake',
  'error',
]);

export function parseKoukouDebugStateParam(search: string): KoukouStateName | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('koukou_state')?.trim().toLowerCase();
    if (raw && VALID_KOUKOU_STATES.has(raw)) {
      return raw as KoukouStateName;
    }
  } catch {
    // Ignore malformed search strings
  }
  return null;
}
