import Database from 'better-sqlite3';
import { extractIndexEntry, type VaultManager } from './vault.js';
import { isPetMemory, listMarkdown } from './ops-memory.js';

interface SearchHit {
  path: string;
  title: string;
  excerpt: string;
}

/** Rebuild from the vault on each search so edits made on disk are also searchable. */
export function searchOpsMemory(
  vault: VaultManager,
  query: string,
  limit: number,
  opts?: { includePetMemory?: boolean }
): SearchHit[] {
  const terms = [...new Set(query.trim().split(/\s+/u).filter(Boolean))];
  if (!terms.length) return [];
  const searchable = terms.filter((term) => Array.from(term).length >= 3);
  const short = terms.filter((term) => Array.from(term).length < 3);
  const match = searchable.map((term) => `"${term.replace(/"/g, '""')}"`).join(' AND ');
  const db = new Database(':memory:');
  try {
    db.exec("CREATE VIRTUAL TABLE memory_fts USING fts5(path, title, body, tokenize='trigram')");
    const insert = db.prepare('INSERT INTO memory_fts VALUES (?, ?, ?)');
    db.transaction(() => {
      for (const rel of listMarkdown(vault.memoriesDir)) {
        if (rel === 'INDEX.md' || (!opts?.includePetMemory && isPetMemory(rel))) continue;
        const content = vault.readMemory(rel);
        insert.run(rel, extractIndexEntry(rel, content).title, content);
      }
    })();

    const filters = [
      ...(match ? ['memory_fts MATCH ?'] : []),
      ...short.map(() => "instr(lower(path || ' ' || title || ' ' || body), lower(?)) > 0"),
    ];
    const rows = db.prepare(`
      SELECT path, title, body FROM memory_fts WHERE ${filters.join(' AND ')}
      ORDER BY ${match ? 'bm25(memory_fts, 3.0, 4.0, 1.0), ' : ''}path
      LIMIT ?
    `).all(...(match ? [match] : []), ...short, limit) as Array<{
      path: string; title: string; body: string;
    }>;
    return rows.map(({ path, title, body }) => {
      const lower = body.toLowerCase();
      const offsets = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((offset) => offset >= 0);
      const start = offsets.length ? Math.max(0, Math.min(...offsets) - 65) : 0;
      const end = Math.min(body.length, start + 220);
      return { path, title, excerpt: `${start ? '…' : ''}${body.slice(start, end).trim()}${end < body.length ? '…' : ''}` };
    });
  } finally {
    db.close();
  }
}
