// Recurring task templates and task dependencies end to end (task T-022 O1, O4; spec UC11, § 7,
// § 12.5 "Feature toggles", "Themes"). The seed (`SEED_RECURRING`): the area ATEX has the templates
// `ATEX-tarkastuskierros` (first working day, public holidays skipped, 10:00) and `Lattiakaivojen tarkastus`
// (the last Thursday); `Varmuuskopiot` of Tehdas IT is blocked by the done `Lähetä raportti`, so it is
// "now unblocked". The page clock is 2026-01-15 like the server's.
import type { Page } from '@playwright/test';
import { TaskListResponse, TreeResponse, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_RECURRING, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

async function workspaceId(instance: IsolatedInstance): Promise<string> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  return w;
}

async function itemId(instance: IsolatedInstance, w: string, name: string): Promise<string> {
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const id = tree.items.find((i) => i.name === name)?.id;
  if (!id) throw new Error(`seed: ${name}`);
  return id;
}

async function open(page: Page, instance: IsolatedInstance, path: string): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 1200 });
  await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
  await openApp(page, instance, path);
  await setLanguage(page, 'en');
}

async function setFeatures(instance: IsolatedInstance, w: string, change: (features: string[]) => string[]): Promise<void> {
  const current = WorkspaceResponse.parse(await (await instance.api(`/api/w/${w}/settings`)).json()).workspace.settings;
  const res = await instance.api(`/api/w/${w}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedVersion: current?.version, features: change(current?.features ?? []) }),
  });
  expect(res.status).toBe(200);
}

test.describe('T-022 O4: the template editor on areas and projects', () => {
  test('an area lists its templates with their rule and next dates; a new template on a project creates its occurrences in the task list', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const atex = await itemId(instance, w, SEED_ITEMS.atex);
    await open(page, instance, `/areas/${atex}`);
    const section = page.getByTestId('recurring-section');
    await expect(section.getByTestId('template-row')).toHaveCount(2);
    const inspection = section.getByTestId('template-row').filter({ hasText: SEED_RECURRING.inspection });
    await expect(inspection.getByTestId('template-rule')).toHaveText('first working day of the month, at 10:00, not on public holidays');
    // February 2026 starts on a Sunday, March too; April on a Wednesday.
    await expect(inspection.getByTestId('template-next')).toHaveText('Next: 2 Feb 2026, 2 Mar 2026, 1 Apr 2026');

    // A new template on Covec-linja: the 2nd Tuesday, 30 days ahead: 10.2.2026 is created at once.
    const covec = await itemId(instance, w, SEED_ITEMS.covec);
    await open(page, instance, `/projects/${covec}`);
    await page.getByTestId('template-add').click();
    const form = page.getByTestId('template-form');
    await form.getByTestId('template-title').fill('Varaosainventaario "Ö"');
    await form.getByTestId('template-ordinal').selectOption('2');
    await form.getByTestId('template-weekday').selectOption('TU');
    await form.getByTestId('template-lead').fill('30');
    await expect(form.getByTestId('template-preview')).toContainText('2026');
    await form.getByTestId('template-save').click();
    const row = page.getByTestId('template-row').filter({ hasText: 'Varaosainventaario' });
    await expect(row.getByTestId('template-rule')).toHaveText('2nd Tuesday of every month');
    await page.getByTestId('item-tab-tasks').click();
    const task = page.getByTestId('task-row').filter({ hasText: 'Varaosainventaario "Ö"' });
    await expect(task).toHaveCount(1);
    await task.getByTestId('task-row-title').click();
    await expect(page.getByTestId('task-occurrence')).toHaveText('Occurrence of a recurring task on 10 Feb 2026');
    // T-053: the editor is a modal dialog; it closes before the page is used again.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-dialog')).toBeHidden();

    // A raw rule the subset does not have cannot be saved.
    await page.getByTestId('template-add').click();
    await page.getByTestId('template-kind').selectOption('rrule');
    await page.getByTestId('template-title').fill('Tunneittain');
    await page.getByTestId('template-rrule').fill('FREQ=HOURLY');
    await expect(page.getByTestId('template-preview')).toHaveText(en['tasks.recurrence.error.rule']);
    await expect(page.getByTestId('template-save')).toBeDisabled();
    await page.getByTestId('template-cancel').click();

    // Deleted, the template leaves its task; it is in the trash.
    await row.getByTestId('template-delete').click();
    await expect(page.getByTestId('template-row').filter({ hasText: 'Varaosainventaario' })).toHaveCount(0);
    const tasks = TaskListResponse.parse(await (await instance.api(`/api/w/${w}/tasks?containerId=${covec}`)).json()).tasks;
    expect(tasks.filter((t) => t.title === 'Varaosainventaario "Ö"').map((t) => t.occurrenceDate)).toEqual(['2026-02-10']);
  });
});

test.describe('T-022 O1: blockers in the task editor', () => {
  // The refused cycle is a 409 answer, which the browser logs.
  test.use({ expectedConsoleErrors: /the server responded with a status of 409/ });

  test('a blocker is added by its title and the row shows "Blocked"; completing the blocker shows "Now unblocked"; a cycle is refused with text', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const factory = await itemId(instance, w, SEED_ITEMS.factoryIt);
    await open(page, instance, `/areas/${factory}`);
    await page.getByTestId('item-tab-tasks').click();
    // The seeded dependency: the blocker is done, so the task is now unblocked.
    const backups = page.getByTestId('task-row').filter({ hasText: SEED_TASKS.backups });
    await expect(backups.getByTestId('task-row-dependency')).toHaveText(en['tasks.dependencies.badge.unblocked']);
    await backups.getByTestId('task-row-title').click();
    const section = page.getByTestId('task-dependencies');
    await expect(section.getByTestId('dependency-row')).toHaveText([new RegExp(SEED_TASKS.report)]);

    // A new blocker by its title.
    await section.getByTestId('dependency-search').fill('Tilaa vara');
    await section.getByTestId('dependency-search-go').click();
    await section.getByTestId('dependency-candidate').filter({ hasText: SEED_TASKS.order }).click();
    await expect(section.getByTestId('task-blockers').getByTestId('dependency-row')).toHaveCount(2);
    await expect(backups.getByTestId('task-row-dependency')).toHaveText(en['tasks.dependencies.badge.blocked']);

    // The other way round would be a cycle: open the blocker and try to make it wait for this task.
    await section.getByTestId('task-blockers').getByTestId('dependency-row').filter({ hasText: SEED_TASKS.order }).getByRole('button', { name: SEED_TASKS.order, exact: true }).click();
    const blockerSection = page.getByTestId('task-dependencies');
    await expect(blockerSection.getByTestId('task-blocking').getByTestId('dependency-row')).toHaveText([new RegExp(SEED_TASKS.backups)]);
    await blockerSection.getByTestId('dependency-search').fill(SEED_TASKS.backups);
    await blockerSection.getByTestId('dependency-search-go').click();
    await blockerSection.getByTestId('dependency-candidate').filter({ hasText: SEED_TASKS.backups }).click();
    await expect(blockerSection.getByTestId('dependency-error')).toHaveText(en['tasks.dependencies.error.cycle']);

    // The blocker done: the row says "Now unblocked" again.
    const order = TaskListResponse.parse(await (await instance.api(`/api/w/${w}/find-tasks?q=${encodeURIComponent(SEED_TASKS.order)}`)).json()).tasks[0];
    if (!order) throw new Error('seed: order');
    const res = await instance.api(`/api/w/${w}/tasks/${order.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: order.version, status: 'done' }),
    });
    expect(res.status).toBe(200);
    await expect(backups.getByTestId('task-row-dependency')).toHaveText(en['tasks.dependencies.badge.unblocked']);
  });

  test('with both features off there is no template section, no blocker section and no badge', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await setFeatures(instance, w, (f) => f.filter((x) => x !== 'task-dependencies' && x !== 'recurring-tasks'));
    const factory = await itemId(instance, w, SEED_ITEMS.factoryIt);
    await open(page, instance, `/areas/${factory}`);
    await expect(page.getByTestId('item-page')).toBeVisible();
    await expect(page.getByTestId('recurring-section')).toHaveCount(0);
    await page.getByTestId('item-tab-tasks').click();
    const backups = page.getByTestId('task-row').filter({ hasText: SEED_TASKS.backups });
    await expect(backups).toBeVisible();
    await expect(backups.getByTestId('task-row-dependency')).toHaveCount(0);
    await backups.getByTestId('task-row-title').click();
    await expect(page.getByTestId('task-edit-form')).toBeVisible();
    await expect(page.getByTestId('task-dependencies')).toHaveCount(0);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`recurring tasks and blockers in the ${scheme} theme (spec § 6.2, § 12.5 "Themes")`, () => {
    test.use({ colorScheme: scheme });

    test(`the template section and editor, the badges and the blocker section: contrast at least 4.5:1, only token colours (${scheme})`, async ({ page, instance }) => {
      const w = await workspaceId(instance);
      const check = async (what: string) => {
        await page.mouse.move(0, 0);
        await expect.poll(async () => (await audit(page)).hardCoded, { message: `${what}: colours outside the tokens` }).toEqual([]);
        const result = await audit(page);
        expect(result.lowContrast, `${what}: low contrast`).toEqual([]);
      };
      await open(page, instance, `/areas/${await itemId(instance, w, SEED_ITEMS.atex)}`);
      await expect(page.getByTestId('template-row')).toHaveCount(2);
      await page.getByTestId('template-add').click();
      await expect(page.getByTestId('template-form')).toBeVisible();
      await check('templates');
      await open(page, instance, `/areas/${await itemId(instance, w, SEED_ITEMS.factoryIt)}`);
      await page.getByTestId('item-tab-tasks').click();
      const backups = page.getByTestId('task-row').filter({ hasText: SEED_TASKS.backups });
      await expect(backups.getByTestId('task-row-dependency')).toBeVisible();
      await backups.getByTestId('task-row-title').click();
      await expect(page.getByTestId('task-dependencies')).toBeVisible();
      await check('blockers');
    });
  });
}
