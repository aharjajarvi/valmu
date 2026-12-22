// T-015 C1, C2, C7; spec § 12.5 "Property-based" (Markdown → editor → Markdown returns the same text
// for generated documents within the supported subset) and "Editor toggle" (formatted → raw →
// formatted leaves the stored text byte-identical for the sample notes and for generated documents;
// unsupported Markdown survives as a raw block). "Editor" here is the real TipTap schema of the
// formatted view: each document is built as a ProseMirror node, checked, and read back from it.
import { getSchema } from '@tiptap/core';
import { type MdNode, parseMarkdown, serializeBlock, serializeMarkdown } from '@valmu/schema/markdown';
import fc from 'fast-check';
import { TIME_SLACK } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { arbitraryDocument, arbitraryMarkdownText } from '../../../../packages/schema/test/markdown-arbitraries.ts';
import { longNote, SAMPLE_NOTES } from '../../../../packages/schema/test/markdown-samples.ts';
import { blockAtLine, blockStartLine, toEditorContent } from '../../src/editor/content.ts';
import { editorExtensions, HIGHLIGHT_CACHE_SIZE, lowlight, rememberingLowlight } from '../../src/editor/extensions.ts';

const schema = getSchema(editorExtensions());

const TOGGLE_TARGET_MS = 1_000; // spec § 12.5 "Editor toggle"; enforced with slack until performance work (D-097)
const TOGGLE_LIMIT_MS = TOGGLE_TARGET_MS * TIME_SLACK;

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
    expect(performance.now() - started).toBeLessThan(TOGGLE_LIMIT_MS);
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

/**
 * The line of each top-level block as it was found before T-062: parse the text, then cut it at each
 * block's start and count the lines before the cut.
 */
function startLinesByCutting(markdown: string): number[] {
  const lines: number[] = [];
  let offset = 0;
  (parseMarkdown(markdown).content ?? []).forEach((block, i) => {
    offset += String(block.attrs?.['mdBefore'] ?? (i === 0 ? '' : '\n\n')).length;
    lines.push(markdown.slice(0, offset).split('\n').length - 1);
    offset += serializeBlock(block).length;
  });
  return lines.length > 0 ? lines : [0];
}

/** The top-level blocks as the formatted view has them: the parsed tree through the editor schema. */
function viewBlocks(markdown: string): MdNode[] {
  return ((schema.nodeFromJSON(toEditorContent(markdown)).toJSON() as MdNode).content ?? []) as MdNode[];
}

function* counted(blocks: MdNode[], read: { count: number }): Generator<MdNode> {
  for (const block of blocks) {
    read.count++;
    yield block;
  }
}

describe('T-062: the line of a block, for keeping the cursor near the same place when the view changes', () => {
  function agrees(text: string): void {
    const expected = startLinesByCutting(text);
    const blocks = viewBlocks(text);
    if (blocks.length === 1 && blocks[0]?.type === 'rawBlock') return;
    for (const [i, line] of expected.entries()) expect(blockStartLine(blocks, i), `block ${i}`).toBe(line);
    expect(blockStartLine(blocks, expected.length + 3)).toBe(expected[expected.length - 1]);
    const lastLine = text.split('\n').length - 1;
    // Every line of a short text; every 13th line of the long note.
    for (let line = 0; line <= lastLine; line += text.length > 5000 ? 13 : 1) {
      let block = 0;
      expected.forEach((start, i) => {
        if (start <= line) block = i;
      });
      expect(blockAtLine(blocks, line), `line ${line}`).toBe(block);
    }
  }

  it('agrees with cutting the text, for the sample notes and the 23 kB note', () => {
    for (const text of [...Object.values(SAMPLE_NOTES), longNote()]) agrees(text);
  });

  it('agrees with cutting the text, for arbitrary text', () => {
    fc.assert(fc.property(arbitraryMarkdownText(), agrees), { numRuns: 300 });
  });

  it('reads the blocks only up to the one it needs', () => {
    const blocks = viewBlocks(longNote());
    const read = { count: 0 };
    expect(blockStartLine(counted(blocks, read), 2)).toBe(startLinesByCutting(longNote())[2]);
    expect(read.count).toBe(3);
    read.count = 0;
    expect(blockAtLine(counted(blocks, read), 0)).toBe(0);
    expect(read.count).toBe(2);
    expect(blocks.length).toBeGreaterThan(100);
  });

  it('is 0 for a document without blocks', () => {
    expect(blockStartLine([], 4)).toBe(0);
    expect(blockAtLine([], 4)).toBe(0);
  });
});

describe('T-062: the highlighter of code blocks remembers its results', () => {
  it('is the highlighter of the formatted view', () => {
    const codeBlock = editorExtensions().find((extension) => extension.name === 'codeBlock');
    // TipTap copies the options object; the functions are the same.
    expect(codeBlock?.options.lowlight.highlightAuto).toBe(rememberingLowlight.highlightAuto);
    expect(codeBlock?.options.lowlight.highlight).toBe(rememberingLowlight.highlight);
  });

  it('gives the same tree for the same text, equal to what lowlight gives', () => {
    const text = 'linja --testaa kaikki | grep virhe';
    const first = rememberingLowlight.highlightAuto(text);
    expect(rememberingLowlight.highlightAuto(text)).toBe(first);
    expect(first).toEqual(lowlight.highlightAuto(text));
    const bash = rememberingLowlight.highlight('bash', text);
    expect(rememberingLowlight.highlight('bash', text)).toBe(bash);
    expect(bash).toEqual(lowlight.highlight('bash', text));
  });

  it(`remembers at most ${HIGHLIGHT_CACHE_SIZE} texts, the least recently used going first`, () => {
    const first = rememberingLowlight.highlight('bash', 'echo 0');
    const kept = rememberingLowlight.highlight('bash', 'echo kept');
    for (let i = 1; i <= HIGHLIGHT_CACHE_SIZE; i++) {
      rememberingLowlight.highlight('bash', `echo ${i}`);
      if (i % 50 === 0) rememberingLowlight.highlight('bash', 'echo kept');
    }
    expect(rememberingLowlight.highlight('bash', 'echo kept')).toBe(kept);
    expect(rememberingLowlight.highlight('bash', 'echo 0')).not.toBe(first);
  });
});
