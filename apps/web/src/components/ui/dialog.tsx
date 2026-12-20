// A modal dialog in the style of shadcn/ui, on the native `<dialog>` element instead of
// `@radix-ui/react-dialog`: Radix Dialog installs `tslib` (0BSD), outside the approved licences
// of D-022. The native element gives the dialog role, the focus trap, the top layer and `Esc`.
//
// Chromium sends the `close` event with the next animation frame, not at `close()`. On a busy page
// that frame can come after the dialog has been opened again (the palette: `Enter` on a project,
// then `Ctrl+K` at once; CI run 43636866463). So a `close` event is acted on only while the parent
// still wants the dialog open and the element is really closed, and `Esc` reports the close at
// once, from the `cancel` event, which Chromium sends on the key press itself.
import { type ReactNode, type SyntheticEvent, useEffect, useRef } from 'react';
import { cn } from '../../lib/utils.ts';

export interface DialogProps {
  open: boolean;
  /** Called when the dialog closes itself (`Esc` or a form with `method="dialog"`). */
  onClose(): void;
  /** Id of the element that names the dialog. */
  labelledBy: string;
  /** Called on `Esc` before the dialog closes; call `preventDefault()` to keep it open. */
  onCancel?(e: SyntheticEvent<HTMLDialogElement>): void;
  /**
   * Called on a click on the background outside the dialog's box (T-053). A press that starts inside
   * the box and ends outside it (selecting text) is not such a click. Without it the background does nothing.
   */
  onBackdropClick?(): void;
  /**
   * The shortcut-table actions that run while this dialog is open (`data-shortcuts`, read by the
   * shortcut engine, `D-093`). Without it the dialog gets every key and no shortcut runs.
   */
  shortcuts?: readonly string[];
  className?: string;
  testId?: string;
  children: ReactNode;
}

/** Whether a pointer event is outside the box of the dialog it was sent to: on its background. */
function outsideBox(e: { clientX: number; clientY: number; target: EventTarget; currentTarget: HTMLDialogElement }): boolean {
  if (e.target !== e.currentTarget) return false;
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

export function Dialog({ open, onClose, labelledBy, onCancel, onBackdropClick, shortcuts, className, testId, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // What the parent wants now, read by the event handlers.
  const wanted = useRef(open);
  // Whether the pointer went down on the background: a click counts only when it also ends there.
  const downOutside = useRef(false);

  useEffect(() => {
    wanted.current = open;
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  const closedItself = (): void => {
    if (!wanted.current) return;
    wanted.current = false;
    onClose();
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the background is a pointer-only way to close; `Esc` is the keyboard's (the `cancel` event)
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      data-testid={testId}
      data-shortcuts={shortcuts ? shortcuts.join(' ') : undefined}
      onPointerDown={(e) => {
        downOutside.current = outsideBox(e);
      }}
      onClick={(e) => {
        const outside = downOutside.current && outsideBox(e);
        downOutside.current = false;
        if (outside) onBackdropClick?.();
      }}
      onClose={(e) => {
        // A late event of an earlier close: the dialog is open again, or the parent closed it.
        if (e.currentTarget.open) return;
        closedItself();
      }}
      onCancel={(e) => {
        onCancel?.(e);
        if (!e.defaultPrevented) closedItself();
      }}
      className={cn(
        'max-h-[85vh] w-[min(720px,calc(100vw-32px))] overflow-y-auto rounded-lg border border-line bg-surface p-0 text-fg backdrop:bg-backdrop',
        className,
      )}
    >
      {open ? children : null}
    </dialog>
  );
}
