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
  className?: string;
  testId?: string;
  children: ReactNode;
}

export function Dialog({ open, onClose, labelledBy, onCancel, className, testId, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // What the parent wants now, read by the event handlers.
  const wanted = useRef(open);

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
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      data-testid={testId}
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
