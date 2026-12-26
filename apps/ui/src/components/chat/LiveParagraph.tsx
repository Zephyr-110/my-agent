import { useState, type ReactNode } from 'react';
import { splitTextWithRawIds } from '../../lib/formatDisplay';
import { streamStarts } from '../../lib/streamMotion';
import { CopyIdNodes } from '../CopyIdTag';

// Keep a bounded set of stable inline runs. Older text is a single text node.
// A Markdown correction replaces the affected prose without replaying it.
function LiveText({ text }: { text: string }) {
  const [previous, setPrevious] = useState({ text, starts: [] as number[] });
  if (previous.text !== text) {
    const starts = streamStarts(previous.text, previous.starts, text);
    setPrevious({ text, starts });
  }
  const { starts } = previous;
  return (
    <>
      {text.slice(0, starts[0])}
      {starts.map((start, i) => (
        <span className="stream-words" key={start}>{text.slice(start, starts[i + 1])}</span>
      ))}
    </>
  );
}

/** A stable renderer for streaming prose only. Preserve inline Markdown and copyable IDs. */
export function LiveParagraph({ children }: { children?: ReactNode }) {
  return (
    <p className="my-2 first:mt-0 last:mb-0">
      {typeof children === 'string' && !splitTextWithRawIds(children).some(part => part.kind === 'id')
        ? <LiveText text={children} />
        : <CopyIdNodes>{children}</CopyIdNodes>}
    </p>
  );
}
