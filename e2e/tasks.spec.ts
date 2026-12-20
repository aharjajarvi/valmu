// Tasks in the client (task T-011 C3–C7; spec § 6 Task editor and list rows, § 6.1 list and editor
// shortcuts, UC25; § 12.5 "Tags, subtasks, ordering", "Single instance / tabs", "Themes"). The
// instance is seeded: each workspace has the tasks of SEED_TASKS (packages/testkit/src/seed.ts).
import type { Page } from '@playwright/test';
import { calendarDateIn, type Task, TaskResponse, TreeResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { dueDateFor } from '../apps/web/src/tasks/logic.ts';
import { expect, test } from './fixtures.ts';
import { audit, lateAnswers, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const [SAFETY, SENSORS, DOCS, PROTOCOL] = SEED_TASKS.trialSubtasks;

/** Opens the app on the seeded workspace with every feature, in English. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

async function workspaceId(instance: IsolatedInstance): Promise<string> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  if (!w) throw new Error('seeded workspace missing');
  return w.id;
}

/** A task of the seeded workspace by title, read through the API. */
async function apiTask(instance: IsolatedInstance, title: string): Promise<Task> {
  const w = await workspaceId(instance);
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  for (const containerId of [tree.inbox.id, ...tree.items.map((i) => i.id)]) {
    const { tasks } = (await (await instance.api(`/api/w/${w}/tasks?containerId=${containerId}`)).json()) as { tasks: Task[] };
    const found = tasks.find((t) => t.title === title);
    if (found) return found;
  }
  throw new Error(`no task ${title}`);
}

const rows = (page: Page) => page.getByTestId('task-row');
const row = (page: Page, title: string) => rows(page).filter({ has: page.getByTestId('task-row-title').getByText(title, { exact: true }) });
const rowTitles = (page: Page) => page.getByTestId('task-row-title');

/** Opens a project's Tasks tab from the sidebar. */
async function openProjectTasks(page: Page, name: string): Promise<void> {
  await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: name }).click();
  await expect(page.getByTestId('item-name')).toHaveText(name);
  await page.getByTestId('item-tab-tasks').click();
  await expect(page.getByTestId('task-list')).toBeVisible();
}

