import { tool } from 'ai';
import { z } from 'zod';
import type { Attachment } from '@my-agent/shared';
import type { UploadService } from '../media/uploads.js';
import type { AgentDatabase } from '../memory/db.js';
import type { RegisteredTool } from '../runtime/tool-registry.js';

/**
 * Ops/Main-scoped artifact delivery tool (`deliver_file`).
 * Strictly confined to files inside `outboxDir`, reuses existing upload quotas,
 * filename sanitization, extension/magic-byte validation, Attachment DTO structure,
 * and authenticated `/api/uploads/:id` download route.
 */
export function createDeliverFileTool(deps: {
  db: AgentDatabase;
  uploads: UploadService;
  outboxDir: string;
}): RegisteredTool {
  return {
    name: 'deliver_file',
    scope: 'ops',
    buildDefinition: () =>
      tool({
        description:
          `Deliver a generated artifact located strictly inside the outbox directory (${deps.outboxDir}) ` +
          'as a downloadable attachment on the latest assistant message in the current session. ' +
          'Files outside outbox, symlinks escaping outbox, forbidden executables/HTML/SVG, or oversized files are rejected.',
        inputSchema: z.object({
          filename: z
            .string()
            .min(1)
            .max(300)
            .describe('Filename or relative path inside the outbox directory'),
          note: z
            .string()
            .max(500)
            .optional()
            .describe('Optional short human-readable note describing the delivered artifact'),
        }),
      }),
    execute: async (input, ctx) => {
      const filename = String(input.filename ?? '').trim();
      const note =
        typeof input.note === 'string' && input.note.trim().length > 0
          ? input.note.trim()
          : undefined;

      const uploaded = await deps.uploads.ingestOutboxFile({
        filename,
        sessionId: ctx.task.session_id,
      });

      const attachment: Attachment = {
        id: uploaded.id,
        kind: uploaded.kind,
        name: uploaded.name,
        mime_type: uploaded.mime_type,
        size_bytes: uploaded.size_bytes,
        path: uploaded.path,
        url: uploaded.url,
        created_at: uploaded.created_at,
      };

      if (ctx.deliverAttachment) {
        ctx.deliverAttachment(attachment, note);
        return {
          ok: true,
          attachment,
          note: note ?? null,
          download_url: attachment.url,
          attached_to: 'current_assistant_reply',
        };
      }

      // Fallback when invoked directly outside an active RuntimeEngine turn finalization
      const latestAssistant = deps.db.getLatestAssistantMessage(ctx.task.session_id);
      if (latestAssistant) {
        deps.db.appendMessageAttachments(latestAssistant.id, [attachment]);
        return {
          ok: true,
          attachment,
          note: note ?? null,
          download_url: attachment.url,
          attached_to: latestAssistant.id,
        };
      }

      const createdMsg = deps.db.addMessage({
        sessionId: ctx.task.session_id,
        role: 'assistant',
        content: note ? `${note}\n\n已交付附件：${attachment.name}` : `已交付附件：${attachment.name}`,
        attachments: [attachment],
      });
      return {
        ok: true,
        attachment,
        note: note ?? null,
        download_url: attachment.url,
        attached_to: createdMsg.id,
      };
    },
  };
}
