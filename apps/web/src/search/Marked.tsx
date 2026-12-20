// Text with marked ranges (task T-028): a search snippet is user text, so it is rendered as React
// text nodes, never as HTML. A marked range has the `mark` colour token and bold weight, so it is
// visible without colour too.
import type { SnippetSegment } from '@valmu/schema';

export function Marked({ segments }: { segments: readonly SnippetSegment[] }) {
  return (
    <>
      {segments.map((s, i) =>
        s.mark ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the segments of one text never move
          <mark key={i} data-testid="search-mark" className="rounded-sm bg-mark font-semibold text-fg">
            {s.text}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the segments of one text never move
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}
