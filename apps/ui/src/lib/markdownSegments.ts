const HEADING_RE = /^\s{0,3}#{1,6}\s+/;
const FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/;

function isHeadingOnlyBlock(lines: string[]): boolean {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  return nonEmpty.length > 0 && nonEmpty.every((l) => HEADING_RE.test(l));
}

function isClosingFence(line: string, fenceChar: string, fenceLen: number): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fenceLen) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fenceChar) return false;
  }
  return true;
}

/**
 * Splits a Markdown document into stable top-level logical segments so both
 * history messages and live streaming output render block-by-block.
 *
 * Guarantees:
 * - Never splits inside fenced code blocks (``` / ~~~), even across blank lines.
 * - Keeps a heading attached to its immediately following content block.
 * - Completed segments (0 .. N-2) stay string-identical while segment N-1 streams in.
 */
export function splitMarkdownSegments(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const segments: string[] = [];
  let buffer: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const flush = () => {
    const joined = buffer.join('\n').trim();
    if (joined) {
      segments.push(joined);
    }
    buffer = [];
  };

  for (const line of lines) {
    if (inFence) {
      buffer.push(line);
      if (isClosingFence(line, fenceChar, fenceLen)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
        flush();
      }
      continue;
    }

    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      // If non-heading text precedes a code fence directly, break into a clean code block segment
      if (buffer.some((l) => l.trim().length > 0) && !isHeadingOnlyBlock(buffer)) {
        flush();
      }
      inFence = true;
      fenceChar = marker[0]!;
      fenceLen = marker.length;
      buffer.push(line);
      continue;
    }

    if (line.trim() === '') {
      if (buffer.length === 0) continue;
      // Keep a standalone heading attached to the block immediately following it
      if (isHeadingOnlyBlock(buffer)) {
        if (buffer[buffer.length - 1] !== '') {
          buffer.push('');
        }
        continue;
      }
      flush();
      continue;
    }

    // Start a fresh segment when a new Markdown heading appears after non-heading content
    if (HEADING_RE.test(line) && buffer.some((l) => l.trim().length > 0) && !isHeadingOnlyBlock(buffer)) {
      flush();
    }

    buffer.push(line);
  }

  flush();
  return segments;
}
