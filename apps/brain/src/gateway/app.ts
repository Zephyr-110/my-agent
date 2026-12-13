import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import {
  PET_BACKGROUND_UPLOAD_POLICY,
  PET_BACKGROUND_UPLOAD_PURPOSE,
} from '../persona/background-upload-policy.js';
import {
  type AuthEnv,
  type BrainAppDeps,
  type TenantAppDeps,
  buildAllowedOriginSet,
  hashSessionToken,
  isAuthorizedToken,
  isMasterTokenMatch,
  resolvePrincipal,
  SESSION_COOKIE_NAME,
} from './auth-helpers.js';
import { registerApprovalRoutes } from './routes/approvals.js';
import { registerOwnerPasskeyRoutes, registerProtectedAuthRoutes, registerPublicAuthRoutes } from './routes/auth.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerOpsRoutes } from './routes/ops.js';
import { registerPetRoutes, registerSocialRoutes } from './routes/pet.js';
import { createPetBackgroundDeleteResetHook, registerAppearanceRoutes, registerSettingsRoutes } from './routes/settings.js';
import { registerAccountAdminRoutes, registerTenantRoutes } from './routes/tenant.js';
import { registerUploadRoutes } from './routes/uploads.js';
import { registerVaultRoutes } from './routes/vault.js';
import type { AccountStore } from '../tenants/accounts.js';
import { OWNER_ID } from '../tenants/layout.js';

export {
  type BrainAppDeps,
  buildAllowedOriginSet,
  hashSessionToken,
  isAuthorizedToken,
  isMasterTokenMatch,
};

function createTenantApp(deps: TenantAppDeps): Hono {
  deps.uploads.registerPolicy(PET_BACKGROUND_UPLOAD_PURPOSE, PET_BACKGROUND_UPLOAD_POLICY);
  const app = new Hono();
  registerChatRoutes(app, deps);
  registerUploadRoutes(app, deps, {
    onUploadDeleted: [createPetBackgroundDeleteResetHook(deps.db)],
  });
  registerVaultRoutes(app, deps);
  registerPetRoutes(app, deps);
  registerAppearanceRoutes(app, deps);
  registerTenantRoutes(app, deps);
  return app;
}

export function createBrainApp(
  deps: BrainAppDeps,
  accounts: AccountStore,
  findTenant: (id: string) => TenantAppDeps | undefined,
  provision: (id: string) => void,
): Hono<AuthEnv> {
  const app = new Hono<AuthEnv>();
  const startedAt = Date.now();
  const allowedOrigins = buildAllowedOriginSet(deps.config);
  const ownerRoutes = createTenantApp(deps);
  registerOwnerPasskeyRoutes(ownerRoutes, deps, allowedOrigins);
  registerApprovalRoutes(ownerRoutes, deps);
  registerOpsRoutes(ownerRoutes, deps);
  registerSocialRoutes(ownerRoutes, deps);
  registerSettingsRoutes(ownerRoutes, deps);
  registerAccountAdminRoutes(ownerRoutes, accounts, findTenant);

  const tenantRoutes = new WeakMap<TenantAppDeps, Hono>();
  tenantRoutes.set(deps, ownerRoutes);

  app.use(
    '/api/*',
    cors({
      origin: (origin) => {
        if (!origin) return null;
        return allowedOrigins.has(origin) ? origin : null;
      },
      credentials: true,
      allowHeaders: ['Content-Type', 'Authorization', 'Range', 'X-File-Name', 'X-Agent-Device'],
      exposeHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length', 'Content-Disposition'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    })
  );

  app.use('/api/*', async (c, next) => {
    if (c.req.query('user_id') !== undefined) {
      return c.json({ ok: false, error: {
        code: 'BAD_REQUEST', message: 'The authenticated session selects the account',
      } }, 400);
    }
    return next();
  });

  // Public endpoints (health check + login/passkey login flows)
  registerPublicAuthRoutes(
    app,
    deps,
    startedAt,
    accounts,
    provision,
    (id) => Boolean(findTenant(id)),
    allowedOrigins,
  );

  // Auth guard for all remaining /api/* routes
  app.use('/api/*', async (c, next) => {
    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);

    const principal = resolvePrincipal(bearer, deps.config.masterToken, deps.db) ??
      resolvePrincipal(cookieToken, deps.config.masterToken, deps.db);
    const tenant = principal && findTenant(principal.userId);
    if (!principal || !tenant) {
      return c.json(
        { ok: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
        401
      );
    }
    c.set('principal', principal);
    c.set('tenant', tenant);
    return next();
  });

  registerProtectedAuthRoutes(app, deps);
  app.all('/api/*', (c) => {
    const tenant = c.get('tenant');
    let routes = tenantRoutes.get(tenant);
    if (!routes) {
      routes = createTenantApp(tenant);
      tenantRoutes.set(tenant, routes);
    }
    return routes.fetch(c.req.raw);
  });

  return app;
}
