import type { TaskDto, WsServerEvent } from '@my-agent/shared';
import type { PetAvatarState } from './petState.ts';

/**
 * Real-event-driven turn lifecycle phases (never faked with client-side timers):
 * - idle: resting / completed
 * - received: turn started (server accepted & queued task) -> awake
 * - thinking: silent LLM wait before first text delta or between tool steps -> thinking
 * - streaming: chat.delta tokens arriving -> working
 * - working: active tool call / shell command execution -> working
 * - waiting_approval: this turn generated an unresolved approval -> waiting_approval
 * - error: turn terminated abnormally (FAILED) -> alert
 */
export type TurnPhase =
  | 'idle'
  | 'received'
  | 'thinking'
  | 'streaming'
  | 'working'
  | 'waiting_approval'
  | 'error';

export interface TurnMachineState {
  phase: TurnPhase;
  activeTaskId: string | null;
  activeSessionId: string | null;
  lastFinishedTaskId: string | null;
  turnHasUnresolvedApproval: boolean;
  /** Latest real summary text (used only by the existing global top status bar, never added in chat) */
  summaryText: string;
}

export const INITIAL_TURN_MACHINE_STATE: TurnMachineState = {
  phase: 'idle',
  activeTaskId: null,
  activeSessionId: null,
  lastFinishedTaskId: null,
  turnHasUnresolvedApproval: false,
  summaryText: '运行正常 · 随时待命',
};

export type TurnMachineAction =
  | { type: 'ws_event'; event: WsServerEvent }
  | { type: 'approvals_synced'; pendingCount: number }
  | { type: 'session_task_synced'; task: TaskDto | null; sessionId: string }
  | { type: 'clear_error' };

function formatToolSummary(tool: string): string {
  switch (tool) {
    case 'exec_shell':
      return '正在执行主机命令…';
    case 'read_memory':
      return '正在翻阅记忆档案…';
    case 'write_memory':
      return '正在写入记忆档案…';
    case 'search_sessions':
    case 'read_session':
      return '正在检索历史对话…';
    case 'etckeeper_commit':
      return '正在保存配置快照…';
    case 'draft_pet_promo':
    case 'draft_pet_daily':
      return '正在起草社媒文案…';
    case 'record_daily_note':
      return '正在记录日常并过脱敏关口…';
    case 'list_pet_drafts':
    case 'review_pet_draft':
      return '正在运维过审宠物草稿…';
    case 'list_pet_snippets':
      return '正在翻看脱敏素材池…';
    case 'spawn_task':
      return '正在执行后台分身任务…';
    default:
      return `正在执行 ${tool}…`;
  }
}

