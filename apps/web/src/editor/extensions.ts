// The schema of the formatted view (task T-015; spec § 9 "Markdown editor: TipTap … limited to a
// Markdown subset that round-trips exactly"). Node and mark names are those of the document tree
// of `@valmu/schema/markdown`, so the parsed tree is the editor's content as it is. The `md…`
// attributes keep source details for the serialiser; they are never rendered. Nothing here needs
// a DOM until an editor view mounts, so the unit tests build the schema with the same list.
import { Extension, InputRule, Mark, mergeAttributes, Node } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import Blockquote from '@tiptap/extension-blockquote';
import Bold from '@tiptap/extension-bold';
import Code from '@tiptap/extension-code';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Document from '@tiptap/extension-document';
import HardBreak from '@tiptap/extension-hard-break';
import Heading from '@tiptap/extension-heading';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import Image from '@tiptap/extension-image';
import Italic from '@tiptap/extension-italic';
import Link from '@tiptap/extension-link';
import { BulletList, ListItem, ListKeymap, OrderedList, TaskItem, TaskList } from '@tiptap/extension-list';
import Paragraph from '@tiptap/extension-paragraph';
import Strike from '@tiptap/extension-strike';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import Text from '@tiptap/extension-text';
import { Gapcursor, UndoRedo } from '@tiptap/extensions';
import type { AnyExtension } from '@tiptap/core';
import { common, createLowlight } from 'lowlight';
import { attachmentIdOf } from '@valmu/schema/markdown';
import type { AttachmentHooks } from './attach.ts';

/** The highlighter of code blocks: the common languages of highlight.js, rendered as `hljs-*` classes coloured by theme tokens. */
export const lowlight = createLowlight(common);

type Highlighted = ReturnType<typeof lowlight.highlight>;

/** How many highlighted code texts are remembered. */
export const HIGHLIGHT_CACHE_SIZE = 200;
const highlighted = new Map<string, Highlighted>();

function remembered(key: string, make: () => Highlighted): Highlighted {
  const hit = highlighted.get(key);
  if (hit) {
    highlighted.delete(key);
    highlighted.set(key, hit);
    return hit;
  }
  const value = make();
  highlighted.set(key, value);
  if (highlighted.size > HIGHLIGHT_CACHE_SIZE) highlighted.delete(highlighted.keys().next().value as string);
  return value;
}

/**
 * T-062: the highlighter of the formatted view, which remembers its results. The code block plugin
 * highlights every code block of the document again at each start of the view, at each change of
 * its plugins, and at each change inside a code block, and a block without a language is guessed
 * against every language (`highlightAuto`). The plugin only reads the trees it gets.
 */
export const rememberingLowlight = {
  highlight: (language: string, text: string): Highlighted => remembered(`${language}\u0000${text}`, () => lowlight.highlight(language, text)),
  highlightAuto: (text: string): Highlighted => remembered(`\u0000${text}`, () => lowlight.highlightAuto(text)),
  listLanguages: (): string[] => lowlight.listLanguages(),
  registered: (language: string): boolean => lowlight.registered(language),
};

/** What the node views need from the page: the current titles of link targets, and opening one. */
export interface EditorHooks {
  /** The current title of a link target (T-017: and a task's status); `missing` when it does not exist; undefined while unknown. */
  title(id: string): { title: string; deleted: boolean; status?: string | null } | 'missing' | undefined;
  /** T-017: a task's status as a symbol and a label, shown before the chip of a link to it (spec UC31 "shows the task's live status"). */
  statusMark?(status: string): { symbol: string; label: string };
  /** Subscribes to title changes; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  open(type: string, id: string): void;
  /** Text of the label of a raw block. */
  rawLabel: string;
  /** Accessible description of a link whose target does not exist. */
  missingLabel: string;
  /** T-016: images and files of attachments (`attachment:<ID>`); without it an attachment image shows its name only. */
  attachment?: AttachmentHooks;
}

/**
 * An image (T-016). An attachment image (`attachment:<ID>`) gets its picture as a `blob:` URL from
 * `hooks.attachment`, fetched with the token header; its `src` is never `attachment:…`, which the
 * browser cannot load. Any other image keeps its source as it is.
 */
