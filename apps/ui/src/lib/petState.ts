export type PetAvatarState =
  | 'idle'
  | 'awake'
  | 'thinking'
  | 'working'
  | 'waiting_approval'
  | 'alert'
  | 'sleeping';

/**
 * Adjustable idle threshold before Coco transitions from `idle` -> `sleeping`.
 * Only triggers when no task is active, no approval is pending, and no real activity event occurred.
 */
export const SLEEP_IDLE_THRESHOLD_MS = 5 * 60 * 1000;

export const PET_STATE_LABELS: Record<PetAvatarState, string> = {
  idle: '待命中',
  awake: '已收到',
  thinking: '思考中',
  working: '干活中',
  waiting_approval: '等你批',
  alert: '出错了',
  sleeping: '打盹中',
};
