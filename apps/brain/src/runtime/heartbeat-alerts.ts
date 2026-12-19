import type { AgentDatabase } from '../memory/db.js';

interface HeartbeatIncident {
  count: number;
  firstSeenAt: number;
  lastSeenAt: number;
  resolvedAt: number | null;
}

export class HeartbeatAlerts {
  constructor(
    private readonly db: AgentDatabase,
    private readonly mainSessionId: string,
    private readonly onNotice: (sessionId: string) => void
  ) {}

  sample(category: string, content: string | null, now: Date): boolean {
    const key = `heartbeat.incident.${category}`;
    const sampledAt = now.getTime();
    const opened = this.db.sqlite.transaction(() => {
      const incident = this.db.getAppSetting<HeartbeatIncident>(key)?.value;
      if (incident && sampledAt <= (incident.resolvedAt ?? incident.lastSeenAt)) return false;

      if (incident && incident.resolvedAt === null) {
        this.db.setAppSetting(key, content === null
          ? { ...incident, resolvedAt: sampledAt }
          : { ...incident, count: incident.count + 1, lastSeenAt: sampledAt });
        return false;
      }

      if (content === null || this.db.getSession(this.mainSessionId)?.kind !== 'main') return false;
      this.db.addMessage({ sessionId: this.mainSessionId, role: 'system', content });
      this.db.setAppSetting<HeartbeatIncident>(key, {
        count: 1,
        firstSeenAt: sampledAt,
        lastSeenAt: sampledAt,
        resolvedAt: null,
      });
      return true;
    })();

    if (opened) this.onNotice(this.mainSessionId);
    return opened;
  }
}
