// The calendar end to end (task T-030 C3, C4; spec UC21, § 6 Calendar, § 6.1 `g c`, § 6.2 "the week
// starts on Monday and ISO week numbers are shown" in both languages, "every component is themed").
// The seed (packages/testkit/src/seed.ts, `SEED_TASKS`) has three tasks with a due date:
// `call` 2026-01-16 (Inbox), `install` 2026-01-30 and `trial` 2026-02-27 (Covec-linja). The browser
// clock is fixed; "today" is its date in the workspace time zone, which one test sets to differ
// from the browser's zone and from the test machine's.
import type { Page } from '@playwright/test';
import { type Task, TaskResponse, TreeResponse, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';


interface Seeded {
  w: string;
  inbox: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  return { w, inbox: tree.inbox.id };
}

async function createTask(instance: IsolatedInstance, s: Seeded, title: string, dueDate: string): Promise<Task> {
  const res = await instance.api(`/api/w/${s.w}/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ containerId: s.inbox, title, dueDate }) });
  expect(res.status).toBe(201);
  return TaskResponse.parse(await res.json()).task;
}

/** The calendar in `language`, with the browser clock fixed at `now`. */
async function openCalendar(page: Page, instance: IsolatedInstance, language: 'en' | 'fi' = 'en', now = '2026-01-15T09:00:00.000Z'): Promise<void> {
  await page.clock.setFixedTime(new Date(now));
  await openShell(page, instance, '/calendar');
  await setLanguage(page, language);
  // The focus leaves the language list, where the arrow keys would change the language.
  await page.getByRole('main').getByRole('heading', { level: 1 }).click();
  await loaded(page);
}

const screen = (page: Page) => page.getByTestId('calendar-screen');
const day = (page: Page, date: string) => page.locator(`[data-testid="calendar-day"][data-date="${date}"]`);
const tasksOn = (page: Page, date: string) => day(page, date).getByTestId('calendar-task');

/** The tasks of the range shown are loaded (not the previous range's). */
async function loaded(page: Page): Promise<void> {
  await expect(screen(page)).toHaveAttribute('data-loaded', 'true');
}

async function weekNumbers(page: Page): Promise<string[]> {
  return page.getByTestId('calendar-week-number').allTextContents();
}

for (const language of ['en', 'fi'] as const) {
  const m = MESSAGES[language];
  test(`C3: the month and the week view show the seed's tasks on their due dates, Monday first, with ISO weeks (${language})`, async ({ page, instance }) => {
    await openCalendar(page, instance, language);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(m['nav.calendar']);

    // Month view of January 2026: 1 Jan is a Thursday, so the grid starts on Monday 29 Dec (week 1).
    await expect(page.getByTestId('calendar-title')).toHaveText(`${m['calendar.month.1']} 2026`);
    await expect(page.getByTestId('calendar-weekday')).toHaveText([1, 2, 3, 4, 5, 6, 7].map((n) => m[`calendar.weekday.short.${n}` as keyof typeof m]));
    expect(await weekNumbers(page)).toEqual(['1', '2', '3', '4', '5']);
    await expect(page.getByTestId('calendar-day').first()).toHaveAttribute('data-date', '2025-12-29');
    await expect(day(page, '2025-12-29')).toHaveAttribute('data-outside', 'true');
    await expect(day(page, '2026-01-15')).toHaveAttribute('data-today', 'true');
    await expect(day(page, '2026-01-15')).toHaveAttribute('aria-current', 'date');
    await expect(tasksOn(page, '2026-01-16')).toHaveText([SEED_TASKS.call]);
    await expect(tasksOn(page, '2026-01-30')).toHaveText([SEED_TASKS.install]);
    await expect(page.getByTestId('calendar-task')).toHaveCount(2);

    // Next month: February 2026 (starts on a Sunday), the trial on the 27th.
    await page.getByTestId('calendar-next').click();
    await loaded(page);
    await expect(page.getByTestId('calendar-title')).toHaveText(`${m['calendar.month.2']} 2026`);
    expect(await weekNumbers(page)).toEqual(['5', '6', '7', '8', '9']);
    await expect(tasksOn(page, '2026-02-27')).toHaveText([SEED_TASKS.trial]);
    // The install task of 30 Jan is in the first row, a day of the previous month.
    await expect(tasksOn(page, '2026-01-30')).toHaveText([SEED_TASKS.install]);

    // Week view of today's week: week 3, Monday 12 to Sunday 18 January.
    await page.getByTestId('calendar-today').click();
    await page.getByTestId('calendar-view-week').click();
    await loaded(page);
    await expect(screen(page)).toHaveAttribute('data-view', 'week');
    await expect(page.getByTestId('calendar-title')).toHaveText(m['calendar.weekTitle'].replace('{week}', '3').replace('{year}', '2026'));
    expect(await weekNumbers(page)).toEqual(['3']);
    await expect(page.getByTestId('calendar-day')).toHaveCount(7);
    await expect(page.getByTestId('calendar-day').first()).toHaveAttribute('data-date', '2026-01-12');
    await expect(page.getByTestId('calendar-weekday').first()).toContainText(m['calendar.weekday.short.1']);
    await expect(tasksOn(page, '2026-01-16')).toHaveText([SEED_TASKS.call]);
    await expect(day(page, '2026-01-16').getByTestId('calendar-task-place')).toHaveText(m['nav.inbox']);
    await expect(page.getByTestId('calendar-week-range')).toHaveText(language === 'fi' ? '12.1.2026 – 18.1.2026' : '12 Jan 2026 – 18 Jan 2026');
  });
}

