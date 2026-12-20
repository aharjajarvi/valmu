// Serialises the document tree to Markdown (task T-015; spec § 9 "Round-trip rule"). For a tree
// that `parseMarkdown` made, the result is the parsed text byte for byte: every source detail the
// tree does not show is in an `md…` attribute. For a tree the formatted view changed, the result is
// canonical Markdown that the parser reads back the same: blank line between blocks, `-` bullets,
// one space after a marker, three backticks, `| a | b |` tables, and an escape before any
// character typed as text that would otherwise be read as formatting.
import { escapeInline, inlineSignature, parseInlineLine, parseInlineLines, serializeInline, unescapeCellPipes } from './inline.ts';
import { attr, MD_AFTER, MD_BEFORE, type MdNode } from './model.ts';
import { SETEXT_UNDERLINE, startsBlock, TASK_BOX, THEMATIC_BREAK, UNSUPPORTED_INLINE } from './syntax.ts';

/** The separator before a block that has none stored: a blank line, or a line break inside a tight list item. */
type DefaultSeparator = '\n\n' | '\n';

function children(node: MdNode): MdNode[] {
  return node.content ?? [];
}

const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);

function listMarker(node: MdNode): string {
  if (node.type === 'orderedList') return attr<string>(node, 'mdDelim') === ')' ? ')' : '.';
  const bullet = attr<string>(node, 'mdMarker');
  return bullet === '*' || bullet === '+' ? bullet : '-';
}

const OTHER_MARKER: Record<string, string> = { '-': '*', '*': '-', '+': '-', '.': ')', ')': '.' };

/**
 * Serialises a sequence of blocks with their stored separators, then the text stored after them.
 * Where the formatted view put two blocks next to each other that Markdown would join (two lists
 * with the same marker, two paragraphs in a tight list item, a paragraph above a `-` line), the
 * second gets the other marker or a blank line; a parsed text never has such a pair.
 */
export function serializeBlocks(blocks: readonly MdNode[], after: string | undefined, separator: DefaultSeparator): string {
  let out = '';
  let previousMarker: string | null = null;
  blocks.forEach((block, i) => {
    const before = attr<string>(block, MD_BEFORE);
    let text: string;
    if (LIST_TYPES.has(block.type)) {
      let marker = listMarker(block);
      if (marker === previousMarker) marker = OTHER_MARKER[marker] as string;
      text = listText(block, marker);
      previousMarker = marker;
    } else {
      text = serializeBlock(block);
      // An empty paragraph writes nothing, so the lists around it would still meet.
      if (text !== '') previousMarker = null;
    }
    let gap = before ?? (i === 0 ? '' : separator);
    const previous = blocks[i - 1];
    if (before === undefined && gap === '\n' && previous?.type === 'paragraph' && (block.type === 'paragraph' || SETEXT_UNDERLINE.test(text.split('\n')[0] ?? ''))) {
      gap = '\n\n';
    }
    out += gap + text;
  });
  return out + (after ?? '');
}

export function serializeMarkdown(doc: MdNode): string {
  const blocks = children(doc);
  const only = blocks[0];
  // An empty document is one empty paragraph.
  if (blocks.length === 1 && only && only.type === 'paragraph' && children(only).length === 0 && attr(only, MD_BEFORE) === undefined) {
    return attr<string>(doc, MD_AFTER) ?? '';
  }
  return serializeBlocks(blocks, attr<string>(doc, MD_AFTER), '\n\n');
}

/** Prefixes every line but empty ones; empty lines get `empty`. */
function prefixLines(text: string, first: string, rest: string, empty: string): string {
  return text
    .split('\n')
    .map((line, i) => (line === '' ? (i === 0 ? first.trimEnd() : empty) : `${i === 0 ? first : rest}${line}`))
    .join('\n');
}

