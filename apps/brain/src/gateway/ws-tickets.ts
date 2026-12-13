import crypto from 'node:crypto';
import type { Principal } from './auth-helpers.js';

export const WS_TICKET_TTL_MS = 30_000;
export const WS_TICKET_MAX_ENTRIES = 512;

interface PendingWsTicket {
  principal: Principal;
  expiresAt: number;
}

/**
 * Short-lived, single-use WebSocket ticket store for cross-origin clients (e.g. Capacitor Android
 * WebView) that cannot attach SameSite=Lax HttpOnly cookies on WebSocket upgrades.
 * Same-origin Web clients authenticate directly via the HttpOnly `agent_session` cookie.
 */
export class WsTicketStore {
  private readonly tickets = new Map<string, PendingWsTicket>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: { ttlMs?: number; maxEntries?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? WS_TICKET_TTL_MS;
    this.maxEntries = Math.max(1, opts.maxEntries ?? WS_TICKET_MAX_ENTRIES);
    this.now = opts.now ?? Date.now;
  }

  private pruneExpired(current: number): void {
    for (const [key, entry] of this.tickets.entries()) {
      if (entry.expiresAt <= current) {
        this.tickets.delete(key);
      }
    }
  }

  issue(principal: Principal): { ticket: string; expiresInMs: number } {
    const current = this.now();
    this.pruneExpired(current);

    while (this.tickets.size >= this.maxEntries) {
      const oldest = this.tickets.keys().next().value;
      if (oldest === undefined) break;
      this.tickets.delete(oldest);
    }

    const ticket = crypto.randomBytes(32).toString('base64url');
    this.tickets.set(ticket, {
      principal: { userId: principal.userId, sessionId: principal.sessionId },
      expiresAt: current + this.ttlMs,
    });
    return { ticket, expiresInMs: this.ttlMs };
  }

  consume(ticket: string): Principal | null {
    const trimmed = ticket.trim();
    if (!trimmed) return null;
    const entry = this.tickets.get(trimmed);
    this.tickets.delete(trimmed); // strict one-time use
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) return null;
    return entry.principal;
  }

  size(): number {
    return this.tickets.size;
  }
}