test('C4: a click on a task opens it in the editor dialog; Esc closes it; a change shows at once', async ({ page, instance }) => {
  await openCalendar(page, instance);
  await tasksOn(page, '2026-01-30').click();
  const editor = page.getByTestId('editor-dialog').getByTestId('task-editor');
  await expect(editor).toBeVisible();
  await expect(editor.getByTestId('task-title')).toHaveValue(SEED_TASKS.install);
  await expect(day(page, '2026-01-30')).toHaveAttribute('data-selected', 'true');
  // The editor of T-011: a new title is saved and the calendar shows it.
  await editor.getByTestId('task-title').fill('Asennus, muutettu');
  await expect(tasksOn(page, '2026-01-30')).toHaveText(['Asennus, muutettu']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('editor-dialog')).toBeHidden();
});

test('C4 and § 6.1: the keyboard moves by day, week and month, switches the view and opens a task with Enter', async ({ page, instance }) => {
  await openCalendar(page, instance);
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-01-15');
  await page.keyboard.press('ArrowRight');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-01-16');
  await expect(day(page, '2026-01-16')).toBeFocused();
  await page.keyboard.press('Enter');
  const editor = page.getByTestId('editor-dialog').getByTestId('task-editor');
  await expect(editor.getByTestId('task-title')).toHaveValue(SEED_TASKS.call);
  // While the editor has the focus, the arrow keys are the editor's.
  await page.keyboard.press('ArrowLeft');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-01-16');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('editor-dialog')).toBeHidden();

  await page.keyboard.press('ArrowDown');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-01-23');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-01-09');
  await page.keyboard.press('ArrowLeft');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-01-08');
  // A month: the day is kept; the title follows.
  await page.keyboard.press('PageDown');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-02-08');
  await expect(page.getByTestId('calendar-title')).toHaveText('February 2026');
  await loaded(page);
  // Tab reaches the tasks of the selected day; Enter opens the focused one.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageUp');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-02-09');
  for (let i = 0; i < 18; i++) await page.keyboard.press('ArrowRight');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-02-27');
  await page.keyboard.press('Tab');
  await expect(tasksOn(page, '2026-02-27')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(editor.getByTestId('task-title')).toHaveValue(SEED_TASKS.trial);
  await page.keyboard.press('Escape');

  // `w` week view, `m` month view, `t` today.
  await page.keyboard.press('w');
  await expect(screen(page)).toHaveAttribute('data-view', 'week');
  await expect(page.getByTestId('calendar-title')).toHaveText('Week 9, 2026');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('calendar-title')).toHaveText('Week 10, 2026');
  await page.keyboard.press('t');
  await expect(screen(page)).toHaveAttribute('data-selected', '2026-01-15');
  await expect(page.getByTestId('calendar-title')).toHaveText('Week 3, 2026');
  await page.keyboard.press('m');
  await expect(screen(page)).toHaveAttribute('data-view', 'month');
  await expect(page.getByTestId('calendar-title')).toHaveText('January 2026');

  // `g c` opens the calendar from another screen.
  await page.getByTestId('nav-overview').click();
  await page.keyboard.press('g');
  await page.keyboard.press('c');
  await expect(page).toHaveURL((url) => url.pathname === '/calendar');
  await expect(screen(page)).toBeVisible();
});

