// The Trash screen (task T-026 C3, C4; spec UC28, § 6 "Trash", § 6.1 `g r` and `Delete`; § 12.5
// "Trash": restore returns an item to its place with history intact, restoring into a deleted
// project offers the two choices). The seed has a project in the trash with its tasks, one of them
// deleted on its own before the project (packages/testkit/src/seed.ts).
import path from 'node:path';
import type { Page } from '@playwright/test';
import { type ContainerItem, type Task, TaskResponse, TreeResponse } from '@valmu/schema';
import { dumpDatabaseFile, type IsolatedInstance, SEED_ITEMS, SEED_ORGANIZATIONS, SEED_PEOPLE, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, lateAnswers, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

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

async function apiTask(instance: IsolatedInstance, id: string): Promise<Task> {
  const w = await workspaceId(instance);
  return TaskResponse.parse(await (await instance.api(`/api/w/${w}/tasks/${id}`)).json()).task;
}

async function apiItem(instance: IsolatedInstance, id: string): Promise<ContainerItem> {
  const w = await workspaceId(instance);
  return ((await (await instance.api(`/api/w/${w}/items/${id}`)).json()) as { item: ContainerItem }).item;
}

async function inboxId(instance: IsolatedInstance): Promise<string> {
  const w = await workspaceId(instance);
  return TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json()).inbox.id;
}

/** The audit-log rows of one row: [version_no, action, summary_code]. */
async function history(instance: IsolatedInstance, id: string): Promise<string[][]> {
  const audit = dumpDatabaseFile(path.join(instance.dataDir, await workspaceId(instance), 'data.db')).tables['audit_log'];
  if (!audit) throw new Error('no audit_log');
  const col = (name: string) => audit.columns.indexOf(name);
  return audit.rows
    .filter((r) => r[col('entity_id')] === `'${id}'`)
    .map((r) => [String(r[col('version_no')]), String(r[col('action')]), String(r[col('summary_code')])].map((v) => v.replace(/^'|'$/g, '')))
    .sort((a, b) => Number(a[0]) - Number(b[0]));
}

const trashRows = (page: Page) => page.getByTestId('trash-row');
const trashRow = (page: Page, title: string) => trashRows(page).filter({ has: page.getByTestId('trash-row-title').getByText(title, { exact: true }) });
const taskTitles = (page: Page) => page.getByTestId('task-row-title');

test.describe('C4: a task is deleted and restored with the keyboard, and its history is intact', () => {
  test('Delete in the Inbox, g r, ↓ to the row, Enter shows it read-only, Tab and Enter restore it to its place', async ({ page, instance }) => {
    await openApp(page, instance, '/inbox');
    await expect(taskTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report]);
    const rowId = await page.getByTestId('task-row').nth(1).getAttribute('data-task-id');
    if (!rowId) throw new Error('row id');
    const before = await apiTask(instance, rowId);

    // ↓ ↓ selects the second task; Delete moves it to the trash.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('task-row').nth(1)).toHaveAttribute('data-selected', 'true');
    await page.keyboard.press('Delete');
    await expect(taskTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.report]);

    // g r opens the trash; the task is listed with where it was and who deleted it.
    await page.keyboard.press('g');
    await page.keyboard.press('r');
    await expect(page).toHaveURL(/\/trash$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(en['nav.trash']);
    const row = trashRow(page, SEED_TASKS.order);
    await expect(row.getByTestId('trash-row-origin')).toHaveText('In Inbox');
    await expect(row.getByTestId('trash-row-deleted')).toContainText('by Åsa Öhman');

    // ↓ until the row is selected; Enter shows the task read-only in the editor dialog.
    const ids = await trashRows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
    for (let i = 0; i <= ids.indexOf(rowId); i++) await page.keyboard.press('ArrowDown');
    await expect(row).toHaveAttribute('data-selected', 'true');
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    const panel = page.getByTestId('editor-dialog');
    await expect(panel).toContainText(en['task.editor.inTrash']);
    await expect(panel.getByTestId('task-title')).toHaveValue(SEED_TASKS.order);
    await expect(panel.getByTestId('task-title')).not.toBeEditable();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();

    // Back on the row (one step away and back), Tab reaches its Restore button; Enter restores.
    const [away, back] = ids.indexOf(rowId) === 0 ? ['ArrowDown', 'ArrowUp'] : ['ArrowUp', 'ArrowDown'];
    await page.keyboard.press(away);
    await page.keyboard.press(back);
    await expect(row).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(row.getByTestId('trash-restore')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('trash-notice')).toHaveText(`Restored: ${SEED_TASKS.order}`);
    await expect(trashRow(page, SEED_TASKS.order)).toHaveCount(0);

    // Back in its place in the Inbox, with the same content; its history: create, delete, restore.
    await page.keyboard.press('g');
    await page.keyboard.press('i');
    await expect(taskTitles(page)).toHaveText([SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.report]);
    const after = await apiTask(instance, rowId);
    expect({ ...after, version: before.version, updatedAt: before.updatedAt }).toEqual(before);
    expect(after.version).toBe(before.version + 2);
    expect(await history(instance, rowId)).toEqual([
      ['1', 'create', 'create'],
      ['2', 'delete', 'delete'],
      ['3', 'restore', 'restore'],
    ]);
  });
});