function image(hooks: EditorHooks) {
  return Image.extend({
    // The HTML of the node (copying, and a re-render without node views when the editor unmounts)
    // never has `src="attachment:…"` either: the source goes into a data attribute.
    addAttributes() {
      return {
        ...this.parent?.(),
        src: {
          default: null,
          parseHTML: (el: HTMLElement) => el.getAttribute('src') ?? el.getAttribute('data-attachment-src'),
          renderHTML: (attrs: Record<string, unknown>) => {
            const src = String(attrs['src'] ?? '');
            return attachmentIdOf(src) ? { 'data-attachment-src': src } : { src };
          },
        },
      };
    },
    addNodeView: () => ({ node }) => {
      const src = String(node.attrs['src'] ?? '');
      const id = attachmentIdOf(src);
      const img = document.createElement('img');
      img.alt = String(node.attrs['alt'] ?? '');
      if (!id) {
        img.src = src;
        return { dom: img };
      }
      img.className = 'md-attachment-image';
      img.setAttribute('data-testid', 'editor-attachment-image');
      img.setAttribute('data-attachment-id', id);
      img.setAttribute('data-state', 'loading');
      void (hooks.attachment?.imageUrl(id) ?? Promise.resolve(null)).then((url) => {
        if (url) img.src = url;
        img.setAttribute('data-state', url ? 'ok' : 'missing');
      });
      return { dom: img };
    },
  }).configure({ inline: true });
}

const BLOCKS = ['paragraph', 'heading', 'blockquote', 'codeBlock', 'horizontalRule', 'bulletList', 'orderedList', 'taskList', 'table', 'rawBlock', 'listItem', 'taskItem'];

/** A source-only attribute: kept in the document, never in the HTML, not copied when a node splits. */
const sourceOnly = (fallback: unknown = null) => ({ default: fallback, rendered: false, keepOnSplit: false });

const SourceAttributes = Extension.create({
  name: 'markdownSource',
  addGlobalAttributes() {
    return [
      { types: BLOCKS, attributes: { mdBefore: sourceOnly() } },
      { types: ['blockquote', 'listItem', 'taskItem'], attributes: { mdAfter: sourceOnly() } },
      { types: ['bulletList', 'taskList', 'horizontalRule'], attributes: { mdMarker: sourceOnly() } },
      { types: ['orderedList'], attributes: { mdDelim: sourceOnly() } },
      { types: ['codeBlock'], attributes: { mdFence: sourceOnly() } },
      { types: ['table'], attributes: { mdPipes: sourceOnly(), mdDelimiter: sourceOnly() } },
      {
        types: ['tableCell', 'tableHeader'],
        attributes: {
          mdPad: sourceOnly(),
          mdAlign: {
            default: null,
            keepOnSplit: false,
            renderHTML: (attrs: Record<string, unknown>) => (attrs['mdAlign'] ? { style: `text-align: ${String(attrs['mdAlign'])}` } : {}),
          },
        },
      },
    ];
  },
});

const MarkdownDocument = Document.extend({
  addAttributes() {
    return { mdAfter: sourceOnly() };
  },
});

/** A backslash escape: the character shows as it is and serialises with its backslash. */
const MdEscape = Mark.create({
  name: 'mdEscape',
  inclusive: false,
  excludes: '',
  renderHTML: () => ['span', { 'data-md-escape': '' }, 0],
  parseHTML: () => [{ tag: 'span[data-md-escape]' }],
});

/** Inline code; may sit inside bold or a link like any other mark (the serialiser orders them). */
const MarkdownCode = Code.extend({
  excludes: '',
  addAttributes() {
    return { mdTicks: sourceOnly() };
  },
});

/** Markdown outside the subset, kept as its source (spec § 9 "raw block"); edited in the raw view. */
function rawBlock(hooks: EditorHooks) {
  return Node.create({
    name: 'rawBlock',
    group: 'block',
    atom: true,
    selectable: true,
    addAttributes: () => ({ source: { default: '', rendered: false } }),
    parseHTML: () => [{ tag: 'div[data-raw-block]', getAttrs: (el) => ({ source: (el as HTMLElement).textContent ?? '' }) }],
    renderHTML: ({ node }) => ['div', { 'data-raw-block': '' }, ['pre', String(node.attrs['source'] ?? '')]],
    addNodeView: () => ({ node }) => {
      const dom = document.createElement('div');
      dom.className = 'md-raw-block';
      dom.setAttribute('data-testid', 'editor-raw-block');
      dom.contentEditable = 'false';
      const label = document.createElement('div');
      label.className = 'md-raw-label';
      label.textContent = hooks.rawLabel;
      const pre = document.createElement('pre');
      pre.textContent = String(node.attrs['source'] ?? '');
      dom.append(label, pre);
      return { dom };
    },
  });
}