test('T-018 F1: an arrow key moves the focus at once, so a quick Tab reaches the task even when frames are slow', async ({ page, instance }) => {
  // A slow machine: every animation frame comes 400 ms late. The focus of the new day must not wait
  // for one; the ubuntu-latest runner pressed Tab 28 ms after the last arrow key, and the late focus
  // then took the focus from the task back to the day.
  await page.addInitScript(() => {
    const original = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => window.setTimeout(() => original(callback), 400);
  });
  await openCalendar(page, instance);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Tab');
  await expect(tasksOn(page, '2026-01-16')).toBeFocused();
  // Still there after the late frames.
  await page.waitForTimeout(1000);
  await expect(tasksOn(page, '2026-01-16')).toBeFocused();
  // Two moves in a row, then Tab: the focus follows each move.
  await page.keyboard.press('Shift+Tab');
  await expect(day(page, '2026-01-16')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Tab');
  await expect(tasksOn(page, '2026-01-16')).toBeFocused();
  await page.waitForTimeout(1000);
  await expect(tasksOn(page, '2026-01-16')).toBeFocused();
});

test.describe('dates in a workspace time zone that is neither the browser zone nor the test machine zone', () => {
  // The browser runs in Los Angeles; the workspace is in Auckland (UTC+13 in January).
  test.use({ timezoneId: 'America/Los_Angeles' });

  test('C3: "today" is the workspace date; a month starting on a Sunday; daylight saving; week 53 across the year end; the trash', async ({ page, instance }) => {
    const s = await seeded(instance);
    const current = WorkspaceResponse.parse(await (await instance.api(`/api/w/${s.w}/settings`)).json()).workspace.settings;
    const res = await instance.api(`/api/w/${s.w}/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: current?.version, timeZone: 'Pacific/Auckland' }),
    });
    expect(res.status).toBe(200);
    await createTask(instance, s, 'Kesäaika alkaa', '2026-03-29');
    await createTask(instance, s, 'Maaliskuun ensimmäinen', '2026-03-01');
    await createTask(instance, s, 'Uudenvuodenaatto', '2026-12-31');
    await createTask(instance, s, 'Uusi vuosi', '2027-01-01');
    const gone = await createTask(instance, s, 'Roskakorissa', '2026-03-29');
    const del = await instance.api(`/api/w/${s.w}/tasks/${gone.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: gone.version }) });
    expect(del.status).toBe(200);

    // 2026-01-15 12:00 UTC: 04:00 on the 15th in Los Angeles, 01:00 on the 16th in Auckland.
    await openCalendar(page, instance, 'en', '2026-01-15T12:00:00.000Z');
    expect(await page.evaluate(() => new Date().getDate())).toBe(15);
    await expect(screen(page)).toHaveAttribute('data-today', '2026-01-16');
    await expect(day(page, '2026-01-16')).toHaveAttribute('data-today', 'true');
    await expect(day(page, '2026-01-15')).toHaveAttribute('data-today', 'false');
    await expect(tasksOn(page, '2026-01-16')).toHaveText([SEED_TASKS.call]);

    // March 2026 starts on a Sunday: six weeks from Monday 23 Feb (week 9) to Sunday 5 Apr (week 14).
    await page.getByTestId('calendar-next').click();
    await page.getByTestId('calendar-next').click();
    await loaded(page);
    await expect(page.getByTestId('calendar-title')).toHaveText('March 2026');
    expect(await weekNumbers(page)).toEqual(['9', '10', '11', '12', '13', '14']);
    await expect(page.getByTestId('calendar-day').first()).toHaveAttribute('data-date', '2026-02-23');
    await expect(page.getByTestId('calendar-day').last()).toHaveAttribute('data-date', '2026-04-05');
    await expect(tasksOn(page, '2026-03-01')).toHaveText(['Maaliskuun ensimmäinen']);
    // The day daylight saving starts in Europe (and three weeks after it starts in the USA); the task in the trash is not shown.
    await expect(tasksOn(page, '2026-03-29')).toHaveText(['Kesäaika alkaa']);
    await expect(day(page, '2026-03-28').getByTestId('calendar-task')).toHaveCount(0);

    // December 2026 ends in week 53; January 2027 starts in week 53 of 2026.
    for (let i = 0; i < 9; i++) await page.getByTestId('calendar-next').click();
    await loaded(page);
    await expect(page.getByTestId('calendar-title')).toHaveText('December 2026');
    expect(await weekNumbers(page)).toEqual(['49', '50', '51', '52', '53']);
    await expect(tasksOn(page, '2026-12-31')).toHaveText(['Uudenvuodenaatto']);
    await expect(tasksOn(page, '2027-01-01')).toHaveText(['Uusi vuosi']);
    await page.keyboard.press('PageDown');
    await loaded(page);
    await expect(page.getByTestId('calendar-title')).toHaveText('January 2027');
    expect(await weekNumbers(page)).toEqual(['53', '1', '2', '3', '4']);
    await expect(page.getByTestId('calendar-week').first()).toHaveAttribute('data-week-year', '2026');
    await page.keyboard.press('w');
    await expect(page.getByTestId('calendar-title')).toHaveText('Week 2, 2027');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('calendar-title')).toHaveText('Week 53, 2026');
    await expect(page.getByTestId('calendar-day').first()).toHaveAttribute('data-date', '2026-12-28');
    await expect(page.getByTestId('calendar-day').last()).toHaveAttribute('data-date', '2027-01-03');
    await loaded(page);
    await expect(tasksOn(page, '2026-12-31')).toHaveText(['Uudenvuodenaatto']);
    await expect(tasksOn(page, '2027-01-01')).toHaveText(['Uusi vuosi']);
  });
});

