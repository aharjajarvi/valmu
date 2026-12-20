// The "Tulosta / PDF" button and the print layout it opens (task T-031; spec UC29: "printable pages
// have a 'Tulosta / PDF' button that opens a print layout, and the user saves it as PDF from the
// browser's print dialog. There is no server-side PDF generation").
//
// The layout is a `<dialog open>` in `<body>`, beside the app's `#root`, which is inert meanwhile
// (the shortcut engine leaves every key to an open dialog). On the screen it is a preview of an A4
// sheet in the light theme with "Print" and "Close"; "Print" opens the browser's print dialog
// (`window.print()`), `Esc` and "Close" close the layout. In print media only the layout is printed
// (print.css), and the `<style>` of `PrintSheet` sets the A4 page, the header and the page numbers
// (page-css.ts). The sheet is light also while the app is dark (spec § 6.2).
import './print.css';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useToday } from '../tasks/fields.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { fitTables } from './fit.ts';
import { lightStyle, pageNumberContent, printPageCss } from './page-css.ts';

/** Markers of the page numbers in the translated text; never typed by a user. */
const PAGE = '\u0001page\u0001';
const PAGES = '\u0001pages\u0001';

/** The id of the open layout's title, which names its dialog. */
const TitleId = createContext<string | undefined>(undefined);

/** The print layout over the app, until `onClose`. */
function PrintView({ children, onClose }: { children: ReactNode; onClose(): void }) {
  const { t } = useI18n();
  const workspace = useActiveWorkspace();
  const titleId = useId();

  useEffect(() => {
    const html = document.documentElement;
    const app = document.getElementById('root');
    html.dataset['printing'] = 'true';
    if (app) app.inert = true;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      delete html.dataset['printing'];
      if (app) app.inert = false;
    };
  }, [onClose]);

  return createPortal(
    <dialog open aria-modal="true" aria-labelledby={titleId} data-testid="print-view" className="valmu-print-root" style={lightStyle(workspace.settings.accentColour)}>
      <div className="valmu-print-toolbar">
        {/* The layout is a dialog: its first action takes the focus. */}
        <Button size="sm" variant="primary" autoFocus data-testid="print-print" onClick={() => window.print()}>
          {t('print.print')}
        </Button>
        <Button size="sm" data-testid="print-close" onClick={onClose}>
          {t('print.close')}
        </Button>
        <span className="text-[13px] text-muted">{t('print.hint')}</span>
      </div>
      <TitleId.Provider value={titleId}>{children}</TitleId.Provider>
    </dialog>,
    document.body,
  );
}

/**
 * The "Tulosta / PDF" button. `children` is the layout (a component that renders `PrintSheet`); it is
 * mounted only while the layout is open, so its data is read then. Closing puts the focus back on
 * the button.
 */
export function PrintButton({ children, testId = 'print-open', className }: { children: ReactNode; testId?: string; className?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const buttonId = useId();
  const close = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => document.getElementById(buttonId)?.focus());
  }, [buttonId]);
  return (
    <>
      <Button size="sm" id={buttonId} className={className} data-testid={testId} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t('print.button')}
      </Button>
      {open ? <PrintView onClose={close}>{children}</PrintView> : null}
    </>
  );
}

/** A right-aligned row with the button, for the top of a page. */
export function PrintBar({ children }: { children: ReactNode }) {
  return (
    <div className="flex justify-end">
      <PrintButton>{children}</PrintButton>
    </div>
  );
}

/**
 * One printed document: the A4 sheet with the title, and the page rules with the header (workspace,
 * `project`, the date) and the page numbers. `project` is null for a document of no project.
 */
export function PrintSheet({ title, project, kind, children }: { title: string; project: string | null; kind: string; children: ReactNode }) {
  const { t, formatCalendarDate } = useI18n();
  const workspace = useActiveWorkspace();
  const titleId = useContext(TitleId);
  const today = useToday();
  const header = project ? t('print.header', { workspace: workspace.settings.name, project }) : workspace.settings.name;
  const date = formatCalendarDate(today);
  const pageNumbers = pageNumberContent(t('print.page', { page: PAGE, pages: PAGES }), PAGE, PAGES);
  const css = printPageCss({ header, date, pageNumbers, accentColour: workspace.settings.accentColour });
  const sheet = useRef<HTMLElement>(null);

  // Every table fits the sheet (fit.ts): after each render, before it is painted, and after any
  // change below the sheet that a component makes on its own (data that arrives later).
  useLayoutEffect(() => {
    if (sheet.current) fitTables(sheet.current);
  });
  useEffect(() => {
    const root = sheet.current;
    if (!root) return;
    const observer = new MutationObserver(() => fitTables(root));
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  return (
    <article ref={sheet} className="valmu-print-sheet" data-testid="print-sheet" data-print-kind={kind}>
      <style data-testid="print-page-style">{css}</style>
      <div className="valmu-print-running" aria-hidden="true">
        <span data-testid="print-header">{header}</span>
        <span data-testid="print-date">{date}</span>
      </div>
      <h1 id={titleId} data-testid="print-title">
        {title}
      </h1>
      {children}
    </article>
  );
}

/** The sheet while the layout's data is being read. */
export function PrintLoading() {
  const { t } = useI18n();
  return (
    <article className="valmu-print-sheet" data-testid="print-loading">
      <p>{t('print.loading')}</p>
    </article>
  );
}