/** The last task link in the first paragraph of a task-list item: the task that line was turned into; null without one. */
function linkedTaskId(item: PmNode): string | null {
  let id: string | null = null;
  item.firstChild?.forEach((n) => {
    if (n.type.name === 'entityLink' && n.attrs['entityType'] === 'task') id = String(n.attrs['id']);
  });
  return id;
}

/**
 * T-041 (spec UC31): a task-list line that links to a task shows the task's live status in the place of
 * its check box. The stored text is not touched; while the task is unknown, missing or in the trash,
 * the check box is there as in any other line.
 */
function taskItem(hooks: EditorHooks) {
  return TaskItem.extend({
    addNodeView() {
      const base = this.parent?.();
      if (!base) return null;
      return (props) => {
        const view = base(props) as { dom: HTMLElement; contentDOM: HTMLElement; update(node: PmNode): boolean };
        const box = view.dom.querySelector('input');
        const mark = document.createElement('span');
        mark.className = 'md-task-status';
        mark.setAttribute('role', 'img');
        mark.setAttribute('data-testid', 'editor-task-status');
        box?.after(mark);
        let current: PmNode = props.node;
        const render = (): void => {
          const id = linkedTaskId(current);
          const state = id === null ? undefined : hooks.title(id);
          const status = state && state !== 'missing' && !state.deleted ? (state.status ?? null) : null;
          const shown = status === null ? undefined : hooks.statusMark?.(status);
          if (box) box.hidden = shown !== undefined;
          mark.hidden = shown === undefined;
          mark.textContent = shown?.symbol ?? '';
          mark.setAttribute('aria-label', shown?.label ?? '');
          if (status !== null && shown) view.dom.setAttribute('data-task-status', status);
          else view.dom.removeAttribute('data-task-status');
        };
        render();
        const unsubscribe = hooks.subscribe(render);
        return {
          dom: view.dom,
          contentDOM: view.contentDOM,
          update: (node: PmNode) => {
            if (!view.update(node)) return false;
            current = node;
            render();
            return true;
          },
          // The status is drawn outside the text: ProseMirror must not read it as an edit.
          ignoreMutation: (m: { type: string; target: globalThis.Node }) => m.type !== 'selection' && !view.contentDOM.contains(m.target),
          destroy: unsubscribe,
        };
      };
    },
  });
}

/** A chip for `[[type:id|…]]` or `@[person:id|…]`: the current title, or the stored one with an error mark. */
function chipView(hooks: EditorHooks, kind: 'entityLink' | 'mention') {
  return ({ node }: { node: { attrs: Record<string, unknown> } }) => {
    const type = kind === 'mention' ? 'person' : String(node.attrs['entityType']);
    const id = String(node.attrs['id']);
    const stored = node.attrs['label'] === null ? null : String(node.attrs['label']);
    const dom = document.createElement('span');
    dom.className = 'md-chip';
    dom.contentEditable = 'false';
    dom.setAttribute('data-testid', kind === 'mention' ? 'editor-mention' : 'editor-link-chip');
    dom.setAttribute('data-type', type);
    dom.setAttribute('data-id', id);
    dom.setAttribute('role', 'link');
    dom.tabIndex = -1;
    const render = (): void => {
      const state = hooks.title(id);
      const title = state && state !== 'missing' ? state.title : (stored ?? id);
      dom.textContent = kind === 'mention' ? `@${title}` : title;
      dom.classList.toggle('md-chip-missing', state === 'missing');
      dom.classList.toggle('md-chip-deleted', !!state && state !== 'missing' && state.deleted);
      // T-017: a link to a task shows the task's live status; the symbol is drawn by CSS (`::before`), so the text stays the title.
      const mark = type === 'task' && state && state !== 'missing' && state.status ? hooks.statusMark?.(state.status) : undefined;
      if (mark && state && state !== 'missing') {
        dom.setAttribute('data-status', String(state.status));
        dom.setAttribute('data-status-symbol', mark.symbol);
      } else {
        dom.removeAttribute('data-status');
        dom.removeAttribute('data-status-symbol');
      }
      if (state === 'missing') dom.setAttribute('aria-description', hooks.missingLabel);
      else if (mark) dom.setAttribute('aria-description', mark.label);
      else dom.removeAttribute('aria-description');
      dom.setAttribute('data-state', state === undefined ? 'loading' : state === 'missing' ? 'missing' : 'ok');
    };
    render();
    const unsubscribe = hooks.subscribe(render);
    dom.addEventListener('mousedown', (e) => e.preventDefault());
    dom.addEventListener('click', (e) => {
      e.preventDefault();
      if (hooks.title(id) !== 'missing') hooks.open(type, id);
    });
    return { dom, destroy: unsubscribe };
  };
}

