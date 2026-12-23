// T-041: a text from outside (a line turned into a task, another tab) changes only what differs in
// either view, so the cursor keeps its place while the user types.
import { getSchema } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbitraryMarkdownText } from '../../../../packages/schema/test/markdown-arbitraries.ts';
import { toEditorContent } from '../../src/editor/content.ts';
import { editorExtensions } from '../../src/editor/extensions.ts';
import { patchDocument, textChanges } from '../../src/editor/patch.ts';

const schema = getSchema(editorExtensions());
const docOf = (text: string) => schema.nodeFromJSON(toEditorContent(text));
const LINK = ' [[task:01KF0E44M0T0000000000000A1|a]]';
const BEFORE = '- [ ] yksi\n- [ ] kaksi\n- [ ] kolme\n\nLoppu';
const AFTER = `- [ ] yksi${LINK}\n- [ ] kaksi${LINK}\n- [ ] kolme${LINK}\n\nLoppu`;

function apply(text: string, changes: ReturnType<typeof textChanges>): string {
  let out = text;
  for (const c of [...changes].reverse()) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

describe('textChanges (the raw view)', () => {
  it('one insertion per changed line', () => {
    expect(textChanges(BEFORE, AFTER)).toEqual([
      { from: 10, to: 10, insert: LINK },
      { from: 22, to: 22, insert: LINK },
      { from: 34, to: 34, insert: LINK },
    ]);
  });

  it('makes any text into any other', () => {
    fc.assert(fc.property(arbitraryMarkdownText(), arbitraryMarkdownText(), (a, b) => {
      expect(apply(a, textChanges(a, b))).toBe(b);
    }));
  });
});

describe('patchDocument (the formatted view)', () => {
  it('a cursor in the middle of a line between two linked lines stays in its text', () => {
    const doc = docOf(BEFORE);
    let at = 0;
    doc.descendants((n, pos) => {
      if (n.isText && n.text === 'kaksi') at = pos + 3;
    });
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, at) });
    const tr = state.tr;
    expect(patchDocument(tr, docOf(AFTER))).toBe(true);
    const { $from } = tr.selection;
    expect($from.parent.textBetween(0, $from.parentOffset)).toBe('kak');
  });

  it('makes any document into any other, or says that it did not', () => {
    fc.assert(
      fc.property(arbitraryMarkdownText(), arbitraryMarkdownText(), (a, b) => {
        const target = docOf(b);
        const tr = EditorState.create({ doc: docOf(a) }).tr;
        if (patchDocument(tr, target)) expect(tr.doc.content.eq(target.content)).toBe(true);
      }),
    );
  });
});
