import type { LanguageModelUsage } from 'ai';
import type { AgentDatabase } from '../memory/db.js';

export const TOKEN_QUOTA_CODE = 'MONTHLY_TOKEN_LIMIT_EXCEEDED';

export class TokenQuotaError extends Error {
  constructor(period: string, limit: number) {
    super(`Monthly token limit of ${limit} reached for ${period} (UTC)`);
  }
}

/** One metered provider call at a time per account, so queued calls see settled usage. */
export class TokenQuota {
  private queue = Promise.resolve();

  constructor(
    private readonly db: AgentDatabase,
    private readonly defaultLimit: number,
  ) {
    db.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS monthly_token_usage (
        month TEXT PRIMARY KEY,
        tokens INTEGER NOT NULL
      )
    `);
  }

  setLimit(limit: number): void {
    this.db.setAppSetting('monthly_token_limit', limit);
  }

  status(month = new Date().toISOString().slice(0, 7)) {
    const limit = this.db.getAppSetting<number>('monthly_token_limit')?.value ?? this.defaultLimit;
    const row = this.db.sqlite.prepare('SELECT tokens FROM monthly_token_usage WHERE month = ?')
      .get(month) as { tokens: number } | undefined;
    return { month, limit, used_tokens: row?.tokens ?? 0 };
  }

  assertAvailable(month?: string): void {
    const status = this.status(month);
    if (status.used_tokens >= status.limit) throw new TokenQuotaError(status.month, status.limit);
  }

  async run<T>(call: (record: (usage: LanguageModelUsage) => void) => Promise<T>): Promise<T> {
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      const month = new Date().toISOString().slice(0, 7);
      this.assertAvailable(month);
      return await call((usage) => {
        const reported = usage.raw?.total_tokens ?? usage.raw?.totalTokenCount ?? usage.raw?.totalTokens;
        const tokens = typeof reported === 'number' ? reported
          : usage.totalTokens ?? ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0));
        if (!Number.isSafeInteger(tokens) || tokens <= 0) return;
        this.db.sqlite.prepare(`
          INSERT INTO monthly_token_usage (month, tokens) VALUES (?, ?)
          ON CONFLICT(month) DO UPDATE SET tokens = tokens + excluded.tokens
        `).run(month, tokens);
      });
    } finally {
      release();
    }
  }
}
