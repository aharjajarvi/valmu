// Action items of a Markdown text (tasks T-020, T-041; spec UC31: "an unchecked checkbox line
// (`- [ ]`) in a note or meeting can be turned into a task"): which lines are open, and the link that
// marks a line as turned into a task. A turned line keeps every character it had and gets the entity
// link of its task at its end (`- [ ] Order parts [[task:01HX…|Order parts]]`), so the link's live
// title and status come from the task and no other line of the text changes.
import { parseInlineLine } from './inline.ts';
import { entityLinkMarkdown } from './links.ts';
import type { MdNode } from './model.ts';

/** An open action item: its line (0-based) in the text, that line as it is stored, and its task title. */
export interface ActionItem {
  line: number;
  source: string;
  title: string;
}

/** A line turned into a task. */
export interface ActionItemLink {
  line: number;
  taskId: string;
  title: string;
}

/** A task title is one line of at most 500 characters (`TaskTitle`). */
const TITLE_MAX = 500;
const FENCE_OPEN = /^\s*(?:(?:>|[-*+]|\d{1,9}[.)])\s+|>)*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/;
const OPEN_ITEM = /^\s*(?:>\s*)*[-*+]\s+\[ \]\s+(.*)$/;
const TASK_LINK = /\[\[task:[0-9A-Z]{26}(?:\||\]\])/;

function plain(nodes: readonly MdNode[]): string {
  return nodes
    .map((n) => {
      if (n.type === 'text') return n.text ?? '';
      if (n.type === 'entityLink') return String(n.attrs?.['label'] ?? '');
      if (n.type === 'mention') return `@${String(n.attrs?.['label'] ?? '')}`;
      if (n.type === 'image') return String(n.attrs?.['alt'] ?? '');
      return ' ';
    })
    .join('');
}

function titleOf(text: string): string {
  return (
    plain(parseInlineLine(text))
      // biome-ignore lint/suspicious/noControlCharactersInRegex: a task title is one line without control characters
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, TITLE_MAX)
      .trim()
  );
}

/**
 * The open action items of a text in its order: each unchecked task-list line outside fenced code
 * whose text is not empty and that does not link to a task (a line that does was turned into one).
 */
export function openActionItemLines(bodyMd: string): ActionItem[] {
  const items: ActionItem[] = [];
  let fence: { char: string; length: number; quoted: boolean } | null = null;
  for (const [index, source] of bodyMd.split('\n').entries()) {
    const line = source.endsWith('\r') ? source.slice(0, -1) : source;
    // A fence inside a quote ends with the quote.
    if (fence?.quoted && !/^\s*>/.test(line)) fence = null;
    if (fence) {
      const close = FENCE_CLOSE.exec(line)?.[1];
      if (close && close[0] === fence.char && close.length >= fence.length) fence = null;
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    const mark = open?.[1];
    // A backtick after the opening backticks makes the line inline code, not a fence (CommonMark).
    if (mark && !(mark.startsWith('`') && (open[2] ?? '').includes('`'))) {
      fence = { char: mark[0] as string, length: mark.length, quoted: /^\s*>/.test(line) };
      continue;
    }
    const text = OPEN_ITEM.exec(line)?.[1];
    if (text === undefined || TASK_LINK.test(line)) continue;
    const title = titleOf(text);
    if (title !== '') items.push({ line: index, source, title });
  }
  return items;
}

/** The line with the link to its task after its text; white space or a hard break at its end stays at its end. */
function withTaskLink(line: string, link: ActionItemLink): string {
  let text = line.trimEnd();
  // An odd number of backslashes at the end is a hard break: a link after it would undo it.
  if ((/\\*$/.exec(text)?.[0].length ?? 0) % 2 === 1) text = text.slice(0, -1);
  return `${text} ${entityLinkMarkdown('task', link.taskId, link.title)}${line.slice(text.length)}`;
}

/** The text with each given line linked to its task; every other byte stays. */
export function linkActionItems(bodyMd: string, links: readonly ActionItemLink[]): string {
  const byLine = new Map(links.map((l) => [l.line, l]));
  return bodyMd
    .split('\n')
    .map((line, i) => {
      const link = byLine.get(i);
      return link ? withTaskLink(line, link) : line;
    })
    .join('\n');
}

/**
 * The links of `linkActionItems(base, links)` put into `typed`: what the user made of `base` while the
 * lines were being turned into tasks. A line outside the edited part is found by its place, one inside
 * it by its text, or by its place when the edit kept the number of lines. A line that is gone, or that
 * is no open action item any more, gets no link; nothing the user typed changes.
 */
export function relinkActionItems(base: string, typed: string, links: readonly ActionItemLink[]): string {
  const from = base.split('\n');
  const to = typed.split('\n');
  const shorter = Math.min(from.length, to.length);
  let before = 0;
  while (before < shorter && from[before] === to[before]) before++;
  let after = 0;
  while (after < shorter - before && from[from.length - 1 - after] === to[to.length - 1 - after]) after++;
  const free = new Set(openActionItemLines(typed).map((i) => i.line));
  const placed: ActionItemLink[] = [];
  for (const link of links) {
    let line = -1;
    if (link.line < before) line = link.line;
    else if (link.line >= from.length - after) line = link.line - from.length + to.length;
    else {
      const edited = to.slice(before, to.length - after);
      const same = edited.findIndex((text, i) => text === from[link.line] && free.has(before + i));
      if (same >= 0) line = before + same;
      else if (to.length === from.length) line = link.line;
      // One line split into several: its start keeps the task.
      else if (from.length - after - before === 1 && edited.length > 0) line = before;
    }
    if (free.delete(line)) placed.push({ ...link, line });
  }
  return linkActionItems(typed, placed);
}