export function reduceTurnState(
  state: TurnMachineState,
  action: TurnMachineAction
): TurnMachineState {
  if (action.type === 'clear_error') {
    if (state.phase !== 'error') return state;
    return {
      ...INITIAL_TURN_MACHINE_STATE,
      lastFinishedTaskId: state.lastFinishedTaskId,
    };
  }

  if (action.type === 'approvals_synced') {
    if (action.pendingCount === 0 && (state.phase === 'waiting_approval' || state.turnHasUnresolvedApproval)) {
      return {
        ...state,
        phase: state.phase === 'waiting_approval' ? 'idle' : state.phase,
        activeTaskId: state.phase === 'waiting_approval' ? null : state.activeTaskId,
        turnHasUnresolvedApproval: false,
        summaryText: state.phase === 'waiting_approval' ? '运行正常 · 随时待命' : state.summaryText,
      };
    }
    return state;
  }

  if (action.type === 'session_task_synced') {
    const { task, sessionId } = action;
    if (!task) {
      if (!state.activeTaskId || state.activeSessionId !== sessionId) return state;
      return {
        ...INITIAL_TURN_MACHINE_STATE,
        activeSessionId: sessionId,
        lastFinishedTaskId: state.lastFinishedTaskId,
      };
    }
    if (task.id === state.lastFinishedTaskId) return state;
    // Do not overwrite an already-active live state for the same task
    if (state.activeTaskId === task.id && state.phase !== 'idle') {
      return state;
    }
    if (task.status === 'PENDING') {
      return {
        ...state,
        phase: 'received',
        activeTaskId: task.id,
        activeSessionId: sessionId,
        turnHasUnresolvedApproval: false,
        summaryText: '已收到消息…',
      };
    }
    if (task.status === 'RUNNING') {
      return {
        ...state,
        phase: task.step_count === 0 ? 'thinking' : 'working',
        activeTaskId: task.id,
        activeSessionId: sessionId,
        turnHasUnresolvedApproval: false,
        summaryText: task.step_count === 0 ? '抠抠正在思考…' : '抠抠正在干活…',
      };
    }
    if (task.status === 'WAITING_APPROVAL') {
      return {
        ...state,
        phase: 'waiting_approval',
        activeTaskId: task.id,
        activeSessionId: sessionId,
        turnHasUnresolvedApproval: true,
        summaryText: '等待审批确认',
      };
    }
    return state;
  }

  const { event } = action;
  if ('task_id' in event.payload && event.payload.task_id === state.lastFinishedTaskId &&
      event.type !== 'task.status') return state;

  switch (event.type) {
    case 'task.status': {
      const { task_id, session_id, status, step, summary } = event.payload;
      const resolvedSessionId = session_id ?? state.activeSessionId;
      const lastFinishedTaskId = state.lastFinishedTaskId === task_id ? null : state.lastFinishedTaskId;

      if (status === 'PENDING') {
        return {
          ...state,
          lastFinishedTaskId,
          phase: 'received',
          activeTaskId: task_id,
          activeSessionId: resolvedSessionId,
          turnHasUnresolvedApproval: false,
          summaryText: '已收到消息…',
        };
      }

      if (status === 'RUNNING') {
        // Explicit thinking transition: start of task (step === 0) or explicit Thinking summary between turns
        if (step === 0 || summary === 'Thinking') {
          // If already streaming or running a tool on the exact same task at step 0, preserve it unless explicit Thinking
          if (
            summary !== 'Thinking' &&
            state.activeTaskId === task_id &&
            (state.phase === 'streaming' || state.phase === 'working')
          ) {
            return state;
          }
          return {
            ...state,
            lastFinishedTaskId,
            phase: 'thinking',
            activeTaskId: task_id,
            activeSessionId: resolvedSessionId,
            turnHasUnresolvedApproval: false,
            summaryText: '抠抠正在思考…',
          };
        }
        return {
          ...state,
          lastFinishedTaskId,
          phase: 'working',
          activeTaskId: task_id,
          activeSessionId: resolvedSessionId,
          turnHasUnresolvedApproval: false,
          summaryText: summary ? `抠抠正在干活 · ${summary}` : '抠抠正在干活…',
        };
      }

      // Never let another task's pause/terminal broadcast (e.g. subagent writeback on the same
      // parent session_id) clear or hijack the currently active main task.
      if (state.activeTaskId && state.activeTaskId !== task_id) return state;

      if (status === 'WAITING_APPROVAL') {
        return {
          ...state,
          phase: 'waiting_approval',
          activeTaskId: task_id,
          activeSessionId: resolvedSessionId,
          turnHasUnresolvedApproval: true,
          summaryText: '等待审批确认',
        };
      }

      if (status === 'WAITING_CONTINUE') {
        return {
          ...INITIAL_TURN_MACHINE_STATE,
          activeSessionId: resolvedSessionId,
          lastFinishedTaskId: state.lastFinishedTaskId,
          summaryText: '已达阶段轮次上限 · 等待点击继续',
        };
      }

      if (status === 'COMPLETED' || status === 'ABORTED' || status === 'FAILED') {
        // If this turn created an unresolved approval (e.g. promo draft), remain in waiting_approval until decided
        if (status === 'COMPLETED' && state.activeTaskId === task_id && state.turnHasUnresolvedApproval) {
          return {
            phase: 'waiting_approval',
            activeTaskId: null,
            activeSessionId: resolvedSessionId,
            lastFinishedTaskId: task_id,
            turnHasUnresolvedApproval: true,
            summaryText: '等待审批确认',
          };
        }
        return {
          ...INITIAL_TURN_MACHINE_STATE,
          activeSessionId: resolvedSessionId,
          lastFinishedTaskId: task_id,
          ...(status === 'FAILED' && {
            phase: 'error',
            summaryText: '任务执行异常，请查看对话详情',
          }),
        };
      }

      return state;
    }

    case 'chat.delta': {
      return {
        ...state,
        phase: 'streaming',
        activeTaskId: event.payload.task_id,
        activeSessionId: event.payload.session_id,
        turnHasUnresolvedApproval: state.turnHasUnresolvedApproval,
        summaryText: '抠抠正在回复…',
      };
    }

    case 'chat.tool_call': {
      const { task_id, session_id, tool, status } = event.payload;
      if (status === 'started') {
        return {
          ...state,
          phase: 'working',
          activeTaskId: task_id,
          activeSessionId: session_id,
          turnHasUnresolvedApproval: false,
          summaryText: formatToolSummary(tool),
        };
      }
      if (status === 'completed') {
        return {
          ...state,
          phase: 'thinking',
          activeTaskId: task_id,
          activeSessionId: session_id,
          turnHasUnresolvedApproval: state.turnHasUnresolvedApproval,
          summaryText: '抠抠正在思考…',
        };
      }
      if (status === 'waiting_approval') {
        return {
          ...state,
          phase: 'waiting_approval',
          activeTaskId: task_id,
          activeSessionId: session_id,
          turnHasUnresolvedApproval: true,
          summaryText: '等待审批确认',
        };
      }
      if (status === 'error') {
        return {
          ...state,
          phase: 'error',
          activeTaskId: task_id,
          activeSessionId: session_id,
          turnHasUnresolvedApproval: false,
          summaryText: `${tool} 执行遇到异常`,
        };
      }
      return state;
    }

    case 'ops.shell_output': {
      if (state.activeTaskId !== event.payload.task_id) return state;
      return {
        ...state,
        phase: 'working',
        activeTaskId: event.payload.task_id,
        activeSessionId: state.activeSessionId,
        turnHasUnresolvedApproval: false,
        summaryText: '正在执行主机命令…',
      };
    }

    case 'approval.created': {
      return {
        ...state,
        phase: 'waiting_approval',
        turnHasUnresolvedApproval: true,
        summaryText: '等待审批确认',
      };
    }

    default:
      return state;
  }
}

export function deriveAvatarState(
  turn: TurnMachineState,
  opts: { pendingApprovalsCount: number; isSleeping: boolean }
): PetAvatarState {
  if (turn.phase === 'error') return 'alert';
  if (
    turn.phase === 'waiting_approval' ||
    turn.turnHasUnresolvedApproval ||
    opts.pendingApprovalsCount > 0
  ) {
    return 'waiting_approval';
  }
  if (turn.phase === 'working' || turn.phase === 'streaming') return 'working';
  if (turn.phase === 'thinking') return 'thinking';
  if (turn.phase === 'received') return 'awake';
  return opts.isSleeping ? 'sleeping' : 'idle';
}

export function deriveSessionTurnAvatarState(
  turn: TurnMachineState,
  sessionId: string
): PetAvatarState | null {
  if (!sessionId || turn.activeSessionId !== sessionId) return null;
  switch (turn.phase) {
    case 'received':
      return 'awake';
    case 'thinking':
      return 'thinking';
    case 'streaming':
    case 'working':
      return 'working';
    case 'waiting_approval':
      return 'waiting_approval';
    case 'error':
      return 'alert';
    default:
      return null;
  }
}
