// Print layouts end to end (task T-031 C1–C4; spec UC29, § 6.2 "Print layouts and PDF are always
// light", § 12.5 "Print layouts": "Each layout renders in print media at A4 without clipped columns,
// in light theme even when the app is dark"). The page numbers and the header are checked on a real
// PDF of headless Chromium (`page.pdf()`), read back with e2e/pdf-text.ts; the test counts the pages
// (trap T1). The Gantt row of § 12.5 belongs to the schedule feature (v0.3).
import type { Page } from '@playwright/test';
import { emptyDefinition, GRID_COLUMNS, MeetingDetailResponse, NoteResponse, SeriesDetailResponse, SeriesListResponse, TaskListResponse, TaskResponse, TreeResponse, ViewResponse, WorkspaceListResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_MEETINGS, SEED_NOTES, SEED_PEOPLE, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { type PdfPage, pdfPages } from './pdf-text.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const fi = MESSAGES.fi;

/** A4 in PDF points (210 × 297 mm); Chromium rounds the page box to whole device pixels. */
const A4 = { width: 595.28, height: 841.89 };
/** The width of an A4 page's content in CSS pixels: 210 mm less the 14 mm side margins of page-css.ts. */
const A4_CONTENT_PX = Math.floor(((210 - 2 * 14) / 25.4) * 96);

/**
 * Text is compared without white space, without emoji (a colour emoji font has no Unicode map in the
 * PDF: U+FE0F, U+FFFD) and without the task status symbols of `STATUS_SYMBOLS` (tasks/fields.tsx),
 * which a link to a task draws with CSS (`::before`, T-017).
 */
const DROPPED = [0xfe0f, 0xfffd, 0x25cb, 0x25d0, 0x23f8, 0x2713, 0x2715].map((c) => String.fromCodePoint(c)).join('');
const NOISE = new RegExp(String.raw`\s+|\p{Extended_Pictographic}|[${DROPPED}]`, 'gu');
const norm = (s: string): string => s.replace(NOISE, '');

/** Labels of the app's navigation; none of them belongs in a printed layout. */
const NAVIGATION = ['nav.calendar', 'nav.settings', 'nav.trash', 'nav.people'] as const;

interface Seeded {
  w: string;
  covec: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('seed: Covec-linja');
  return { w, covec };
}

async function post(instance: IsolatedInstance, path: string, body: unknown): Promise<unknown> {
  const res = await instance.api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(201);
  return res.json();
}

/** The app on `path` in `language`, on the workspace with every feature. */
async function openApp(page: Page, instance: IsolatedInstance, path: string, language: 'en' | 'fi' = 'en'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, language);
  await expect(page.locator('html')).toHaveAttribute('lang', language);
}

/** Opens the print layout with the page's "Tulosta / PDF" button and waits for its sheet. */
async function openLayout(page: Page, kind: string): Promise<void> {
  await page.getByTestId('print-open').click();
  await expect(page.getByTestId('print-view')).toBeVisible();
  await expect(page.getByTestId('print-sheet')).toHaveAttribute('data-print-kind', kind);
}

async function pdf(page: Page): Promise<PdfPage[]> {
  // `preferCSSPageSize`: the page's own `@page { size }` decides, as in the browser's print dialog.
  return pdfPages(await page.pdf({ preferCSSPageSize: true }));
}

/**
 * C3: in print media at the width of an A4 page's content, only the layout is shown, nothing lies
 * outside the sheet, and no table cell is wider than its column. Then the PDF: A4 pages that hold
 * `expected` and none of the navigation's labels.
 */
