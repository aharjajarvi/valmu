// A new text from outside an editor view (another tab, a line turned into a task) as the smallest
// change of the view's document (task T-041), so that the cursor keeps its place while the user types.
import { Fragment, type Node as PmNode, Slice } from '@tiptap/pm/model';
import type { Transaction } from '@tiptap/pm/state';

export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

function changeOf(before: string, after: string, at: number): TextChange {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start++;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return { from: at + start, to: at + before.length - end, insert: after.slice(start, after.length - end) };
}

/** The changes that make `before` into `after`: one per changed line when the number of lines is the same, else one. */
export function textChanges(before: string, after: string): TextChange[] {
  if (before === after) return [];
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length !== b.length) return [changeOf(before, after, 0)];
  const changes: TextChange[] = [];
  let at = 0;
  for (const [i, line] of a.entries()) {
    const next = b[i] as string;
    if (line !== next) changes.push(changeOf(line, next, at));
    at += line.length + 1;
  }
  return changes;
}

interface NodeChange {
  from: number;
  to: number;
  slice: Slice;
}

/** Collects the changes that make the content of `a`, which starts at `at`, into that of `b`. */
function collect(a: PmNode, b: PmNode, at: number, out: NodeChange[]): void {
  if (!a.isTextblock && a.childCount === b.childCount) {
    let pos = at;
    for (let i = 0; i < a.childCount; i++) {
      const from = a.child(i);
      const to = b.child(i);
      if (!from.eq(to)) {
        if (!from.isLeaf && from.sameMarkup(to)) collect(from, to, pos + 1, out);
        else out.push({ from: pos, to: pos + from.nodeSize, slice: new Slice(Fragment.from(to), 0, 0) });
      }
      pos += from.nodeSize;
    }
    return;
  }
  const start = a.content.findDiffStart(b.content);
  const end = a.content.findDiffEnd(b.content);
  if (start === null || !end) return;
  const overlap = Math.max(0, start - Math.min(end.a, end.b));
  out.push({ from: at + start, to: at + end.a + overlap, slice: b.slice(start, end.b + overlap) });
}

/** Changes the document of `tr` into `target`; false when the result differs from it (then `tr` must not be used). */
export function patchDocument(tr: Transaction, target: PmNode): boolean {
  const changes: NodeChange[] = [];
  try {
    collect(tr.doc, target, 0, changes);
    for (const c of changes.reverse()) tr.replace(c.from, c.to, c.slice);
  } catch {
    return false;
  }
  return tr.doc.content.eq(target.content);
}
