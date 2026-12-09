import type { Hono } from 'hono';
import { type UploadPurpose, UploadPurposeSchema } from '@my-agent/shared';
import { UploadError } from '../../media/uploads.js';
import type { BrainAppDeps } from '../auth-helpers.js';

export interface UploadRouteHooks {
  onUploadDeleted?: ReadonlyArray<(uploadId: string) => void>;
}

/**
 * Domain-neutral streaming upload routes.
 * Domain-specific post-delete cleanup (such as resetting appearance settings) is injected via hooks.
 */
export function registerUploadRoutes(
  app: Hono,
  deps: BrainAppDeps,
  hooks: UploadRouteHooks = {}
): void {
  app.post('/api/uploads', async (c) => {
    const purposeRaw = c.req.query('purpose') || 'chat';
    const purposeParsed = UploadPurposeSchema.safeParse(purposeRaw);
    if (!purposeParsed.success) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid upload purpose' } },
        400
      );
    }
    const sessionId = c.req.query('session_id') || null;
    try {
      const uploaded = await deps.uploads.handleStreamingUpload({
        body: c.req.raw.body,
        contentType: c.req.header('content-type') || 'application/octet-stream',
        contentLengthHeader: c.req.header('content-length'),
        queryFilename: c.req.query('filename') || undefined,
        headerFilename: c.req.header('x-file-name') || undefined,
        purpose: purposeParsed.data,
        sessionId,
      });
      return c.json({ ok: true, data: uploaded }, 201);
    } catch (err) {
      if (err instanceof UploadError) {
        return c.json(
          { ok: false, error: { code: err.code, message: err.message } },
          err.status
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ ok: false, error: { code: 'INTERNAL_ERROR', message: msg } }, 500);
    }
  });

  app.get('/api/uploads', (c) => {
    const purposeRaw = c.req.query('purpose');
    let purpose: UploadPurpose | undefined;
    if (purposeRaw) {
      const parsed = UploadPurposeSchema.safeParse(purposeRaw);
      if (!parsed.success) {
        return c.json(
          { ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid upload purpose' } },
          400
        );
      }
      purpose = parsed.data;
    }
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)));
    return c.json({ ok: true, data: deps.db.listUploads(purpose, limit) });
  });

  app.get('/api/uploads/:id', (c) => {
    const id = c.req.param('id');
    const forceDownload = c.req.query('download') === '1' || c.req.query('download') === 'true';
    return deps.uploads.serveUploadResponse(id, c.req.header('range'), forceDownload);
  });

  app.delete('/api/uploads/:id', (c) => {
    const id = c.req.param('id');
    const deleted = deps.uploads.deleteUpload(id);
    if (!deleted) {
      return c.json(
        { ok: false, error: { code: 'NOT_FOUND', message: 'Upload not found' } },
        404
      );
    }
    for (const hook of hooks.onUploadDeleted ?? []) {
      hook(id);
    }
    return c.json({ ok: true, data: { deleted: true } });
  });
}
