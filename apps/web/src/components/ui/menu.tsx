// The one menu of a button (task T-046; spec § 6 "Project": the "more" menu and the status pill's
// menu). A click, `Enter` or `Space` on the button opens it; the focus goes to the checked row or the
// first one; the arrow keys, `Home` and `End` move between the rows; `Esc` closes it and gives the
// focus back to the button; `Tab` and a click outside close it.
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { cn } from '../../lib/utils.ts';

export interface MenuEntry {
  id: string;
  label: string;
  testId: string;
  onSelect(): void;
  /** Set for a choice of one value (`menuitemradio`): whether it is the current one. */
  checked?: boolean;
  disabled?: boolean;
}

export interface MenuButtonProps {
  /** The accessible name of the menu. */
  label: string;
  entries: readonly MenuEntry[];
  /** The content of the button: an icon, a pill. */
  children: ReactNode;
  /** The accessible name and tooltip of the button, when it shows no text. */
  buttonLabel?: string;
  buttonClassName?: string;
  testId: string;
  menuTestId: string;
  disabled?: boolean;
  /** The `data-setting` of the button: the ID of the choice in use (the theme and language buttons). */
  setting?: string;
  /**
   * False: after a choice the focus goes back to the page, not to the button, so the keys of a list
   * (`j`, `↓`) work at once (the theme and language buttons). `Esc` always returns to the button.
   */
  focusAfterChoice?: boolean;
}

function rowsOf(menu: HTMLElement | null): HTMLButtonElement[] {
  return Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)') ?? []);
}

export function MenuButton({ label, entries, children, buttonLabel, buttonClassName, testId, menuTestId, disabled = false, setting, focusAfterChoice = true }: MenuButtonProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const close = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const rows = rowsOf(menu.current);
    (rows.find((r) => r.getAttribute('aria-checked') === 'true') ?? rows[0])?.focus();
    const onPointer = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onPointer);
    return () => window.removeEventListener('pointerdown', onPointer);
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const rows = rowsOf(menu.current);
    const at = document.activeElement instanceof HTMLButtonElement ? rows.indexOf(document.activeElement) : -1;
    const go = (i: number) => {
      e.preventDefault();
      e.stopPropagation();
      rows[(i + rows.length) % rows.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? rows.length - 1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(rows.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div ref={box} className="relative inline-flex flex-none">
      <button
        ref={button}
        type="button"
        data-testid={testId}
        data-setting={setting}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={buttonLabel}
        title={buttonLabel}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={buttonClassName}
      >
        {children}
      </button>
      {open ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label={label}
          data-testid={menuTestId}
          onKeyDown={onKeyDown}
          className="absolute right-0 top-full z-30 mt-1 flex max-h-[min(70vh,480px)] min-w-48 max-w-80 flex-col overflow-y-auto rounded-md border border-line bg-surface p-1 shadow-lg"
        >
          {entries.map((entry) => {
            const common = {
              type: 'button' as const,
              'data-testid': entry.testId,
              disabled: entry.disabled,
              tabIndex: -1,
              onClick: () => {
                close(focusAfterChoice);
                entry.onSelect();
              },
              className: cn(
                'flex min-h-8 flex-none items-center whitespace-nowrap rounded-[5px] px-2.5 text-left text-[13px] text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:text-muted',
                entry.checked && 'font-semibold text-accent',
              ),
            };
            return entry.checked === undefined ? (
              <button key={entry.id} role="menuitem" {...common}>
                <span className="truncate">{entry.label}</span>
              </button>
            ) : (
              <button key={entry.id} role="menuitemradio" aria-checked={entry.checked} {...common}>
                <span className="truncate">{entry.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
