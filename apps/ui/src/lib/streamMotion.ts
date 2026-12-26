const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

/** Keep the animated tail bounded, never split a glyph or replay a Markdown correction. */
export function streamStarts(previous: string, starts: number[], text: string): number[] {
  if (!previous || !text.startsWith(previous)) return [];
  const boundary = previous.length;
  if (text.length === boundary) return starts;
  if (graphemes?.segment(text).containing(boundary)?.index !== boundary) return starts;
  return [...starts.slice(-7), boundary];
}
