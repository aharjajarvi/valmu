// The Overview, the sidebar "Needs attention" list and the roll-up badges end to end (task T-021;
// spec UC18, UC30, § 6 "Overview", § 7). C3: each counter equals the number of rows in the list it
// opens. C4: a collapsed folder shows the number of flagged projects inside it as text; trap T1: the
// tests read the reason and the level by role and text, never by colour. The server clock is the
// test kit's (2026-01-15 09:00 UTC, Helsinki); the data of each test is made through the API first.
import type { Page } from '@playwright/test';
import { type Task, TaskResponse, TreeResponse, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_FOLDERS, SEED_ITEMS, SEED_SITE_TASKS, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp } from './shell-helpers.ts';

const en = MESSAGES.en;

interface Seeded {
  w: string;
  inbox: string;
  item(name: string): string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  return {
    w,
    inbox: tree.inbox.id,
    item: (name) => {
      const id = tree.items.find((i) => i.name === name)?.id;
      if (!id) throw new Error(`seed: ${name}`);
      return id;
    },
  };
}

async function createTask(instance: IsolatedInstance, s: Seeded, body: Record<string, unknown>): Promise<Task> {
  const res = await instance.api(`/api/w/${s.w}/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, await res.clone().text()).toBe(201);
  return TaskResponse.parse(await res.json()).task;
}

async function setFeatures(instance: IsolatedInstance, s: Seeded, change: (features: string[]) => string[]): Promise<void> {
  const current = WorkspaceResponse.parse(await (await instance.api(`/api/w/${s.w}/settings`)).json()).workspace.settings;
  const res = await instance.api(`/api/w/${s.w}/settings`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedVersion: current?.version, features: change([...(current?.features ?? [])]) }),
  });
  expect(res.status).toBe(200);
}

/**
 * Data with every signal: Covec-linja (Tehdas › Linjat) gets two overdue tasks, so it is red; the
 * area ATEX (top level) gets a task due today, so it is amber; Energiamittaus stays quiet.
 */
async function withSignals(instance: IsolatedInstance): Promise<Seeded> {
  const s = await seeded(instance);
  await createTask(instance, s, { containerId: s.item(SEED_ITEMS.covec), title: 'Myöhässä A', dueDate: '2026-01-12' });
  await createTask(instance, s, { containerId: s.item(SEED_ITEMS.covec), title: 'Myöhässä B', dueDate: '2026-01-14', priority: 2 });
  await createTask(instance, s, { containerId: s.item(SEED_ITEMS.atex), title: 'Tänään ATEX', dueDate: '2026-01-15' });
  await createTask(instance, s, { containerId: s.inbox, title: 'Viikon sisällä', dueDate: '2026-01-20' });
  return s;
}

const counter = (page: Page, id: string) => page.getByTestId(`counter-${id}`);
const counterValue = async (page: Page, id: string) => Number(await counter(page, id).getByTestId('counter-value').textContent());

test.describe('C3: each counter equals the number of rows in the list it opens', () => {
  test('overdue, due today, due within 7 days, waiting, Inbox and projects needing attention', async ({ page, instance }) => {
    const s = await withSignals(instance);
    await openApp(page, instance, '/');
    await expect(page.getByTestId('overview-screen')).toBeVisible();
    await expect(counter(page, 'overdue').getByTestId('counter-value')).toHaveText('2');
    const expected: Record<string, number> = { overdue: 2, dueToday: 1, dueSoon: 3, waiting: 1, inbox: 3 };
    for (const [id, n] of Object.entries(expected)) {
      expect(await counterValue(page, id), id).toBe(n);
      await counter(page, id).click();
      await expect(counter(page, id)).toHaveAttribute('aria-pressed', 'true');
      if (n === 0) await expect(page.getByTestId('counter-list-empty')).toBeVisible();
      await expect(page.getByTestId('counter-list-row'), id).toHaveCount(n);
    }
    // A second click closes the list.
    await counter(page, 'inbox').click();
    await expect(page.getByTestId('counter-panel')).toHaveCount(0);

    // "Projects need attention" opens the table's view "needs attention".
    await page.getByTestId('project-view-urgency').click();
    await counter(page, 'flagged').click();
    await expect(page.getByTestId('project-table')).toHaveAttribute('data-view', 'attention');
    await expect(page.getByTestId('project-table')).toBeFocused();
    expect(await counterValue(page, 'flagged')).toBe(2);
    await expect(page.getByTestId('project-row')).toHaveCount(2);

    // Live: a task made elsewhere moves the counter and its list.
    await createTask(instance, s, { containerId: s.item(SEED_ITEMS.energy), title: 'Myöhässä C', dueDate: '2026-01-02' });
    await expect(counter(page, 'overdue').getByTestId('counter-value')).toHaveText('3');
    await counter(page, 'overdue').click();
    await expect(page.getByTestId('counter-list-title')).toHaveText(['Myöhässä C', 'Myöhässä A', 'Myöhässä B']);
    expect(await counterValue(page, 'flagged')).toBe(3);
    await expect(page.getByTestId('project-row')).toHaveCount(3);
  });

  test('Next 5 shows each task with its reason as text; the project table has three views; g o returns', async ({ page, instance }) => {
    await withSignals(instance);
    await openApp(page, instance, '/tasks');
    await page.keyboard.press('g');
    await page.keyboard.press('o');
    await expect(page).toHaveURL(/\/$/);
    const next = page.getByTestId('overview-next');
    await expect(next.getByRole('heading', { name: en['overview.next.title'] })).toBeVisible();
    await expect(next.getByTestId('next-title')).toHaveText(['Myöhässä A', 'Myöhässä B', 'Tänään ATEX', SEED_TASKS.call, 'Viikon sisällä']);
    await expect(next.getByTestId('next-reason')).toHaveText([
      'Overdue by 3 days',
      en['overview.reason.overdueOne'],
      en['overview.reason.dueToday'],
      en['overview.reason.dueTomorrow'],
      'Due in 5 days',
    ]);
    // A title opens the task editor.
    await next.getByTestId('next-title').first().click();
    await expect(page.getByTestId('task-title')).toHaveValue('Myöhässä A');
    await page.keyboard.press('Escape');

    // The table: needs attention (ranked: red first), all by folder, all by urgency.
    const table = page.getByTestId('project-table');
    await expect(table.getByTestId('project-row-name')).toHaveText([SEED_ITEMS.covec, SEED_ITEMS.atex]);
    await expect(table.getByTestId('project-row').first().getByRole('img', { name: en['attention.level.red'] })).toBeVisible();
    await expect(table.getByTestId('project-row-signal').first()).toHaveText('Overdue tasks: 2');
    await expect(table.getByTestId('project-row-signal').nth(1)).toHaveText('Due today: 1');
    await page.getByTestId('project-view-urgency').click();
    await expect(table.getByTestId('project-row')).toHaveCount(5);
    await expect(table.getByTestId('project-row-name').first()).toHaveText(SEED_ITEMS.covec);
    await page.getByTestId('project-view-folder').click();
    await expect(table.getByTestId('project-folder-row').first()).toContainText(SEED_FOLDERS.factory);
    await expect(table.getByTestId('project-folder-row').first()).toContainText('1 need attention · 2 late tasks');
    // At the top level the flagged area comes before the quiet project.
    const names = await table.getByTestId('project-row-name').allTextContents();
    expect(names.indexOf(SEED_ITEMS.atex)).toBeLessThan(names.indexOf(SEED_ITEMS.energy));
  });
});

test.describe('C4: the sidebar list "Needs attention", flagged items first in the tree, roll-up badges', () => {
  test('the list names each flagged item with its main reason; a collapsed folder reports its flagged items as text', async ({ page, instance }) => {
    await withSignals(instance);
    await openApp(page, instance, '/tasks');
    const sidebar = page.getByTestId('sidebar');
    const attention = sidebar.getByRole('region', { name: en['attention.title'] });
    await expect(attention.getByTestId('needs-attention-item')).toHaveCount(2);
    const first = attention.getByRole('link', { name: new RegExp(SEED_ITEMS.covec) });
    await expect(first).toContainText('Overdue tasks: 2');
    await expect(first.getByRole('img', { name: en['attention.level.red'] })).toBeVisible();
    await expect(attention.getByRole('link', { name: new RegExp(SEED_ITEMS.atex) })).toContainText('Due today: 1');
    await expect(attention.getByRole('link', { name: new RegExp(SEED_ITEMS.atex) }).getByRole('img', { name: en['attention.level.amber'] })).toBeVisible();

    // The folder Tehdas holds Linjat › Covec-linja: collapsed, it still says so in text.
    const tree = sidebar.getByTestId('folder-tree');
    // T-046: a folder row's name starts with its type icon's name.
    const factory = tree.getByRole('button', { name: new RegExp(`^${en['item.type.folder']} ${SEED_FOLDERS.factory}`) });
    await expect(factory).toHaveAttribute('aria-expanded', 'true');
    await factory.click();
    await expect(factory).toHaveAttribute('aria-expanded', 'false');
    await expect(tree.getByRole('link', { name: new RegExp(SEED_ITEMS.covec) })).toHaveCount(0);
    await expect(factory.getByTestId('folder-badge')).toHaveText('2 late · 1 flagged');
    // The folder Toiminimi has nothing flagged: no badge.
    await expect(tree.getByRole('button', { name: new RegExp(`^${en['item.type.folder']} ${SEED_FOLDERS.business}`) }).getByTestId('folder-badge')).toHaveCount(0);

    // At the top level the flagged area ATEX sorts before Energiamittaus, which was created first.
    const items = await tree.getByTestId('tree-item').allTextContents();
    const at = (name: string) => items.findIndex((t) => t.includes(name));
    expect(at(SEED_ITEMS.atex)).toBeLessThan(at('Energiamittaus'));

    // The list's length is a setting (default six): with one, the rest is "show all".
    const s = await seeded(instance);
    const current = (await (await instance.api(`/api/w/${s.w}/attention-settings`)).json()) as { settings: { version: number } };
    const res = await instance.api(`/api/w/${s.w}/attention-settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: current.settings.version, attentionListSize: 1 }),
    });
    expect(res.status).toBe(200);
    await expect(attention.getByTestId('needs-attention-item')).toHaveCount(1);
    await attention.getByRole('link', { name: 'Show all 2 on the Overview' }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test('with nothing flagged the list says so', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    await expect(page.getByTestId('needs-attention-none')).toHaveText(en['attention.none']);
    await expect(page.getByTestId('folder-badge')).toHaveCount(0);
    await expect(page.getByTestId('overview-projects-empty')).toHaveText(en['overview.projects.none']);
  });
});