/** A paragraph's lines, escaped where text typed in the formatted view would be read back differently. */
function paragraphText(content: readonly MdNode[]): string {
  const plain = serializeInline(content);
  const lines = plain.split('\n');
  const inlineOk = inlineSignature(parseInlineLines(lines)) === inlineSignature(content) && !lines.some((l) => UNSUPPORTED_INLINE.test(l));
  const startsOk = lines.every((line, i) => !startsBlock(line, lines[i + 1]) && !(i > 0 && line.trim() === ''));
  if (inlineOk && startsOk) return plain;
  const escaped = (inlineOk ? serializeInline(content) : serializeInline(escapeInline(content))).split('\n');
  return escaped.map((line) => escapeLineStart(line)).join('\n');
}

/** Escapes the start of a line that would begin another block (`# `, `- `, `1. `, `> `…). */
function escapeLineStart(line: string): string {
  if (!startsBlock(line)) return line;
  const trimmed = line.replace(/^[ \t]+/, '');
  const digits = /^(\d+)([.)])/.exec(trimmed);
  if (digits) return `${digits[1]}\\${trimmed.slice((digits[1] ?? '').length)}`;
  if (/^[!-/:-@[-`{-~]/.test(trimmed)) return `\\${trimmed}`;
  return trimmed;
}

function codeFence(node: MdNode, text: string): string {
  const stored = attr<string>(node, 'mdFence');
  const fenceChar = stored?.[0] === '~' ? '~' : '`';
  let fence = stored && /^(`{3,}|~{3,})$/.test(stored) ? stored : '```';
  // A line of the code that would close the fence makes the fence longer.
  const longest = Math.max(0, ...(text.match(new RegExp(`^${fenceChar}{3,}(?= *$)`, 'gm')) ?? []).map((r) => r.length));
  if (longest >= fence.length) fence = fenceChar.repeat(longest + 1);
  return fence;
}

function cellInline(content: readonly MdNode[]): string {
  const flat = content.map((n) => (n.type === 'hardBreak' ? { type: 'text', text: ' ' } : n));
  const options = { singleLine: true, tableCell: true };
  const plain = serializeInline(flat, options);
  if (inlineSignature(parseInlineLine(unescapeCellPipes(plain))) === inlineSignature(flat) && !UNSUPPORTED_INLINE.test(plain)) return plain;
  return serializeInline(escapeInline(flat), options);
}

/** A heading's text, escaped where typed text would be read back as formatting. */
function headingInline(content: readonly MdNode[]): string {
  const flat = content.map((n) => (n.type === 'hardBreak' ? { type: 'text', text: ' ' } : n));
  const plain = serializeInline(flat, { singleLine: true });
  if (inlineSignature(parseInlineLine(plain)) === inlineSignature(flat) && !UNSUPPORTED_INLINE.test(plain)) return plain;
  return serializeInline(escapeInline(flat), { singleLine: true });
}

function cellText(cell: MdNode): string {
  const paragraph = children(cell)[0];
  const pad = attr<[string, string]>(cell, 'mdPad') ?? [' ', ' '];
  const inner = paragraph ? cellInline(children(paragraph)) : '';
  const [lead, trail] = inner === '' && attr(cell, 'mdPad') === undefined ? [' ', ''] : pad;
  return `${lead}${inner}${trail}`;
}

const ALIGN_DELIMITER: Record<string, string> = { left: ':---', center: ':---:', right: '---:' };

function tableText(node: MdNode): string {
  const rows = children(node);
  const pipes = attr<boolean>(node, 'mdPipes') ?? true;
  const row = (r: MdNode): string => {
    const cells = children(r).map(cellText).join('|');
    return pipes ? `|${cells}|` : cells;
  };
  const header = rows[0];
  if (!header) return '';
  const columns = children(header).length;
  const stored = attr<string>(node, 'mdDelimiter');
  const delimiter =
    stored !== undefined && splitRow(stored).length === columns
      ? stored
      : (() => {
          const cells = children(header).map((c) => ` ${ALIGN_DELIMITER[attr<string>(c, 'mdAlign') ?? ''] ?? '---'} `);
          return pipes ? `|${cells.join('|')}|` : cells.join('|');
        })();
  return [row(header), delimiter, ...rows.slice(1).map(row)].join('\n');
}

/** The cells of a table row: split at every `|` that no backslash escapes; outer pipes removed. */
export function splitRow(line: string): string[] {
  let text = line;
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !isEscaped(text, text.length - 1)) text = text.slice(0, -1);
  const cells: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '|' && !isEscaped(text, i)) {
      cells.push(text.slice(start, i));
      start = i + 1;
    }
  }
  cells.push(text.slice(start));
  return cells;
}

