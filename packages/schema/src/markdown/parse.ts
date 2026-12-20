// Parses Markdown into the document tree (task T-015; spec § 9 "Round-trip rule", "Markdown the
// formatted view doesn't support … is never dropped or rewritten"). Each block is parsed, then
// serialised again; when the result is not its source text byte for byte, the block becomes a
// raw block that holds the source as it is. So `serializeMarkdown(parseMarkdown(text)) === text`
// for every text, and whatever the subset does not cover (raw HTML, footnotes, setext headings,
// indented code, odd list numbering…) survives untouched.
import { parseInlineLine, parseInlineLines, unescapeCellPipes } from './inline.ts';
import { MD_AFTER, MD_BEFORE, type MdNode } from './model.ts';
import { serializeBlock, splitRow } from './serialize.ts';
import {
  ATX_HEADING,
  BULLET_ITEM,
  DELIMITER_ROW,
  FENCE,
  isBlank,
  ORDERED_ITEM,
  SETEXT_UNDERLINE,
  startsBlock,
  startsTable,
  TASK_BOX,
  THEMATIC_BREAK,
  UNSUPPORTED_INLINE,
} from './syntax.ts';

/** Containers nested deeper than this (`> > > …`) are kept as raw blocks. */
const MAX_DEPTH = 12;

interface Block {
  node: MdNode;
  /** Index of the block's last line. */
  end: number;
}

interface Blocks {
  blocks: MdNode[];
  /** The exact text after the last block. */
  after: string;
}

function raw(lines: readonly string[], start: number, end: number): Block {
  return { node: { type: 'rawBlock', attrs: { source: lines.slice(start, end + 1).join('\n') } }, end };
}

/** A raw block from `start` up to the line before the next blank line. */
function rawUntilBlank(lines: readonly string[], start: number): Block {
  let end = start;
  while (end + 1 < lines.length && !isBlank(lines[end + 1] as string)) end++;
  return raw(lines, start, end);
}

/** The node when it serialises back to its source lines; otherwise a raw block of those lines. */
function verified(lines: readonly string[], start: number, block: Block): Block {
  if (block.node.type === 'rawBlock') return block;
  const source = lines.slice(start, block.end + 1).join('\n');
  return serializeBlock(block.node) === source ? block : raw(lines, start, block.end);
}

function parseBlocks(lines: readonly string[], depth: number): Blocks {
  const blocks: MdNode[] = [];
  let previousEnd = -1;
  let i = 0;
  while (i < lines.length) {
    if (isBlank(lines[i] as string)) {
      i++;
      continue;
    }
    const block = verified(lines, i, parseBlockAt(lines, i, depth));
    const gap = lines.slice(previousEnd + 1, i).map((l) => `${l}\n`);
    const before = previousEnd < 0 ? gap.join('') : `\n${gap.join('')}`;
    block.node.attrs = { ...block.node.attrs, [MD_BEFORE]: before };
    blocks.push(block.node);
    previousEnd = block.end;
    i = block.end + 1;
  }
  if (blocks.length === 0) return { blocks: [{ type: 'paragraph' }], after: lines.join('\n') };
  const after = lines
    .slice(previousEnd + 1)
    .map((l) => `\n${l}`)
    .join('');
  return { blocks, after };
}

function parseBlockAt(lines: readonly string[], i: number, depth: number): Block {
  const line = lines[i] as string;
  const next = lines[i + 1];
  const fence = FENCE.exec(line);
  if (fence) return codeBlock(lines, i, fence[1] as string, fence[2] as string);
  const heading = ATX_HEADING.exec(line);
  if (heading) {
    const text = heading[2] ?? '';
    if (UNSUPPORTED_INLINE.test(text)) return raw(lines, i, i);
    const content = parseInlineLine(text);
    return { node: { type: 'heading', attrs: { level: (heading[1] as string).length }, ...(content.length ? { content } : {}) }, end: i };
  }
  if (THEMATIC_BREAK.test(line)) return { node: { type: 'horizontalRule', attrs: { mdMarker: line } }, end: i };
  if (line.startsWith('>')) return blockquote(lines, i, depth);
  if (BULLET_ITEM.test(line) || ORDERED_ITEM.test(line)) return list(lines, i, depth);
  if (startsTable(line, next, (row) => splitRow(row).length)) return table(lines, i);
  if (startsBlock(line, next)) return rawUntilBlank(lines, i);
  return paragraph(lines, i);
}

