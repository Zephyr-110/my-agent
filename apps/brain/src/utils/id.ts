import crypto from 'node:crypto';

export function makeId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = crypto.randomBytes(6).toString('hex');
  return `${prefix}_${ts}_${rand}`;
}

export function nowMs(): number {
  return Date.now();
}

export function todayDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function yesterdayDateString(date = new Date()): string {
  const prev = new Date(date.getTime() - 24 * 60 * 60 * 1000);
  return todayDateString(prev);
}

/**
 * Simple async semaphore used to enforce:
 * - max 3 concurrent background sub-agents
 * - global serial mutex (permits = 1) for heavy browser / Douyin CLI tasks on 2C4G VPS
 */
export class AsyncSemaphore {
  private current = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxPermits: number) {
    if (maxPermits < 1) {
      throw new Error('AsyncSemaphore maxPermits must be >= 1');
    }
  }

  async acquire(): Promise<() => void> {
    if (this.current < this.maxPermits) {
      this.current += 1;
      return this.createRelease();
    }
    await new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
    this.current += 1;
    return this.createRelease();
  }

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }

  get activeCount(): number {
    return this.current;
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.current -= 1;
      const next = this.queue.shift();
      if (next) next();
    };
  }
}