test('live refresh: a task given a due date elsewhere appears on its day', async ({ page, instance }) => {
  const s = await seeded(instance);
  await openCalendar(page, instance);
  await expect(tasksOn(page, '2026-01-20')).toHaveCount(0);
  await createTask(instance, s, 'Toisesta välilehdestä', '2026-01-20');
  await expect(tasksOn(page, '2026-01-20')).toHaveText(['Toisesta välilehdestä']);
});

/** No low contrast and no colour outside the tokens, once the buttons' colour transitions (150 ms) have ended. */
async function expectThemed(page: Page, what: string): Promise<void> {
  await expect
    .poll(async () => {
      const result = await audit(page);
      return { lowContrast: result.lowContrast, hardCoded: result.hardCoded };
    }, { message: what })
    .toEqual({ lowContrast: [], hardCoded: [] });
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${scheme} colour scheme`, () => {
    test.use({ colorScheme: scheme });

    test(`§ 6.2: the month and week views with today, a selected day, done tasks and the editor use only theme tokens, contrast 4.5:1 (${scheme})`, async ({ page, instance }) => {
      const s = await seeded(instance);
      const done = await createTask(instance, s, 'Tehty', '2026-01-15');
      const patched = await instance.api(`/api/w/${s.w}/tasks/${done.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: done.version, status: 'done' }),
      });
      expect(patched.status).toBe(200);
      await openCalendar(page, instance);
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
      await expect(tasksOn(page, '2026-01-15')).toHaveText(['Tehty']);
      await page.keyboard.press('ArrowRight');
      for (const view of ['month', 'week'] as const) {
        await page.getByTestId(`calendar-view-${view}`).click();
        await loaded(page);
        expect((await audit(page)).textElements, view).toBeGreaterThan(40);
        await expectThemed(page, view);
      }
      await tasksOn(page, '2026-01-16').click();
      await expect(page.getByTestId('task-editor')).toBeVisible();
      await expectThemed(page, 'editor');
    });
  });
}

test.describe('a due date in a task list with the browser at UTC+13', () => {
  // Auckland is at UTC+13 in January: noon UTC is already the next day there.
  test.use({ timezoneId: 'Pacific/Auckland' });

  test('the Inbox row shows the due date of its own day', async ({ page, instance }) => {
    await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
    await openShell(page, instance, '/inbox');
    await setLanguage(page, 'en');
    expect(await page.evaluate(() => new Date('2026-01-16T12:00:00.000Z').getDate())).toBe(17);
    const row = page.getByTestId('task-row').filter({ hasText: SEED_TASKS.call });
    await expect(row.getByTestId('task-row-due')).toHaveText('16 Jan 2026');
  });
});

