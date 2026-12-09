import type { Hono } from 'hono';
import { deleteCookie, getCookie } from 'hono/cookie';
import { LoginBodySchema } from '@my-agent/shared';
import {
  type BrainAppDeps,
  hashSessionToken,
  isMasterTokenMatch,
  issueDeviceSession,
  resolveRequestOrigin,
  SESSION_COOKIE_NAME,
  shouldUseSecureCookie,
} from '../auth-helpers.js';

export function registerPublicAuthRoutes(app: Hono, deps: BrainAppDeps, startedAt: number): void {
  // Unified health check (both /healthz for Rust Watchdog & /api/healthz per API doc)
  const healthHandler = (c: { json: (data: unknown, status?: number) => Response }) => {
    const sqliteOk = deps.db.healthCheck();
    return c.json(
      {
        ok: sqliteOk,
        uptime_sec: Math.floor((Date.now() - startedAt) / 1000),
        sqlite: sqliteOk ? 'ok' : 'error',
      },
      sqliteOk ? 200 : 503
    );
  };
  app.get('/healthz', (c) => healthHandler(c));
  app.get('/api/healthz', (c) => healthHandler(c));

  // --- Auth endpoints ---
  app.post('/api/auth/login', async (c) => {
    const parsed = LoginBodySchema.safeParse(await c.req.json().catch(() => ({})));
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
    const { sessionToken, sessionId } = issueDeviceSession(deps, c, 'master_token');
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
    const body = (await c.req.json().catch(() => ({}))) as {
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
      const { sessionToken, sessionId } = issueDeviceSession(deps, c, 'passkey', verified.label);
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

export function registerProtectedAuthRoutes(app: Hono, deps: BrainAppDeps): void {
  app.get('/api/auth/me', (c) => {
    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    const activeToken = bearer || cookieToken;
    const session = activeToken
      ? deps.db.findActiveAuthSessionByHash(hashSessionToken(activeToken))
      : null;
    return c.json({
      ok: true,
      data: {
        authenticated: true,
        session_id: session?.id ?? null,
      },
    });
  });

  // --- Per-Device Auth Session Management (Single-Device Revocation) ---
  app.get('/api/auth/sessions', (c) => {
    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    const activeToken = bearer || cookieToken;
    const current = activeToken
      ? deps.db.findActiveAuthSessionByHash(hashSessionToken(activeToken))
      : null;
    const sessions = deps.db.listAuthSessions().map((s) => ({
      ...s,
      is_current: current ? s.id === current.id : false,
    }));
    return c.json({ ok: true, data: sessions });
  });

  app.delete('/api/auth/sessions/:id', (c) => {
    const revoked = deps.db.revokeAuthSession(c.req.param('id'));
    if (!revoked) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Auth session not found' } },
        404
      );
    }
    return c.json({ ok: true, data: { revoked: true } });
  });

  // --- Authenticated Passkey Management ---
  app.get('/api/auth/passkey/credentials', (c) => {
    const creds = deps.db.listPasskeys().map(({ public_key_spki_b64: _pk, ...pub }) => pub);
    return c.json({ ok: true, data: creds });
  });

  app.post('/api/auth/passkey/register/options', (c) => {
    const options = deps.passkey.createRegistrationOptions(resolveRequestOrigin(c));
    return c.json({ ok: true, data: options });
  });

  app.post('/api/auth/passkey/register/verify', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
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
