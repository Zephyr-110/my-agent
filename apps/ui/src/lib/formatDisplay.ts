/**
 * Pure display formatting helpers (Craft Batch Item 8):
 * - Explicit Chinese 24-hour locale formatting ('zh-CN', hour12: false)
 * - Segment-preserving middle path truncation that keeps filenames visible
 */

const DATE_TIME_24_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
};

const TIME_24_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
};

const DATE_ZH_OPTIONS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
};

export function formatDateTime24(input: number | string | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return String(input);
  return date.toLocaleString('zh-CN', DATE_TIME_24_OPTIONS);
}

export function formatTime24(input: number | string | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return String(input);
  return date.toLocaleTimeString('zh-CN', TIME_24_OPTIONS);
}

export function formatDateZh(input: number | string | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return String(input);
  return date.toLocaleDateString('zh-CN', DATE_ZH_OPTIONS);
}

/**
 * Truncate a slash-delimited path by whole path segments rather than mid-word,
 * keeping the leading root/prefix and trailing filename always visible.
 */
export function truncatePathBySegments(rawPath: string, maxLen = 42): string {
  if (!rawPath || rawPath.length <= maxLen || !rawPath.includes('/')) {
    return rawPath;
  }

  const isAbs = rawPath.startsWith('/');
  const segments = rawPath.split('/').filter(Boolean);
  if (segments.length <= 2) {
    return rawPath;
  }

  const leading = isAbs ? `/${segments[0]}` : segments[0]!;
  const filename = segments[segments.length - 1]!;
  const ellipsis = '…';

  // Keep as many trailing parent segments alongside the filename as fit within maxLen.
  let tail = filename;
  for (let i = segments.length - 2; i >= 1; i -= 1) {
    const candidateTail = `${segments[i]}/${tail}`;
    const candidate = `${leading}/${ellipsis}/${candidateTail}`;
    if (candidate.length <= maxLen) {
      tail = candidateTail;
    } else {
      break;
    }
  }

  const withLead = `${leading}/${ellipsis}/${tail}`;
  if (withLead.length <= maxLen) {
    return withLead;
  }

  // Fallback when leading + filename exceeds maxLen: keep ellipsis + full filename intact.
  return `${isAbs ? '/' : ''}${ellipsis}/${filename}`;
}

const COMMAND_PATH_TOKEN_RE =
  /(?:~\/|\/|[A-Za-z0-9._-]+\/)[A-Za-z0-9._@%+-]+(?:\/[A-Za-z0-9._@%+-]+)+/g;

/**
 * Truncate multi-segment file paths inside a shell command string by segments
 * so long paths in audit log rows keep their filename legible.
 */
export function formatCommandWithTruncatedPaths(command: string, maxPathLen = 36): string {
  if (!command || command.length <= maxPathLen) {
    return command;
  }
  return command.replace(COMMAND_PATH_TOKEN_RE, (token) =>
    truncatePathBySegments(token, maxPathLen)
  );
}

export const RAW_SYSTEM_ID_EXACT_RE =
  /^(?:sess|apr|tsk|pst|aud)_[A-Za-z0-9][A-Za-z0-9_-]{4,}[A-Za-z0-9]$/;
const RAW_SYSTEM_ID_INLINE_RE =
  /\b((?:sess|apr|tsk|pst|aud)_[A-Za-z0-9][A-Za-z0-9_-]{4,}[A-Za-z0-9])\b/g;

export function describeRawSystemId(id: string): string {
  if (id.startsWith('sess_')) return '会话编号';
  if (id.startsWith('apr_')) return '审批编号';
  if (id.startsWith('tsk_')) return '任务编号';
  if (id.startsWith('pst_')) return '动态编号';
  if (id.startsWith('aud_')) return '审计编号';
  return '内部编号';
}

export function sanitizeRawSystemIds(text: string): string {
  if (!text) return text;
  RAW_SYSTEM_ID_INLINE_RE.lastIndex = 0;
  return text.replace(RAW_SYSTEM_ID_INLINE_RE, (id) => describeRawSystemId(id));
}

export interface TextIdSegment {
  kind: 'text' | 'id';
  value: string;
}

/**
 * Split plain text into prose chunks and raw system IDs (`apr_*`, `tsk_*`, `pst_*`).
 */
export function splitTextWithRawIds(text: string): TextIdSegment[] {
  if (!text) return [];
  RAW_SYSTEM_ID_INLINE_RE.lastIndex = 0;
  const segments: TextIdSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = RAW_SYSTEM_ID_INLINE_RE.exec(text)) !== null) {
    const id = match[1] ?? match[0];
    const start = match.index;
    if (start > lastIndex) {
      segments.push({ kind: 'text', value: text.slice(lastIndex, start) });
    }
    segments.push({ kind: 'id', value: id });
    lastIndex = start + id.length;
  }

  if (segments.length === 0) {
    return [{ kind: 'text', value: text }];
  }
  if (lastIndex < text.length) {
    segments.push({ kind: 'text', value: text.slice(lastIndex) });
  }
  return segments;
}