function isEscaped(text: string, index: number): boolean {
  let n = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) n++;
  return n % 2 === 1;
}

function firstLineOf(item: MdNode): string {
  return serializeBlocks(children(item), attr<string>(item, MD_AFTER), '\n').split('\n')[0] ?? '';
}

/** A list; `marker` is its bullet (`-`, `*`, `+`) or, for an ordered list, its delimiter (`.`, `)`). */
function listText(node: MdNode, marker: string): string {
  const ordered = node.type === 'orderedList';
  const task = node.type === 'taskList';
  const start = Number(attr<number>(node, 'start') ?? 1);
  const items = children(node);
  // A bullet list whose every item starts with `[ ]` reads back as a task list; an escape on the
  // first item keeps it a bullet list (a parsed bullet list never has every item so).
  const boxes = node.type === 'bulletList' && items.length > 0 && items.every((item) => TASK_BOX.test(firstLineOf(item)));
  return items
    .map((item, i) => {
      const before = i === 0 ? '' : (attr<string>(item, MD_BEFORE) ?? '\n');
      const m = ordered ? `${start + i}${marker}` : marker;
      const box = task ? `[${attr<boolean>(item, 'checked') ? 'x' : ' '}]` : '';
      const inner = serializeBlocks(children(item), attr<string>(item, MD_AFTER), '\n');
      const indent = ' '.repeat(m.length + 1);
      const head = task ? `${m} ${box}` : m;
      const lines = inner.split('\n');
      const first = boxes && i === 0 ? `\\${lines[0] ?? ''}` : (lines[0] ?? '');
      let firstLine = first === '' ? head : `${head} ${first}`;
      // `- **` reads as a thematic break; the escape keeps it an item (a parsed text never has this).
      if (THEMATIC_BREAK.test(firstLine)) firstLine = `${head} \\${first}`;
      const rest = lines.slice(1).map((line) => (line === '' ? '' : `${indent}${line}`));
      return before + [firstLine, ...rest].join('\n');
    })
    .join('');
}

export function serializeBlock(node: MdNode): string {
  switch (node.type) {
    case 'paragraph':
      return paragraphText(children(node));
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(attr<number>(node, 'level') ?? 1)));
      const text = headingInline(children(node));
      return text === '' ? '#'.repeat(level) : `${'#'.repeat(level)} ${text}`;
    }
    case 'blockquote':
      return prefixLines(serializeBlocks(children(node), attr<string>(node, MD_AFTER), '\n\n'), '> ', '> ', '>');
    case 'codeBlock': {
      const text = children(node)
        .map((n) => n.text ?? '')
        .join('');
      const fence = codeFence(node, text);
      const language = (attr<string>(node, 'language') ?? '').replace(/[\s`]/g, '');
      return text === '' ? `${fence}${language}\n${fence}` : `${fence}${language}\n${text}\n${fence}`;
    }
    case 'horizontalRule': {
      const marker = attr<string>(node, 'mdMarker');
      return marker && /^(?:[-*_] *){3,}$/.test(marker) ? marker : '---';
    }
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return listText(node, listMarker(node));
    case 'table':
      return tableText(node);
    case 'rawBlock':
      return String(attr<string>(node, 'source') ?? '');
    default:
      // A node outside the model (never made by the parser): its text, so nothing typed is lost.
      return serializeInline(children(node));
  }
}