function paragraph(lines: readonly string[], start: number): Block {
  let end = start;
  while (end + 1 < lines.length && !isBlank(lines[end + 1] as string) && !startsBlock(lines[end + 1] as string, lines[end + 2])) end++;
  const following = lines[end + 1];
  // A setext heading (a line of `=` or `-` under the text) is kept raw.
  if (following !== undefined && !isBlank(following) && SETEXT_UNDERLINE.test(following)) return raw(lines, start, end + 1);
  const own = lines.slice(start, end + 1);
  if (own.some((l) => UNSUPPORTED_INLINE.test(l))) return raw(lines, start, end);
  const content = parseInlineLines(own);
  return { node: { type: 'paragraph', ...(content.length ? { content } : {}) }, end };
}

function codeBlock(lines: readonly string[], start: number, opener: string, info: string): Block {
  // A backtick in the info string makes the line inline code, not a fence (CommonMark).
  if (opener.startsWith('`') && info.includes('`')) return rawUntilBlank(lines, start);
  const char = opener[0] as string;
  let end = start + 1;
  while (end < lines.length && !new RegExp(`^\\${char}{${opener.length},} *$`).test(lines[end] as string)) end++;
  if (end >= lines.length) return raw(lines, start, lines.length - 1); // never closed: the rest of the text
  const text = lines.slice(start + 1, end).join('\n');
  const language = info === '' ? null : info;
  return {
    node: { type: 'codeBlock', attrs: { language, mdFence: opener }, ...(text ? { content: [{ type: 'text', text }] } : {}) },
    end,
  };
}

function blockquote(lines: readonly string[], start: number, depth: number): Block {
  let end = start;
  while (end + 1 < lines.length && (lines[end + 1] as string).startsWith('>')) end++;
  const following = lines[end + 1];
  // A lazy continuation line (text right under the quote) is read differently by other readers: raw.
  if (following !== undefined && !isBlank(following)) {
    let rawEnd = end + 1;
    while (rawEnd + 1 < lines.length && !isBlank(lines[rawEnd + 1] as string)) rawEnd++;
    return raw(lines, start, rawEnd);
  }
  if (depth >= MAX_DEPTH) return raw(lines, start, end);
  const inner = lines.slice(start, end + 1).map((l) => (l.startsWith('> ') ? l.slice(2) : l.slice(1)));
  const { blocks, after } = parseBlocks(inner, depth + 1);
  return { node: { type: 'blockquote', attrs: { [MD_AFTER]: after }, content: blocks }, end };
}

interface Marker {
  text: string;
  bullet: string | null;
  number: number;
  delimiter: string;
  content: string;
}

function marker(line: string): Marker | null {
  const b = BULLET_ITEM.exec(line);
  if (b) return { text: b[1] as string, bullet: b[1] as string, number: 0, delimiter: '', content: b[2] ?? '' };
  const o = ORDERED_ITEM.exec(line);
  if (o) return { text: `${o[1]}${o[2]}`, bullet: null, number: Number(o[1]), delimiter: o[2] as string, content: o[3] ?? '' };
  return null;
}

function sameList(a: Marker, b: Marker): boolean {
  return a.bullet !== null ? a.bullet === b.bullet : b.bullet === null && a.delimiter === b.delimiter;
}

function indentOf(line: string): number {
  return (/^ */.exec(line)?.[0] ?? '').length;
}

