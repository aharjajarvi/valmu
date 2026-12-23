// The formatted view (task T-015; spec § 9 "Formatted view (default): WYSIWYG. Markdown typing
// shortcuts convert as you type … Pasted Markdown text is converted to formatted content … `[[` and
// `@` open the pickers, and links show as chips with the current title"). TipTap on the schema of
// `extensions.ts`; the content is the parsed Markdown, and every change is serialised back.
import type { Editor, JSONContent } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Selection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import type { MdNode } from '@valmu/schema/markdown';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from 'react';
import { attachmentIdOf, type FileSource, filesOf } from './attach.ts';
import { blockAtLine, blockStartLine, fromEditorContent, toEditorContent } from './content.ts';
import { type EditorHooks, editorExtensions } from './extensions.ts';
import { patchDocument } from './patch.ts';
import { type Trigger, tidyTitle, triggerBefore } from './text.ts';

/** Where a picker opens: the trigger, its document range and the screen position under it. */
export interface TriggerAt extends Trigger {
  from: number;
  to: number;
  left: number;
  bottom: number;
}

export interface ViewHandle {
  /** Replaces the trigger's range with a link (`[[…]]` or a mention) to the chosen item. */
  insertLink(range: { from: number; to: number }, link: { kind: 'link' | 'person'; type: string; id: string; label: string }): void;
  /** The text of the line at the cursor as a task title, where its end is, and its place in the stored text (0-based); null when it has no text. */
  currentLine(): { title: string; end: number; line: number } | null;
  /** Appends a link to a task at the end of the line that ended at `end`. */
  appendLink(end: number, task: { id: string; title: string }): void;
  /** The line (0-based) of the stored text at the cursor; in the formatted view, the first line of the top-level block at the cursor. */
  cursorLine(): number;
  focus(): void;
  /** T-016: inserts inline Markdown (the stored form of attachments) at a position of this view. */
  insertMarkdown(at: number | null, markdown: string): void;
}

interface Props {
  value: string;
  onChange(markdown: string): void;
  readOnly: boolean;
  label: string;
  testId: string;
  hooks: EditorHooks;
  /** Where the cursor starts: a line of the stored text (0-based); the cursor goes to the top-level block on that line. */
  startLine: number | null;
  onTrigger(trigger: TriggerAt | null): void;
  /** Keys while a picker is open; true when the picker used it. */
  onPickerKey(event: KeyboardEvent): boolean;
  /** T-016: the files of a paste or a drop and the position they go to; undefined where the text takes no attachments. */
  onFiles?: ((files: File[], at: number, source: FileSource) => void) | undefined;
}

function leafText(node: { type: { name: string }; attrs: Record<string, unknown> }): string {
  if (node.type.name === 'entityLink' || node.type.name === 'mention') return String(node.attrs['label'] ?? '');
  if (node.type.name === 'hardBreak') return ' ';
  return '￼';
}

/** The top-level blocks of the document as Markdown trees, read one at a time. */
function* topBlocks(doc: PmNode): Generator<MdNode> {
  for (let i = 0; i < doc.childCount; i++) yield doc.child(i).toJSON() as MdNode;
}

function triggerOf(editor: Editor): TriggerAt | null {
  const { selection } = editor.state;
  if (!selection.empty || !editor.isEditable) return null;
  const $from = selection.$from;
  if ($from.parent.type.spec.code) return null;
  const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 80), $from.parentOffset, undefined, '￼');
  const trigger = triggerBefore(before);
  if (!trigger) return null;
  const from = $from.pos - trigger.length;
  const coords = editor.view.coordsAtPos(from);
  return { ...trigger, from, to: $from.pos, left: coords.left, bottom: coords.bottom };
}

