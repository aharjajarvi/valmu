// The editor dialog (spec § 6 "Task editor"; T-053, `D-093`): a task opens in a centred modal dialog
// over the list, and the content column keeps its full width. A feature opens content with
// `useEditorDialog().open(<Editor />)`. The editor saves every change at once, so every way of
// closing saves what is pending (the editor's unmount) and nothing asks: a click on the background,
// `Esc`, `Ctrl+Enter` and the editor's ✕. While the editor holds the dialog (a save error is shown),
// the background and `Esc` leave it open; ✕ still closes it.
import { createContext, type ReactNode, useCallback, useContext, useId, useMemo, useRef, useState } from 'react';
import { Dialog } from '../components/ui/dialog.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';

/**
 * The shortcut-table actions that run while the editor dialog is open (`D-093`): save, save and
 * close, close, undo, redo, and the previous and next task. Every other shortcut waits until it closes.
 */
export const EDITOR_DIALOG_SHORTCUTS = ['editor.save', 'editor.saveClose', 'editor.prevTask', 'editor.nextTask', 'global.close', 'global.undo', 'global.redo'] as const;

interface EditorDialogValue {
  content: ReactNode | null;
  open(content: ReactNode): void;
  /** Closes the dialog whatever the editor holds: ✕, `Ctrl+Enter`, a screen that goes away. */
  close(): void;
  /** The id of the element that names the dialog; the editor puts it on its heading. */
  titleId: string;
  /** Whether the background and `Esc` may close the dialog now. The editor sets it while a save error is shown. */
  hold(held: boolean): void;
  isHeld(): boolean;
}

const EditorDialogContext = createContext<EditorDialogValue | null>(null);

export function EditorDialogProvider({ children }: { children: ReactNode }) {
  const [content, setContent] = useState<ReactNode | null>(null);
  const held = useRef(false);
  const titleId = useId();
  const open = useCallback((next: ReactNode) => setContent(next), []);
  const close = useCallback(() => {
    held.current = false;
    setContent(null);
  }, []);
  const hold = useCallback((value: boolean) => {
    held.current = value;
  }, []);
  const isHeld = useCallback(() => held.current, []);
  const value = useMemo(() => ({ content, open, close, titleId, hold, isHeld }), [content, open, close, titleId, hold, isHeld]);
  return <EditorDialogContext.Provider value={value}>{children}</EditorDialogContext.Provider>;
}

export function useEditorDialog(): EditorDialogValue {
  const value = useContext(EditorDialogContext);
  if (!value) throw new Error('useEditorDialog() outside <EditorDialogProvider>');
  return value;
}

/** The dialog. It is in the page at all times and open while it has content. */
export function EditorDialog() {
  const { content, close, titleId, isHeld } = useEditorDialog();
  const requestClose = () => {
    if (!isHeld()) close();
  };
  useShortcut('global.close', requestClose, content !== null);
  return (
    <Dialog
      open={content !== null}
      onClose={close}
      onCancel={(e) => {
        if (isHeld()) e.preventDefault();
      }}
      onBackdropClick={requestClose}
      shortcuts={EDITOR_DIALOG_SHORTCUTS}
      labelledBy={titleId}
      testId="editor-dialog"
      className="max-h-[90vh] w-[min(680px,calc(100vw-32px))] backdrop:bg-backdrop-light"
    >
      {content}
    </Dialog>
  );
}
