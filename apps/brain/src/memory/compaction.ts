import type { AgentDatabase } from './db.js';
import type { VaultManager } from './vault.js';
import type { LlmRouter } from '../adapters/llm.js';

const COMPACT_TRIGGER_MESSAGES = 24;
const KEEP_RECENT_MESSAGES = 10;

/**
 * L2 Working Memory Compaction with mandatory Pre-Compaction Flush:
 * Before compacting old messages into `sessions.summary`, durable facts are extracted
 * and flushed to `memories/daily/YYYY-MM-DD.md` so nothing important is lost.
 */
export async function maybeCompactSession(params: {
  sessionId: string;
  db: AgentDatabase;
  vault: VaultManager;
  llm?: LlmRouter;
  triggerCount?: number;
  keepRecent?: number;
  flushToDaily?: boolean;
}): Promise<{ compacted: boolean; compactedCount: number; dailyPath?: string }> {
  const triggerCount = params.triggerCount ?? COMPACT_TRIGGER_MESSAGES;
  const keepRecent = params.keepRecent ?? KEEP_RECENT_MESSAGES;

  const session = params.db.getSession(params.sessionId);
  if (!session) return { compacted: false, compactedCount: 0 };

  const uncompacted = params.db.getUncompactedMessages(params.sessionId);
  if (uncompacted.length < triggerCount) {
    return { compacted: false, compactedCount: 0 };
  }

  const toCompact = uncompacted.slice(0, uncompacted.length - keepRecent);
  if (toCompact.length === 0) {
    return { compacted: false, compactedCount: 0 };
  }

  // Pet sessions NEVER flush into Ops `memories/daily/` (isolated session-summary-only channel).
  const shouldFlushDaily = params.flushToDaily !== false && session.kind !== 'pet';
  const hasAttachmentMessages = toCompact.some(
    (m) => Array.isArray(m.attachments) && m.attachments.length > 0
  );

  const transcript = toCompact
    .map((m) => `[${m.role}] ${m.content.slice(0, 600)}`)
    .join('\n');

  let flushFacts = '';
  let updatedSummary = '';

  if (params.llm && params.llm.hasConfiguredRole('memory_dream')) {
    try {
      const resp = await params.llm.generateTextForRole('memory_dream', {
        system:
          'You perform Pre-Compaction Memory Flush. Return strict JSON with keys "daily_facts" (array of concise durable facts to save to daily markdown) and "rolling_summary" (concise summary merging previous summary and newly compacted turns).',
        prompt: `Previous summary:\n${session.summary ?? '(none)'}\n\nTurns to compact:\n${transcript}`,
      });
      const match = resp.text.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as {
          daily_facts?: string[];
          rolling_summary?: string;
        };
        if (Array.isArray(parsed.daily_facts) && parsed.daily_facts.length > 0) {
          flushFacts = parsed.daily_facts.join('；');
        }
        if (typeof parsed.rolling_summary === 'string' && parsed.rolling_summary.trim()) {
          updatedSummary = parsed.rolling_summary.trim();
        }
      }
    } catch {
      // Fallback to deterministic extraction below
    }
  }

  if (!flushFacts) {
    const userPoints = toCompact
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-4)
      .map((m) => `${m.role}: ${m.content.replace(/\s+/g, ' ').slice(0, 120)}`)
      .join(' | ');
    flushFacts = `[Pre-Compaction Flush][${session.title}] ${userPoints}`;
  }

  if (!updatedSummary) {
    const prev = session.summary ? `${session.summary}\n` : '';
    updatedSummary = `${prev}- 归档 ${toCompact.length} 条历史消息：${flushFacts.slice(0, 400)}`.trim();
  }

  // 1. Pre-Compaction Flush to Ops daily/*.md ONLY for non-pet sessions.
  //    Tag attachment-derived flushes with [PRIVATE][ATTACHMENT] so Dreaming/Sanitizer
  //    never propagate user-uploaded attachment content into `pet_snippets`.
  let dailyPath: string | undefined;
  if (shouldFlushDaily) {
    const dailyEntry = hasAttachmentMessages ? `[PRIVATE][ATTACHMENT] ${flushFacts}` : flushFacts;
    dailyPath = params.vault.appendDailyNote(dailyEntry);
  }
  // 2. Persist updated rolling summary & mark compacted
  params.db.updateSessionSummary(params.sessionId, updatedSummary);
  params.db.markMessagesCompacted(toCompact.map((m) => m.id));

  return { compacted: true, compactedCount: toCompact.length, ...(dailyPath ? { dailyPath } : {}) };
}
