// The raw Markdown view (task T-015; spec § 9 "Raw view: the stored Markdown in a plain code editor
// with Markdown highlighting and line numbers", "Entity links in raw view appear in stored form …
// `[[` and `@` open the same pickers there and insert that form. A hand-typed link whose ID doesn't
// exist is underlined as an error"). CodeMirror 6 on exactly the stored text: the line separator is
// `\n` only, so a carriage return stays part of its line and nothing is normalised.
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { linkMarks, rawMarkdown, rawTheme, refreshLinks } from './codemirror.ts';
import { type FileSource, filesOf } from './attach.ts';
import type { EditorHooks } from './extensions.ts';
import { textChanges } from './patch.ts';
import type { TriggerAt, ViewHandle } from './FormattedView.tsx';
import { taskLinkText, taskTitleFromLine, triggerBefore } from './text.ts';

interface Props {
  value: string;
  onChange(markdown: string): void;
  readOnly: boolean;
  label: string;
  testId: string;
  hooks: EditorHooks;
  /** Where the cursor starts: a line index (0-based). */
  startLine: number | null;
  onTrigger(trigger: TriggerAt | null): void;
  onPickerKey(event: KeyboardEvent): boolean;
  /** T-016: the files of a paste or a drop and the position they go to. */
  onFiles?: ((files: File[], at: number, source: FileSource) => void) | undefined;
}

function triggerOf(view: EditorView): TriggerAt | null {
  const { main } = view.state.selection;
  if (!main.empty || view.state.readOnly) return null;
  const line = view.state.doc.lineAt(main.head);
  const trigger = triggerBefore(view.state.doc.sliceString(Math.max(line.from, main.head - 80), main.head));
  if (!trigger) return null;
  const from = main.head - trigger.length;
  const coords = view.coordsAtPos(from);
  return { ...trigger, from, to: main.head, left: coords?.left ?? 0, bottom: coords?.bottom ?? 0 };
}

export const RawView = forwardRef<ViewHandle, Props>(function RawView(props, ref) {
  const latest = useRef(props);
  latest.current = props;
  const parent = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    if (!parent.current) return;
    const forward = (key: string) => (): boolean => latest.current.onPickerKey(new KeyboardEvent('keydown', { key }));
    const view = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          EditorState.lineSeparator.of('\n'),
          Prec.highest(
            keymap.of(['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].map((key) => ({ key, run: forward(key) }))),
          ),
          lineNumbers(),
          history(),
          // Ctrl+Enter is "save and close" of the shortcut table (spec § 6.1), not a blank line.
          keymap.of([...defaultKeymap.filter((b) => b.key !== 'Mod-Enter'), ...historyKeymap]),
          rawMarkdown,
          EditorView.lineWrapping,
          rawTheme,
          linkMarks((id) => latest.current.hooks.title(id) === 'missing'),
          EditorState.readOnly.of(latest.current.readOnly),
          EditorView.editable.of(!latest.current.readOnly),
          EditorView.contentAttributes.of({ 'aria-label': latest.current.label, 'data-testid': latest.current.testId }),
          // T-016: a pasted or dropped file becomes an attachment, the same as in the formatted view.
          EditorView.domEventHandlers({
            paste: (event, view) => {
              const files = filesOf(event.clipboardData);
              const onFiles = latest.current.onFiles;
              if (files.length === 0 || !onFiles || view.state.readOnly) return false;
              event.preventDefault();
              onFiles(files, view.state.selection.main.head, 'paste');
              return true;
            },
            drop: (event, view) => {
              const files = filesOf(event.dataTransfer);
              const onFiles = latest.current.onFiles;
              if (files.length === 0 || !onFiles || view.state.readOnly) return false;
              event.preventDefault();
              onFiles(files, view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head, 'drop');
              return true;
            },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) latest.current.onChange(update.state.doc.toString());
            if (update.docChanged || update.selectionSet) latest.current.onTrigger(triggerOf(update.view));
            if (update.focusChanged && !update.view.hasFocus) latest.current.onTrigger(null);
          }),
        ],
      }),
    });
    viewRef.current = view;
    const start = latest.current.startLine;
    if (start !== null) {
      const line = view.state.doc.line(Math.min(start + 1, view.state.doc.lines));
      view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
      view.focus();
    }
    const unsubscribe = latest.current.hooks.subscribe(() => view.dispatch({ effects: refreshLinks.of(null) }));
    return () => {
      unsubscribe();
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // A new text from outside replaces what differs, so the cursor stays where the user types (T-041); it is
  // not a change of this view, nor a step of its undo history.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === props.value) return;
    const update = latest.current.onChange;
    latest.current.onChange = () => undefined;
    view.dispatch({ changes: textChanges(view.state.doc.toString(), props.value), annotations: Transaction.addToHistory.of(false) });
    latest.current.onChange = update;
  }, [props.value]);

  useImperativeHandle(
    ref,
    (): ViewHandle => ({
      insertLink: (range, link) => {
        const view = viewRef.current;
        if (!view) return;
        const label = link.label.replace(/[[\]]/g, '').replace(/\s*\n\s*/g, ' ');
        const text = link.kind === 'person' ? `@[person:${link.id}|${label}] ` : `[[${link.type}:${link.id}|${label}]] `;
        view.dispatch({ changes: { from: range.from, to: range.to, insert: text }, selection: { anchor: range.from + text.length } });
        view.focus();
      },
      currentLine: () => {
        const view = viewRef.current;
        if (!view) return null;
        const line = view.state.doc.lineAt(view.state.selection.main.head);
        const title = taskTitleFromLine(line.text);
        return title === '' ? null : { title, end: line.to, line: line.number - 1 };
      },
      appendLink: (end, task) => {
        const view = viewRef.current;
        if (!view) return;
        const at = view.state.doc.lineAt(Math.min(end, view.state.doc.length)).to;
        view.dispatch({ changes: { from: at, insert: ` ${taskLinkText(task)}` } });
      },
      cursorLine: () => {
        const view = viewRef.current;
        return view ? view.state.doc.lineAt(view.state.selection.main.head).number - 1 : 0;
      },
      focus: () => viewRef.current?.focus(),
      insertMarkdown: (at, markdown) => {
        const view = viewRef.current;
        if (!view || markdown === '') return;
        const from = Math.max(0, Math.min(at ?? view.state.selection.main.head, view.state.doc.length));
        view.dispatch({ changes: { from, insert: `${markdown} ` } });
      },
    }),
    [],
  );

  return <div ref={parent} data-testid="editor-raw" className="rounded-md border border-line" />;
});
