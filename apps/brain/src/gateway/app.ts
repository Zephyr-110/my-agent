import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import {
  PET_BACKGROUND_UPLOAD_POLICY,
  PET_BACKGROUND_UPLOAD_PURPOSE,
} from '../persona/background-upload-policy.js';
import {
  type BrainAppDeps,
  buildAllowedOriginSet,
  hashSessionToken,
  isAuthorizedToken,
  isMasterTokenMatch,
  SESSION_COOKIE_NAME,
} from './auth-helpers.js';
import { registerApprovalRoutes } from './routes/approvals.js';
import { registerProtectedAuthRoutes, registerPublicAuthRoutes } from './routes/auth.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerOpsRoutes } from './routes/ops.js';
import { registerPetRoutes } from './routes/pet.js';
import { createPetBackgroundDeleteResetHook, registerSettingsRoutes } from './routes/settings.js';
import { registerUploadRoutes } from './routes/uploads.js';
import { registerVaultRoutes } from './routes/vault.js';

export {
  type BrainAppDeps,
  buildAllowedOriginSet,
  hashSessionToken,
  isAuthorizedToken,
  isMasterTokenMatch,
};

const PUBLIC_API_PATHS = new Set([
  '/api/healthz',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/passkey/status',
  '/api/auth/passkey/login/options',
  '/api/auth/passkey/login/verify',
]);

export function createBrainApp(deps: BrainAppDeps): Hono {
  deps.uploads.registerPolicy(PET_BACKGROUND_UPLOAD_PURPOSE, PET_BACKGROUND_UPLOAD_POLICY);

  const app = new Hono();
  const startedAt = Date.now();
  const allowedOrigins = buildAllowedOriginSet(deps.config);

  app.use(
    '/api/*',
    cors({
      origin: (origin) => {
        if (!origin) return null;
        return allowedOrigins.has(origin) ? origin : null;
      },
      credentials: true,
      allowHeaders: ['Content-Type', 'Authorization', 'Range', 'X-File-Name'],
      exposeHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length', 'Content-Disposition'],
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    })
  );

  // Public endpoints (health check + login/passkey login flows)
  registerPublicAuthRoutes(app, deps, startedAt);

  // Auth guard for all remaining /api/* routes
  app.use('/api/*', async (c, next) => {
    const pathname = new URL(c.req.url).pathname;
    if (PUBLIC_API_PATHS.has(pathname)) {
      return next();
    }

    const authHeader = c.req.header('Authorization');
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);

    if (
      !isAuthorizedToken(bearer, deps.config.masterToken, deps.db) &&
      !isAuthorizedToken(cookieToken, deps.config.masterToken, deps.db)
    ) {
      return c.json(
        { ok: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
        401
      );
    }
    return next();
  });

  // Protected domain route modules
  registerProtectedAuthRoutes(app, deps);
  registerChatRoutes(app, deps);
  registerUploadRoutes(app, deps, {
    onUploadDeleted: [createPetBackgroundDeleteResetHook(deps.db)],
  });
  registerApprovalRoutes(app, deps);
  registerOpsRoutes(app, deps);
  registerVaultRoutes(app, deps);
  registerPetRoutes(app, deps);
  registerSettingsRoutes(app, deps);

  return app;
}
