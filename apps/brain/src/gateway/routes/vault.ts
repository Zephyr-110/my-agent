import type { Hono } from 'hono';
import fs from 'node:fs';
import { PatchSkillBodySchema, PutVaultFileBodySchema } from '@my-agent/shared';
import { getOrCreateAboutYouProseSnapshot } from '../../memory/dreaming.js';
import { PERSONA_PORTRAITS } from '../../memory/persona-identity.js';
import { OWNER_ID } from '../../tenants/layout.js';
import { readRequestJson, type TenantAppDeps } from '../auth-helpers.js';

export function registerVaultRoutes(app: Hono, deps: TenantAppDeps): void {
  app.get('/api/vault/portrait/:persona', (c) => {
    const persona = c.req.param('persona');
    if (deps.userId !== OWNER_ID || (persona !== 'ops' && persona !== 'pet')) {
      return c.notFound();
    }
    try {
      const { absPath } = deps.vault.resolveVaultPath(`memories/${PERSONA_PORTRAITS[persona]}`);
      const png = fs.readFileSync(absPath);
      if (!png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        return c.notFound();
      }
      return c.body(new Uint8Array(png), 200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
    } catch {
      return c.notFound();
    }
  });

  // --- 2.4c Read-Only "About You" Prose Memory Snapshot (never writes back to Vault) ---
  app.get('/api/memory/prose', async (c) => {
    try {
      const snapshot = await getOrCreateAboutYouProseSnapshot({
        vault: deps.vault,
        llm: deps.llm,
      });
      return c.json({ ok: true, data: snapshot });
    } catch (err) {
      const msg = deps.userId === OWNER_ID && err instanceof Error ? err.message : 'Memory snapshot unavailable';
      return c.json({ ok: false, error: { code: 'INTERNAL_ERROR', message: msg } }, 500);
    }
  });

  // --- 2.5 Vault & Skills ---
  app.get('/api/vault/files', (c) => {
    return c.json({
      ok: true,
      data: {
        files: deps.vault.listVaultFiles(),
        skills: deps.skills.listSkills(),
      },
    });
  });

  app.get('/api/vault/file', (c) => {
    const filePath = c.req.query('path');
    if (!filePath) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing query parameter: path' } },
        400
      );
    }
    try {
      const content = deps.vault.readVaultFile(filePath);
      return c.json({ ok: true, data: { path: filePath, content } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes('not found') ? 404 : 400;
      return c.json(
        { ok: false, error: { code: status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', message: msg } },
        status
      );
    }
  });

  app.put('/api/vault/file', async (c) => {
    const parsed = PutVaultFileBodySchema.safeParse(await readRequestJson(c));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    try {
      deps.vault.writeVaultFile(parsed.data.path, parsed.data.content);
      return c.json({ ok: true, data: { path: parsed.data.path, saved: true } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: msg } }, 400);
    }
  });

  app.get('/api/vault/skills', (c) => {
    return c.json({ ok: true, data: deps.skills.listSkills() });
  });

  app.patch('/api/vault/skills/:name', async (c) => {
    const name = c.req.param('name');
    const parsed = PatchSkillBodySchema.safeParse(await readRequestJson(c));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    try {
      const skill = deps.skills.setSkillEnabled(name, parsed.data.enabled);
      return c.json({ ok: true, data: skill });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: msg } }, 404);
    }
  });
}
