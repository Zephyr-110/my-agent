import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { SocialPlatform } from '@my-agent/shared';
import type { BrainConfig } from '../config.js';
import { AsyncSemaphore } from '../utils/id.js';

const execFileAsync = promisify(execFile);

export interface PublishResult {
  ok: boolean;
  externalId?: string;
  error?: string;
  simulated?: boolean;
}

export interface SocialMentionItem {
  id: string;
  platform: SocialPlatform;
  author: string;
  text: string;
  created_at: string;
}

export interface SocialAdapterStatus {
  x: {
    mode: 'oauth2' | 'oauth1' | 'simulated';
    configured: boolean;
    can_read_mentions: boolean;
  };
  douyin: {
    mode: 'cli' | 'simulated';
    configured: boolean;
    cli_bin: string;
    busy: boolean;
  };
}

function rfc3986Encode(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

/**
 * Zero-dependency RFC 5849 OAuth 1.0a HMAC-SHA1 Authorization header builder for X API v2.
 */
export function buildOAuth1Header(input: {
  method: string;
  url: string;
  consumerKey: string;
  consumerSecret: string;
  accessToken: string;
  accessSecret: string;
  queryParams?: Record<string, string>;
  nonce?: string;
  timestamp?: string;
}): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: input.consumerKey,
    oauth_nonce: input.nonce ?? crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: input.timestamp ?? String(Math.floor(Date.now() / 1000)),
    oauth_token: input.accessToken,
    oauth_version: '1.0',
  };

  const parsedUrl = new URL(input.url);
  const allParams: Array<[string, string]> = [];
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    allParams.push([k, v]);
  }
  if (input.queryParams) {
    for (const [k, v] of Object.entries(input.queryParams)) {
      allParams.push([k, v]);
    }
  }
  for (const [k, v] of Object.entries(oauthParams)) {
    allParams.push([k, v]);
  }

  allParams.sort(([k1, v1], [k2, v2]) =>
    k1 === k2 ? (v1 < v2 ? -1 : v1 > v2 ? 1 : 0) : k1 < k2 ? -1 : 1
  );

  const paramString = allParams
    .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
    .join('&');

  const baseUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;
  const signatureBase = [
    input.method.toUpperCase(),
    rfc3986Encode(baseUrl),
    rfc3986Encode(paramString),
  ].join('&');

  const signingKey = `${rfc3986Encode(input.consumerSecret)}&${rfc3986Encode(input.accessSecret)}`;
  const signature = crypto
    .createHmac('sha1', signingKey)
    .update(signatureBase, 'utf8')
    .digest('base64');

  const headerPairs = Object.entries({ ...oauthParams, oauth_signature: signature })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${rfc3986Encode(k)}="${rfc3986Encode(v)}"`)
    .join(', ');

  return `OAuth ${headerPairs}`;
}

/**
 * Isolated SocialAdapter for X (official API v2 OAuth 2.0 / OAuth 1.0a) and Douyin (open CLI).
 * - Physically separate from `ops-hand` (zero shell access to host).
 * - Heavy CLI/browser tasks are guarded by a global serial mutex (`permits = 1`)
 *   to protect the 2C4G VPS memory envelope.
 */
export class SocialAdapter {
  public readonly heavyTaskMutex = new AsyncSemaphore(1);

  constructor(private readonly config: BrainConfig) {}

  getStatus(): SocialAdapterStatus {
    const xMode = this.detectXAuthMode();
    const douyinEnabled = Boolean(process.env.DOUYIN_CLI_ENABLED);
    return {
      x: {
        mode: xMode,
        configured: xMode !== 'simulated',
        can_read_mentions: xMode !== 'simulated' && Boolean(process.env.X_USER_ID),
      },
      douyin: {
        mode: douyinEnabled ? 'cli' : 'simulated',
        configured: douyinEnabled,
        cli_bin: this.config.douyinCliBin,
        busy: this.heavyTaskMutex.activeCount > 0,
      },
    };
  }

  async publish(input: {
    platform: SocialPlatform;
    content: string;
    mediaPaths?: string[];
    replyToId?: string;
  }): Promise<PublishResult> {
    if (input.platform === 'x') {
      return this.publishToX(input.content, input.replyToId);
    }
    return this.publishToDouyin(input.content, input.mediaPaths ?? []);
  }

  async fetchRecentXMentions(maxResults = 5): Promise<SocialMentionItem[]> {
    const mode = this.detectXAuthMode();
    const userId = process.env.X_USER_ID;
    if (mode === 'simulated' || !userId) {
      return [];
    }

    const limit = Math.min(20, Math.max(5, maxResults));
    const url = `https://api.twitter.com/2/users/${encodeURIComponent(userId)}/mentions?max_results=${limit}&tweet.fields=created_at,author_id`;
    const authHeader = this.buildXAuthHeader('GET', url);
    if (!authHeader) return [];

    try {
      const resp = await fetch(url, {
        method: 'GET',
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(15_000),
      });
      if (!resp.ok) return [];
      const json = (await resp.json().catch(() => ({}))) as {
        data?: Array<{ id: string; text: string; author_id?: string; created_at?: string }>;
      };
      return (json.data ?? []).map((item) => ({
        id: item.id,
        platform: 'x',
        author: item.author_id || 'unknown',
        text: item.text,
        created_at: item.created_at || new Date().toISOString(),
      }));
    } catch {
      return [];
    }
  }

  private detectXAuthMode(): 'oauth2' | 'oauth1' | 'simulated' {
    if (process.env.X_API_USER_TOKEN || process.env.X_API_BEARER_TOKEN) {
      return 'oauth2';
    }
    if (
      process.env.X_API_KEY &&
      process.env.X_API_SECRET &&
      process.env.X_ACCESS_TOKEN &&
      process.env.X_ACCESS_SECRET
    ) {
      return 'oauth1';
    }
    return 'simulated';
  }

  private buildXAuthHeader(method: string, url: string): string | null {
    const bearer = process.env.X_API_USER_TOKEN || process.env.X_API_BEARER_TOKEN;
    if (bearer) {
      return `Bearer ${bearer}`;
    }
    if (
      process.env.X_API_KEY &&
      process.env.X_API_SECRET &&
      process.env.X_ACCESS_TOKEN &&
      process.env.X_ACCESS_SECRET
    ) {
      return buildOAuth1Header({
        method,
        url,
        consumerKey: process.env.X_API_KEY,
        consumerSecret: process.env.X_API_SECRET,
        accessToken: process.env.X_ACCESS_TOKEN,
        accessSecret: process.env.X_ACCESS_SECRET,
      });
    }
    return null;
  }

  private async publishToX(content: string, replyToId?: string): Promise<PublishResult> {
    const url = 'https://api.twitter.com/2/tweets';
    const authHeader = this.buildXAuthHeader('POST', url);
    if (!authHeader) {
      return {
        ok: true,
        externalId: `sim_x_${Date.now()}`,
        simulated: true,
      };
    }

    const body: Record<string, unknown> = { text: content.slice(0, 280) };
    if (replyToId) {
      body.reply = { in_reply_to_tweet_id: replyToId };
    }

    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        data?: { id?: string };
        detail?: string;
        title?: string;
      };
      if (!resp.ok) {
        return {
          ok: false,
          error: json.detail || json.title || `X API error HTTP ${resp.status}`,
        };
      }
      return {
        ok: true,
        externalId: json.data?.id ?? `x_${Date.now()}`,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private async publishToDouyin(content: string, mediaPaths: string[]): Promise<PublishResult> {
    // Enforce strict global serial lock on Douyin CLI / browser automation
    return this.heavyTaskMutex.runExclusive(async () => {
      if (!process.env.DOUYIN_CLI_ENABLED) {
        return {
          ok: true,
          externalId: `sim_dy_${Date.now()}`,
          simulated: true,
        };
      }

      const args = this.buildDouyinArgs(content, mediaPaths);
      try {
        const { stdout } = await execFileAsync(this.config.douyinCliBin, args, {
          timeout: 120_000,
          // Strictly minimal env: never leak LLM keys, Master Token, or HMAC secret to external CLI
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            DOUYIN_COOKIE_PATH: process.env.DOUYIN_COOKIE_PATH,
            MEDIA_TMP_DIR: this.config.mediaTmpDir,
          },
        });
        const idMatch = stdout.match(/post_id[=:]\s*([A-Za-z0-9_-]+)/i);
        return {
          ok: true,
          externalId: idMatch?.[1] ?? `dy_${Date.now()}`,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
  }

  private buildDouyinArgs(content: string, mediaPaths: string[]): string[] {
    const customTemplate = process.env.DOUYIN_CLI_ARGS_JSON;
    if (customTemplate) {
      try {
        const parsed = JSON.parse(customTemplate);
        if (Array.isArray(parsed)) {
          return parsed.map((arg) =>
            String(arg).replace(/\{\{(caption|media)\}\}/g, (_, key) =>
              key === 'caption' ? content : mediaPaths[0] ?? ''
            )
          );
        }
      } catch {
        // fallback to default args
      }
    }
    const args = ['publish', '--caption', content];
    for (const m of mediaPaths) {
      args.push('--media', m);
    }
    return args;
  }
}
