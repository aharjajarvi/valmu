// Inline Markdown of the supported subset (spec § 9): `**bold**`, `*italic*`, `~~strike~~`,
// `` `code` ``, `[text](url)`, `![alt](src)`, backslash escapes, and the entity links
// `[[type:id|Title]]` and `@[person:id|Name]`. Everything else stays literal text, character for
// character, so a line parses and serialises back unchanged. One line at a time: an inline
// construct never spans a line break.
import { ENTITY_LINK_TYPES, type MdMark, type MdNode } from './model.ts';

const ULID = '[0-9A-HJKMNP-TV-Z]{26}';
const LABEL = '[^\\[\\]\\n]*';
const ENTITY_LINK = new RegExp(`\\[\\[(${ENTITY_LINK_TYPES.join('|')}):(${ULID})(?:\\|(${LABEL}))?\\]\\]`, 'y');
const MENTION = new RegExp(`@\\[person:(${ULID})(?:\\|(${LABEL}))?\\]`, 'y');
const IMAGE = /!\[([^[\]\n]*)\]\(([^\s()<>]*)\)/y;
const LINK = /\[([^[\]\n]+)\]\(([^\s()<>]+)\)/y;
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;

/** Mark names in the order the serialiser opens them when several start at the same place. */
const MARK_ORDER = ['link', 'bold', 'italic', 'strike', 'code'];

function markKey(m: MdMark): string {
  if (m.type === 'link') return `link:${String(m.attrs?.['href'] ?? '')}`;
  return m.type;
}

function sameMarks(a: readonly MdMark[] = [], b: readonly MdMark[] = []): boolean {
  if (a.length !== b.length) return false;
  const keys = new Set(a.map(markKey));
  return b.every((m) => keys.has(markKey(m)));
}

function textNode(text: string, marks: readonly MdMark[]): MdNode {
  return marks.length > 0 ? { type: 'text', text, marks: [...marks] } : { type: 'text', text };
}

function withMarks(node: MdNode, marks: readonly MdMark[]): MdNode {
  return marks.length > 0 ? { ...node, marks: [...marks] } : node;
}

/** Joins adjacent text nodes with the same marks, as ProseMirror does when it builds a node. */
export function normalizeInline(nodes: readonly MdNode[]): MdNode[] {
  const out: MdNode[] = [];
  for (const n of nodes) {
    if (n.type === 'text' && (n.text ?? '') === '') continue;
    const prev = out.at(-1);
    if (prev && prev.type === 'text' && n.type === 'text' && sameMarks(prev.marks, n.marks)) {
      out[out.length - 1] = { ...prev, text: `${prev.text ?? ''}${n.text ?? ''}` };
    } else {
      out.push(n);
    }
  }
  return out;
}

function hasMark(marks: readonly MdMark[], type: string): boolean {
  return marks.some((m) => m.type === type);
}

/** The index of the closing delimiter of a `**`, `~~` or `*` span that opens at `from`, or -1. */
function closing(s: string, from: number, delimiter: string): number {
  const open = from + delimiter.length;
  let j = open;
  while (j < s.length) {
    const k = s.indexOf(delimiter, j);
    if (k < 0) return -1;
    if (delimiter === '*' && (s[k + 1] === '*' || s[k - 1] === '*')) {
      // A star of a `**` pair belongs to bold.
      j = k + (s[k + 1] === '*' ? 2 : 1);
      continue;
    }
    const content = s.slice(open, k);
    if (content.length > 0 && !/^\s/.test(content) && !/\s$/.test(content) && s[k - 1] !== '\\') return k;
    j = k + 1;
  }
  return -1;
}