async function expectPrintedLayout(page: Page, expected: readonly string[]): Promise<PdfPage[]> {
  await page.setViewportSize({ width: A4_CONTENT_PX, height: 1000 });
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('sidebar')).toBeHidden();
  await expect(page.getByTestId('content')).toBeHidden();
  await expect(page.getByRole('button', { name: en['print.print'] })).toBeHidden();
  const layout = await page.evaluate(() => {
    const sheet = document.querySelector('[data-testid="print-sheet"]');
    if (!sheet) return null;
    const box = sheet.getBoundingClientRect();
    const outside: string[] = [];
    const overflowing: string[] = [];
    for (const el of Array.from(sheet.querySelectorAll('*'))) {
      if (el.getClientRects().length === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.left < box.left - 0.5 || r.right > box.right + 0.5)) outside.push(`${el.tagName} ${r.left}–${r.right} (${(el.textContent ?? '').slice(0, 30)})`);
      if ((el.tagName === 'TD' || el.tagName === 'TH') && el.scrollWidth > el.clientWidth) overflowing.push(`${el.tagName} ${el.scrollWidth}>${el.clientWidth} (${(el.textContent ?? '').slice(0, 30)})`);
    }
    return { sheetWidth: box.width, pageWidth: document.documentElement.scrollWidth, cells: sheet.querySelectorAll('td').length, outside, overflowing };
  });
  if (!layout) throw new Error('no print sheet');
  expect(layout.sheetWidth).toBeLessThanOrEqual(A4_CONTENT_PX);
  expect(layout.pageWidth, 'nothing is wider than the page').toBeLessThanOrEqual(A4_CONTENT_PX);
  expect(layout.outside, 'outside the sheet').toEqual([]);
  expect(layout.overflowing, 'cells wider than their column').toEqual([]);
  // Back to no emulation: an emulated `screen` would also be the media of `page.pdf()`.
  await page.emulateMedia({ media: null });

  const pages = await pdf(page);
  expect(pages.length).toBeGreaterThanOrEqual(1);
  const all = norm(pages.map((p) => p.text).join('\n'));
  for (const p of pages) {
    expect(Math.abs(p.width - A4.width)).toBeLessThan(1);
    expect(Math.abs(p.height - A4.height)).toBeLessThan(1);
  }
  for (const text of expected) expect(all, `the PDF has "${text}"`).toContain(norm(text));
  for (const key of NAVIGATION) expect(all, `the PDF has the navigation entry "${en[key]}"`).not.toContain(norm(en[key]));
  return pages;
}

/**
 * A font wider than the system font of the suites' machines, as a stand-in for a machine whose
 * `system-ui` is a wide face (on the Ubuntu runner it is DejaVu Sans, T-031 L8): Verdana where it is
 * installed (Windows), else DejaVu Sans, and extra letter spacing on top, so the text is wider than
 * DejaVu Sans on every platform.
 */
const WIDE_FONT = '.valmu-print-sheet, .valmu-print-sheet * { font-family: Verdana, "DejaVu Sans", sans-serif !important; letter-spacing: 0.08em !important; }';

/**
 * C3 of the grid: the print layout of a view with every column, grouped by owner, with a title longer
 * than any column, in `language`. `css` (a font) is added to the page before the layout opens.
 */
