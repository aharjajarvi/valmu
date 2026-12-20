// Snippets of search results (task T-028): the stored user text cut around the first match, as
// plain-text segments with the matched ranges marked. The client renders them as text; nothing here
// is HTML, and nothing in the user text is interpreted.
import type { SnippetSegment } from '@valmu/schema';
import { inflectionStems, stem, WORD } from './finnish.ts';
import type { QueryTerm } from './query.ts';

/** Length of a body snippet, in characters, and how much of it comes before the first match. */
export const SNIPPET_LENGTH = 160;
const SNIPPET_LEAD = 50;
/** The longest title returned with its marks. */
export const TITLE_LENGTH = 200;
const MAX_MARKS = 50;

/** Lower-case text with, for each of its UTF-16 units, the index of the unit of `text` it came from. */
function fold(text: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  let i = 0;
  for (const ch of text) {
    const lower = ch.toLowerCase();
    for (let k = 0; k < lower.length; k++) map.push(i);
    folded += lower;
    i += ch.length;
  }
  map.push(text.length);
  return { folded, map };
}

type Range = readonly [number, number];

/** Whether a word of the text matches a query word by its form: equal, a prefix, an inflection stem or the Snowball stem. */
function wordMatches(word: string, term: QueryTerm): boolean {
  for (const w of term.words) {
    if (term.short) {
      if (word.startsWith(w)) return true;
      continue;
    }
    if (word.startsWith(w)) return true;
    const s = stem(w);
    if (s !== null && stem(word) === s) return true;
  }
  if (!term.short && term.words.length === 1) {
    const only = term.words[0] ?? '';
    if (inflectionStems(only).some((s) => word.startsWith(s))) return true;
  }
  return false;
}

/** The matched ranges of `text` (indexes into `text`), sorted and merged. */
export function matchRanges(text: string, terms: readonly QueryTerm[]): Range[] {
  const { folded, map } = fold(text);
  const ranges: [number, number][] = [];
  for (const m of folded.matchAll(WORD)) {
    if (terms.some((t) => wordMatches(m[0], t))) ranges.push([m.index, m.index + m[0].length]);
    if (ranges.length >= MAX_MARKS) break;
  }
  for (const t of terms) {
    if (t.short || t.substring.length === 0) continue;
    let from = 0;
    for (let found = folded.indexOf(t.substring, from); found >= 0 && ranges.length < MAX_MARKS * 2; found = folded.indexOf(t.substring, from)) {
      ranges.push([found, found + t.substring.length]);
      from = found + t.substring.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [s, e] of ranges) {
    const last = merged.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged.map(([s, e]) => [map[s] ?? 0, map[e] ?? text.length] as const);
}

function segments(text: string, ranges: readonly Range[], from: number, to: number, before: string, after: string): SnippetSegment[] {
  const out: SnippetSegment[] = [];
  const push = (t: string, mark: boolean) => {
    if (t === '') return;
    const last = out.at(-1);
    if (last && last.mark === mark) last.text += t;
    else out.push({ text: t, mark });
  };
  push(before, false);
  let at = from;
  for (const [s, e] of ranges) {
    if (e <= from || s >= to) continue;
    const start = Math.max(s, from);
    push(text.slice(at, start), false);
    push(text.slice(start, Math.min(e, to)), true);
    at = Math.min(e, to);
  }
  push(text.slice(at, to), false);
  push(after, false);
  return out;
}

/** Spaces for every run of white space, so that a snippet of Markdown reads as one line. */
function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** The title with its matches marked, cut at {@link TITLE_LENGTH}. */
export function titleSegments(title: string, terms: readonly QueryTerm[]): SnippetSegment[] {
  const text = oneLine(title);
  const to = Math.min(text.length, TITLE_LENGTH);
  return segments(text, matchRanges(text, terms), 0, to, '', to < text.length ? '…' : '');
}

/** About {@link SNIPPET_LENGTH} characters of the body around its first match; empty when nothing in it matches. */
export function bodySnippet(body: string | null, terms: readonly QueryTerm[]): SnippetSegment[] {
  if (!body) return [];
  const text = oneLine(body);
  const ranges = matchRanges(text, terms);
  const first = ranges[0];
  if (!first) return [];
  let from = Math.max(0, first[0] - SNIPPET_LEAD);
  // Start at the start of a word before the match, and never inside a surrogate pair.
  if (from > 0 && text[from - 1] !== ' ') {
    const space = text.indexOf(' ', from);
    if (space >= 0 && space < first[0]) from = space + 1;
    else if (/[\uDC00-\uDFFF]/.test(text[from] ?? '')) from--;
  }
  let to = Math.min(text.length, from + SNIPPET_LENGTH);
  if (to < text.length && /[\uDC00-\uDFFF]/.test(text[to] ?? '')) to++;
  return segments(text, ranges, from, to, from > 0 ? '…' : '', to < text.length ? '…' : '');
}
