// The task editor dialog (task T-053 C1–C3; spec § 6 "Task editor", § 6.1; `D-093`): a task opens in a
// centred dialog over the list, steps through the list, and every way of closing saves what is
// pending. The instance is seeded: the Inbox has the three tasks SEED_TASKS.call, .order and .report
// (packages/testkit/src/seed.ts).
//
// Traps of the task file: T1 checks the dialog's title field after each step, not only the marked
// row; T2 switches off the page's 400 ms timers before typing, so only the close can save the title;
// T3 clicks a point over a task row and checks first that the point is outside the dialog's box.
import type { Page } from '@playwright/test';
import { type Task, TreeResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { openApp as openShell, setLanguage } from './shell-helpers.ts';

const INBOX = [SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report];

async function openInbox(page: Page, instance: IsolatedInstance): Promise<void> {
  await openShell(page, instance, '/inbox');
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('task-row-title')).toHaveText(INBOX);
}

/** The Inbox task with this ID, read through the API. */
async function inboxTask(instance: IsolatedInstance, id: string): Promise<Task | undefined> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  if (!w) throw new Error('seeded workspace missing');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w.id}/tree`)).json());
  const { tasks } = (await (await instance.api(`/api/w/${w.id}/tasks?containerId=${tree.inbox.id}`)).json()) as { tasks: Task[] };
  return tasks.find((t) => t.id === id);
}

const dialog = (page: Page) => page.getByTestId('editor-dialog');
const row = (page: Page, title: string) => page.getByTestId('task-row').filter({ has: page.getByTestId('task-row-title').getByText(title, { exact: true }) });

/** Opens a task of the Inbox by its title and returns its ID. */
async function openTask(page: Page, title: string): Promise<string> {
  await row(page, title).getByTestId('task-row-title').click();
  await expect(dialog(page).getByTestId('task-title')).toHaveValue(title);
  const id = await row(page, title).getAttribute('data-task-id');
  if (!id) throw new Error(`no ID on the row of ${title}`);
  return id;
}

/** A point over the row of `title` and outside the dialog's box (trap T3). */
async function backgroundPointOver(page: Page, title: string): Promise<{ x: number; y: number }> {
  const box = await dialog(page).boundingBox();
  const target = await row(page, title).boundingBox();
  if (!box || !target) throw new Error('no box');
  const point = { x: box.x + box.width + 24, y: target.y + target.height / 2 };
  expect(point.x, 'the point is right of the dialog').toBeGreaterThan(box.x + box.width);
  expect(point.x, 'the point is on the row').toBeLessThan(target.x + target.width);
  return point;
}

test.describe('C1: the dialog is centred in the window and the content column keeps its width', () => {
  test('window widths 1 280, 1 920 and 2 560', async ({ page, instance }) => {
    await openInbox(page, instance);
    const column = page.getByTestId('content-column');
    for (const width of [1280, 1920, 2560]) {
      await page.setViewportSize({ width, height: 900 });
      const full = await page.evaluate(() => document.documentElement.clientWidth);
      await expect.poll(async () => {
        const box = await column.boundingBox();
        return box ? Math.round(box.x + box.width) : 0;
      }).toBe(full);
      const closed = await column.boundingBox();

      await openTask(page, SEED_TASKS.call);
      const d = await dialog(page).boundingBox();
      const open = await column.boundingBox();
      if (!d || !closed || !open) throw new Error('no box');
      const left = d.x;
      const right = full - (d.x + d.width);
      expect(Math.abs(left - right), `the gaps ${left} and ${right} at ${width}`).toBeLessThanOrEqual(2);
      expect(Math.round(open.width), `the column's width at ${width}`).toBe(Math.round(closed.width));
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toBeHidden();
    }
  });
});