async function expectGridOfAllColumns(page: Page, instance: IsolatedInstance, language: 'en' | 'fi', css?: string): Promise<void> {
  const s = await seeded(instance);
  const m = MESSAGES[language];
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${s.w}/tree`)).json());
  // One word longer than any column, so the cell must wrap it to stay inside the page.
  const long = `Pitkä${'x'.repeat(150)}loppu`;
  TaskResponse.parse(await post(instance, `/api/w/${s.w}/tasks`, { containerId: tree.inbox.id, title: long }));
  const view = ViewResponse.parse(
    await post(instance, `/api/w/${s.w}/views`, {
      name: 'Kaikki sarakkeet',
      definition: { ...emptyDefinition(), group: 'owner', columns: GRID_COLUMNS.map((id) => ({ id })) },
    }),
  ).view;
  await openApp(page, instance, `/tasks/views/${view.id}`, language);
  if (css) await page.addStyleTag({ content: css });
  const count = page.getByTestId('grid-count');
  await expect(count).toHaveText(new RegExp(`^${m['grid.count'].replace('{shown}', String.raw`\d+`).replace('{total}', String.raw`\d+`)}$`));
  const [shown] = ((await count.textContent()) ?? '').match(/\d+/) ?? [];
  await openLayout(page, 'grid');
  await expect(page.getByTestId('print-title')).toHaveText('Kaikki sarakkeet');
  const headings = page.getByTestId('print-table').locator('thead th');
  await expect(headings).toHaveText(GRID_COLUMNS.map((c) => m[`grid.column.${c}`]));
  await expect(page.getByTestId('print-row')).toHaveCount(Number(shown));
  await expect(page.getByTestId('print-group').first()).toBeVisible();
  const titles = await page.getByTestId('print-row').locator('td:first-child').allTextContents();
  expect(titles).toContain(long);
  await expectPrintedLayout(page, ['Kaikki sarakkeet', ...GRID_COLUMNS.map((c) => m[`grid.column.${c}`]), ...titles]);
}

test.describe('T-031 print layouts', () => {
  test('T-031 C1: with the dark theme active the print layout renders light, on the screen and in print media', async ({ page, instance }) => {
    const s = await seeded(instance);
    const note = (await (await instance.api(`/api/w/${s.w}/notes?containerId=${s.covec}`)).json()) as { notes: { id: string; title: string | null }[] };
    const install = note.notes.find((n) => n.title === SEED_NOTES.install);
    if (!install) throw new Error('seed: note');
    await page.emulateMedia({ colorScheme: 'dark' });
    await openApp(page, instance, `/notes/${install.id}`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    // The app is dark: its page background is dark.
    expect((await audit(page)).canvasLuminance).toBeLessThan(0.05);
    await openLayout(page, 'note');

    const luminance = (testId: string, property: 'color' | 'backgroundColor') =>
      page.getByTestId(testId).evaluate((el, prop) => {
        const m = /\d+(\.\d+)?/g;
        const [r, g, b] = (getComputedStyle(el)[prop].match(m) ?? []).map(Number).map((v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      }, property);
    // On the screen the preview of the sheet is light while the app behind it stays dark.
    expect(await luminance('print-sheet', 'backgroundColor')).toBeGreaterThan(0.9);
    expect(await luminance('print-title', 'color')).toBeLessThan(0.05);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // In print media the whole printed page is light: the page background, every text with at least
    // 4.5:1 against it, every colour one of the light theme's tokens.
    await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
    await expect(page.getByTestId('sidebar')).toBeHidden();
    const printed = await audit(page);
    expect(printed.canvasLuminance).toBeGreaterThan(0.9);
    expect(printed.textElements).toBeGreaterThan(5);
    expect(printed.lowContrast).toEqual([]);
    expect(printed.hardCoded).toEqual([]);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test('T-031 C2, T1: a document of two pages or more has the header and the page number on each page of the PDF', async ({ page, instance }) => {
    const s = await seeded(instance);
    const paragraphs = Array.from({ length: 90 }, (_, i) => `Kappale ${i + 1}: asennuksen vaihe, tarkistus ja kuittaus.`).join('\n\n');
    const created = NoteResponse.parse(await post(instance, `/api/w/${s.w}/notes`, { containerId: s.covec, type: 'note', title: 'Pitkä asennusmuistio', bodyMd: paragraphs })).note;
    await openApp(page, instance, `/notes/${created.id}`, 'fi');
    // The button of spec UC29, in Finnish.
    await expect(page.getByTestId('print-open')).toHaveText(fi['print.button']);
    await expect(page.getByTestId('print-open')).toHaveText('Tulosta / PDF');
    await openLayout(page, 'note');
    await expect(page.getByTestId('print-note-body')).toContainText('Kappale 90:');
    const header = (await page.getByTestId('print-header').textContent()) ?? '';
    const date = (await page.getByTestId('print-date').textContent()) ?? '';
    expect(header).toBe(`${WORKSPACE_NAMES[0]} · ${SEED_ITEMS.covec}`);
    expect(date).toMatch(/^\d{1,2}\.\d{1,2}\.\d{4}$/);

    const pages = await pdf(page);
    // T1: the document really has more than one page, so the check below is on several pages.
    expect(pages.length).toBeGreaterThanOrEqual(2);
    const total = pages.length;
    pages.forEach((p, i) => {
      const text = norm(p.text);
      expect(Math.abs(p.width - A4.width), `page ${i + 1} is A4 wide`).toBeLessThan(1);
      expect(Math.abs(p.height - A4.height), `page ${i + 1} is A4 high`).toBeLessThan(1);
      expect(text, `page ${i + 1} has the header`).toContain(norm(header));
      expect(text, `page ${i + 1} has the date`).toContain(norm(date));
      expect(text, `page ${i + 1} has its number`).toContain(norm(fi['print.page'].replace('{page}', String(i + 1)).replace('{pages}', String(total))));
    });
    // The content runs over the pages in order: the first paragraph on page 1, the last on the last page.
    expect(norm(pages[0]?.text ?? '')).toContain(norm('Kappale 1:'));
    expect(norm(pages.at(-1)?.text ?? '')).toContain(norm('Kappale 90:'));
  });

  test('T-031 C3: the note layout', async ({ page, instance }) => {
    const s = await seeded(instance);
    const notes = (await (await instance.api(`/api/w/${s.w}/notes?containerId=${s.covec}`)).json()) as { notes: { id: string; title: string | null; bodyMd: string }[] };
    const install = notes.notes.find((n) => n.title === SEED_NOTES.install);
    if (!install) throw new Error('seed: note');
    await openApp(page, instance, `/notes/${install.id}`);
    await openLayout(page, 'note');
    await expect(page.getByTestId('print-title')).toHaveText(SEED_NOTES.install);
    await expect(page.getByTestId('print-note-body')).not.toBeEmpty();
    const body = (await page.getByTestId('print-note-body').locator('p, li, h1, h2, h3').allTextContents()).filter((l) => l.trim().length > 3);
    expect(body.length).toBeGreaterThan(2);
    await expectPrintedLayout(page, [SEED_NOTES.install, `${WORKSPACE_NAMES[0]} · ${SEED_ITEMS.covec}`, ...body.slice(0, 3)]);
  });

  test('T-031 C3: the log layout of a project', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-log').click();
    await expect(page.getByTestId('log-entry')).toHaveCount(2);
    await openLayout(page, 'log');
    await expect(page.getByTestId('print-log-entry')).toHaveCount(2);
    const pages = await expectPrintedLayout(page, [en['print.log.title'].replace('{name}', SEED_ITEMS.covec), SEED_NOTES.logNewest, SEED_NOTES.logOlder, 'linja --testaa kaikki']);
    expect(norm(pages.map((p) => p.text).join(''))).not.toContain(norm(SEED_NOTES.logTrashed));
  });

  test('T-031 C3: the task list of a project, as the list shows it', async ({ page, instance }) => {
    const s = await seeded(instance);
    const tasks = TaskListResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks?containerId=${s.covec}`)).json()).tasks;
    expect(tasks.length).toBeGreaterThan(3);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-tasks').click();
    await expect(page.getByTestId('task-row')).toHaveCount(tasks.length);
    // The flat view, sorted by title: the layout follows the list.
    await page.getByTestId('task-view-flat').click();
    await page.getByTestId('task-sort').selectOption('title');
    const listed = await page.getByTestId('task-row-title').allTextContents();
    await openLayout(page, 'task-list');
    const rows = page.getByTestId('print-row');
    await expect(rows).toHaveCount(tasks.length);
    const printed = await rows.locator('td:nth-child(3)').allTextContents();
    expect(printed).toEqual(listed);
    await expectPrintedLayout(page, [en['print.tasks.title'].replace('{name}', SEED_ITEMS.covec), ...tasks.map((x) => x.title)]);
  });

  test('T-031 C3: the meeting notes with the agenda outcomes and the decisions', async ({ page, instance }) => {
    const s = await seeded(instance);
    const seriesId = SeriesListResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/series`)).json()).series.find((x) => x.name === SEED_MEETINGS.series)?.id;
    if (!seriesId) throw new Error('seed: series');
    const newest = SeriesDetailResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/series/${seriesId}`)).json()).meetings[0];
    if (!newest) throw new Error('seed: meeting');
    const detail = MeetingDetailResponse.parse(await (await instance.api(`/api/w/${s.w}/meetings/meetings/${newest.id}`)).json());
    await openApp(page, instance, `/meetings/${newest.id}`);
    await openLayout(page, 'meeting');
    await expect(page.getByTestId('print-agenda-topic')).toHaveCount(detail.agenda.length);
    await expect(page.getByTestId('print-agenda-topic').filter({ hasText: SEED_MEETINGS.carriedTwice })).toHaveAttribute('data-outcome', 'discussed');
    await expect(page.getByTestId('print-agenda-topic').filter({ hasText: SEED_MEETINGS.carriedLast })).toHaveAttribute('data-outcome', 'carried');
    await expect(page.getByTestId('print-agenda-topic').filter({ hasText: SEED_MEETINGS.queued })).toHaveAttribute('data-outcome', 'open');
    await expectPrintedLayout(page, [
      detail.meeting.title,
      `${WORKSPACE_NAMES[0]} · ${SEED_ITEMS.heating}`,
      SEED_PEOPLE.supplierContact,
      // T-066: the free-text attendee and the location.
      SEED_MEETINGS.guest,
      `${en['meeting.field.location']}: ${SEED_MEETINGS.location}`,
      `${en['agenda.outcome.discussed']} ${SEED_MEETINGS.carriedTwice}`,
      `${en['agenda.outcome.carried']} ${SEED_MEETINGS.carriedLast}`,
      `${en['agenda.outcome.open']} ${SEED_MEETINGS.queued}`,
      SEED_MEETINGS.decision,
      en['meeting.notes'],
    ]);
  });

  test('T-031 C3: the project status page', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await expect(page.getByTestId('next-task').first()).toBeVisible();
    const next = await page.getByTestId('next-task').allTextContents();
    await openLayout(page, 'status');
    await expect(page.getByTestId('print-next-tasks').locator('tr')).toHaveCount(next.length);
    await expect(page.getByTestId('print-log-entry')).toHaveCount(2);
    const titles = await page.getByTestId('print-next-tasks').locator('td:nth-child(2)').allTextContents();
    for (const title of titles) expect(next.some((n) => n.includes(title))).toBe(true);
    await expectPrintedLayout(page, [SEED_ITEMS.covec, 'Asennus käynnissä.', 'Koeajo viikolla 9.', ...titles, SEED_NOTES.logNewest, en['print.status.log']]);
  });

  test('T-031 C3: the current view of the tasks grid, every column shown, with a long title', async ({ page, instance }) => {
    await expectGridOfAllColumns(page, instance, 'en');
  });

  test('T-031 C3: the grid of every column in Finnish, whose column headings are longer', async ({ page, instance }) => {
    await expectGridOfAllColumns(page, instance, 'fi');
  });

  test('T-031 C3: the grid of every column in Finnish with a wide font', async ({ page, instance }) => {
    await expectGridOfAllColumns(page, instance, 'fi', WIDE_FONT);
  });

  test('T-031: "Print" opens the browser print dialog; Esc closes the layout and the focus is back on the button', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.evaluate(() => {
      (window as unknown as { printed: number }).printed = 0;
      window.print = () => {
        (window as unknown as { printed: number }).printed++;
      };
    });
    await openLayout(page, 'status');
    // The app behind the layout takes no input meanwhile.
    expect(await page.locator('#root').evaluate((el) => (el as HTMLElement).inert)).toBe(true);
    await expect(page.getByTestId('print-print')).toBeFocused();
    await page.getByTestId('print-print').click();
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('print-view')).toHaveCount(0);
    await expect(page.getByTestId('print-open')).toBeFocused();
    expect(await page.locator('#root').evaluate((el) => (el as HTMLElement).inert)).toBe(false);
    // Without the layout, the page's own style has no page rules of a layout.
    await expect(page.getByTestId('print-page-style')).toHaveCount(0);
  });
});
