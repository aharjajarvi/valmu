// The difference between two texts for the History panel (task T-027 O4; spec UC23 "Diff view":
// additions and removals, inline or side by side, at word level inside changed lines). Pure
// functions on jsdiff (`diff`, BSD-3-Clause); no React.
//
// The texts are compared line by line. A run of removed lines followed by a run of added lines is
// a change: its lines are paired in order, and each pair is compared again word by word, so only
// the changed words of a changed line are marked. A word is a run of characters without white
// space, so `7,5` or `x;` is changed as a whole, never in pieces. Lines without a partner are
// wholly removed or added.
import { diffArrays } from 'diff';

export type PartChange = 'same' | 'add' | 'del';

/** A piece of one line. */
export interface Part {
  text: string;
  change: PartChange;
}

/** One line of the diff: unchanged, removed (old text) or added (new text), with its parts. */
export interface DiffLine {
  kind: PartChange;
  parts: Part[];
}

/** One row of the side-by-side view: the old line on the left, the new line on the right. */
export interface SideRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

export interface TextDiff {
  /** Unified order: within a change, its removed lines, then its added lines. */
  inline: DiffLine[];
  side: SideRow[];
  /** True when the texts are equal. */
  equal: boolean;
}

function lines(text: string | null): string[] {
  return text === null || text === '' ? [] : text.split('\n');
}

function whole(kind: PartChange, text: string): DiffLine {
  return { kind, parts: text === '' ? [] : [{ text, change: kind }] };
}

/** The words of a line and the white space between them, in order. */
function words(line: string): string[] {
  return line.split(/(\s+)/).filter((w) => w !== '');
}

/** Merges neighbouring parts of the same change. */
function joined(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const p of parts) {
    const last = out.at(-1);
    if (p.text === '') continue;
    if (last && last.change === p.change) last.text += p.text;
    else out.push({ ...p });
  }
  return out;
}

/** A changed line pair compared word by word: the old line with its removed words, the new one with its added words. */
function wordPair(oldLine: string, newLine: string): [DiffLine, DiffLine] {
  const left: Part[] = [];
  const right: Part[] = [];
  for (const c of diffArrays(words(oldLine), words(newLine))) {
    const text = c.value.join('');
    if (c.added) right.push({ text, change: 'add' });
    else if (c.removed) left.push({ text, change: 'del' });
    else {
      left.push({ text, change: 'same' });
      right.push({ text, change: 'same' });
    }
  }
  return [
    { kind: 'del', parts: joined(left) },
    { kind: 'add', parts: joined(right) },
  ];
}

/** The difference of `oldText` → `newText` (null is an empty text). */
export function diffText(oldText: string | null, newText: string | null): TextDiff {
  const inline: DiffLine[] = [];
  const side: SideRow[] = [];
  let removed: string[] = [];
  let added: string[] = [];

  const flush = (): void => {
    const pairs = Math.min(removed.length, added.length);
    const left: DiffLine[] = [];
    const right: DiffLine[] = [];
    for (let i = 0; i < pairs; i++) {
      const [l, r] = wordPair(removed[i] ?? '', added[i] ?? '');
      left.push(l);
      right.push(r);
    }
    for (const line of removed.slice(pairs)) left.push(whole('del', line));
    for (const line of added.slice(pairs)) right.push(whole('add', line));
    inline.push(...left, ...right);
    for (let i = 0; i < Math.max(left.length, right.length); i++) side.push({ left: left[i] ?? null, right: right[i] ?? null });
    removed = [];
    added = [];
  };

  for (const c of diffArrays(lines(oldText), lines(newText))) {
    if (c.removed) removed.push(...c.value);
    else if (c.added) added.push(...c.value);
    else {
      flush();
      for (const line of c.value) {
        const same = whole('same', line);
        inline.push(same);
        side.push({ left: same, right: same });
      }
    }
  }
  flush();
  return { inline, side, equal: (oldText ?? '') === (newText ?? '') };
}
