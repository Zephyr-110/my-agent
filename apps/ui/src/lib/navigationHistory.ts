export interface HistoryDepthState {
  readonly depth: number;
}

export const INITIAL_HISTORY_DEPTH: HistoryDepthState = { depth: 0 };

export type BackNavigationAction = 'history-back' | 'fallback-home';

export type TenantView = 'chat' | 'schedules' | 'memory' | 'profile';

const VALID_TENANT_VIEWS = new Set<TenantView>(['chat', 'schedules', 'memory', 'profile']);

export function recordHistoryPush(state: HistoryDepthState): HistoryDepthState {
  return { depth: state.depth + 1 };
}

export function recordHistoryPop(state: HistoryDepthState): HistoryDepthState {
  return { depth: Math.max(0, state.depth - 1) };
}

/**
 * Decides whether pressing an in-app Back button should step back in browser history
 * or fall back directly to Home/Chat without ever ejecting the user from the site.
 */
export function decideBackNavigation(state: HistoryDepthState): BackNavigationAction {
  return state.depth > 0 ? 'history-back' : 'fallback-home';
}

export function parseTenantViewFromHistoryState(state: unknown): TenantView {
  if (state && typeof state === 'object' && 'tenantView' in state) {
    const raw = (state as { tenantView?: unknown }).tenantView;
    if (typeof raw === 'string' && VALID_TENANT_VIEWS.has(raw as TenantView)) {
      return raw as TenantView;
    }
  }
  return 'chat';
}