/** Presses Tab (or Shift+Tab) until the element with the test ID has the focus. */
async function tabTo(page: Page, testId: string, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> {
  // 40: the editor has the one-click site buttons of T-013 as well.
  for (let i = 0; i < 40; i++) {
    if ((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === testId) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${testId} was not reached with ${key}`);
}

test.describe('C4: status and priority change with one click in the list; the parent shows the progress of its subtasks', () => {
  test('one-click status and priority, the progress 2/3, tree and flat view, next tasks on the Overview tab', async ({ page, instance }) => {
    await openApp(page, instance);
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.covec }).click();
    // Overview: the next open tasks; the parent whose work is in open subtasks is not listed itself (UC25).
    await expect(page.getByTestId('next-task')).toHaveText([SENSORS, PROTOCOL, SEED_TASKS.install, SEED_TASKS.waiting].map((t) => new RegExp(t)));
    await page.getByTestId('item-tab-tasks').click();
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.trial, SAFETY, SENSORS, DOCS, PROTOCOL, SEED_TASKS.install, SEED_TASKS.waiting]);
    const trial = row(page, SEED_TASKS.trial);
    // 1 done of the 3 subtasks that are not dropped.
    await expect(trial.getByTestId('task-row-progress')).toHaveText('1/3');
    await expect(row(page, SENSORS)).toHaveAttribute('data-depth', '1');

    const sensors = row(page, SENSORS);
    await sensors.getByTestId('task-row-status').click();
    await expect(sensors).toHaveAttribute('data-status', 'doing');
    await sensors.getByTestId('task-row-status').click();
    await expect(sensors).toHaveAttribute('data-status', 'done');
    await expect(trial.getByTestId('task-row-progress')).toHaveText('2/3');

    await expect(sensors.getByTestId('task-row-priority')).toHaveText('P2');
    await sensors.getByTestId('task-row-priority').click();
    await expect(sensors.getByTestId('task-row-priority')).toHaveText('P3');
    await sensors.getByTestId('task-row-priority').click();
    await expect(sensors.getByTestId('task-row-priority')).toHaveAttribute('aria-label', /No priority/);
    await sensors.getByTestId('task-row-priority').click();
    await expect(sensors.getByTestId('task-row-priority')).toHaveText('P1');

    // Stored: a reload shows the same.
    await page.reload();
    await page.getByTestId('item-tab-tasks').click();
    await expect(row(page, SENSORS)).toHaveAttribute('data-status', 'done');
    await expect(row(page, SENSORS).getByTestId('task-row-priority')).toHaveText('P1');
    expect(await apiTask(instance, SENSORS)).toMatchObject({ status: 'done', priority: 1, doneAt: expect.any(String) });

    // Flat view: every row at the same level, a subtask with its parent's title in front (UC25).
    await page.getByTestId('task-view-flat').click();
    await expect(rows(page).filter({ hasText: SENSORS })).toHaveAttribute('data-depth', '0');
    await expect(rows(page).filter({ hasText: SENSORS }).getByTestId('task-row-title')).toHaveText(`${SEED_TASKS.trial} › ${SENSORS}`);
    await page.getByTestId('task-view-tree').click();
    await expect(row(page, SENSORS)).toHaveAttribute('data-depth', '1');
  });

  test('completing a parent with open subtasks asks: "complete all" completes them; a new subtask is added with s', async ({ page, instance }) => {
    await openApp(page, instance);
    await openProjectTasks(page, SEED_ITEMS.covec);
    const trial = row(page, SEED_TASKS.trial);
    await trial.getByTestId('task-row-status').click();
    await expect(trial).toHaveAttribute('data-status', 'doing');
    await trial.getByTestId('task-row-status').click();
    const prompt = page.getByTestId('task-complete-prompt');
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText('It has 2 open subtask(s).');
    await page.getByTestId('task-complete-all').click();
    await expect(prompt).toBeHidden();
    await expect(trial).toHaveAttribute('data-status', 'done');
    await expect(trial.getByTestId('task-row-progress')).toHaveText('3/3');
    await expect(row(page, DOCS)).toHaveAttribute('data-status', 'dropped');

    // s on a selected task: a new subtask of it, created in the create dialog (T-045).
    await row(page, SEED_TASKS.install).click({ position: { x: 2, y: 2 } });
    await page.keyboard.press('s');
    const dialog = page.getByTestId('task-create-dialog');
    await expect(dialog).toContainText(en['task.editor.newSubtask']);
    await expect(dialog.getByTestId('task-title')).toBeFocused();
    await expect(dialog.getByTestId('task-container-picker')).toHaveCount(0);
    await page.keyboard.type('Kiinnikkeet');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(row(page, 'Kiinnikkeet')).toHaveAttribute('data-depth', '1');
    await expect(row(page, SEED_TASKS.install).getByTestId('task-row-progress')).toHaveText('0/1');
    expect(await apiTask(instance, 'Kiinnikkeet')).toMatchObject({ parentTaskId: (await apiTask(instance, SEED_TASKS.install)).id });
  });
});

test.describe('C5: a task is created in the create dialog and edited in the editor dialog without leaving the list, using the keyboard only', () => {
  test('g i, n, Enter, edit, Ctrl+Enter, ↑, 1, d, t with a quick choice, Delete; "create and add another"', async ({ page, instance }) => {
    await openApp(page, instance);
    await page.keyboard.press('g');
    await page.keyboard.press('i');
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(en['nav.inbox']);
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report]);

    // n opens the create dialog (T-045), with the focus in the title; Enter creates; the editor dialog stays closed.
    await page.keyboard.press('n');
    const dialog = page.getByTestId('task-create-dialog');
    await expect(dialog.getByTestId('task-title')).toBeFocused();
    await expect(page.getByTestId('editor-dialog')).toBeHidden();
    await page.keyboard.type('Tilaa palkit åäö');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report, 'Tilaa palkit åäö']);
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(page.getByTestId('editor-dialog')).toBeHidden();

    // Every change is saved at once: the title, then the notes. Enter on the new row opens the editor.
    await page.keyboard.press('ArrowUp');
    await expect(row(page, 'Tilaa palkit åäö')).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('Enter');
    const editor = page.getByTestId('task-editor');
    await expect(editor.getByTestId('task-title')).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' 🔩');
    await expect(rowTitles(page).last()).toHaveText('Tilaa palkit åäö 🔩');
    await tabTo(page, 'task-body');
    await page.keyboard.type('Pituus 6 m.');
    await page.keyboard.press('Control+Enter');
    await expect(page.getByTestId('editor-dialog')).toBeHidden();
    await expect.poll(async () => (await apiTask(instance, 'Tilaa palkit åäö 🔩')).bodyMd).toBe('Pituus 6 m.');

    // The list shortcuts on the selected row (still the new task, opened with Enter above).
    const created = row(page, 'Tilaa palkit åäö 🔩');
    await expect(created).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('1');
    await expect(created.getByTestId('task-row-priority')).toHaveText('P1');
    await page.keyboard.press('d');
    await expect(created).toHaveAttribute('data-status', 'done');
    await page.keyboard.press('d');
    await expect(created).toHaveAttribute('data-status', 'todo');
    // t opens the editor on the due date; Shift+Tab reaches the quick choices.
    await page.keyboard.press('t');
    await expect(page.getByTestId('task-due-date')).toBeFocused();
    await tabTo(page, 'task-due-week', 'Shift+Tab');
    await page.keyboard.press('Space');
    const week = dueDateFor('week', calendarDateIn(new Date(), 'Europe/Helsinki'));
    await expect.poll(async () => (await apiTask(instance, 'Tilaa palkit åäö 🔩')).dueDate).toBe(week);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-dialog')).toBeHidden();

    // "Create and add another": the dialog stays open for the next task.
    await page.keyboard.press('n');
    await tabTo(page, 'task-add-another');
    await page.keyboard.press('Space');
    await expect(page.getByTestId('task-add-another')).toBeChecked();
    await tabTo(page, 'task-title', 'Shift+Tab');
    await page.keyboard.type('Eka');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('task-created')).toHaveText('Created: Eka');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('task-title')).toHaveValue('');
    await expect(dialog.getByTestId('task-title')).toBeFocused();
    await page.keyboard.type('Toka');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('task-created')).toHaveText('Created: Toka');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report, 'Tilaa palkit åäö 🔩', 'Eka', 'Toka']);

    // Delete moves the selected task to the trash.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(row(page, 'Toka')).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('Delete');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report, 'Tilaa palkit åäö 🔩', 'Eka']);
  });
});

test.describe('CI run 43630581068: keys on one list row while the answer to the previous one is late', () => {
  test('a priority key, then `d`, then `2` and `3` at once on the selected task: each write is sent after the one before, with its version', async ({ page, instance }) => {
    await openApp(page, instance, '/inbox');
    await expect(rows(page).first()).toBeVisible();
    await page.keyboard.press('j');
    const selected = rows(page).and(page.locator('[data-selected="true"]'));
    await expect(selected).toHaveCount(1);
    const title = (await selected.getByTestId('task-row-title').textContent()) ?? '';
    const before = await apiTask(instance, title);
    // The server has each change at once; the page gets the answer 800 ms later.
    const late = await lateAnswers(page, '**/api/w/*/tasks/*', 'PATCH', 800);
    // The refetches of the list (after the write, and on its change event) are late too.
    await lateAnswers(page, (url) => url.pathname.endsWith('/tasks'), 'GET', 800);
    const first = before.priority === 1 ? 2 : 1;
    await page.keyboard.press(String(first));
    await expect.poll(async () => (await apiTask(instance, title)).priority).toBe(first);
    await page.keyboard.press('d');
    await expect.poll(async () => (await apiTask(instance, title)).status).toBe(before.status === 'done' ? 'todo' : 'done');
    await page.keyboard.press('2');
    await page.keyboard.press('3');
    await expect.poll(async () => (await apiTask(instance, title)).priority).toBe(3);
    await expect.poll(() => late.answered()).toBe(4);
    await expect(page.getByTestId('task-error')).toHaveCount(0);
  });
});

test.describe('CI runs 43641062306 and 43570984275: list keys pressed right after `g i`, before the tasks have arrived', () => {
  test('`j` `j` `k` pressed while the Inbox loads are applied once the rows arrive; the selected row has the focus', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    await expect(page.getByTestId('my-tasks-list-title').first()).toBeVisible();
    // The page gets the Inbox's tasks 800 ms after the server has answered.
    const late = await lateAnswers(page, (url) => url.pathname.endsWith('/tasks'), 'GET', 800);
    await page.keyboard.press('g');
    await page.keyboard.press('i');
    await expect(page.getByTestId('task-list')).toBeVisible();
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await page.keyboard.press('k');
    // The keys were pressed before the rows came.
    expect(late.answered()).toBe(0);
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report]);
    await expect(row(page, SEED_TASKS.call)).toHaveAttribute('data-selected', 'true');
    await expect(row(page, SEED_TASKS.call)).toBeFocused();
    await expect(rows(page).and(page.locator('[data-selected="true"]'))).toHaveCount(1);
    // Keys pressed after the rows came work as before.
    await page.keyboard.press('j');
    await expect(row(page, SEED_TASKS.order)).toHaveAttribute('data-selected', 'true');
  });
});

test.describe('C3: the manual order survives another sort being applied and removed; Alt+↑/↓ moves a task within its parent', () => {
  test('Alt+↑/↓ in the Inbox, a sort by title and back, a reload; a subtask moves among its siblings only', async ({ page, instance }) => {
    await openApp(page, instance, '/inbox');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report]);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(row(page, SEED_TASKS.order)).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('Alt+ArrowUp');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.order, SEED_TASKS.call, SEED_TASKS.report]);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report]);
    await page.keyboard.press('Alt+ArrowDown');
    const manual = [SEED_TASKS.call, SEED_TASKS.report, SEED_TASKS.order];
    await expect(rowTitles(page)).toHaveText(manual);

    // Another order changes what is shown, and nothing that is stored.
    await page.getByTestId('task-sort').selectOption('title');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.report, SEED_TASKS.call, SEED_TASKS.order]);
    await page.getByTestId('task-sort').selectOption('priority');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.report, SEED_TASKS.order]);
    await page.getByTestId('task-sort').selectOption('manual');
    await expect(rowTitles(page)).toHaveText(manual);
    await page.reload();
    await expect(rowTitles(page)).toHaveText(manual);

    // A subtask moves within its parent; the top-level order stays.
    await openProjectTasks(page, SEED_ITEMS.covec);
    const before = [SEED_TASKS.trial, SAFETY, SENSORS, DOCS, PROTOCOL, SEED_TASKS.install, SEED_TASKS.waiting];
    await expect(rowTitles(page)).toHaveText(before);
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
    await expect(row(page, DOCS)).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('Alt+ArrowUp');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.trial, SAFETY, DOCS, SENSORS, PROTOCOL, SEED_TASKS.install, SEED_TASKS.waiting]);
    await page.keyboard.press('Alt+ArrowUp');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.trial, DOCS, SAFETY, SENSORS, PROTOCOL, SEED_TASKS.install, SEED_TASKS.waiting]);
    // First among its siblings: one more step up does nothing.
    await page.keyboard.press('Alt+ArrowUp');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.trial, DOCS, SAFETY, SENSORS, PROTOCOL, SEED_TASKS.install, SEED_TASKS.waiting]);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.trial, SAFETY, DOCS, SENSORS, PROTOCOL, SEED_TASKS.install, SEED_TASKS.waiting]);
    await page.reload();
    await page.getByTestId('item-tab-tasks').click();
    await expect(rowTitles(page)).toHaveText([SEED_TASKS.trial, SAFETY, DOCS, SENSORS, PROTOCOL, SEED_TASKS.install, SEED_TASKS.waiting]);
  });
});

test.describe('C6: live refresh and the "changed elsewhere" dialog', () => {
  test('a second tab refreshes after a change in the first', async ({ page, context, instance }) => {
    await openApp(page, instance, '/inbox');
    const second = await context.newPage();
    await openShell(second, instance, '/inbox');
    await expect(row(second, SEED_TASKS.order)).toHaveAttribute('data-status', 'doing');
    await row(page, SEED_TASKS.order).getByTestId('task-row-status').click();
    await expect(row(page, SEED_TASKS.order)).toHaveAttribute('data-status', 'done');
    await expect(row(second, SEED_TASKS.order)).toHaveAttribute('data-status', 'done');
    await row(page, SEED_TASKS.call).getByTestId('task-row-title').click();
    await page.getByTestId('task-title').fill('Soita heti');
    await expect(second.getByTestId('task-row-title').first()).toHaveText('Soita heti');
    await second.close();
  });

  test.describe('a stale edit', () => {
    // The refused save (409) is logged by the browser as a console error; it is the point of the test.
    test.use({ expectedConsoleErrors: /status of 409 \(Conflict\)/ });

    test('an edit based on an outdated task shows the current content and the unsaved text side by side; nothing is lost', async ({ page, instance }) => {
      await openApp(page, instance, '/inbox');
      await row(page, SEED_TASKS.order).getByTestId('task-row-title').click();
      const editor = page.getByTestId('task-edit-form');
      await expect(editor.getByTestId('task-title')).toHaveValue(SEED_TASKS.order);

      // This tab's save is held back until another tab has changed the task.
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route('**/api/w/*/tasks/*', async (route) => {
        if (route.request().method() === 'PATCH') {
          await held;
          await route.continue();
        } else {
          await route.fallback();
        }
      });
      const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/tasks/'));
      // T-015: the text is the Markdown editor; Shift+Enter is a line break inside the paragraph.
      await editor.getByTestId('task-body').click();
      await page.keyboard.type('Oma teksti åäö');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('toinen rivi');
      await sent;

      const w = await workspaceId(instance);
      const task = await apiTask(instance, SEED_TASKS.order);
      const other = await instance.api(`/api/w/${w}/tasks/${task.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: task.version, title: 'Toisen välilehden otsikko', bodyMd: 'Toisen välilehden teksti' }),
      });
      expect(other.status).toBe(200);
      const refused = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/tasks/'));
      release();
      expect((await refused).status()).toBe(409);

      const dialog = page.getByTestId('task-conflict');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('task-conflict-current-title')).toHaveText('Toisen välilehden otsikko');
      await expect(dialog.getByTestId('task-conflict-current-body')).toHaveText('Toisen välilehden teksti');
      await expect(dialog.getByTestId('task-conflict-mine-title')).toHaveText(SEED_TASKS.order);
      await expect(dialog.getByTestId('task-conflict-mine-body')).toHaveText('Oma teksti åäö\ntoinen rivi');
      // Nothing was saved from this tab yet.
      expect(TaskResponse.parse(await (await instance.api(`/api/w/${w}/tasks/${task.id}`)).json()).task.bodyMd).toBe('Toisen välilehden teksti');

      await page.unroute('**/api/w/*/tasks/*');
      await dialog.getByTestId('task-conflict-keep-mine').click();
      await expect(dialog).toBeHidden();
      // The text this tab changed is kept; the title changed elsewhere stays.
      await expect
        .poll(async () => {
          const { task: now } = TaskResponse.parse(await (await instance.api(`/api/w/${w}/tasks/${task.id}`)).json());
          return [now.title, now.bodyMd];
        })
        .toEqual(['Toisen välilehden otsikko', 'Oma teksti åäö\ntoinen rivi']);
      await expect(editor.getByTestId('task-title')).toHaveValue('Toisen välilehden otsikko');
      await expect(row(page, 'Toisen välilehden otsikko')).toBeVisible();
    });
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the task list, the editor and the completion prompt in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, instance);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await openProjectTasks(page, SEED_ITEMS.covec);
    // T-053: the editor is a modal dialog, so a row is selected before it opens; the open row is marked.
    await row(page, SENSORS).click({ position: { x: 2, y: 2 } });
    await row(page, SEED_TASKS.install).getByTestId('task-row-title').click();
    // T-015: the text is shown in the formatted view of the editor.
    await expect(page.getByTestId('task-body')).toContainText('Työvaiheet');
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    const result = await audit(page);
    expect(result.textElements).toBeGreaterThan(60);
    expect(result.lowContrast, `${scheme}: low contrast`).toEqual([]);
    expect(result.hardCoded, `${scheme}: colours outside the tokens`).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-dialog')).toBeHidden();
    await row(page, SEED_TASKS.trial).getByTestId('task-row-status').click();
    // T-015: the second click waits for the first change, or it is sent on the old version (409).
    await expect(row(page, SEED_TASKS.trial)).toHaveAttribute('data-status', 'doing');
    await row(page, SEED_TASKS.trial).getByTestId('task-row-status').click();
    await expect(page.getByTestId('task-list').getByTestId('task-complete-prompt')).toBeVisible();
    await page.mouse.move(0, 0);
    const prompt = await audit(page);
    expect(prompt.lowContrast, `${scheme} prompt: low contrast`).toEqual([]);
    expect(prompt.hardCoded, `${scheme} prompt: colours outside the tokens`).toEqual([]);
  });
}
