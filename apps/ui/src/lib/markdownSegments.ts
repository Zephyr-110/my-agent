const HEADING_RE = /^\s{0,3}#{1,6}\s+/;
const FENCE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/;
const BOLD_SUBHEADING_RE = /^\s*\*\*[^*\n]+\*\*[:：]?\s*$/;
const LIST_OR_QUOTE_RE = /^\s*(?:[-*+]\s+|\d+[.)]\s+|>)/;
const LIST_MARKER_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const PARTIAL_LIST_MARKER_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)]?)$/;
const COLON_END_RE = /[:：]\s*$/;

const MAX_BOLD_SUBHEADING_LEN = 40;
const MAX_COLON_LEADIN_LEN = 45;

function isSingleLineLeadIn(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (BOLD_SUBHEADING_RE.test(line) && trimmed.length <= MAX_BOLD_SUBHEADING_LEN) {
    return true;
  }
  if (
    !LIST_OR_QUOTE_RE.test(line) &&
    COLON_END_RE.test(trimmed) &&
    trimmed.length > 1 &&
    trimmed.length <= MAX_COLON_LEADIN_LEN
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true when the buffered lines form a lead-in block that should stay attached
 * to the immediately following content rather than flushing as an orphan bubble:
 * 1) One or more Markdown `#` headings;
 * 2) A single pure bold subheading (`**...**` with optional `:` / `：`, <= 40 chars);
 * 3) A single non-list, non-blockquote intro line ending with `:` / `：` (<= 45 chars).
 */
export function isLeadInBlock(lines: string[]): boolean {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return false;
  if (nonEmpty.every((l) => HEADING_RE.test(l))) return true;
  if (nonEmpty.length === 1) {
    return isSingleLineLeadIn(nonEmpty[0]!);
  }
  return false;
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
 * - Keeps headings, short bold subheadings, and short colon lead-ins attached to
 *   their immediately following content block (delays flush without mutating completed segments).
 * - Keeps loose list items and indented continuation blocks together across blank lines.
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
  let listIndent = 0;

  const flush = () => {
    const joined = buffer.join('\n').trim();
    if (joined) {
      segments.push(joined);
    }
    buffer = [];
    listIndent = 0;
  };

  for (const [index, line] of lines.entries()) {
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

    const listMarker = line.match(LIST_MARKER_RE)?.[0];
    const isListContinuation = listIndent > 0 && (line.startsWith(' '.repeat(listIndent)) || line.startsWith('\t'));
    const isPartialListMarker = index === lines.length - 1 && PARTIAL_LIST_MARKER_RE.test(line);
    if (line.trim() && listIndent > 0 && !isListContinuation && !listMarker && !isPartialListMarker && buffer.at(-1)?.trim() === '') {
      flush();
    }

    const fenceMatch = isListContinuation ? null : line.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      // Keep a lead-in block attached to a directly following code fence; flush ordinary prose first
      if (buffer.some((l) => l.trim().length > 0) && !isLeadInBlock(buffer)) {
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
      // Delay flush when buffer is a lead-in block so it merges with the immediately following content
      if (listIndent > 0 || isLeadInBlock(buffer)) {
        if (buffer[buffer.length - 1] !== '') {
          buffer.push('');
        }
        continue;
      }
      flush();
      continue;
    }

    // Start a fresh segment when a new Markdown heading appears after non-lead-in content
    if (!isListContinuation && HEADING_RE.test(line) && buffer.some((l) => l.trim().length > 0) && !isLeadInBlock(buffer)) {
      flush();
    }

    if (listMarker && !isListContinuation) listIndent = listMarker.length;
    buffer.push(line);
  }

  flush();
  return segments;
}
