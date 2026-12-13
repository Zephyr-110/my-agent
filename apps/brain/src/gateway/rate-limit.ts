import type { Context } from 'hono';

export const DEFAULT_RATE_LIMIT_MAX_KEYS = 4096;
export const MAX_CONCURRENT_SCRYPT = 2;
export const SCRYPT_RETRY_AFTER_SEC = 2;

export const MASTER_LOGIN_MAX_FAILURES = 10;
export const MASTER_LOGIN_WINDOW_MS = 15 * 60 * 1000;

export const USER_LOGIN_ACCOUNT_MAX_FAILURES = 10;
export const USER_LOGIN_IP_MAX_FAILURES = 30;
export const USER_LOGIN_WINDOW_MS = 15 * 60 * 1000;

export const REGISTER_IP_MAX_FAILURES = 10;
export const REGISTER_WINDOW_MS = 60 * 60 * 1000;

export const PASSKEY_LOGIN_OPTIONS_MAX_REQUESTS = 10;
export const PASSKEY_LOGIN_VERIFY_MAX_FAILURES = 10;
export const PASSKEY_LOGIN_WINDOW_MS = 15 * 60 * 1000;

/**
 * Extracts the real client IP behind local Caddy reverse proxy.
 * Caddy appends the real remote IP at the RIGHTMOST position of X-Forwarded-For;
 * reading the leftmost entry can be bypassed by client-supplied spoofed headers.
 */
export function extractClientIp(c: Context): string {
  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1]!;
    }
  }

  const realIp = c.req.header('x-real-ip')?.trim();
  if (realIp) return realIp;

  const incoming = (
    c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  )?.incoming;
  const remoteAddress = incoming?.socket?.remoteAddress?.trim();
  if (remoteAddress) return remoteAddress;

  return 'unknown';
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(opts: { maxKeys?: number; now?: () => number } = {}) {
    this.maxKeys = opts.maxKeys ?? DEFAULT_RATE_LIMIT_MAX_KEYS;
    this.now = opts.now ?? Date.now;
  }

  check(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const current = this.now();
    const list = this.buckets.get(key);
    if (!list || list.length === 0) {
      return { allowed: true, retryAfterSec: 0 };
    }

    const cutoff = current - windowMs;
    const active = list.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
      return { allowed: true, retryAfterSec: 0 };
    }
    if (active.length !== list.length) {
      this.buckets.set(key, active);
    }

    if (active.length >= limit) {
      const oldest = active[0]!;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - current) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(key: string, windowMs: number): void {
    const current = this.now();
    const cutoff = current - windowMs;
    const prev = this.buckets.get(key) ?? [];
    const active = prev.filter((ts) => ts > cutoff);
    active.push(current);

    // Re-insert to maintain approximate LRU eviction order
    this.buckets.delete(key);
    this.buckets.set(key, active);

    while (this.buckets.size > this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }

  size(): number {
    return this.buckets.size;
  }
}

export class ScryptConcurrencyGate {
  private active = 0;

  constructor(private readonly maxConcurrent: number = MAX_CONCURRENT_SCRYPT) {}

  tryAcquire(): (() => void) | null {
    if (this.active >= this.maxConcurrent) {
      return null;
    }
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
    };
  }

  inFlight(): number {
    return this.active;
  }
}

export interface AuthRateControl {
  limiter: SlidingWindowRateLimiter;
  scryptGate: ScryptConcurrencyGate;
}

export function createAuthRateControl(opts: {
  maxKeys?: number;
  maxConcurrentScrypt?: number;
  now?: () => number;
} = {}): AuthRateControl {
  return {
    limiter: new SlidingWindowRateLimiter({ maxKeys: opts.maxKeys, now: opts.now }),
    scryptGate: new ScryptConcurrencyGate(opts.maxConcurrentScrypt ?? MAX_CONCURRENT_SCRYPT),
  };
}
