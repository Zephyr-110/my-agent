import type { Hono } from 'hono';
import {
  LlmRoleSchema,
  TestProviderBodySchema,
  UpdateUiAppearanceBodySchema,
  UpsertProviderBodySchema,
  UpsertRoleRouteBodySchema,
} from '@my-agent/shared';
import type { AgentDatabase } from '../../memory/db.js';
import { readRequestJson, type BrainAppDeps, type TenantAppDeps } from '../auth-helpers.js';

const BUILTIN_PET_BG_IDS = new Set([
  'default',
  'peach-cloud',
  'warm-dots',
  'linen-grid',
  'honey-sunset',
]);

/**
 * Post-upload-delete hook owned by appearance settings:
 * if a deleted upload is currently selected as the pet custom background, reset to default.
 */
export function createPetBackgroundDeleteResetHook(
  db: AgentDatabase
): (uploadId: string) => void {
  return (uploadId: string) => {
    const currentBg = db.getAppSetting<string>('pet_background_id');
    if (currentBg?.value === `custom:${uploadId}`) {
      db.setAppSetting('pet_background_id', 'default');
    }
  };
}

export function registerSettingsRoutes(app: Hono, deps: BrainAppDeps): void {
  // --- 2.7 Settings (Model Providers & Role Routing) ---
  app.get('/api/settings/models', (c) => {
    return c.json({
      ok: true,
      data: {
        providers: deps.llm.listPublicProviders(),
        routes: deps.llm.listRoleRoutes(),
      },
    });
  });

  app.post('/api/settings/models/test', async (c) => {
    const parsed = TestProviderBodySchema.safeParse(await readRequestJson(c));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: '请检查接口地址与协议格式' } },
        400
      );
    }
    const result = await deps.llm.testProviderConnection({
      providerId: parsed.data.providerId,
      protocol: parsed.data.protocol,
      baseURL: parsed.data.baseURL || undefined,
      apiKey: parsed.data.apiKey,
    });
    return c.json({ ok: true, data: result });
  });

  app.put('/api/settings/models/providers/:id', async (c) => {
    const id = c.req.param('id').trim();
    if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid provider id' } },
        400
      );
    }
    const parsed = UpsertProviderBodySchema.safeParse(await readRequestJson(c));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const provider = deps.llm.upsertProvider({
      id,
      protocol: parsed.data.protocol,
      baseURL: parsed.data.baseURL || undefined,
      apiKey: parsed.data.apiKey,
      envKeyName: parsed.data.envKeyName,
    });
    return c.json({ ok: true, data: provider });
  });

  app.put('/api/settings/models/routes/:role', async (c) => {
    const roleParsed = LlmRoleSchema.safeParse(c.req.param('role'));
    if (!roleParsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid model role' } },
        400
      );
    }
    const parsed = UpsertRoleRouteBodySchema.safeParse(await readRequestJson(c));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    try {
      const route = deps.llm.upsertRoleRoute({
        role: roleParsed.data,
        providerId: parsed.data.providerId,
        modelId: parsed.data.modelId,
        fallbackProviderId: parsed.data.fallbackProviderId,
        fallbackModelId: parsed.data.fallbackModelId,
        temperature: parsed.data.temperature,
        maxTokens: parsed.data.maxTokens,
        providerOptions: parsed.data.providerOptions,
        visionMode: parsed.data.visionMode,
      });
      return c.json({ ok: true, data: route });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: msg } }, 400);
    }
  });
}

export function registerAppearanceRoutes(app: Hono, deps: TenantAppDeps): void {
  // --- 2.7b Cross-device Appearance Settings (Pet Background selection) ---
  app.get('/api/settings/appearance', (c) => {
    const stored = deps.db.getAppSetting<string>('pet_background_id');
    let bgId = stored?.value || 'default';
    let updatedAt = stored?.updated_at ?? null;
    if (bgId.startsWith('custom:')) {
      const uploadId = bgId.slice('custom:'.length);
      const exists = deps.db.getUpload(uploadId);
      if (!exists || exists.purpose !== 'pet_background') {
        const reset = deps.db.setAppSetting('pet_background_id', 'default');
        bgId = reset.value;
        updatedAt = reset.updated_at;
      }
    } else if (!BUILTIN_PET_BG_IDS.has(bgId)) {
      bgId = 'default';
    }
    return c.json({
      ok: true,
      data: { pet_background_id: bgId, updated_at: updatedAt },
    });
  });

  app.put('/api/settings/appearance', async (c) => {
    const parsed = UpdateUiAppearanceBodySchema.safeParse(await readRequestJson(c));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    const nextId = parsed.data.pet_background_id.trim();
    if (nextId.startsWith('custom:')) {
      const uploadId = nextId.slice('custom:'.length);
      const record = deps.db.getUpload(uploadId);
      if (!record || record.purpose !== 'pet_background') {
        return c.json(
          {
            ok: false,
            error: { code: 'NOT_FOUND', message: 'Custom background upload not found' },
          },
          404
        );
      }
    } else if (!BUILTIN_PET_BG_IDS.has(nextId)) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid pet background id' } },
        400
      );
    }
    const saved = deps.db.setAppSetting('pet_background_id', nextId);
    return c.json({
      ok: true,
      data: { pet_background_id: saved.value, updated_at: saved.updated_at },
    });
  });
}
