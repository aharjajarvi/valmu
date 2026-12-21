// Markdown ⇄ the formatted view's content (task T-015 C1, C2; spec § 9 "Both views edit the same
// text", "never dropped or rewritten"). The parsed tree is checked against the editor's own schema
// and serialised back before it is shown; if anything would change (a case the parser does not
// foresee), the whole text is shown as one raw block instead, so a switch can never alter it.
import { getSchema, type JSONContent } from '@tiptap/core';
import { MD_BEFORE, type MdNode, parseMarkdown, serializeBlock, serializeMarkdown } from '@valmu/schema/markdown';
import { editorExtensions } from './extensions.ts';

let schema: ReturnType<typeof getSchema> | undefined;

function editorSchema(): ReturnType<typeof getSchema> {
  schema ??= getSchema(editorExtensions());
  return schema;
}

/** The content to load into the formatted view for a stored text. */
export function toEditorContent(markdown: string, parse: (text: string) => MdNode = parseMarkdown): JSONContent {
  try {
    const node = editorSchema().nodeFromJSON(parse(markdown));
    node.check();
    const json = node.toJSON() as MdNode;
    if (serializeMarkdown(json) === markdown) return json as JSONContent;
  } catch {
    // Falls through to the raw block.
  }
  return { type: 'doc', content: [{ type: 'rawBlock', attrs: { source: markdown } }] };
}

function newlines(text: string): number {
  let count = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) count++;
  return count;
}

/**
 * The line (0-based) of the stored text on which each top-level block starts, block by block. The
 * stored text is each block's `mdBefore` (a blank line by default) and then its own text, so counting
 * their line breaks is enough. The walk reads only as far as its caller goes: a toggle with the
 * cursor near the top of a long note serialises a few blocks, not the whole note (T-062).
 */
function* blockStarts(blocks: Iterable<MdNode>): Generator<number> {
  let line = 0;
  let i = 0;
  for (const block of blocks) {
    const before = block.attrs?.[MD_BEFORE];
    line += newlines(typeof before === 'string' ? before : i === 0 ? '' : '\n\n');
    yield line;
    line += newlines(serializeBlock(block));
    i++;
  }
}

/**
 * The line on which top-level block `index` starts (past the end: the last block; 0 without
 * blocks), for keeping the cursor near the same place when the view changes (spec § 9).
 */
export function blockStartLine(blocks: Iterable<MdNode>, index: number): number {
  let found = 0;
  let i = 0;
  for (const line of blockStarts(blocks)) {
    found = line;
    if (i++ >= index) break;
  }
  return found;
}

/** The index of the last top-level block that starts on or before `line` (0 when none does). */
export function blockAtLine(blocks: Iterable<MdNode>, line: number): number {
  let found = 0;
  let i = 0;
  for (const start of blockStarts(blocks)) {
    if (start > line) break;
    found = i++;
  }
  return found;
}

/** The stored text of the formatted view's content. */
export function fromEditorContent(content: JSONContent): string {
  return serializeMarkdown(content as MdNode);
}
