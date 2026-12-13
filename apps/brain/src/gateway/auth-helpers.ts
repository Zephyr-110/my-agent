import crypto from 'node:crypto';
import type { Context } from 'hono';
import { setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import type { HandClientLike } from '../adapters/hand-client.js';
import type { LlmRouter } from '../adapters/llm.js';
import type { NotifyAdapter } from '../adapters/notify.js';
import type { SocialAdapter } from '../adapters/social.js';
import type { WebAdapter } from '../adapters/web.js';
import type { ApprovalService } from '../approval/service.js';
import type { BrainConfig } from '../config.js';
import type { UploadService } from '../media/uploads.js';
import type { BackupService } from '../memory/backup.js';
import type { AgentDatabase, AuthMethod } from '../memory/db.js';
import type { VaultManager } from '../memory/vault.js';
import type { PetPersonaService } from '../persona/pet.js';
import type { SkillRegistry } from '../persona/skills.js';
import type { RuntimeEngine } from '../runtime/engine.js';
import type { OpsPetBridgeService } from '../runtime/ops-pet-bridge.js';
import type { ScheduledTaskRunner } from '../runtime/scheduled-tasks.js';
import { OWNER_ID } from '../tenants/layout.js';
import type { TokenQuota } from '../tenants/quota.js';
import type { PasskeyService } from './passkey.js';
import type { WsHub } from './ws-hub.js';
import type { WsTicketStore } from './ws-tickets.js';

export interface TenantAppDeps {
  userId: string;
  config: BrainConfig;
  db: AgentDatabase;
  vault: VaultManager;
  skills: SkillRegistry;
  llm: LlmRouter;
  scheduledTasks: ScheduledTaskRunner;
  runtime: RuntimeEngine;
  wsHub: WsHub;
  uploads: UploadService;
  quota: TokenQuota;
}

export interface BrainAppDeps extends TenantAppDeps {
  hand: HandClientLike;
  notify: NotifyAdapter;
  social: SocialAdapter;
  web: WebAdapter;
  approvals: ApprovalService;
  pet: PetPersonaService;
  opsPetBridge: OpsPetBridgeService;
  passkey: PasskeyService;
  wsTickets: WsTicketStore;
  backup: BackupService;
}

export interface Principal {
  userId: string;
  sessionId: string | null;
}

export type AuthEnv = { Variables: { principal: Principal; tenant: TenantAppDeps } };

export const SESSION_COOKIE_NAME = 'agent_session';
export const SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30 days

export async function readRequestJson(c: Context, fallback: unknown = {}): Promise<unknown> {
  const body: unknown = await c.req.json().catch(() => fallback);
  if (body && typeof body === 'object' && Object.hasOwn(body, 'user_id')) {
    throw new HTTPException(400, { res: c.json({
      ok: false,
      error: { code: 'BAD_REQUEST', message: 'The authenticated session selects the account' },
    }, 400) });
  }
  return body;
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isMasterTokenMatch(candidate: string | undefined, masterToken: string): boolean {
  if (!candidate) return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  return timingSafeEqualStr(trimmed, masterToken);
}

export function isAuthorizedToken(
  candidate: string | undefined,
  masterToken: string,
  db?: AgentDatabase
): boolean {
  return resolvePrincipal(candidate, masterToken, db) !== null;
}

export function resolvePrincipal(
  candidate: string | undefined,
  masterToken: string,
  db?: AgentDatabase
): Principal | null {
  const token = candidate?.trim();
  if (!token) return null;
  if (isMasterTokenMatch(token, masterToken)) return { userId: OWNER_ID, sessionId: null };
  const session = db?.findActiveAuthSessionByHash(hashSessionToken(token));
  return session ? { userId: session.user_id, sessionId: session.id } : null;
}

export function buildAllowedOriginSet(config: BrainConfig): Set<string> {
  const set = new Set<string>();
  for (const raw of config.corsAllowedOrigins) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const origin = new URL(trimmed).origin;
      set.add(origin !== 'null' ? origin : trimmed);
    } catch {
      set.add(trimmed);
    }
  }
  return set;
}

export function shouldUseSecureCookie(
  c: { req: { header: (k: string) => string | undefined; url: string } },
  config: BrainConfig
): boolean {
  if (config.isProduction) return true;
  if (config.publicBaseUrl.startsWith('https://')) return true;
  if (c.req.header('x-forwarded-proto') === 'https') return true;
  return c.req.url.startsWith('https://');
}

export function summarizeUserAgent(ua: string | undefined): string {
  if (!ua || !ua.trim()) return 'Unknown Client';
  return ua.trim().slice(0, 80);
}

export function resolveRequestOrigin(c: {
  req: { header: (k: string) => string | undefined; url: string };
}): string {
  return c.req.header('origin') || new URL(c.req.url).origin;
}

export function resolveValidatedOrigin(
  c: { req: { header: (k: string) => string | undefined; url: string } },
  allowedOrigins: ReadonlySet<string>
): string | null {
  const headerOrigin = c.req.header('origin')?.trim();
  const candidate =
    headerOrigin !== undefined
      ? headerOrigin
      : (() => {
          try {
            return new URL(c.req.url).origin;
          } catch {
            return '';
          }
        })();
  if (!candidate || candidate === 'null') return null;

  let normalized: string;
  try {
    const parsed = new URL(candidate);
    normalized = parsed.origin !== 'null' ? parsed.origin : candidate;
  } catch {
    return null;
  }

  // Require exact origin serialization (no trailing path/slash) and allowlist membership.
  if (normalized !== candidate) return null;
  return allowedOrigins.has(normalized) ? normalized : null;
}

export function issueDeviceSession(
  deps: Pick<BrainAppDeps, 'config' | 'db'>,
  c: Parameters<typeof setCookie>[0],
  authMethod: AuthMethod,
  userId: string,
  labelSuffix?: string
): { sessionToken: string; sessionId: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const deviceId = c.req.header('X-Agent-Device');
  const uaLabel = summarizeUserAgent(c.req.header('user-agent'));
  const label = labelSuffix ? `${labelSuffix} · ${uaLabel}` : uaLabel;
  const session = deps.db.createAuthSession({
    userId,
    tokenHash: hashSessionToken(rawToken),
    label,
    authMethod,
    ttlMs: SESSION_TTL_SEC * 1000,
    ...(/^[a-f0-9]{32}$/.test(deviceId ?? '') ? { deviceFingerprint: hashSessionToken(deviceId!) } : {}),
  });
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: shouldUseSecureCookie(c, deps.config),
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SEC,
  });
  return { sessionToken: rawToken, sessionId: session.id };
}
