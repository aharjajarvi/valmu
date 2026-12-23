// Text helpers shared by both views of the editor (task T-015): the picker triggers `[[` and `@`
// (spec § 9 "`[[` and `@` open the pickers", in both views) and the text of a line that is turned
// into a task (UC2, UC14).
import { cleanLabel, type MdNode, parseInlineLine } from '@valmu/schema/markdown';

export type PickerKind = 'link' | 'person';

export interface Trigger {
  kind: PickerKind;
  /** What was typed after the trigger. */
  query: string;
  /** Characters from the trigger's start to the cursor; they are replaced by the chosen link. */
  length: number;
}

const LINK_TRIGGER = /\[\[([^[\]\n|]{0,60})$/;
const PERSON_TRIGGER = /(?:^|[\s(])@([^\s@[\]][^@[\]\n]{0,40}|)$/;

/** The open trigger that ends at the cursor, given the text of the line before it. */
export function triggerBefore(textBefore: string): Trigger | null {
  const link = LINK_TRIGGER.exec(textBefore);
  if (link) return { kind: 'link', query: link[1] ?? '', length: (link[1] ?? '').length + 2 };
  const person = PERSON_TRIGGER.exec(textBefore);
  if (person) return { kind: 'person', query: person[1] ?? '', length: (person[1] ?? '').length + 1 };
  return null;
}

function plain(nodes: readonly MdNode[]): string {
  return nodes
    .map((n) => {
      if (n.type === 'text') return n.text ?? '';
      if (n.type === 'entityLink' || n.type === 'mention') return String(n.attrs?.['label'] ?? '');
      if (n.type === 'image') return String(n.attrs?.['alt'] ?? '');
      return ' ';
    })
    .join('');
}

/** A task title from a line of Markdown: without the list, check box, heading or quote marker, the formatting and the links' syntax. */
export function taskTitleFromLine(line: string): string {
  const rest = line.replace(/^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?|#{1,6}\s+)?/, '');
  return tidyTitle(plain(parseInlineLine(rest)));
}

/** One line, single spaces, at most 500 characters (a task title, `TaskTitle` of `@valmu/schema`). */
export function tidyTitle(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 500).trim();
}

/**
 * Makes a task from a line's text; `line` is its place in the stored text (0-based). Resolves to the new
 * task, or null when none was made; `linked`: the text has the link to the task already (T-041).
 */
export type LineToTask = (title: string, line: number) => Promise<{ id: string; title: string; linked?: boolean } | null>;

/** The stored form of the link a line gets to the task made from it. */
export function taskLinkText(task: { id: string; title: string }): string {
  return `[[task:${task.id}|${cleanLabel(task.title)}]]`;
}