test.describe('O3 and O5: widgets, settings and the priority-1 warning, each behind its feature', () => {
  test('the site widget lists the open tasks that need presence; it is gone while sites is off', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    const widget = page.getByTestId('overview-sites');
    await expect(widget.getByTestId('overview-site-name')).toHaveText(['Pohjala']);
    await expect(widget.getByTestId('overview-site-tasks-title')).toHaveText([SEED_SITE_TASKS.meter]);
    await setFeatures(instance, await seeded(instance), (f) => f.filter((k) => k !== 'sites'));
    await page.reload();
    await expect(page.getByTestId('waiting-tasks')).toBeVisible();
    await expect(page.getByTestId('overview-sites')).toHaveCount(0);
  });

  test('the fourth priority-1 task warns on the project page; the limit is a setting; weekly-review off hides both', async ({ page, instance }) => {
    const s = await seeded(instance);
    const covec = s.item(SEED_ITEMS.covec);
    // Koeajo is the first priority-1 task of Covec-linja; two more keep it at the limit.
    for (const n of [2, 3]) await createTask(instance, s, { containerId: covec, title: `P1 nro ${n}`, priority: 1 });
    await openApp(page, instance, `/projects/${covec}`);
    await page.getByRole('tab', { name: en['project.tab.tasks'] }).click();
    await expect(page.getByTestId('task-list')).toBeVisible();
    await expect(page.getByTestId('priority-limit-warning')).toHaveCount(0);
    await createTask(instance, s, { containerId: covec, title: 'P1 nro 4', priority: 1 });
    await expect(page.getByRole('status').filter({ hasText: 'This item has 4 open priority-1 tasks; the limit is 3.' })).toBeVisible();

    // Settings: the limit 4, then the warning is gone.
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-attention').click();
    const section = page.getByRole('region', { name: en['settings.section.attention'] });
    await section.getByLabel(en['overview.settings.priorityOneLimit']).fill('4');
    await section.getByRole('button', { name: en['settings.save'] }).click();
    await expect(section.getByRole('status')).toHaveText(en['overview.settings.saved']);
    await page.goto(`/projects/${covec}`);
    await page.getByRole('tab', { name: en['project.tab.tasks'] }).click();
    await expect(page.getByTestId('task-list')).toBeVisible();
    await expect(page.getByTestId('priority-limit-warning')).toHaveCount(0);

    // weekly-review off: no limit and no staleness field in Settings, no stale widget on the Overview.
    await setFeatures(instance, s, (f) => f.filter((k) => k !== 'weekly-review'));
    await page.goto('/settings/attention');
    await expect(section.getByLabel(en['overview.settings.waitingNudgeDays'])).toBeVisible();
    await expect(section.getByLabel(en['overview.settings.priorityOneLimit'])).toHaveCount(0);
    await expect(section.getByLabel(en['overview.settings.staleDays'])).toHaveCount(0);
    await page.goto('/');
    await expect(page.getByTestId('waiting-tasks')).toBeVisible();
    await expect(page.getByTestId('overview-stale')).toHaveCount(0);
  });

  test('a threshold changed in Settings changes what the Overview takes as due soon', async ({ page, instance }) => {
    const s = await seeded(instance);
    await createTask(instance, s, { containerId: s.inbox, title: 'Kymmenen päivää', dueDate: '2026-01-25' });
    await openApp(page, instance, '/');
    expect(await counterValue(page, 'dueSoon')).toBe(1);
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-attention').click();
    const section = page.getByRole('region', { name: en['settings.section.attention'] });
    await section.getByLabel(en['overview.settings.dueSoonDays']).fill('10');
    await section.getByRole('button', { name: en['settings.save'] }).click();
    await expect(section.getByRole('status')).toHaveText(en['overview.settings.saved']);
    await page.keyboard.press('g');
    await page.keyboard.press('o');
    await expect(counter(page, 'dueSoon')).toContainText('Due within 10 days');
    expect(await counterValue(page, 'dueSoon')).toBe(2);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the Overview with every signal in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
    await withSignals(instance);
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, instance, '/');
    await expect(page.getByTestId('project-row')).toHaveCount(2);
    await expect(page.getByTestId('needs-attention-item')).toHaveCount(2);
    await counter(page, 'overdue').click();
    await page.getByTestId('project-view-folder').click();
    await expect(page.getByTestId('project-folder-row').first()).toBeVisible();
    const result = await audit(page);
    expect(result.lowContrast, 'low contrast').toEqual([]);
    expect(result.hardCoded, 'colours outside the tokens').toEqual([]);
  });
}