function list(lines: readonly string[], start: number, depth: number): Block {
  const first = marker(lines[start] as string) as Marker;
  const items: { marker: Marker; lines: string[]; before: string | null }[] = [];
  let j = start;
  let end = start;
  let before: string | null = null;
  for (;;) {
    const m = marker(lines[j] as string) as Marker;
    const indent = m.text.length + 1;
    const own = [m.content];
    let last = j;
    let k = j + 1;
    while (k < lines.length) {
      if (isBlank(lines[k] as string)) {
        let q = k;
        while (q < lines.length && isBlank(lines[q] as string)) q++;
        if (q < lines.length && indentOf(lines[q] as string) >= indent) {
          for (let r = k; r < q; r++) own.push((lines[r] as string).length >= indent ? (lines[r] as string).slice(indent) : '');
          k = q;
          continue;
        }
        break;
      }
      if (indentOf(lines[k] as string) >= indent) {
        own.push((lines[k] as string).slice(indent));
        last = k;
        k++;
        continue;
      }
      break;
    }
    items.push({ marker: m, lines: own, before });
    end = last;
    let q = last + 1;
    while (q < lines.length && isBlank(lines[q] as string)) q++;
    const nextMarker = q < lines.length ? marker(lines[q] as string) : null;
    if (!nextMarker || !sameList(first, nextMarker) || THEMATIC_BREAK.test(lines[q] as string)) break;
    before = `\n${lines
      .slice(last + 1, q)
      .map((l) => `${l}\n`)
      .join('')}`;
    j = q;
  }
  if (depth >= MAX_DEPTH) return raw(lines, start, end);

  const task = first.bullet !== null && items.every((item) => TASK_BOX.test(item.lines[0] ?? ''));
  const children: MdNode[] = [];
  for (const item of items) {
    const own = [...item.lines];
    let checked = false;
    if (task) {
      const box = TASK_BOX.exec(own[0] ?? '');
      checked = box?.[1] === 'x';
      own[0] = box?.[2] ?? '';
    }
    const { blocks, after } = parseBlocks(own, depth + 1);
    // An item whose marker line is empty starts with an empty paragraph (`- [ ]` above a nested list).
    if (blocks[0]?.type !== 'paragraph' && own[0] === '') blocks.unshift({ type: 'paragraph' });
    // An item starts with a paragraph in the editor's schema; anything else keeps the list raw.
    if (blocks[0]?.type !== 'paragraph') return raw(lines, start, end);
    const attrs: Record<string, unknown> = { [MD_BEFORE]: item.before, [MD_AFTER]: after };
    if (task) attrs['checked'] = checked;
    children.push({ type: task ? 'taskItem' : 'listItem', attrs, content: blocks });
  }
  const node: MdNode =
    first.bullet === null
      ? { type: 'orderedList', attrs: { start: first.number, mdDelim: first.delimiter }, content: children }
      : { type: task ? 'taskList' : 'bulletList', attrs: { mdMarker: first.bullet }, content: children };
  return { node, end };
}

const ALIGN = (cell: string): string | null => {
  const c = cell.trim();
  if (c.startsWith(':') && c.endsWith(':')) return 'center';
  if (c.endsWith(':')) return 'right';
  if (c.startsWith(':')) return 'left';
  return null;
};

function table(lines: readonly string[], start: number): Block {
  const header = lines[start] as string;
  const delimiter = lines[start + 1] as string;
  const aligns = splitRow(delimiter).map(ALIGN);
  const columns = aligns.length;
  const rowLines = [header];
  let end = start + 1;
  while (end + 1 < lines.length && !isBlank(lines[end + 1] as string) && (lines[end + 1] as string).includes('|')) {
    end++;
    rowLines.push(lines[end] as string);
  }
  if (!DELIMITER_ROW.test(delimiter)) return raw(lines, start, end);
  const rows: MdNode[] = [];
  for (const [r, line] of rowLines.entries()) {
    const cells = splitRow(line);
    if (cells.length !== columns || cells.some((c) => UNSUPPORTED_INLINE.test(c))) return raw(lines, start, end);
    rows.push({
      type: 'tableRow',
      content: cells.map((cell, c) => {
        const lead = (/^\s*/.exec(cell)?.[0] ?? '') as string;
        const core = cell.slice(lead.length);
        const trail = (/\s*$/.exec(core)?.[0] ?? '') as string;
        const text = core.slice(0, core.length - trail.length);
        const content = parseInlineLine(unescapeCellPipes(text));
        return {
          type: r === 0 ? 'tableHeader' : 'tableCell',
          attrs: { mdPad: [lead, trail], mdAlign: aligns[c] ?? null },
          content: [{ type: 'paragraph', ...(content.length ? { content } : {}) }],
        };
      }),
    });
  }
  return { node: { type: 'table', attrs: { mdPipes: header.startsWith('|'), mdDelimiter: delimiter }, content: rows }, end };
}

/** Parses a Markdown text into the document tree. Never throws; never loses a character. */
export function parseMarkdown(text: string): MdNode {
  const { blocks, after } = parseBlocks(text.split('\n'), 0);
  return { type: 'doc', attrs: { [MD_AFTER]: after }, content: blocks };
}
