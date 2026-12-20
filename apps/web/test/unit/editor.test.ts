// T-015 C1, C2, C7; spec § 12.5 "Property-based" (Markdown → editor → Markdown returns the same text
// for generated documents within the supported subset) and "Editor toggle" (formatted → raw →
// formatted leaves the stored text byte-identical for the sample notes and for generated documents;
// unsupported Markdown survives as a raw block). "Editor" here is the real TipTap schema of the
// formatted view: each document is built as a ProseMirror node, checked, and read back from it.
import { getSchema } from '@tiptap/core';
import { type MdNode, parseMarkdown, serializeMarkdown } from '@valmu/schema/markdown';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbitraryDocument, arbitraryMarkdownText } from '../../../../packages/schema/test/markdown-arbitraries.ts';
import { longNote, SAMPLE_NOTES } from '../../../../packages/schema/test/markdown-samples.ts';
import { editorExtensions } from '../../src/editor/extensions.ts';
import { toEditorContent } from '../../src/editor/content.ts';

const schema = getSchema(editorExtensions());

/**
 * Markdown → the formatted view's document → Markdown: what a switch to the formatted view and
 * back does. The parsed tree goes into the schema directly, without the whole-text fallback of
 * `toEditorContent`, so a tree the schema would refuse or change fails here.
 */
function throughEditor(markdown: string): string {
  const node = schema.nodeFromJSON(parseMarkdown(markdown));
  node.check();
  return serializeMarkdown(node.toJSON() as MdNode);
}

describe('Editor toggle: formatted → raw → formatted leaves the stored text byte-identical (C2)', () => {
  for (const [name, text] of Object.entries(SAMPLE_NOTES)) {
    it(name, () => {
      expect(throughEditor(text)).toBe(text);
      // Twice: the second switch starts from what the first one stored.
      expect(throughEditor(throughEditor(text))).toBe(text);
    });
  }

  it('the 23 kB note, within 1 s', () => {
    const text = longNote();
    const started = performance.now();
    expect(throughEditor(text)).toBe(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('unsupported Markdown is a raw block in the formatted view, its source unchanged', () => {
    const node = schema.nodeFromJSON(toEditorContent(SAMPLE_NOTES['imported from Obsidian'] as string));
    const raws: string[] = [];
    node.descendants((n) => {
      if (n.type.name === 'rawBlock') raws.push(String(n.attrs['source']));
    });
    expect(raws).toContain('<div class="callout">\n  <b>HTML-lohko</b>\n</div>');
    expect(raws).toContain('[^1]: Alaviitteen teksti.');
  });
});

describe('§ 12.5 Property-based through the editor schema (C7)', () => {
  it('generated documents of the subset: Markdown → editor → Markdown returns the same text', () => {
    fc.assert(
      fc.property(arbitraryDocument(), (doc) => {
        const text = serializeMarkdown(doc);
        expect(throughEditor(text)).toBe(text);
      }),
      { numRuns: 300 },
    );
  });

  it('arbitrary text: the editor never throws and never changes a character', () => {
    fc.assert(
      fc.property(arbitraryMarkdownText(), (text) => {
        expect(throughEditor(text)).toBe(text);
      }),
      { numRuns: 800 },
    );
  });
});

describe('the editor content of a text', () => {
  it('is the parsed tree; a tree the schema would change is one raw block, so nothing is lost', () => {
    const content = toEditorContent('# Otsikko');
    expect(content.content?.[0]?.type).toBe('heading');
    // A document the schema refuses (a heading inside a table cell cannot come from the parser,
    // so this one is built by hand): the whole text becomes one raw block.
    const fallback = toEditorContent('x', () => ({ type: 'doc', content: [{ type: 'table', content: [] }] }));
    expect(fallback.content).toEqual([{ type: 'rawBlock', attrs: { source: 'x' } }]);
  });
});
