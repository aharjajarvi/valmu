// Line patterns shared by the parser and the serialiser. The parser ends a paragraph at a line for
// which `startsBlock` is true, and the serialiser escapes such a line inside a paragraph, so a
// paragraph always reads back as the same paragraph.

// `[^\n]` rather than `.`: a carriage return (a CRLF text) stays part of the line's content.
export const FENCE = /^(`{3,}|~{3,})([^\n]*)$/;
export const ATX_HEADING = /^(#{1,6})(?: ([^\n]*)|)$/;
export const THEMATIC_BREAK = /^(?:[-*_] *){3,}$/;
export const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+) *$/;
export const BULLET_ITEM = /^([-*+])(?: ([^\n]*)|)$/;
export const ORDERED_ITEM = /^(\d{1,9})([.)])(?: ([^\n]*)|)$/;
export const TASK_BOX = /^\[([ x])\](?: ([^\n]*)|)$/;
export const DELIMITER_ROW = /^\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;
/** A line the parser never reads as a paragraph line: it starts another block or is kept raw. */
const OTHER_BLOCK = [
  /^[ \t]/, // indented: indented code, a lazy continuation, or HTML; kept raw
  ATX_HEADING,
  /^(?:`{3,}|~{3,})/,
  /^>/,
  BULLET_ITEM,
  ORDERED_ITEM,
  THEMATIC_BREAK,
  SETEXT_UNDERLINE,
  /^<(?:[A-Za-z/?!])/, // an HTML block
  /^\[\^[^\]]*\]:/, // a footnote definition
  /^\[[^\]]+\]:/, // a link reference definition
  /^\|/,
];

export function isBlank(line: string): boolean {
  return line.trim() === '';
}

/** Whether a table starts at `line`: it has a `|` and the next line is a delimiter row with as many cells. */
export function startsTable(line: string, next: string | undefined, cellCount: (row: string) => number): boolean {
  return next !== undefined && line.includes('|') && DELIMITER_ROW.test(next) && /-/.test(next) && cellCount(line) === cellCount(next);
}

/** Whether the line starts a block other than a paragraph, or would be read as one (see the file comment). */
export function startsBlock(line: string, next?: string): boolean {
  if (OTHER_BLOCK.some((re) => re.test(line))) return true;
  // A line with a `|` followed by a delimiter row is a table head; a delimiter-like row is never paragraph text.
  if (line.includes('|') && DELIMITER_ROW.test(line) && /-/.test(line)) return true;
  return next !== undefined && line.includes('|') && DELIMITER_ROW.test(next) && /-/.test(next) && next.includes('|');
}

/** Inline content that the formatted view does not support: raw HTML, a footnote reference, an embed. */
export const UNSUPPORTED_INLINE = /(?<!\\)<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>|(?<!\\)<!--|(?<!\\)\[\^[^\]\s]+\]|!\[\[/;
