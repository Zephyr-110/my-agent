import type { Context, Hono } from 'hono';
import { z } from 'zod';
import {
  defaultPetProfile,
  PET_PERSONALITY_TEMPLATES,
  PetProfileSchema,
  type PetProfile,
} from '../../persona/pet-profile.js';
import type { AccountStore } from '../../tenants/accounts.js';
import { OWNER_ID } from '../../tenants/layout.js';
import { readRequestJson, type TenantAppDeps } from '../auth-helpers.js';
import { UsernameSchema } from './auth.js';

const InviteSchema = z.strictObject({
  expires_at: z.number().int().max(8_640_000_000_000_000).nullable().optional(),
});
const QuotaSchema = z.strictObject({ monthly_token_limit: z.number().int().min(0) });
const ScheduleSchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(4000),
  schedule_kind: z.enum(['daily_at', 'every_n_hours', 'once']),
  hour: z.number().int().min(0).max(23).optional(),
  minute: z.number().int().min(0).max(59).optional(),
  hours: z.number().int().min(1).max(168).optional(),
  run_at: z.union([z.string().max(64), z.number().int()]).optional(),
  delay_minutes: z.number().positive().max(525_600).optional(),
  enabled: z.boolean().optional(),
});

function badRequest(c: Context, message: string) {
  return c.json({ ok: false, error: { code: 'BAD_REQUEST', message } }, 400);
}

function notFound(c: Context, message: string) {
  return c.json({ ok: false, error: { code: 'NOT_FOUND', message } }, 404);
}

export function registerTenantRoutes(app: Hono, deps: TenantAppDeps): void {
  app.get('/api/pet/templates', (c) => c.json({
    ok: true,
    data: Object.entries(PET_PERSONALITY_TEMPLATES).map(([id, template]) => ({ id, ...template })),
  }));
  app.get('/api/pet/profile', (c) => {
    const saved = deps.db.getAppSetting<PetProfile>('pet_profile');
    return c.json({
      ok: true,
      data: {
        ...(saved?.value ?? defaultPetProfile(deps.userId === OWNER_ID)),
        configured: Boolean(saved),
      },
    });
  });
  app.put('/api/pet/profile', async (c) => {
    const parsed = PetProfileSchema.safeParse(await readRequestJson(c, null));
    if (!parsed.success) return badRequest(c, parsed.error.message);
    return c.json({ ok: true, data: deps.db.setAppSetting('pet_profile', parsed.data).value });
  });
  app.get('/api/account/quota', (c) => c.json({ ok: true, data: deps.quota.status() }));

  app.get('/api/pet/scheduled-tasks', (c) =>
    c.json({ ok: true, data: deps.scheduledTasks.listTasks({ persona: 'pet' }) }));
  app.post('/api/pet/scheduled-tasks', async (c) => {
    const parsed = ScheduleSchema.safeParse(await readRequestJson(c, null));
    if (!parsed.success) return badRequest(c, parsed.error.message);
    try {
      const task = deps.scheduledTasks.createTask({ ...parsed.data, persona: 'pet' });
      return c.json({ ok: true, data: task }, 201);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return badRequest(c, error.message);
    }
  });
  app.patch('/api/pet/scheduled-tasks/:id', async (c) => {
    const id = c.req.param('id');
    if (deps.db.getScheduledTask(id)?.persona !== 'pet') return notFound(c, 'Scheduled task not found');
    const parsed = ScheduleSchema.partial().safeParse(await readRequestJson(c, null));
    if (!parsed.success) return badRequest(c, parsed.error.message);
    try {
      return c.json({ ok: true, data: deps.scheduledTasks.updateTask(id, parsed.data) });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return badRequest(c, error.message);
    }
  });
  app.delete('/api/pet/scheduled-tasks/:id', (c) => {
    const id = c.req.param('id');
    if (deps.db.getScheduledTask(id)?.persona !== 'pet') return notFound(c, 'Scheduled task not found');
    return c.json({ ok: true, data: deps.scheduledTasks.disableTask(id) });
  });
}

export function registerAccountAdminRoutes(
  app: Hono, accounts: AccountStore, findTenant: (id: string) => TenantAppDeps | undefined,
): void {
  app.post('/api/admin/invites', async (c) => {
    const raw = await c.req.text();
    const parsed = InviteSchema.safeParse(raw.trim() ? await readRequestJson(c, null) : {});
    if (!parsed.success) return badRequest(c, 'expires_at must be a future Unix timestamp in milliseconds or null');
    const expiresAt = parsed.data.expires_at ?? null;
    if (expiresAt !== null && expiresAt <= Date.now()) return badRequest(c, 'expires_at must be in the future');
    return c.json({ ok: true, data: accounts.createInvite(expiresAt) }, 201);
  });
  app.get('/api/admin/users', (c) => c.json({
    ok: true,
    data: accounts.list().flatMap((account) => {
      const tenant = findTenant(account.id);
      return tenant ? [{ ...account, quota: tenant.quota.status() }] : [];
    }),
  }));
  app.put('/api/admin/users/:username/quota', async (c) => {
    const username = UsernameSchema.safeParse(c.req.param('username'));
    const parsed = QuotaSchema.safeParse(await readRequestJson(c, null));
    if (!username.success || !parsed.success) return badRequest(c, 'A username and nonnegative monthly_token_limit are required');
    const account = accounts.find(username.data);
    if (account?.id === OWNER_ID && parsed.data.monthly_token_limit === 0) {
      return badRequest(c, 'Model calls cannot be paused for the owner');
    }
    const tenant = account && findTenant(account.id);
    if (!tenant) return notFound(c, 'Account not found');
    tenant.quota.setLimit(parsed.data.monthly_token_limit);
    return c.json({ ok: true, data: tenant.quota.status() });
  });
}
