import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie } from 'hono/cookie';
import { LoginBodySchema } from '@my-agent/shared';
import { z } from 'zod';
import { type AccountStore, RegistrationError } from '../../tenants/accounts.js';
import { OWNER_ID } from '../../tenants/layout.js';
import {
  type AuthEnv,
  type BrainAppDeps,
  hashSessionToken,
  isMasterTokenMatch,
  issueDeviceSession,
  readRequestJson,
  resolveRequestOrigin,
  resolvePrincipal,
  SESSION_COOKIE_NAME,
  shouldUseSecureCookie,
} from '../auth-helpers.js';

export const UsernameSchema = z.string().trim().min(3).max(64).regex(/^[a-zA-Z0-9_-]+$/);
const PasswordLoginSchema = z.strictObject({
  username: UsernameSchema,
  password: z.string().min(8).max(256),
});
const RegistrationSchema = PasswordLoginSchema.extend({ invite_code: z.string().min(1).max(128) });

export function registerPublicAuthRoutes(
  app: Hono<AuthEnv>, deps: BrainAppDeps, startedAt: number,
  accounts: AccountStore, provision: (id: string) => void, isActive: (id: string) => boolean,
): void {
  // Unified health check (both /healthz for Rust Watchdog & /api/healthz per API doc)
  const healthHandler = (c: Context<AuthEnv>) => {
    const sqliteOk = deps.db.healthCheck();
    const bearer = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1];
    const principal = resolvePrincipal(bearer, deps.config.masterToken, deps.db) ??
      resolvePrincipal(getCookie(c, SESSION_COOKIE_NAME), deps.config.masterToken, deps.db);
    return c.json(
      {
        ok: sqliteOk,
        ...(principal?.userId === OWNER_ID ? {
          uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
          sqlite: sqliteOk ? 'ok' : 'error',
        } : {}),
      },
      sqliteOk ? 200 : 503
    );
  };
  app.get('/healthz', (c) => healthHandler(c));
  app.get('/api/healthz', (c) => healthHandler(c));

  // --- Auth endpoints ---
  app.post('/api/auth/login', async (c) => {
    const parsed = LoginBodySchema.safeParse(await readRequestJson(c));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing master token' } },
        400
      );
    }
    if (!isMasterTokenMatch(parsed.data.token, deps.config.masterToken)) {
      return c.json(
        { ok: false, error: { code: 'UNAUTHORIZED', message: 'Invalid Master Token' } },
        401
      );
    }
    const { sessionToken, sessionId } = issueDeviceSession(deps, c, 'master_token', OWNER_ID);
    return c.json({ ok: true, data: { session_token: sessionToken, session_id: sessionId } });
  });

  app.post('/api/auth/register', async (c) => {
    const parsed = RegistrationSchema.safeParse(await readRequestJson(c, null));
    if (!parsed.success) {
      return c.json({ ok: false, error: {
        code: 'BAD_REQUEST', message: 'A valid username, password and invite_code are required',
      } }, 400);
    }
    try {
      const { username, password, invite_code } = parsed.data;
      const account = await accounts.register({ username, password, inviteCode: invite_code, provision });
      const { sessionToken, sessionId } = issueDeviceSession(deps, c, 'password', account.id);
      return c.json({ ok: true, data: { session_token: sessionToken, session_id: sessionId } }, 201);
    } catch (error) {
      if (!(error instanceof RegistrationError)) throw error;
      return c.json({ ok: false, error: { code: error.code, message: error.message } },
        error.code === 'USERNAME_TAKEN' ? 409 : 400);
    }
  });

  app.post('/api/auth/user/login', async (c) => {
    const parsed = PasswordLoginSchema.safeParse(await readRequestJson(c, null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Username and password are required' } }, 400);
    }
    const account = await accounts.authenticate(parsed.data.username, parsed.data.password);
    if (!account || !isActive(account.id)) {
      return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Invalid username or password' } }, 401);
    }
    const { sessionToken, sessionId } = issueDeviceSession(deps, c, 'password', account.id);
    return c.json({ ok: true, data: { session_token: sessionToken, session_id: sessionId } });
  });

  app.post('/api/auth/logout', (c) => {
    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    if (bearer) deps.db.revokeAuthSessionByHash(hashSessionToken(bearer));
    if (cookieToken) deps.db.revokeAuthSessionByHash(hashSessionToken(cookieToken));
    deleteCookie(c, SESSION_COOKIE_NAME, {
      path: '/',
      secure: shouldUseSecureCookie(c, deps.config),
    });
    return c.json({ ok: true, data: { logged_out: true } });
  });

  // --- Public Passkey (WebAuthn) login endpoints ---
  app.get('/api/auth/passkey/status', (c) => {
    const creds = deps.db.listPasskeys();
    return c.json({ ok: true, data: { enabled: creds.length > 0, count: creds.length } });
  });

  app.post('/api/auth/passkey/login/options', (c) => {
    try {
      const options = deps.passkey.createLoginOptions(resolveRequestOrigin(c));
      return c.json({ ok: true, data: options });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: msg } }, 400);
    }
  });

  app.post('/api/auth/passkey/login/verify', async (c) => {
    const body = (await readRequestJson(c)) as {
      credentialId?: string;
      clientDataJSON?: string;
      authenticatorData?: string;
      signature?: string;
    };
    if (
      !body.credentialId ||
      !body.clientDataJSON ||
      !body.authenticatorData ||
      !body.signature
    ) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing WebAuthn assertion fields' } },
        400
      );
    }
    try {
      const verified = deps.passkey.verifyLogin({
        credentialId: body.credentialId,
        clientDataJSON: body.clientDataJSON,
        authenticatorData: body.authenticatorData,
        signature: body.signature,
      });
      const { sessionToken, sessionId } = issueDeviceSession(deps, c, 'passkey', OWNER_ID, verified.label);
      return c.json({
        ok: true,
        data: {
          session_token: sessionToken,
          session_id: sessionId,
          credential_id: verified.credential_id,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: msg } }, 401);
    }
  });
}