function entityLink(hooks: EditorHooks) {
  return Node.create({
    name: 'entityLink',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes: () => ({ entityType: { default: 'project' }, id: { default: '' }, label: { default: null } }),
    parseHTML: () => [{ tag: 'span[data-entity-link]' }],
    renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-entity-link': '' }), String(node.attrs['label'] ?? node.attrs['id'])],
    renderText: ({ node }) => String(node.attrs['label'] ?? ''),
    addNodeView: () => chipView(hooks, 'entityLink'),
  });
}

function mention(hooks: EditorHooks) {
  return Node.create({
    name: 'mention',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes: () => ({ id: { default: '' }, label: { default: null } }),
    parseHTML: () => [{ tag: 'span[data-mention]' }],
    renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-mention': '' }), `@${String(node.attrs['label'] ?? '')}`],
    renderText: ({ node }) => String(node.attrs['label'] ?? ''),
    addNodeView: () => chipView(hooks, 'mention'),
  });
}

/**
 * The typing shortcut `- [ ] ` (spec § 9): `- ` has already made a bullet list, so `[ ] ` (or
 * `[x] `) typed at the start of its only, empty item turns that list into a task list.
 */
const TaskListShortcut = Extension.create({
  name: 'taskListShortcut',
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX])\]\s$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          const item = $from.node(-1);
          const list = $from.node(-2);
          if ($from.depth < 3 || item?.type.name !== 'listItem' || list?.type.name !== 'bulletList' || list.childCount !== 1 || item.childCount !== 1) return null;
          const { taskList, taskItem, paragraph } = state.schema.nodes;
          if (!taskList || !taskItem || !paragraph) return null;
          const replacement = taskList.create(null, taskItem.create({ checked: match[1] !== ' ' }, paragraph.create()));
          const start = $from.before(-2);
          state.tr.replaceWith(start, $from.after(-2), replacement);
          state.tr.setSelection(TextSelection.create(state.tr.doc, start + 3));
          return undefined;
        },
      }),
    ];
  },
});

/** Hooks for a schema without a page (the unit tests). */
export const NO_HOOKS: EditorHooks = {
  title: () => undefined,
  subscribe: () => () => undefined,
  open: () => undefined,
  rawLabel: '',
  missingLabel: '',
};

/** The editor's extensions. Typing shortcuts (`## `, `- `, `- [ ] `, `1. `, `> `, three backticks, `**bold**`) are their input rules. */
export function editorExtensions(hooks: EditorHooks = NO_HOOKS): AnyExtension[] {
  return [
    MarkdownDocument,
    Paragraph,
    Text,
    Bold,
    Italic,
    Strike,
    MarkdownCode,
    MdEscape,
    // T-016: `attachment:` is an allowed scheme, so a link to an attachment keeps its target in the view (a click downloads it).
    Link.configure({ autolink: false, linkOnPaste: false, openOnClick: false, protocols: ['attachment'] }),
    Heading,
    Blockquote,
    CodeBlockLowlight.configure({ lowlight: rememberingLowlight, defaultLanguage: null }),
    // A line break inside a paragraph is Shift+Enter only: Ctrl+Enter is "save and close" of the
    // shortcut table (spec § 6.1), so the editor leaves it to the page.
    HardBreak.extend({ addKeyboardShortcuts: () => ({ 'Shift-Enter': ({ editor }) => editor.commands.setHardBreak() }) }),
    HorizontalRule,
    BulletList,
    OrderedList,
    ListItem,
    TaskList,
    taskItem(hooks).configure({ nested: true }),
    TaskListShortcut,
    ListKeymap,
    Table.configure({ resizable: false }),
    TableRow,
    // GFM: a cell holds one line of inline text.
    TableHeader.extend({ content: 'paragraph' }),
    TableCell.extend({ content: 'paragraph' }),
    image(hooks),
    rawBlock(hooks),
    entityLink(hooks),
    mention(hooks),
    SourceAttributes,
    UndoRedo,
    Gapcursor,
  ];
}