function parseSpan(s: string, marks: readonly MdMark[], out: MdNode[]): void {
  let buf = '';
  const flush = (): void => {
    if (buf) out.push(textNode(buf, marks));
    buf = '';
  };
  let i = 0;
  const at = (re: RegExp): RegExpExecArray | null => {
    re.lastIndex = i;
    return re.exec(s);
  };
  while (i < s.length) {
    const c = s[i] as string;
    const next = s[i + 1] ?? '';
    if (c === '\\' && ASCII_PUNCTUATION.test(next)) {
      flush();
      out.push(textNode(next, [...marks, { type: 'mdEscape' }]));
      i += 2;
      continue;
    }
    if (c === '`') {
      let n = 1;
      while (s[i + n] === '`') n++;
      const fence = '`'.repeat(n);
      let k = s.indexOf(fence, i + n);
      while (k >= 0 && s[k + n] === '`') {
        let end = k;
        while (s[end] === '`') end++;
        k = s.indexOf(fence, end);
      }
      if (k > i + n && !hasMark(marks, 'code')) {
        flush();
        out.push(textNode(s.slice(i + n, k), [...marks, { type: 'code', attrs: { mdTicks: n } }]));
        i = k + n;
      } else {
        buf += fence;
        i += n;
      }
      continue;
    }
    if (c === '[' && next === '[') {
      const m = at(ENTITY_LINK);
      if (m) {
        flush();
        out.push(withMarks({ type: 'entityLink', attrs: { entityType: m[1], id: m[2], label: m[3] ?? null } }, marks));
        i += m[0].length;
        continue;
      }
    }
    if (c === '@' && next === '[') {
      const m = at(MENTION);
      if (m) {
        flush();
        out.push(withMarks({ type: 'mention', attrs: { id: m[1], label: m[2] ?? null } }, marks));
        i += m[0].length;
        continue;
      }
    }
    if (c === '!' && next === '[') {
      const m = at(IMAGE);
      if (m) {
        flush();
        out.push(withMarks({ type: 'image', attrs: { src: m[2], alt: m[1] } }, marks));
        i += m[0].length;
        continue;
      }
    }
    if (c === '[' && !hasMark(marks, 'link')) {
      const m = at(LINK);
      if (m) {
        flush();
        parseSpan(m[1] as string, [...marks, { type: 'link', attrs: { href: m[2] } }], out);
        i += m[0].length;
        continue;
      }
    }
    const pair = c === '*' && next === '*' ? '**' : c === '~' && next === '~' ? '~~' : null;
    if (pair) {
      const type = pair === '**' ? 'bold' : 'strike';
      const k = hasMark(marks, type) ? -1 : closing(s, i, pair);
      if (k >= 0) {
        flush();
        parseSpan(s.slice(i + 2, k), [...marks, { type }], out);
        i = k + 2;
      } else {
        buf += pair;
        i += 2;
      }
      continue;
    }
    if (c === '*') {
      const k = hasMark(marks, 'italic') ? -1 : closing(s, i, '*');
      if (k >= 0) {
        flush();
        parseSpan(s.slice(i + 1, k), [...marks, { type: 'italic' }], out);
        i = k + 1;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
}

/** The inline nodes of one line. */
export function parseInlineLine(line: string): MdNode[] {
  const out: MdNode[] = [];
  parseSpan(line, [], out);
  return normalizeInline(out);
}

/** The inline nodes of several lines, joined by hard breaks (a line break inside a paragraph). */
export function parseInlineLines(lines: readonly string[]): MdNode[] {
  const out: MdNode[] = [];
  lines.forEach((line, i) => {
    if (i > 0) out.push({ type: 'hardBreak' });
    out.push(...parseInlineLine(line));
  });
  return normalizeInline(out);
}

// --- serialising ------------------------------------------------------------------------------

function openMark(m: MdMark, text: string): string {
  switch (m.type) {
    case 'bold':
      return '**';
    case 'italic':
      return '*';
    case 'strike':
      return '~~';
    case 'link':
      return '[';
    case 'code':
      return '`'.repeat(codeTicks(m, text));
    default:
      return '';
  }
}

function closeMark(m: MdMark, ticks: number): string {
  switch (m.type) {
    case 'bold':
      return '**';
    case 'italic':
      return '*';
    case 'strike':
      return '~~';
    case 'link':
      return `](${linkHref(String(m.attrs?.['href'] ?? ''))})`;
    case 'code':
      return '`'.repeat(ticks);
    default:
      return '';
  }
}

/** A link target that the parser reads back: spaces and parentheses are percent-encoded. */
function linkHref(href: string): string {
  return href.replace(/[\s()<>]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/** The number of backticks around a code span: the stored one, unless the text contains a run of that length. */
function codeTicks(m: MdMark, text: string): number {
  const runs = new Set((text.match(/`+/g) ?? []).map((r) => r.length));
  const stored = Number(m.attrs?.['mdTicks'] ?? 1);
  if (Number.isInteger(stored) && stored >= 1 && !runs.has(stored)) return stored;
  let n = 1;
  while (runs.has(n)) n++;
  return n;
}

function inlineAtom(node: MdNode): string {
  const a = node.attrs ?? {};
  const label = (v: unknown): string => (v === null || v === undefined ? '' : `|${cleanLabel(String(v))}`);
  switch (node.type) {
    case 'entityLink':
      return `[[${String(a['entityType'])}:${String(a['id'])}${label(a['label'])}]]`;
    case 'mention':
      return `@[person:${String(a['id'])}${label(a['label'])}]`;
    case 'image':
      return `![${cleanLabel(String(a['alt'] ?? ''))}](${linkHref(String(a['src'] ?? ''))})`;
    default:
      return '';
  }
}

/** A title kept inside a stored link: no brackets and no line breaks, so it cannot end the link. */
export function cleanLabel(text: string): string {
  return text.replace(/[[\]]/g, '').replace(/\s*\n\s*/g, ' ');
}

export interface InlineOptions {
  /** One line only (a heading, a table cell): hard breaks become spaces. */
  singleLine?: boolean;
  /**
   * Inside a table cell: every `|` that is not written as an escape is written `\|`, in code
   * and link text too, because the row is split at pipes before the cell is read (GFM). The parser
   * reads a cell's `\|` back as `|` (`unescapeCellPipes`).
   */
  tableCell?: boolean;
}

/** A table cell's text before its inline parse: the escaped pipes that the row split left in it. */
export function unescapeCellPipes(cell: string): string {
  return cell.replace(/\\\|/g, '|');
}

/** Serialises inline nodes. Marks are opened and closed around runs; a hard break closes every mark. */
export function serializeInline(nodes: readonly MdNode[], options: InlineOptions = {}): string {
  let out = '';
  const pipe = (s: string): string => (options.tableCell ? s.replace(/\|/g, '\\|') : s);
  const stack: { mark: MdMark; ticks: number }[] = [];
  const closeTo = (keep: number): void => {
    while (stack.length > keep) {
      const top = stack.pop();
      if (top) out += pipe(closeMark(top.mark, top.ticks));
    }
  };
  for (const node of normalizeInline(nodes)) {
    if (node.type === 'hardBreak') {
      closeTo(0);
      out += options.singleLine ? ' ' : '\n';
      continue;
    }
    const marks = (node.marks ?? []).filter((m) => MARK_ORDER.includes(m.type));
    let keep = 0;
    while (keep < stack.length && marks.some((m) => markKey(m) === markKey((stack[keep] as { mark: MdMark }).mark))) keep++;
    closeTo(keep);
    const open = marks
      .filter((m) => !stack.some((s) => markKey(s.mark) === markKey(m)))
      .sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
    const text = node.type === 'text' ? (node.text ?? '').replace(/\n/g, ' ') : '';
    for (const m of open) {
      const ticks = m.type === 'code' ? codeTicks(m, text) : 0;
      out += openMark(m, text);
      stack.push({ mark: m, ticks });
    }
    if (node.type === 'text') {
      const escaped = (node.marks ?? []).some((m) => m.type === 'mdEscape');
      if (escaped) out += [...text].map((ch) => `\\${ch}`).join('');
      else out += pipe(text);
    } else {
      out += pipe(inlineAtom(node));
    }
  }
  closeTo(0);
  return out;
}

// --- comparing and escaping -------------------------------------------------------------------

/** What an inline sequence means, independent of attributes the serialiser does not write. */
export function inlineSignature(nodes: readonly MdNode[]): string {
  return JSON.stringify(
    normalizeInline(nodes).map((n) => {
      const marks = (n.marks ?? []).map(markKey).sort();
      const a = n.attrs ?? {};
      switch (n.type) {
        case 'text':
          return ['t', n.text, marks];
        case 'entityLink':
          return ['e', a['entityType'], a['id'], a['label'] ?? null, marks];
        case 'mention':
          return ['m', a['id'], a['label'] ?? null, marks];
        case 'image':
          return ['i', a['src'], a['alt'], marks];
        default:
          return [n.type, marks];
      }
    }),
  );
}

/** Characters that start an inline construct of the parser. */
const INLINE_SPECIAL = /[\\*`[\]~!@<]/;

/**
 * The nodes with every special character of their plain text escaped (`*` → `\*`), for text typed
 * in the formatted view that would otherwise be read back as formatting.
 */
export function escapeInline(nodes: readonly MdNode[]): MdNode[] {
  const out: MdNode[] = [];
  for (const n of nodes) {
    const marks = n.marks ?? [];
    if (n.type !== 'text' || marks.some((m) => m.type === 'code' || m.type === 'mdEscape')) {
      out.push(n);
      continue;
    }
    let buf = '';
    for (const ch of n.text ?? '') {
      if (INLINE_SPECIAL.test(ch)) {
        if (buf) out.push(textNode(buf, marks));
        buf = '';
        out.push(textNode(ch, [...marks, { type: 'mdEscape' }]));
      } else {
        buf += ch;
      }
    }
    if (buf) out.push(textNode(buf, marks));
  }
  return out;
}
