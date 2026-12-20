// Markdown ⇄ the formatted view's content (task T-015 C1, C2; spec § 9 "Both views edit the same
// text", "never dropped or rewritten"). The parsed tree is checked against the editor's own schema
// and serialised back before it is shown; if anything would change (a case the parser does not
// foresee), the whole text is shown as one raw block instead, so a switch can never alter it.
import { getSchema, type JSONContent } from '@tiptap/core';
import { type MdNode, parseMarkdown, serializeBlock, serializeMarkdown } from '@valmu/schema/markdown';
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
    if (serializeMarkdown(node.toJSON() as MdNode) === markdown) return node.toJSON() as JSONContent;
  } catch {
    // Falls through to the raw block.
  }
  return { type: 'doc', content: [{ type: 'rawBlock', attrs: { source: markdown } }] };
}

/**
 * The line (0-based) on which each top-level block of the text starts, for keeping the cursor near
 * the same place when the view changes (spec § 9).
 */
export function blockStartLines(markdown: string): number[] {
  const doc = parseMarkdown(markdown);
  const lines: number[] = [];
  let offset = 0;
  (doc.content ?? []).forEach((block, i) => {
    offset += String(block.attrs?.['mdBefore'] ?? (i === 0 ? '' : '\n\n')).length;
    lines.push(markdown.slice(0, offset).split('\n').length - 1);
    offset += serializeBlock(block).length;
  });
  return lines.length > 0 ? lines : [0];
}

/** The stored text of the formatted view's content. */
export function fromEditorContent(content: JSONContent): string {
  return serializeMarkdown(content as MdNode);
}