test.describe('C2: the dialog steps through the list it was opened from', () => {
  test('the buttons, j k ↑ ↓, Alt+PageDown from a text field, the position, the marked row, the focus after Esc', async ({ page, instance }) => {
    await openInbox(page, instance);
    await openTask(page, SEED_TASKS.call);
    const title = dialog(page).getByTestId('task-title');
    const position = dialog(page).getByTestId('task-editor-position');
    await expect(position).toHaveText('1 / 3');
    await expect(dialog(page).getByTestId('task-editor-prev')).toBeDisabled();

    // The button; the list marks the open row (trap T1: the dialog's own title field changes).
    await dialog(page).getByTestId('task-editor-next').click();
    await expect(title).toHaveValue(SEED_TASKS.order);
    await expect(position).toHaveText('2 / 3');
    await expect(row(page, SEED_TASKS.order)).toHaveAttribute('data-selected', 'true');

    // After a step the focus is on no text field, so the list's keys step on.
    await expect(dialog(page).getByTestId('task-editor-header')).toBeFocused();
    await page.keyboard.press('j');
    await expect(title).toHaveValue(SEED_TASKS.report);
    await expect(position).toHaveText('3 / 3');
    await expect(dialog(page).getByTestId('task-editor-next')).toBeDisabled();
    await page.keyboard.press('j');
    await expect(title).toHaveValue(SEED_TASKS.report);
    await page.keyboard.press('k');
    await expect(title).toHaveValue(SEED_TASKS.order);
    await page.keyboard.press('ArrowUp');
    await expect(title).toHaveValue(SEED_TASKS.call);
    await page.keyboard.press('ArrowDown');
    await expect(title).toHaveValue(SEED_TASKS.order);
    await expect(row(page, SEED_TASKS.order)).toHaveAttribute('data-selected', 'true');

    // In a text field `j` is a letter; Alt+PageDown and Alt+PageUp step from there.
    await title.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Alt+PageDown');
    await expect(title).toHaveValue(SEED_TASKS.report);
    await title.click();
    await page.keyboard.press('Alt+PageUp');
    await expect(title).toHaveValue(SEED_TASKS.order);

    // Esc: the focus is on the row of the last task shown, so the list's keys go on from there.
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(row(page, SEED_TASKS.order)).toBeFocused();
    await page.keyboard.press('j');
    await expect(row(page, SEED_TASKS.report)).toHaveAttribute('data-selected', 'true');
  });
});

test.describe('C3: every way of closing saves what is pending; a save error keeps the dialog open', () => {
  test('a click on the background, Esc and Ctrl+Enter save the title typed just before; the background opens no other task', async ({ page, instance }) => {
    await openInbox(page, instance);
    // Trap T2: the 400 ms save of the title never runs, so only the close can save it.
    await page.evaluate(() => {
      const plain = window.setTimeout;
      window.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => (ms === 400 ? 0 : plain(handler, ms, ...args))) as typeof window.setTimeout;
    });
    const closes: [string, (page: Page) => Promise<void>][] = [
      [
        'background',
        async (p) => {
          const point = await backgroundPointOver(p, SEED_TASKS.report);
          await p.mouse.click(point.x, point.y);
        },
      ],
      ['Escape', (p) => p.keyboard.press('Escape')],
      ['Control+Enter', (p) => p.keyboard.press('Control+Enter')],
    ];
    let current: string = SEED_TASKS.call;
    for (const [how, close] of closes) {
      const id = await openTask(page, current);
      const next = `${SEED_TASKS.call} – ${how}`;
      await dialog(page).getByTestId('task-title').fill(next);
      await close(page);
      await expect(dialog(page), `closed by ${how}`).toBeHidden();
      await expect.poll(async () => (await inboxTask(instance, id))?.title, `saved by ${how}`).toBe(next);
      current = next;
    }
    // The click on the background opened no other task.
    await expect(dialog(page)).toBeHidden();
    await expect(row(page, SEED_TASKS.report)).toHaveAttribute('data-selected', 'false');
  });

  test.describe('a save error', () => {
    // The refused save is logged by the browser as a console error; it is the point of the test.
    test.use({ expectedConsoleErrors: /status of 500 \(Internal Server Error\)/ });

    test('keeps the dialog open against the background and Esc; ✕ closes it', async ({ page, instance }) => {
      await openInbox(page, instance);
      await openTask(page, SEED_TASKS.order);
      await page.route('**/api/w/*/tasks/*', async (route) => {
        if (route.request().method() === 'PATCH') await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
        else await route.fallback();
      });
      await dialog(page).getByTestId('task-priority-1').click();
      await expect(dialog(page).getByTestId('task-editor-error')).toBeVisible();

      const point = await backgroundPointOver(page, SEED_TASKS.report);
      await page.mouse.click(point.x, point.y);
      await expect(dialog(page)).toBeVisible();
      await dialog(page).getByTestId('task-priority-1').focus();
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toBeVisible();
      // No step away either: the error stays with its task.
      await page.keyboard.press('j');
      await expect(dialog(page).getByTestId('task-title')).toHaveValue(SEED_TASKS.order);

      await page.unroute('**/api/w/*/tasks/*');
      await dialog(page).getByTestId('task-editor-close').click();
      await expect(dialog(page)).toBeHidden();
      await expect(page.getByTestId('task-row-title')).toHaveText(INBOX);
    });
  });
});
