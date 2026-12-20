// The raw Markdown view (task T-015; spec § 9 "Raw view: the stored Markdown in a plain code editor
// with Markdown highlighting and line numbers"): CodeMirror 6 with every colour taken from the
// theme tokens (spec § 6.2 "editor in both modes, code highlighting"), overriding CodeMirror's own
// light defaults, and the entity links of the text marked as links or, when their target does not
// exist, as errors (spec § 9 "underlined as an error").
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { RangeSetBuilder, StateEffect } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';

const color = (token: string): string => `var(--color-${token})`;

export const rawTheme = EditorView.theme({
  '&': { color: color('fg'), backgroundColor: color('surface'), fontSize: '13px', borderRadius: '6px' },
  '&.cm-focused': { outline: `2px solid ${color('accent')}`, outlineOffset: '1px' },
  '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', lineHeight: '1.5' },
  '.cm-content': { caretColor: color('fg'), padding: '6px 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: color('fg') },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: color('line') },
  '.cm-content ::selection': { backgroundColor: color('line') },
  '.cm-gutters': { backgroundColor: color('surface-2'), color: color('muted'), borderRight: `1px solid ${color('line')}`, borderTopLeftRadius: '6px', borderBottomLeftRadius: '6px' },
  '.cm-activeLineGutter, .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-tooltip': { backgroundColor: color('surface'), color: color('fg'), border: `1px solid ${color('line')}` },
  '.cm-panels': { backgroundColor: color('surface-2'), color: color('fg') },
  '.md-raw-link': { textDecoration: 'underline', textDecorationColor: color('accent') },
  '.md-raw-link-missing': { color: color('danger'), textDecoration: 'underline wavy', textDecorationColor: color('danger') },
});

const highlight = HighlightStyle.define([
  { tag: tags.heading, color: color('code-title'), fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: color('code-keyword') },
  { tag: tags.monospace, color: color('code-string') },
  { tag: tags.quote, color: color('muted') },
  { tag: [tags.processingInstruction, tags.meta, tags.contentSeparator, tags.labelName], color: color('code-comment') },
  { tag: [tags.comment, tags.blockComment], color: color('code-comment') },
  { tag: [tags.keyword, tags.tagName, tags.angleBracket], color: color('code-keyword') },
  { tag: [tags.string, tags.attributeValue], color: color('code-string') },
  { tag: [tags.number, tags.bool], color: color('code-number') },
  { tag: [tags.attributeName, tags.propertyName], color: color('code-title') },
]);

/** Markdown language and its highlighting. */
export const rawMarkdown = [markdown(), syntaxHighlighting(highlight)];

const LINK = /\[\[(?:project|area|task|note|person|organization):([0-9A-HJKMNP-TV-Z]{26})(?:\|[^[\]\n]*)?\]\]|@\[person:([0-9A-HJKMNP-TV-Z]{26})(?:\|[^[\]\n]*)?\]/g;

const CODE_NODES = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'CodeText']);

/** Whether the position is inside a code span or a code block of the Markdown syntax tree. */
function inCode(view: EditorView, pos: number): boolean {
  type TreeNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>;
  for (let node: TreeNode | null = syntaxTree(view.state).resolveInner(pos, 1); node; node = node.parent) {
    if (CODE_NODES.has(node.name)) return true;
  }
  return false;
}

/** Asks the decorations to be drawn again (the titles changed). */
export const refreshLinks = StateEffect.define<null>();

/** Marks every stored link of the visible text; `missing(id)` tells whether its target does not exist. */
export function linkMarks(missing: (id: string) => boolean) {
  const build = (view: EditorView): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.doc.sliceString(from, to);
      for (const m of text.matchAll(LINK)) {
        // An escaped link (`\[[…`) and one inside code are text, not links.
        const start = from + (m.index ?? 0);
        if (start > 0 && view.state.doc.sliceString(start - 1, start) === '\\') continue;
        if (inCode(view, start)) continue;
        const id = m[1] ?? m[2] ?? '';
        const bad = missing(id);
        builder.add(
          start,
          start + m[0].length,
          Decoration.mark({
            class: bad ? 'md-raw-link-missing' : 'md-raw-link',
            attributes: { 'data-testid': bad ? 'raw-link-missing' : 'raw-link', 'data-id': id },
          }),
        );
      }
    }
    return builder.finish();
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged || update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLinks)))) {
          this.decorations = build(update.view);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );
}