export const FormattedView = forwardRef<ViewHandle, Props>(function FormattedView(props, ref) {
  const latest = useRef(props);
  latest.current = props;
  const lastValue = useRef(props.value);
  const editorRef = useRef<Editor | null>(null);
  const extensions = useMemo(() => editorExtensions(props.hooks), [props.hooks]);

  const editor = useEditor(
    {
      extensions,
      // T-062: each editor starts empty and gets the text in the layout effect below, once.
      content: '',
      editable: !props.readOnly,
      injectCSS: false,
      editorProps: {
        attributes: {
          class: 'md-formatted md-content',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': props.label,
          'data-testid': props.testId,
        },
        handleKeyDown: (_view, event) => latest.current.onPickerKey(event),
        // T-016: a file of a drop becomes an attachment where it was dropped.
        handleDrop: (view, event, _slice, moved) => {
          const onFiles = latest.current.onFiles;
          const files = filesOf(event.dataTransfer);
          if (moved || !onFiles || files.length === 0 || !view.editable) return false;
          event.preventDefault();
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? view.state.selection.from;
          onFiles(files, at, 'drop');
          return true;
        },
        // T-016: a link to an attachment downloads it; any other link stays a link of the text.
        handleClick: (_view, _pos, event) => {
          const anchor = (event.target as HTMLElement | null)?.closest?.('a[href]');
          const id = anchor ? attachmentIdOf(anchor.getAttribute('href') ?? '') : null;
          if (!id) return false;
          latest.current.hooks.attachment?.download(id);
          return true;
        },
        // Pasted plain text is read as Markdown (spec § 9); T-016: a pasted file (a screenshot) becomes an attachment.
        handlePaste: (view, event) => {
          const files = filesOf(event.clipboardData);
          const onFiles = latest.current.onFiles;
          if (files.length > 0 && onFiles) {
            event.preventDefault();
            onFiles(files, view.state.selection.from, 'paste');
            return true;
          }
          const text = event.clipboardData?.getData('text/plain') ?? '';
          const html = event.clipboardData?.getData('text/html') ?? '';
          if (text === '' || (html !== '' && !/[#*`[\]|>-]/.test(text))) return false;
          const content = toEditorContent(text.replace(/\r\n?/g, '\n')).content ?? [];
          const current = editorRef.current;
          if (!current || view.state.selection.$from.parent.type.spec.code) return false;
          current.chain().focus().insertContent(content as JSONContent[]).run();
          return true;
        },
      },
      onUpdate: ({ editor: e }) => {
        const markdown = fromEditorContent(e.getJSON());
        if (markdown !== lastValue.current) {
          lastValue.current = markdown;
          latest.current.onChange(markdown);
        }
        latest.current.onTrigger(triggerOf(e));
      },
      onSelectionUpdate: ({ editor: e }) => latest.current.onTrigger(triggerOf(e)),
      onBlur: () => latest.current.onTrigger(null),
    },
    [extensions],
  );
  editorRef.current = editor;

  // T-062: the text goes into each new editor after `EditorContent` has mounted it (a child's mount
  // runs before its parent's layout effects), and before the browser paints. Given at creation, the
  // text was parsed again on every render, and the whole document was drawn twice: once by the view
  // and again when `EditorContent` set the node views. Loading it is not a step of the undo history,
  // and the cursor starts at the top, as in an editor created with the text.
  const loaded = useRef<Editor | null>(null);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || loaded.current === editor) return;
    loaded.current = editor;
    lastValue.current = latest.current.value;
    editor
      .chain()
      .setContent(toEditorContent(lastValue.current), { emitUpdate: false })
      .command(({ tr }) => {
        tr.setSelection(Selection.atStart(tr.doc)).setMeta('addToHistory', false);
        return true;
      })
      .run();
  }, [editor]);

  // A new text from outside (another tab, a conflict choice) replaces the content without a change event.
  useEffect(() => {
    if (!editor || props.value === lastValue.current) return;
    lastValue.current = props.value;
    const content = toEditorContent(props.value);
    // T-041: only what differs is replaced, so the cursor stays where the user types.
    const { tr } = editor.state;
    if (patchDocument(tr, editor.schema.nodeFromJSON(content))) {
      editor.view.dispatch(tr.setMeta('preventUpdate', true).setMeta('addToHistory', false));
    } else {
      editor.commands.setContent(content, { emitUpdate: false });
    }
  }, [editor, props.value]);

  useEffect(() => {
    editor?.setEditable(!props.readOnly, false);
  }, [editor, props.readOnly]);

  // T-062: the editor is destroyed before `EditorContent` unmounts. A parent's layout cleanup runs
  // before its children unmount, and `EditorContent` skips a destroyed editor; on a live one it sets
  // `nodeViews: {}`, which draws the whole document again just before it goes: for a long note, a
  // large part of the switch to the raw view. A destroyed editor that is shown again (Strict Mode's
  // second mount in development) is made anew by `useEditor`, whose dependencies are not empty, and
  // the cursor is placed again in the new one. An editor that `useEditor` replaced is destroyed already.
  const started = useRef(false);
  useLayoutEffect(() => {
    if (!editor) return;
    return () => {
      if (editor.isDestroyed) return;
      editor.destroy();
      started.current = false;
    };
  }, [editor]);

  // The cursor starts near where it was in the other view (spec § 9 "Switching keeps the cursor near the same place").
  useEffect(() => {
    if (!editor || editor.isDestroyed || started.current || props.startLine === null) return;
    started.current = true;
    const doc = editor.state.doc;
    const index = Math.min(blockAtLine(topBlocks(doc), props.startLine), doc.childCount - 1);
    let pos = 0;
    for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
    editor.commands.focus(Math.min(pos + 1, doc.content.size));
  }, [editor, props.startLine]);

  useImperativeHandle(
    ref,
    (): ViewHandle => ({
      insertLink: (range, link) => {
        if (!editor) return;
        const node =
          link.kind === 'person'
            ? { type: 'mention', attrs: { id: link.id, label: link.label } }
            : { type: 'entityLink', attrs: { entityType: link.type, id: link.id, label: link.label } };
        editor.chain().focus().insertContentAt(range, [node, { type: 'text', text: ' ' }]).run();
      },
      currentLine: () => {
        if (!editor) return null;
        const { $from } = editor.state.selection;
        const block = $from.parent;
        if (!block.isTextblock) return null;
        // A line is the part of the paragraph between hard breaks (a line of the stored text).
        let start = 0;
        let end = block.content.size;
        block.forEach((child, offset) => {
          if (child.type.name !== 'hardBreak') return;
          if (offset < $from.parentOffset) start = offset + child.nodeSize;
          else if (offset < end && offset >= $from.parentOffset) end = Math.min(end, offset);
        });
        const title = tidyTitle(block.textBetween(start, end, ' ', leafText));
        if (title === '') return null;
        // The line in the stored text: where a character put at the line's end shows up.
        const at = $from.start() + end;
        const stored = fromEditorContent(editor.getJSON()).split('\n');
        const marked = fromEditorContent(editor.state.tr.insertText('\uE000', at).doc.toJSON()).split('\n');
        return { title, end: at, line: marked.findIndex((text, i) => text !== stored[i]) };
      },
      appendLink: (end, task) => {
        if (!editor) return;
        const at = Math.min(end, editor.state.doc.content.size);
        editor
          .chain()
          .insertContentAt(at, [
            { type: 'text', text: ' ' },
            { type: 'entityLink', attrs: { entityType: 'task', id: task.id, label: task.title } },
          ])
          .run();
      },
      cursorLine: () => (editor ? blockStartLine(topBlocks(editor.state.doc), editor.state.selection.$from.index(0)) : 0),
      focus: () => editor?.commands.focus(),
      insertMarkdown: (at, markdown) => {
        if (!editor || markdown === '') return;
        // The inline content of the parsed text: an image or a link, never a new paragraph.
        const parsed = toEditorContent(markdown).content?.[0]?.content ?? [];
        const position = Math.max(0, Math.min(at ?? editor.state.selection.from, editor.state.doc.content.size));
        editor
          .chain()
          .insertContentAt(position, [...(parsed as JSONContent[]), { type: 'text', text: ' ' }])
          .run();
      },
    }),
    [editor],
  );

  return <EditorContent editor={editor} />;
});
