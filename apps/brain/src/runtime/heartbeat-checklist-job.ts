import type { VaultManager } from '../memory/vault.js';
import type { HeartbeatAlerts } from './heartbeat-alerts.js';
import type { ScheduledJob } from './scheduler.js';

export function createHeartbeatChecklistJob(deps: {
  alerts: HeartbeatAlerts;
  vault: VaultManager;
}): ScheduledJob {
  return {
    id: 'runtime.heartbeat_checklist',
    schedule: { kind: 'periodic' },
    resultKey: 'heartbeatChecklistAlerted',
    async run({ now }) {
      let markdown: string;
      try {
        markdown = deps.vault.readMemory('HEARTBEAT.md');
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'Vault file not found: memories/HEARTBEAT.md') {
          throw error;
        }
        markdown = '';
      }
      const openItems = markdown
        .split(/\r?\n/)
        .filter((line) => /^\s*-\s*\[\s\]\s+\S+/.test(line))
        .map((line) => line.trim());
      const content = openItems.length > 0
        ? `HEARTBEAT.md 有未完成事项：\n${openItems.join('\n')}`
        : null;
      return deps.alerts.sample('checklist', content, now);
    },
  };
}
