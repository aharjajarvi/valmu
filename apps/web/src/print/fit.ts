// Tables of a print layout that fit the sheet whatever the font and the language (task T-031 L8).
//
// A table of a layout takes the sheet's width (`table-layout: auto`). A cell of the user's text
// breaks anywhere, but a column heading and the app's own short words (a status, a date) stay whole,
// so the table cannot be narrower than the sum of those words. With the 12 columns of the grid that
// sum is wider than A4 in Finnish, or with a wide system font (DejaVu Sans on Ubuntu). Breaking every
// word anywhere always would fit, but the automatic table layout then also breaks short words where
// the table fits as it is ("Priority" → "Prior|ity"), because it shares the width by content length.
//
// So each table steps down only as far as it must: the first level of `FIT_LEVELS` at which the table
// is no wider than its container. The level is the table's `data-fit` attribute, and print.css gives
// each level its rules. The sheet on the screen has the content width of the printed page (210 mm
// less 2 × 14 mm, less its 1 px borders), so the level measured in the preview is the level of the
// printout.

/** The levels in order: as designed; smaller text; headings break anywhere; every cell breaks anywhere. */
export const FIT_LEVELS = ['normal', 'small', 'headings', 'all'] as const;
export type FitLevel = (typeof FIT_LEVELS)[number];

/** The selector of the tables that fit themselves. */
export const FIT_TABLES = '.valmu-print-table';

/** The width of `el`'s content box: its client width less its padding. */
function contentWidth(el: Element): number {
  const style = getComputedStyle(el);
  return el.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
}

/** Sets `table`'s `data-fit` to the first level at which it is no wider than its container; returns it. */
export function fitTable(table: HTMLElement): FitLevel {
  const container = table.parentElement;
  const last = FIT_LEVELS[FIT_LEVELS.length - 1] as FitLevel;
  if (!container) return last;
  for (const level of FIT_LEVELS) {
    table.dataset['fit'] = level;
    // Half a pixel: widths are fractional, and a table of exactly the container's width fits.
    if (table.getBoundingClientRect().width <= contentWidth(container) + 0.5) return level;
  }
  return last;
}

/** Fits every table in `root`. */
export function fitTables(root: ParentNode): void {
  for (const table of Array.from(root.querySelectorAll<HTMLElement>(FIT_TABLES))) fitTable(table);
}
