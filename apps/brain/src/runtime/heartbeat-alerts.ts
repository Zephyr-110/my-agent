import type { AgentDatabase } from '../memory/db.js';

interface HeartbeatIncident {
  count: number;
  firstSeenAt: number;
  lastSeenAt: number;
  resolvedAt: number | null;
  notifyAfter?: number;
}

export class HeartbeatAlerts {
  constructor(
    private readonly db: AgentDatabase,
    private readonly mainSessionId: string,
    private readonly onNotice: (sessionId: string) => void
  ) {}

  sample(
    category: string,
    content: string | null,
    now: Date,
    { recovered = content === null, cooldownMs = 0 } = {},
  ): boolean {
    const key = `heartbeat.incident.${category}`;
    const sampledAt = now.getTime();
    const notified = this.db.runInTransaction(() => {
      const incident = this.db.getAppSetting<HeartbeatIncident>(key)?.value;
      if (incident && sampledAt <= (incident.resolvedAt ?? incident.lastSeenAt)) return false;

      let next: HeartbeatIncident;
      if (incident && incident.resolvedAt === null) {
        if (recovered) {
          next = { ...incident, resolvedAt: sampledAt };
          delete next.notifyAfter;
          this.db.setAppSetting(key, next);
          return false;
        }
        next = { ...incident, count: incident.count + 1, lastSeenAt: sampledAt };
      } else {
        if (content === null) return false;
        next = {
          count: 1,
          firstSeenAt: sampledAt,
          lastSeenAt: sampledAt,
          resolvedAt: null,
          notifyAfter: incident?.resolvedAt != null ? incident.resolvedAt + cooldownMs : sampledAt,
        };
      }

      const ready = content !== null && next.notifyAfter !== undefined && sampledAt >= next.notifyAfter
        && this.db.getSession(this.mainSessionId)?.kind === 'main';
      if (ready) {
        this.db.addMessage({ sessionId: this.mainSessionId, role: 'system', content });
        delete next.notifyAfter;
      }
      this.db.setAppSetting(key, next);
      return ready;
    });

    if (notified) this.onNotice(this.mainSessionId);
    return notified;
  }
}
