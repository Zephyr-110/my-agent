import type { Hono } from 'hono';
import { type SocialPlatform, TriggerDailyBodySchema } from '@my-agent/shared';
import { runNightlyDreaming } from '../../memory/dreaming.js';
import type { BrainAppDeps } from '../auth-helpers.js';

export function registerPetRoutes(app: Hono, deps: BrainAppDeps): void {
  // --- 2.6 Pet & Social ---
  app.get('/api/pet/snippets', (c) => {
    const usedQuery = c.req.query('used');
    const used =
      usedQuery === undefined ? undefined : usedQuery === 'true' || usedQuery === '1';
    return c.json({ ok: true, data: deps.db.listPetSnippets(used, 50) });
  });

  app.get('/api/pet/posts', (c) => {
    const platform = c.req.query('platform') as SocialPlatform | undefined;
    return c.json({ ok: true, data: deps.db.listSocialPosts(platform || undefined, 50) });
  });

  app.get('/api/pet/reviews', (c) => {
    const limit = Math.min(100, Math.max(1, Number(c.req.query('limit') || 50)));
    return c.json({ ok: true, data: deps.db.listPetDraftReviews(undefined, limit) });
  });

  app.post('/api/pet/trigger-daily', async (c) => {
    const parsed = TriggerDailyBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: parsed.error.message } },
        400
      );
    }
    // Group 4 Boundary: Channel only — NO auto-publish in this batch.
    const result = await deps.pet.draftDailyPost({
      platform: parsed.data.platform,
      autoPublish: false,
      hint: parsed.data.hint,
    });
    return c.json({ ok: true, data: result }, 201);
  });

  app.get('/api/pet/status', (c) => {
    return c.json({ ok: true, data: deps.social.getStatus() });
  });

  app.post('/api/pet/draft-reply', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      platform?: SocialPlatform;
      author?: string;
      text?: string;
      reply_to_id?: string;
    };
    if (!body.text || !body.text.trim()) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Missing external text' } },
        400
      );
    }
    const result = await deps.pet.draftExternalReply({
      platform: body.platform === 'douyin' ? 'douyin' : 'x',
      author: (body.author || 'guest').slice(0, 64),
      externalText: body.text,
      replyToId: body.reply_to_id,
    });
    return c.json({ ok: true, data: result }, 201);
  });

  app.post('/api/pet/trigger-dream', async (c) => {
    const result = await runNightlyDreaming({
      db: deps.db,
      vault: deps.vault,
      llm: deps.llm,
      backup: deps.backup,
    });
    return c.json({ ok: true, data: result });
  });
}