test.describe('C3: restoring a task whose project is in the trash offers the two choices, and each works', () => {
  test('"Restore the project too": the project comes back with what was deleted with it, and the task into it', async ({ page, instance }) => {
    await openApp(page, instance, '/trash');
    const row = trashRow(page, SEED_TASKS.trashedEarlier);
    await expect(row.getByTestId('trash-row-origin')).toHaveText(`In ${SEED_ITEMS.trashed} (also in the trash)`);
    const taskId = await row.getAttribute('data-id');
    const projectId = await trashRow(page, SEED_ITEMS.trashed).getAttribute('data-id');
    if (!taskId || !projectId) throw new Error('ids');

    await row.getByTestId('trash-restore').click();
    const dialog = page.getByTestId('trash-choice');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(`Its project ${SEED_ITEMS.trashed} is in the trash too.`);
    // Cancel keeps both in the trash.
    await dialog.getByTestId('trash-choice-cancel').click();
    await expect(dialog).toBeHidden();
    await expect(trashRow(page, SEED_ITEMS.trashed)).toHaveCount(1);

    await row.getByTestId('trash-restore').click();
    await expect(dialog.getByTestId('trash-choice-restore')).toHaveText(`Restore ${SEED_ITEMS.trashed} too`);
    await dialog.getByTestId('trash-choice-restore').click();
    await expect(page.getByTestId('trash-notice')).toHaveText(`Restored: ${SEED_TASKS.trashedEarlier} and 3 item(s) deleted with it`);
    for (const title of [SEED_TASKS.trashedEarlier, SEED_ITEMS.trashed, SEED_TASKS.withProject, SEED_TASKS.withParent]) await expect(trashRow(page, title)).toHaveCount(0);
    expect(await apiTask(instance, taskId)).toMatchObject({ containerId: projectId, deletedAt: null });
    expect((await apiItem(instance, projectId)).deletedAt).toBeNull();

    // The project page lists its tasks again.
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.trashed }).click();
    await page.getByTestId('item-tab-tasks').click();
    await expect(taskTitles(page)).toHaveText([SEED_TASKS.trashedEarlier, SEED_TASKS.withProject, SEED_TASKS.withParent]);
  });

  test('"Restore into the Inbox": the task goes into the Inbox and the project stays in the trash', async ({ page, instance }) => {
    await openApp(page, instance, '/trash');
    const row = trashRow(page, SEED_TASKS.trashedEarlier);
    const taskId = await row.getAttribute('data-id');
    if (!taskId) throw new Error('id');
    await row.getByTestId('trash-restore').click();
    const dialog = page.getByTestId('trash-choice');
    await expect(dialog.getByTestId('trash-choice-detach')).toHaveText(en['trash.choice.toInbox']);
    await dialog.getByTestId('trash-choice-detach').click();
    await expect(page.getByTestId('trash-notice')).toHaveText(`Restored: ${SEED_TASKS.trashedEarlier}`);
    await expect(trashRow(page, SEED_ITEMS.trashed)).toHaveCount(1);
    expect(await apiTask(instance, taskId)).toMatchObject({ containerId: await inboxId(instance), deletedAt: null });
    await page.keyboard.press('g');
    await page.keyboard.press('i');
    await expect(taskTitles(page).last()).toHaveText(SEED_TASKS.trashedEarlier);
  });

  test('filter by type and search by title; a project opens its page, which says it is in the trash', async ({ page, instance }) => {
    await openApp(page, instance, '/trash');
    await page.getByTestId('trash-filter-project').click();
    await expect(page.getByTestId('trash-row-title')).toHaveText([SEED_ITEMS.trashed]);
    // T-014: a person in the trash, restored without a choice although its organization stays in the trash (D-035).
    await page.getByTestId('trash-filter-person').click();
    const person = trashRow(page, SEED_PEOPLE.trashed);
    await expect(person.getByTestId('trash-row-origin')).toHaveText(`In ${SEED_ORGANIZATIONS.trashed} (also in the trash)`);
    await person.getByTestId('trash-restore').click();
    await expect(page.getByTestId('trash-notice')).toHaveText(`Restored: ${SEED_PEOPLE.trashed}`);
    await page.getByTestId('trash-filter-organization').click();
    await expect(page.getByTestId('trash-row-title')).toHaveText([SEED_ORGANIZATIONS.trashed]);
    await page.getByTestId('trash-filter-all').click();
    await page.getByTestId('trash-search').fill('VANHA');
    await expect(page.getByTestId('trash-row-title')).toHaveText([SEED_ITEMS.trashed, SEED_TASKS.trialTrashed]);
    await page.getByTestId('trash-search').fill('ei mitään');
    await expect(page.getByTestId('trash-empty')).toHaveText(en['tree.noMatch']);
    await page.getByTestId('trash-search').fill('');
    await trashRow(page, SEED_ITEMS.trashed).getByTestId('trash-view').click();
    await expect(page.getByTestId('item-name')).toHaveText(SEED_ITEMS.trashed);
    await expect(page.getByTestId('item-header')).toContainText(en['project.inTrash']);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the Trash screen and its restore choice in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, instance, '/trash');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await trashRow(page, SEED_TASKS.trashed).getByTestId('trash-restore').click();
    await expect(page.getByTestId('trash-notice')).toBeVisible();
    await trashRow(page, SEED_TASKS.trashedEarlier).click({ position: { x: 2, y: 2 } });
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    const result = await audit(page);
    expect(result.textElements).toBeGreaterThan(40);
    expect(result.lowContrast, `${scheme}: low contrast`).toEqual([]);
    expect(result.hardCoded, `${scheme}: colours outside the tokens`).toEqual([]);

    await trashRow(page, SEED_TASKS.trashedEarlier).getByTestId('trash-restore').click();
    await expect(page.getByTestId('trash-choice')).toBeVisible();
    await page.mouse.move(0, 0);
    const dialog = await audit(page);
    expect(dialog.lowContrast, `${scheme} choice: low contrast`).toEqual([]);
    expect(dialog.hardCoded, `${scheme} choice: colours outside the tokens`).toEqual([]);
  });
}

test.describe('CI runs 43641062306 and 43570984275: `j` pressed right after `g r`, before the rows have arrived', () => {
  test('`j` `j` pressed while the trash loads select the second row once the rows arrive', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    // The page gets the trash 800 ms after the server has answered.
    const late = await lateAnswers(page, (url) => url.pathname.endsWith('/trash'), 'GET', 800);
    await page.keyboard.press('g');
    await page.keyboard.press('r');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(en['nav.trash']);
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    // The keys were pressed before the rows came.
    expect(late.answered()).toBe(0);
    await expect(trashRows(page).nth(1)).toHaveAttribute('data-selected', 'true');
    await expect(trashRows(page).nth(1)).toBeFocused();
    await expect(trashRows(page).and(page.locator('[data-selected="true"]'))).toHaveCount(1);
  });
});