export function registerProtectedAuthRoutes(app: Hono<AuthEnv>, deps: BrainAppDeps): void {
  app.get('/api/auth/me', (c) => {
    const { sessionId, userId } = c.get('principal');
    return c.json({
      ok: true,
      data: {
        authenticated: true,
        session_id: sessionId,
        role: userId === OWNER_ID ? 'owner' : 'user',
      },
    });
  });

  // --- Per-Device Auth Session Management (Single-Device Revocation) ---
  app.get('/api/auth/sessions', (c) => {
    const { userId, sessionId } = c.get('principal');
    const sessions = deps.db.listAuthSessions(userId).map((s) => ({
      ...s,
      is_current: s.id === sessionId,
    }));
    return c.json({ ok: true, data: sessions });
  });

  app.delete('/api/auth/sessions/:id', (c) => {
    const revoked = deps.db.revokeAuthSession(c.req.param('id'), c.get('principal').userId);
    if (!revoked) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Auth session not found' } },
        404
      );
    }
    return c.json({ ok: true, data: { revoked: true } });
  });
}

export function registerOwnerPasskeyRoutes(app: Hono, deps: BrainAppDeps): void {
  app.get('/api/auth/passkey/credentials', (c) => {
    const creds = deps.db.listPasskeys().map(({ public_key_spki_b64: _pk, ...pub }) => pub);
    return c.json({ ok: true, data: creds });
  });

  app.post('/api/auth/passkey/register/options', (c) => {
    const options = deps.passkey.createRegistrationOptions(resolveRequestOrigin(c));
    return c.json({ ok: true, data: options });
  });

  app.post('/api/auth/passkey/register/verify', async (c) => {
    const body = (await readRequestJson(c)) as {
      credentialId?: string;
      label?: string;
      clientDataJSON?: string;
      publicKeySpki?: string;
      transports?: string[];
    };
    if (!body.credentialId || !body.clientDataJSON || !body.publicKeySpki) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing WebAuthn registration fields' } },
        400
      );
    }
    try {
      const saved = deps.passkey.verifyRegistration({
        credentialId: body.credentialId,
        label: body.label,
        clientDataJSON: body.clientDataJSON,
        publicKeySpki: body.publicKeySpki,
        transports: body.transports,
      });
      return c.json({ ok: true, data: saved }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: msg } }, 400);
    }
  });

  app.delete('/api/auth/passkey/credentials/:id', (c) => {
    const deleted = deps.db.deletePasskey(c.req.param('id'));
    if (!deleted) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Passkey not found' } },
        404
      );
    }
    return c.json({ ok: true, data: { deleted: true } });
  });
}
