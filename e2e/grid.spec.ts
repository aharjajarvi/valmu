// The Tasks screen end to end (task T-019 C1, C3, C4, C6; spec § 6 "Tasks", UC24 tags, UC26 saved
// views, § 6.1 "Lists and grid" shortcuts, § 12.5 "Saved views", "Tags, subtasks, ordering",
// "End-to-end: Keyboard-only run of … task grid", "Themes", "Feature toggles"), and `%tag` in capture
// (the row of T-012 that D-037 left to T-019). The seed (`SEED_TAGS`, `SEED_VIEWS`): tags `kiire`,
// `turvallisuus`, `odottaa budjettia ä`; the five built-in views; a pinned view of Covec-linja with
// the tag `kiire` grouped by owner; a view whose filter names the project in the trash.
import type { Page } from '@playwright/test';
import {
  BUILTIN_VIEW_KEYS,
  GridTasksResponse,
  type Task,
  TagsResponse,
  TreeResponse,
  ViewsResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_PEOPLE, SEED_SITE_TASKS, SEED_SITES, SEED_TAGS, SEED_TASKS, SEED_VIEWS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, closeEditor, lateAnswers, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const fi = MESSAGES.fi;

async function workspaceId(instance: IsolatedInstance): Promise<string> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  return w;
}

const gridTasks = async (instance: IsolatedInstance, w: string): Promise<Task[]> =>
  GridTasksResponse.parse(await (await instance.api(`/api/w/${w}/grid/tasks`)).json()).tasks;
const tagsOf = async (instance: IsolatedInstance, w: string) => TagsResponse.parse(await (await instance.api(`/api/w/${w}/tags`)).json());
const viewsOf = async (instance: IsolatedInstance, w: string) => ViewsResponse.parse(await (await instance.api(`/api/w/${w}/views`)).json()).views;

/** The Tasks screen (or `path`) in English on the workspace with every feature, at the seed's day. */
async function openGrid(page: Page, instance: IsolatedInstance, path = '/tasks', language: 'en' | 'fi' = 'en'): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 1200 });
  await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
  await openShell(page, instance, path);
  await setLanguage(page, language);
  if (path.startsWith('/tasks')) await expect(page.getByTestId('grid-title').first()).toBeVisible();
}

/**
 * The values of `testId` in the grid's rows, top to bottom. AG Grid places its row elements by their
 * `row-index` and does not reorder them in the document after a sort, so the index decides.
 */
function inRowOrder(page: Page, testId: string, read: 'text' | 'task-id'): Promise<string[]> {
  return page.getByTestId(testId).evaluateAll(
    (els, how) =>
      els
        .map((e) => ({ at: Number(e.closest('[row-index]')?.getAttribute('row-index') ?? -1), value: how === 'text' ? (e.textContent ?? '') : (e.getAttribute('data-task-id') ?? '') }))
        .sort((a, b) => a.at - b.at)
        .map((x) => x.value),
    read,
  );
}
/** The task IDs of the grid's rows, top to bottom. */
const rowIds = (page: Page) => inRowOrder(page, 'grid-title', 'task-id');
const rowTitles = (page: Page) => inRowOrder(page, 'grid-title', 'text');
const groupNames = (page: Page) => inRowOrder(page, 'grid-group-name', 'text');
/** Holds the first answers to these GET paths (`/api/w/<id><path>`) until all of them are there, then gives them to the page in the order of `paths`. */
async function answersTogether(page: Page, paths: readonly string[]): Promise<void> {
  const held = new Map<string, () => Promise<void>>();
  let released = false;
  await page.route(
    (url) => paths.some((p) => /^\/api\/w\/[^/]+(\/.*)$/.exec(url.pathname)?.[1] === p),
    async (route) => {
      const path = paths.find((p) => new URL(route.request().url()).pathname.endsWith(p));
      if (released || path === undefined || route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      held.set(path, () => route.fulfill({ response }));
      if (held.size < paths.length) return;
      released = true;
      await Promise.all(paths.map((p) => held.get(p)?.()));
    },
  );
}
const header = (page: Page, name: string) => page.locator('.ag-header-cell').filter({ hasText: name });

test.describe('C1: the grid sorts, filters and groups by project, owner and site; an inline edit is saved', () => {
  test('sort by a header, both ways; group by project, owner and site; filter by project, owner, site, status and tag', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const tasks = await gridTasks(instance, w);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    await openGrid(page, instance);
    await expect(page.getByTestId('grid-title')).toHaveCount(tasks.length);
    await expect(page.getByTestId('grid-count')).toHaveText(`${tasks.length} of ${tasks.length} tasks`);

    // Sort by due date: ascending, the tasks without a date last; a second click: descending, still last.
    const due = async () => (await rowIds(page)).map((id) => byId.get(id)?.dueDate ?? null);
    const dated = tasks.flatMap((t) => (t.dueDate ? [t.dueDate] : [])).sort();
    const undated = tasks.filter((t) => t.dueDate === null).map(() => null);
    expect(dated.length).toBeGreaterThan(1);
    await header(page, en['grid.column.due']).click();
    await expect.poll(due).toEqual([...dated, ...undated]);
    await header(page, en['grid.column.due']).click();
    await expect.poll(due).toEqual([...[...dated].reverse(), ...undated]);
    await expect(page.getByTestId('view-dirty')).toBeVisible();

    // Group by project or area: the Inbox first, then the names; each header counts its tasks.
    await page.getByTestId('grid-group').selectOption('container');
    await expect.poll(() => groupNames(page)).toEqual(['Inbox', SEED_ITEMS.atex, SEED_ITEMS.covec, SEED_ITEMS.energy, SEED_ITEMS.heating, SEED_ITEMS.factoryIt]);
    const inboxCount = tasks.filter((t) => t.containerId === tasks.find((x) => x.title === SEED_TASKS.call)?.containerId).length;
    await expect(page.getByTestId('grid-group-count').first()).toHaveText(`(${inboxCount})`);
    // Group by owner: "No owner" last.
    await page.getByTestId('grid-group').selectOption('owner');
    await expect.poll(async () => (await groupNames(page)).at(-1)).toBe(en['grid.group.noOwner']);
    expect(await groupNames(page)).toContain(SEED_PEOPLE.me);
    // Group by site: the open tasks of Pohjala are in two projects (T-013 trap T1), each once.
    await page.getByTestId('grid-group').selectOption('site');
    await expect.poll(() => groupNames(page)).toEqual([SEED_SITES.second, SEED_SITES.main, SEED_SITES.archived, en['grid.group.noSite']]);
    await page.getByTestId('grid-group').selectOption('none');

    // Filters: a site chip, then the owner, a project, a status and a tag; "clear" brings every task back.
    await page.getByTestId('grid-filter-site').filter({ hasText: SEED_SITES.main }).click();
    await expect.poll(async () => (await rowTitles(page)).sort()).toEqual([SEED_SITE_TASKS.meter, SEED_TASKS.install, SEED_SITE_TASKS.dropped].sort());
    await page.getByTestId('grid-filter-clear').click();
    await page.getByTestId('grid-filter-owner').selectOption('me');
    const me = tasks.filter((t) => t.ownerPersonId !== null && t.title !== SEED_TASKS.backups);
    await expect(page.getByTestId('grid-title')).toHaveCount(me.length);
    await page.getByTestId('grid-filter-container').selectOption({ label: SEED_ITEMS.covec });
    await page.getByTestId('grid-filter-status-todo').click();
    const covecTodo = tasks.filter((t) => t.status === 'todo' && t.ownerPersonId !== null && byId.get(t.id)?.containerId === tasks.find((x) => x.title === SEED_TASKS.install)?.containerId);
    await expect.poll(async () => (await rowIds(page)).sort()).toEqual(covecTodo.map((t) => t.id).sort());
    await page.getByTestId('grid-filter-clear').click();
    await page.getByTestId('grid-filter-tag').filter({ hasText: SEED_TAGS.safety }).click();
    await expect.poll(async () => (await rowTitles(page)).sort()).toEqual([SEED_TASKS.install, SEED_TASKS.waiting].sort());
    await page.getByTestId('grid-filter-clear').click();
    await expect(page.getByTestId('grid-title')).toHaveCount(tasks.length);
  });

  test('an inline edit of the title is saved, one version; a one-key priority too', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openGrid(page, instance);
    await page.getByTestId('grid-filter-text').fill('Tilaa');
    await expect(page.getByTestId('grid-title')).toHaveText([SEED_TASKS.order]);
    const [id] = await rowIds(page);
    const before = (await gridTasks(instance, w)).find((t) => t.id === id);
    // `j` from outside the grid focuses the first task; F2 edits its title in place (spec § 6.1).
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('j');
    await page.keyboard.press('F2');
    const editorInput = page.locator('.ag-cell-inline-editing input');
    await expect(editorInput).toBeVisible();
    await editorInput.fill('Tilaa varaosat ja tiivisteet');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await gridTasks(instance, w)).find((t) => t.id === id)?.title).toBe('Tilaa varaosat ja tiivisteet');
    await page.getByTestId('grid-filter-text').fill('tiivisteet');
    await expect(page.getByTestId('grid-title')).toHaveText(['Tilaa varaosat ja tiivisteet']);
    const after = (await gridTasks(instance, w)).find((t) => t.id === id);
    expect(after?.version).toBe((before?.version ?? 0) + 1);
    // Back in the grid (a click on the row's status cell), `2` sets the priority.
    await page.locator('.ag-cell[col-id="status"]').first().click();
    await page.keyboard.press('2');
    await expect.poll(async () => (await gridTasks(instance, w)).find((t) => t.id === id)?.priority).toBe(2);
  });
});

test.describe('T-058: the "Project or area" and "Owner" cells show names', () => {
  const cell = (page: Page, taskId: string, column: string) =>
    page.locator('.ag-row').filter({ has: page.locator(`[data-testid="grid-title"][data-task-id="${taskId}"]`) }).locator(`.ag-cell[col-id="${column}"]`);

  // AG Grid creates its cells first and React draws them a moment later: names that arrive in between
  // must not be lost. The answers are held until all are there and then given in this order.
  for (const [what, order] of [
    ['as they arrive', null],
    ['the tasks, then at once the tree and the people', ['/grid/tasks', '/tree', '/people']],
    ['the tree and the people, then at once the tasks', ['/tree', '/people', '/grid/tasks']],
  ] as const) {
    test(`a task in a project, one in the Inbox and one without an owner; answers: ${what}`, async ({ page, instance }) => {
      const w = await workspaceId(instance);
      const tasks = await gridTasks(instance, w);
      const find = (title: string): Task => {
        const task = tasks.find((x) => x.title === title);
        if (!task) throw new Error(`seed: ${title}`);
        return task;
      };
      const inProject = find(SEED_TASKS.install);
      const inArea = find(SEED_TASKS.backups);
      const inInbox = find(SEED_TASKS.call);
      const noOwner = find(SEED_SITE_TASKS.meter);
      expect(noOwner.ownerPersonId).toBeNull();
      if (order) await answersTogether(page, order);
      await openGrid(page, instance);
      await expect(page.getByTestId('grid-title')).toHaveCount(tasks.length);

      await expect(cell(page, inProject.id, 'container')).toHaveText(SEED_ITEMS.covec);
      await expect(cell(page, inProject.id, 'owner')).toHaveText(SEED_PEOPLE.me);
      await expect(cell(page, inArea.id, 'container')).toHaveText(SEED_ITEMS.factoryIt);
      await expect(cell(page, inArea.id, 'owner')).toHaveText(SEED_PEOPLE.supplierContact);
      await expect(cell(page, inInbox.id, 'container')).toHaveText(en['nav.inbox']);
      await expect(cell(page, inInbox.id, 'owner')).toHaveText(SEED_PEOPLE.me);
      // Read last: the owners above are drawn, so this one is empty because the task has none.
      await expect(cell(page, noOwner.id, 'container')).toHaveText(SEED_ITEMS.energy);
      await expect(cell(page, noOwner.id, 'owner')).toHaveText('');
    });
  }
});

test.describe('T-064: the "Site" and "Waiting" cells show names', () => {
  const cell = (page: Page, taskId: string, column: string) =>
    page.locator('.ag-row').filter({ has: page.locator(`[data-testid="grid-title"][data-task-id="${taskId}"]`) }).locator(`.ag-cell[col-id="${column}"]`);
  const find = (tasks: readonly Task[], title: string): Task => {
    const task = tasks.find((x) => x.title === title);
    if (!task) throw new Error(`seed: ${title}`);
    return task;
  };

  // The race of T-058: names that arrive after AG Grid created a cell and before React draws it.
  for (const [what, order] of [
    ['as they arrive', null],
    ['the tasks, then at once the sites', ['/grid/tasks', '/sites/all']],
    ['the sites, then at once the tasks', ['/sites/all', '/grid/tasks']],
  ] as const) {
    test(`the site of a task, and none for a task without one; answers: ${what}`, async ({ page, instance }) => {
      const tasks = await gridTasks(instance, await workspaceId(instance));
      const noSite = find(tasks, SEED_TASKS.waiting);
      expect(noSite.siteId).toBeNull();
      if (order) await answersTogether(page, order);
      await openGrid(page, instance);
      await expect(page.getByTestId('grid-title')).toHaveCount(tasks.length);

      await expect(cell(page, find(tasks, SEED_SITE_TASKS.meter).id, 'site')).toHaveText(SEED_SITES.main);
      await expect(cell(page, find(tasks, SEED_SITE_TASKS.readings).id, 'site')).toHaveText(SEED_SITES.second);
      // Read last: the sites above are drawn, so this one is empty because the task has none.
      await expect(cell(page, noSite.id, 'site')).toHaveText('');
    });
  }

  for (const [what, order] of [
    ['as they arrive', null],
    ['the tasks, then at once the people', ['/grid/tasks', '/people']],
    ['the people, then at once the tasks', ['/people', '/grid/tasks']],
  ] as const) {
    test(`whom a waiting task waits on, in the view that shows the column from the start; answers: ${what}`, async ({ page, instance }) => {
      const w = await workspaceId(instance);
      const waiting = find(await gridTasks(instance, w), SEED_TASKS.waiting);
      const view = (await viewsOf(instance, w)).find((v) => v.builtinKey === 'waiting');
      if (!view) throw new Error('seed: the view of waiting tasks');
      if (order) await answersTogether(page, order);
      await openGrid(page, instance, `/tasks/views/${view.id}`);

      await expect(cell(page, waiting.id, 'waiting')).toHaveText(new RegExp(`^${SEED_PEOPLE.supplierContact} since \\S+`));
    });
  }
});

test.describe('C3: a saved view reopens with the same filters, sort, grouping and columns after a reload', () => {
  test('save as a new view, reload its address, and the setup and the rows are the same', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openGrid(page, instance);
    await page.getByTestId('grid-filter-status-todo').click();
    await page.getByTestId('grid-filter-status-doing').click();
    await page.getByTestId('grid-filter-due').selectOption('none');
    await page.getByTestId('grid-group').selectOption('container');
    await page.getByTestId('grid-mode').selectOption('tree');
    await page.getByTestId('grid-columns').locator('summary').click();
    await page.getByTestId('grid-column-tags').uncheck();
    await page.getByTestId('grid-column-start').check();
    await page.getByTestId('grid-columns').locator('summary').click();
    await header(page, en['grid.column.priority']).click();
    const ids = await rowIds(page);
    const groups = await groupNames(page);
    expect(ids.length).toBeGreaterThan(2);

    await page.getByTestId('view-save-as').click();
    await page.getByTestId('view-name-input').fill('Ilman päivää "Ö"');
    await page.getByTestId('view-name-ok').click();
    await expect(page).toHaveURL(/\/tasks\/views\/[0-9A-Z]{26}$/);
    await expect(page.getByTestId('view-current')).toHaveText('Ilman päivää "Ö"');
    await expect(page.getByTestId('view-dirty')).toHaveCount(0);
    const saved = (await viewsOf(instance, w)).find((v) => v.name === 'Ilman päivää "Ö"');
    expect(saved?.definition).toMatchObject({ filters: { statuses: ['todo', 'doing'], due: 'none' }, group: 'container', mode: 'tree', sort: [{ column: 'priority', dir: 'asc' }] });
    expect(saved?.definition.columns.find((c) => c.id === 'tags')).toEqual({ id: 'tags', hidden: true });

    await page.reload();
    await expect(page.getByTestId('grid-title').first()).toBeVisible();
    await expect(page.getByTestId('view-current')).toHaveText('Ilman päivää "Ö"');
    await expect(page.getByTestId('view-dirty')).toHaveCount(0);
    await expect(page.getByTestId('grid-group')).toHaveValue('container');
    await expect(page.getByTestId('grid-mode')).toHaveValue('tree');
    await expect(page.getByTestId('grid-filter-due')).toHaveValue('none');
    await expect(page.getByTestId('grid-filter-status-todo')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('grid-filter-status-done')).toHaveAttribute('aria-pressed', 'false');
    await expect(header(page, en['grid.column.tags'])).toHaveCount(0);
    await expect(header(page, en['grid.column.start'])).toHaveCount(1);
    await expect(header(page, en['grid.column.priority'])).toHaveAttribute('aria-sort', 'ascending');
    await expect.poll(() => rowIds(page)).toEqual(ids);
    expect(await groupNames(page)).toEqual(groups);

    // Pinned to the sidebar, the view opens from there; renamed and deleted, it goes to the trash.
    await page.getByTestId('view-pin').click();
    await expect(page.getByTestId('pinned-view').filter({ hasText: 'Ilman päivää "Ö"' })).toBeVisible();
    await page.getByTestId('view-all').click();
    await page.getByTestId('pinned-view').filter({ hasText: 'Ilman päivää "Ö"' }).click();
    await expect(page.getByTestId('view-current')).toHaveText('Ilman päivää "Ö"');
    await page.getByTestId('view-rename').click();
    await page.getByTestId('view-name-input').fill('Uusi nimi');
    await page.getByTestId('view-name-ok').click();
    await expect(page.getByTestId('view-current')).toHaveText('Uusi nimi');
    await page.getByTestId('view-delete').click();
    await expect(page).toHaveURL(/\/tasks$/);
    await expect(page.getByTestId('view-tab').filter({ hasText: 'Uusi nimi' })).toHaveCount(0);
  });
});

test.describe('C4: a view whose filter names a deleted project, tag or person shows a warning', () => {
  test('the seeded view naming the project in the trash warns; deleting the tag of another view makes it warn', async ({ page, instance }) => {
    await openGrid(page, instance);
    await page.getByTestId('view-tab').filter({ hasText: SEED_VIEWS.stale }).click();
    await expect(page.getByTestId('view-warning')).toBeVisible();
    await expect(page.getByTestId('view-warning-item')).toHaveAttribute('data-kind', 'container');
    // The filter still names the live project: its tasks are shown.
    await expect(page.getByTestId('grid-title').filter({ hasText: SEED_TASKS.install })).toHaveCount(1);
    await page.getByTestId('view-tab').filter({ hasText: SEED_VIEWS.covecUrgent }).click();
    await expect(page.getByTestId('view-warning')).toHaveCount(0);
    await expect.poll(() => groupNames(page)).toEqual([SEED_PEOPLE.me]);

    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-nav-tags').click();
    // T-047: delete is in the "more" menu of the row.
    await page.getByTestId('tag-row').filter({ hasText: SEED_TAGS.urgent }).getByTestId('tag-more').click();
    await page.getByTestId('tag-row').filter({ hasText: SEED_TAGS.urgent }).getByTestId('tag-delete').click();
    await expect(page.getByTestId('tag-row').filter({ hasText: SEED_TAGS.urgent })).toHaveCount(0);
    await page.getByTestId('pinned-view').filter({ hasText: SEED_VIEWS.covecUrgent }).click();
    await expect(page.getByTestId('view-warning-item')).toHaveAttribute('data-kind', 'tag');
    await expect(page.getByTestId('view-warning-item')).toHaveText('1 tag(s) deleted or missing');
  });
});

test.describe('trap T1: the built-in views are named in the UI language, not stored', () => {
  test('Finnish names, then the English names after switching the language; a renamed one keeps its name; reset brings the built-in name back', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const keys = { 'my-tasks': 'view.builtin.myTasks', waiting: 'view.builtin.waiting', overdue: 'view.builtin.overdue', inbox: 'view.builtin.inbox', 'this-week': 'view.builtin.thisWeek' } as const;
    await openGrid(page, instance, '/tasks', 'fi');
    const builtins = page.locator('[data-testid="view-tab"]:not([data-builtin=""])');
    await expect(builtins).toHaveText(BUILTIN_VIEW_KEYS.map((k) => fi[keys[k]]));
    await setLanguage(page, 'en');
    await expect(builtins).toHaveText(BUILTIN_VIEW_KEYS.map((k) => en[keys[k]]));
    // The names are not stored: the rows keep only their key.
    expect((await viewsOf(instance, w)).filter((v) => v.builtinKey !== null).map((v) => v.name)).toEqual([null, null, null, null, null]);

    // "My tasks" shows the open tasks of "me" (D-035); renamed, it keeps that name in both languages; reset gives the built-in one back.
    await builtins.first().click();
    await expect(page.getByTestId('view-current')).toHaveText(en['view.builtin.myTasks']);
    await expect(page.getByTestId('grid-title').filter({ hasText: SEED_TASKS.backups })).toHaveCount(0);
    await page.getByTestId('view-rename').click();
    await page.getByTestId('view-name-input').fill('Minun listani');
    await page.getByTestId('view-name-ok').click();
    await expect(builtins.first()).toHaveText('Minun listani');
    await setLanguage(page, 'fi');
    await expect(builtins.first()).toHaveText('Minun listani');
    await page.getByTestId('view-reset').click();
    await expect(builtins.first()).toHaveText(fi['view.builtin.myTasks']);
  });
});

test.describe('C6: keyboard-only run of the task grid (spec § 12.5 "End-to-end")', () => {
  test('g t, move with j and k, select with x and Shift+↓, set priority and done, open the editor, add a tag with l, edit a title with e', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openGrid(page, instance, '/');
    await page.keyboard.press('g');
    await page.keyboard.press('t');
    await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en['nav.tasks']);
    await expect(page.getByTestId('grid-title').first()).toBeVisible();
    const ids = await rowIds(page);
    const focusedRowId = () => page.evaluate(() => document.activeElement?.closest('[role="row"]')?.querySelector('[data-testid="grid-title"]')?.getAttribute('data-task-id') ?? null);

    await page.keyboard.press('j');
    await expect.poll(focusedRowId).toBe(ids[0]);
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    await page.keyboard.press('k');
    await expect.poll(focusedRowId).toBe(ids[1]);
    await page.keyboard.press('x');
    await expect(page.getByTestId('grid-bulk-count')).toHaveText('1 selected');
    await page.keyboard.press('Shift+ArrowDown');
    await expect(page.getByTestId('grid-bulk-count')).toHaveText('2 selected');
    await expect.poll(focusedRowId).toBe(ids[2]);
    await page.keyboard.press('x');
    await expect(page.getByTestId('grid-bulk-count')).toHaveText('1 selected');
    await page.keyboard.press('x');

    // One key per change, on the focused task (spec § 6.1).
    const id = ids[2] ?? '';
    await page.keyboard.press('3');
    await expect.poll(async () => (await gridTasks(instance, w)).find((t) => t.id === id)?.priority).toBe(3);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('task-editor').getByTestId('task-edit-form')).toHaveAttribute('data-task-id', id);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-dialog')).toBeHidden();
    // Esc closed the editor, and the keyboard is back on the row it was opened from.
    await expect.poll(focusedRowId).toBe(id);

    // `l`: the editor opens on the tag picker; a tag is chosen by typing and Enter.
    await page.keyboard.press('k');
    await page.keyboard.press('k');
    await expect.poll(focusedRowId).toBe(ids[0]);
    await page.keyboard.press('l');
    const picker = page.getByTestId('task-tags-picker-input');
    await expect(picker).toBeFocused();
    await page.keyboard.type('odottaa');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('task-tags-chip').filter({ hasText: SEED_TAGS.budget })).toBeVisible();
    const { tags, links } = await tagsOf(instance, w);
    const budget = tags.find((t) => t.name === SEED_TAGS.budget)?.id;
    expect(links.some((l) => l.entityId === ids[0] && l.tagId === budget)).toBe(true);
    // The first Esc closes the picker's list, the second the editor.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-dialog')).toBeHidden();
    await expect.poll(focusedRowId).toBe(ids[0]);

    // `e` edits the title in place; Enter saves it.
    await page.keyboard.press('e');
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Näppäimistöllä muutettu');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await gridTasks(instance, w)).find((t) => t.id === ids[0])?.title).toBe('Näppäimistöllä muutettu');
    // `d` marks it done.
    await page.keyboard.press('d');
    await expect.poll(async () => (await gridTasks(instance, w)).find((t) => t.id === ids[0])?.status).toBe('done');
  });
});

test.describe('CI runs 43641062306 and 43570984275: `j` pressed right after `g t`, before the rows have arrived', () => {
  test('`j` `j` pressed while the grid loads move the focus to the second task once the rows arrive', async ({ page, instance }) => {
    await openGrid(page, instance, '/');
    // The page gets the grid's tasks 800 ms after the server has answered.
    const late = await lateAnswers(page, (url) => url.pathname.endsWith('/grid/tasks'), 'GET', 800);
    await page.keyboard.press('g');
    await page.keyboard.press('t');
    await expect(page.getByTestId('task-grid')).toBeVisible();
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    // The keys were pressed before the rows came.
    expect(late.answered()).toBe(0);
    await expect(page.getByTestId('grid-title').first()).toBeVisible();
    const ids = await rowIds(page);
    const focusedRowId = () => page.evaluate(() => document.activeElement?.closest('[role="row"]')?.querySelector('[data-testid="grid-title"]')?.getAttribute('data-task-id') ?? null);
    await expect.poll(focusedRowId).toBe(ids[1]);
  });
});

test.describe('CI run 43630581068: keys on one grid row while the answer to the previous one is late', () => {
  test('`3` and then `d` on the focused task: the second write waits for the first and is sent with its version, not refused as a conflict', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openGrid(page, instance);
    const ids = await rowIds(page);
    const id = ids[0] ?? '';
    const focusedRowId = () => page.evaluate(() => document.activeElement?.closest('[role="row"]')?.querySelector('[data-testid="grid-title"]')?.getAttribute('data-task-id') ?? null);
    await page.keyboard.press('j');
    await expect.poll(focusedRowId).toBe(id);
    const done = (await gridTasks(instance, w)).find((t) => t.id === id)?.status === 'done' ? 'todo' : 'done';
    const late = await lateAnswers(page, '**/api/w/*/tasks/*', 'PATCH', 800);
    // The refetches of the grid (after the write, and on its change event) are late too.
    await lateAnswers(page, '**/api/w/*/grid/tasks', 'GET', 800);
    await page.keyboard.press('3');
    // The server has the priority; the page gets its answer 800 ms later. `d` is pressed in between.
    await expect.poll(async () => (await gridTasks(instance, w)).find((t) => t.id === id)?.priority).toBe(3);
    await page.keyboard.press('d');
    await expect.poll(async () => (await gridTasks(instance, w)).find((t) => t.id === id)?.status).toBe(done);
    await expect.poll(() => late.answered()).toBe(2);
    // Two keys pressed at once: the second is sent after the first is answered.
    await page.keyboard.press('1');
    await page.keyboard.press('2');
    await expect.poll(async () => (await gridTasks(instance, w)).find((t) => t.id === id)?.priority).toBe(2);
    await expect.poll(() => late.answered()).toBe(4);
    await expect(page.getByTestId('grid-error')).toHaveCount(0);
  });
});

test.describe('CI run 43630581068: a saved view written twice while the answer to the first write is late', () => {
  test('Unpin, then Rename submitted from a form opened before: sent after the unpin is answered, with its version', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const view = async () => (await viewsOf(instance, w)).find((v) => v.name === SEED_VIEWS.covecUrgent || v.name === 'Covecin kiireet');
    await openGrid(page, instance);
    await page.getByTestId('view-tab').filter({ hasText: SEED_VIEWS.covecUrgent }).click();
    await expect(page.getByTestId('view-pin')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('view-rename').click();
    await page.getByTestId('view-name-input').fill('Covecin kiireet');
    // The server has each change at once; the page gets the answer 800 ms later.
    const late = await lateAnswers(page, '**/api/w/*/views/*', 'PATCH', 800);
    // The refetches of the views (after the write, and on its change event) are late too.
    await lateAnswers(page, '**/api/w/*/views', 'GET', 800);
    await page.getByTestId('view-pin').click();
    await expect.poll(async () => (await view())?.pinned).toBe(false);
    await page.getByTestId('view-name-ok').click();
    await expect.poll(async () => (await view())?.name).toBe('Covecin kiireet');
    expect((await view())?.pinned).toBe(false);
    await expect.poll(() => late.answered()).toBe(2);
    await expect(page.getByTestId('grid-error')).toHaveCount(0);
  });
});

test.describe('bulk edit in the grid (spec § 6 "multi-select bulk edit")', () => {
  test('select three tasks with their check boxes, set their priority and add a tag in two actions', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openGrid(page, instance);
    await page.getByTestId('grid-filter-container').selectOption('inbox');
    await expect(page.getByTestId('grid-title')).toHaveCount(3);
    const ids = await rowIds(page);
    for (const box of await page.locator('.ag-row .ag-selection-checkbox input').all()) await box.check();
    await expect(page.getByTestId('grid-bulk-count')).toHaveText('3 selected');
    await page.getByTestId('grid-bulk-priority').selectOption('2');
    await expect(page.getByTestId('grid-bulk-message')).toHaveText('3 tasks changed.');
    await expect.poll(async () => (await gridTasks(instance, w)).filter((t) => ids.includes(t.id)).map((t) => t.priority)).toEqual([2, 2, 2]);
    await page.getByTestId('grid-bulk-tag-add').selectOption({ label: SEED_TAGS.budget });
    await expect(page.getByTestId('grid-tag').filter({ hasText: SEED_TAGS.budget })).toHaveCount(3);
    await page.getByTestId('grid-bulk-clear').click();
    await expect(page.getByTestId('grid-bulk')).toHaveCount(0);
  });
});

test.describe('tags (spec UC24)', () => {
  // The name taken by another tag is refused on purpose (409 `tag-name-taken`).
  test.use({ expectedConsoleErrors: /status of 409/ });

  test('Settings → Tags: create, rename, recolour, merge two tags and delete; the picker creates a tag only when its option is taken', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openGrid(page, instance, '/settings/tags');
    const row = (name: string) => page.getByTestId('tag-row').filter({ has: page.getByTestId('tag-row-chip').getByText(name, { exact: true }) });
    // T-047: a new tag is made in a dialog; the edit button opens name and colour; merge and delete are in the "more" menu.
    await page.getByTestId('tag-new-open').click();
    await page.getByTestId('tag-new-name').fill('Ääni 🔊');
    await page.getByTestId('tag-new-colour').getByRole('button', { name: 'Colour #0a6e7c' }).click();
    await page.getByTestId('tag-new-create').click();
    await expect(page.getByTestId('tag-new-dialog')).toBeHidden();
    await expect(row('Ääni 🔊')).toBeVisible();
    // A name a tag has, ignoring case, is refused; the dialog stays open.
    await page.getByTestId('tag-new-open').click();
    await page.getByTestId('tag-new-name').fill('KIIRE');
    await page.getByTestId('tag-new-create').click();
    await expect(page.getByTestId('tag-settings-error')).toHaveText(en['tag.error.nameTaken']);
    await expect(page.getByTestId('tag-new-name')).toHaveValue('KIIRE');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tag-new-dialog')).toBeHidden();
    // A colour too light to read is refused before the request.
    await row('Ääni 🔊').getByTestId('tag-edit').click();
    await page.getByTestId('tag-colour-text').fill('#ffee00');
    await expect(page.getByTestId('tag-colour-refused')).toBeVisible();
    await expect(page.getByTestId('tag-edit-save')).toBeDisabled();
    await page.getByTestId('tag-colour-text').fill('#6d3fc4');
    await page.getByTestId('tag-edit-save').click();
    await expect.poll(async () => (await tagsOf(instance, w)).tags.find((t) => t.name === 'Ääni 🔊')?.colour).toBe('#6d3fc4');
    await expect(page.getByTestId('tag-edit-dialog')).toBeHidden();
    await row('Ääni 🔊').getByTestId('tag-edit').click();
    await page.getByTestId('tag-rename-name').fill('Ääni');
    await page.getByTestId('tag-edit-save').click();
    await expect(row('Ääni')).toBeVisible();
    // Merge `turvallisuus` into `kiire`: one tag is left, with every link once.
    await row(SEED_TAGS.safety).getByTestId('tag-more').click();
    await row(SEED_TAGS.safety).getByTestId('tag-merge').click();
    await page.getByTestId('tag-merge-into').selectOption({ label: SEED_TAGS.urgent });
    await page.getByTestId('tag-merge-confirm').click();
    await expect(row(SEED_TAGS.safety)).toHaveCount(0);
    await expect(row(SEED_TAGS.urgent).getByTestId('tag-row-uses')).toHaveText('4 items');
    await row('Ääni').getByTestId('tag-more').click();
    await row('Ääni').getByTestId('tag-delete').click();
    await expect(row('Ääni')).toHaveCount(0);
    await page.getByTestId('nav-trash').click();
    await expect(page.getByTestId('trash-row').filter({ hasText: 'Ääni' })).toHaveAttribute('data-type', 'tag');

    // The picker of the task editor: typing a new name creates nothing; taking "Create tag" does.
    await page.getByTestId('nav-tasks').click();
    await page.getByTestId('grid-title').filter({ hasText: SEED_TASKS.order }).click();
    const before = (await tagsOf(instance, w)).tags.length;
    await page.getByTestId('task-tags-picker-input').fill('pikainen');
    await expect(page.getByTestId('task-tags-picker-create')).toHaveText('Create tag “pikainen”');
    await page.waitForTimeout(0);
    expect((await tagsOf(instance, w)).tags.length).toBe(before);
    await page.getByTestId('task-tags-picker-create').click();
    await expect(page.getByTestId('task-tags-chip').filter({ hasText: 'pikainen' })).toBeVisible();
    expect((await tagsOf(instance, w)).tags.length).toBe(before + 1);
    // Removing it from the task keeps the tag.
    await page.getByTestId('task-tags-chip').filter({ hasText: 'pikainen' }).getByTestId('task-tags-chip-remove').click();
    await expect(page.getByTestId('task-tags-chip').filter({ hasText: 'pikainen' })).toHaveCount(0);
    expect((await tagsOf(instance, w)).tags.length).toBe(before + 1);
    // T-053: the editor is a modal dialog; it closes before the sidebar is used.
    await closeEditor(page);
    // The sidebar lists the tags; one opens the Tasks screen with its tasks.
    // T-043: the tag list is closed until the user opens it.
    await page.getByTestId('sidebar-tags-toggle').click();
    await page.getByTestId('sidebar-tag').filter({ hasText: SEED_TAGS.urgent }).click();
    await expect(page).toHaveURL(/\/tasks\/tags\//);
    await expect(page.getByTestId('grid-filter-tag').filter({ hasText: SEED_TAGS.urgent })).toHaveAttribute('aria-pressed', 'true');
  });

  test('T-018 F2: a form of Settings → Tags opened while the list refetches stays open and keeps its text; a change made elsewhere meanwhile is refused', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openGrid(page, instance, '/settings/tags');
    const row = (name: string) => page.getByTestId('tag-row').filter({ has: page.getByTestId('tag-row-chip').getByText(name, { exact: true }) });
    // On the Windows runner (CI run 43501653605) a refetch of the list, started by the change event of
    // the colour's save, answered a few ms after the click on Rename; the row had a key with the
    // tag's version, so it was made anew and its form closed. Here the list answers 800 ms late, and
    // the second half makes a change elsewhere land while a form is open.
    let slowLists = 0;
    await page.route('**/api/w/*/tags', async (route) => {
      if (route.request().method() === 'GET') {
        slowLists++;
        await new Promise((r) => setTimeout(r, 800));
      }
      await route.fallback();
    });
    await row(SEED_TAGS.urgent).getByTestId('tag-edit').click();
    await page.getByTestId('tag-colour-text').fill('#6d3fc4');
    const listsBefore = slowLists;
    await page.getByTestId('tag-edit-save').click();
    await expect(page.getByTestId('tag-edit-form')).toHaveCount(0);
    await row(SEED_TAGS.urgent).getByTestId('tag-edit').click();
    await page.getByTestId('tag-rename-name').fill('kiire nyt');
    // The save made the list refetch; its answers (the new version) come while the form is open.
    await expect.poll(() => slowLists).toBeGreaterThan(listsBefore);
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('tag-rename-name')).toHaveValue('kiire nyt');
    await page.getByTestId('tag-edit-save').click();
    await expect(row('kiire nyt')).toBeVisible();
    await expect(page.getByTestId('tag-settings-error')).toHaveCount(0);

    // A rename made elsewhere while the form is open: the save is refused, not written over it.
    await row('kiire nyt').getByTestId('tag-edit').click();
    await page.getByTestId('tag-rename-name').fill('kiire täältä');
    const current = (await tagsOf(instance, w)).tags.find((t) => t.name === 'kiire nyt');
    const elsewhere = await instance.api(`/api/w/${w}/tags/${current?.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: current?.version, name: 'kiire muualta' }),
    });
    expect(elsewhere.status).toBe(200);
    await expect(row('kiire muualta')).toBeVisible();
    await expect(page.getByTestId('tag-rename-name')).toHaveValue('kiire täältä');
    await page.getByTestId('tag-edit-save').click();
    await expect(page.getByTestId('tag-settings-error')).toHaveText(en['workspace.error.version-conflict']);
    expect((await tagsOf(instance, w)).tags.map((t) => t.name)).not.toContain('kiire täältä');
  });

  test('CI run 43630581068: Rename clicked after a recolour is saved but before its answer arrives opens the form, keeps it open and saves it', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const before = (await tagsOf(instance, w)).tags.find((t) => t.name === SEED_TAGS.urgent);
    if (!before) throw new Error('seed: tag');
    expect(before.colour).not.toBe('#6d3fc4');
    await openGrid(page, instance, '/settings/tags');
    const row = (name: string) => page.getByTestId('tag-row').filter({ has: page.getByTestId('tag-row-chip').getByText(name, { exact: true }) });
    // On the Windows runner the test read the new colour through the API and clicked Rename before
    // the page had the answer to the colour's save; that answer then closed the rename form. Here the
    // answers to the save and to the list of tags wait until the rename form is open and filled in.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let answered = 0;
    await page.route(/\/api\/w\/[^/]+\/tags(\/[^/]+)?$/, async (route) => {
      const method = route.request().method();
      if (method !== 'PATCH' && method !== 'GET') return route.fallback();
      const response = await route.fetch();
      await gate;
      if (method === 'PATCH') answered++;
      await route.fulfill({ response });
    });
    await row(SEED_TAGS.urgent).getByTestId('tag-edit').click();
    await page.getByTestId('tag-colour-text').fill('#6d3fc4');
    await page.getByTestId('tag-edit-save').click();
    await expect.poll(async () => (await tagsOf(instance, w)).tags.find((t) => t.id === before.id)?.colour).toBe('#6d3fc4');
    // The dialog of the recolour is modal and waits for the answer: the user gets to the row's button
    // again only after closing it.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tag-edit-dialog')).toBeHidden();
    await row(SEED_TAGS.urgent).getByTestId('tag-edit').click();
    await expect(page.getByTestId('tag-colour-text')).toHaveValue(before.colour);
    await page.getByTestId('tag-rename-name').fill('kiire nyt');
    expect(answered).toBe(0);
    await expect(page.getByTestId('tag-settings-status')).toHaveText('');

    // The recolour's answer and the refetches after it arrive while the rename form is open: the
    // status text shows that the page has finished that save.
    release();
    await expect(page.getByTestId('tag-settings-status')).toHaveText(en['tag.settings.saved']);
    expect(answered).toBe(1);
    await expect(page.getByTestId('tag-edit-dialog')).toBeVisible();
    await expect(page.getByTestId('tag-rename-name')).toHaveValue('kiire nyt');
    await page.getByTestId('tag-edit-save').click();
    await expect(row('kiire nyt')).toBeVisible();
    await expect(page.getByTestId('tag-edit-dialog')).toBeHidden();
    await expect(page.getByTestId('tag-settings-error')).toHaveCount(0);
    expect((await tagsOf(instance, w)).tags.find((t) => t.id === before.id)).toMatchObject({ name: 'kiire nyt', colour: '#6d3fc4' });
  });

  test('T-050 C2: the edit dialog sends only the fields changed since it opened, so a rename from a dialog opened again before the recolour was answered keeps the new colour', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const before = (await tagsOf(instance, w)).tags.find((t) => t.name === SEED_TAGS.urgent);
    if (!before) throw new Error('seed: tag');
    expect(before.colour).not.toBe('#6d3fc4');
    await openGrid(page, instance, '/settings/tags');
    const row = (name: string) => page.getByTestId('tag-row').filter({ has: page.getByTestId('tag-row-chip').getByText(name, { exact: true }) });
    // The page gets no answer to a tag write and no list of tags until the test lets them through:
    // the rename form opens while the page still has the tag as it was before the recolour.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = { patch: 0, list: 0 };
    await page.route('**/api/w/*/tags/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();
      const response = await route.fetch();
      held.patch++;
      await gate;
      await route.fulfill({ response });
    });
    await page.route('**/api/w/*/tags', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      held.list++;
      await gate;
      await route.fulfill({ response });
    });
    const sent: unknown[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && /\/api\/w\/[^/]+\/tags\/[^/]+$/.test(new URL(r.url()).pathname)) sent.push(r.postDataJSON());
    });

    await row(SEED_TAGS.urgent).getByTestId('tag-edit').click();
    await page.getByTestId('tag-colour-text').fill('#6d3fc4');
    await page.getByTestId('tag-edit-save').click();
    await expect.poll(async () => (await tagsOf(instance, w)).tags.find((t) => t.id === before.id)?.colour).toBe('#6d3fc4');
    await expect.poll(() => held.patch).toBe(1);
    // The dialog waits for the answer; the user closes it and opens it again before the answer.
    await expect(page.getByTestId('tag-edit-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tag-edit-dialog')).toBeHidden();
    await row(SEED_TAGS.urgent).getByTestId('tag-edit').click();
    // The form shows the colour the page has: the one before the recolour.
    await expect(page.getByTestId('tag-colour-text')).toHaveValue(before.colour);
    await page.getByTestId('tag-rename-name').fill('kiire nyt');
    await page.getByTestId('tag-edit-save').click();
    release();
    await expect(row('kiire nyt')).toBeVisible();
    await expect(page.getByTestId('tag-settings-error')).toHaveCount(0);
    await expect.poll(() => held.patch).toBe(2);
    // The rename is sent after the recolour's answer, with its version, and names only the name.
    expect(sent).toEqual([
      { expectedVersion: before.version, colour: '#6d3fc4' },
      { expectedVersion: before.version + 1, name: 'kiire nyt' },
    ]);
    const after = (await tagsOf(instance, w)).tags.find((t) => t.id === before.id);
    expect(after?.name).toBe('kiire nyt');
    expect(after?.colour).toBe('#6d3fc4');
  });

  test('`%` in the capture line lists the tags and Tab takes one; an unknown %xyz creates no tag until its chip is clicked; the paste dialog resolves `%` too', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openGrid(page, instance, '/');
    const input = page.getByTestId('capture-input');
    await input.click();
    await page.keyboard.type('Tarkista kaide %kii');
    await expect(page.getByTestId('capture-suggestion')).toHaveText([`${SEED_TAGS.urgent}${en['tag.kind']}`]);
    await page.keyboard.press('Tab');
    await expect(input).toHaveValue('Tarkista kaide %kiire ');
    const chip = page.getByTestId('capture-chips').locator('[data-testid="capture-chip"][data-kind="tag"]');
    await expect(chip).toHaveAttribute('data-state', 'set');
    await expect(chip).toHaveText(`% ${SEED_TAGS.urgent}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('capture-status')).toContainText('Tarkista kaide');
    const urgent = (await tagsOf(instance, w)).tags.find((t) => t.name === SEED_TAGS.urgent)?.id;
    await expect.poll(async () => {
      const created = (await gridTasks(instance, w)).find((t) => t.title === 'Tarkista kaide');
      return created ? (await tagsOf(instance, w)).links.filter((l) => l.entityId === created.id).map((l) => l.tagId) : null;
    }).toEqual([urgent]);

    // Unknown: nothing is created by typing; the chip's button creates the tag, and the line then has it.
    const before = (await tagsOf(instance, w)).tags.length;
    await input.fill('Uusi asia %pikainen');
    await expect(chip).toHaveAttribute('data-state', 'unknown');
    await expect(chip).toContainText('No tag “%pikainen”');
    expect((await tagsOf(instance, w)).tags.length).toBe(before);
    await chip.getByTestId('capture-create-tag').click();
    await expect(chip).toHaveAttribute('data-state', 'set');
    expect((await tagsOf(instance, w)).tags.map((t) => t.name)).toContain('pikainen');
    await input.press('Enter');
    await expect(page.getByTestId('capture-status')).toContainText('Uusi asia');

    // The paste dialog: each line resolves `%`, and "create tag" works there too.
    await input.focus();
    await input.evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, 'Rivi yksi %turvallisuus\nRivi kaksi %laatu');
    const dialog = page.getByTestId('paste-dialog');
    const lineChip = (n: number) => dialog.getByTestId('paste-line').nth(n).locator('[data-testid="capture-chip"][data-kind="tag"]');
    await expect(lineChip(0)).toHaveAttribute('data-state', 'set');
    await expect(lineChip(1)).toHaveAttribute('data-state', 'unknown');
    await lineChip(1).getByTestId('capture-create-tag').click();
    await expect(lineChip(1)).toHaveAttribute('data-state', 'set');
    await dialog.getByTestId('paste-create').click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await gridTasks(instance, w)).filter((t) => t.title.startsWith('Rivi ')).length).toBe(2);
  });
});

test.describe('feature toggles: sites off (spec § 3.1 "grid columns and filters" of a disabled feature disappear, § 12.5)', () => {
  test('no site column, filter chips, grouping, column choice or bulk site; a view grouped by site shows no site groups', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const current = WorkspaceResponse.parse(await (await instance.api(`/api/w/${w}/settings`)).json()).workspace.settings;
    const res = await instance.api(`/api/w/${w}/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: current?.version, features: (current?.features ?? []).filter((f) => f !== 'sites') }),
    });
    expect(res.status).toBe(200);
    await openGrid(page, instance);
    await expect(page.getByTestId('grid-filter-sites')).toHaveCount(0);
    await expect(header(page, en['grid.column.site'])).toHaveCount(0);
    await expect(page.getByTestId('grid-group').locator('option[value="site"]')).toHaveCount(0);
    await page.getByTestId('grid-columns').locator('summary').click();
    await expect(page.getByTestId('grid-column-site')).toHaveCount(0);
    await page.getByTestId('grid-columns').locator('summary').click();
    const first = page.locator('.ag-row .ag-selection-checkbox input').first();
    await first.check();
    await expect(page.getByTestId('grid-bulk')).toBeVisible();
    await expect(page.getByTestId('grid-bulk-site')).toHaveCount(0);
    // A tree of this workspace has no site anywhere on the screen.
    await expect(page.getByTestId('tasks-screen')).not.toContainText(SEED_SITES.main);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`the grid in the ${scheme} theme (spec § 6.2, § 12.5 "Themes")`, () => {
    test.use({ colorScheme: scheme });

    test(`grid, headers, group rows, selection, tag chips, the select editor, the column menu and a view warning: contrast at least 4.5:1, only token colours (${scheme})`, async ({ page, instance }) => {
      await openGrid(page, instance);
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
      const check = async (what: string) => {
        await page.mouse.move(0, 0);
        await expect.poll(async () => (await audit(page)).hardCoded, { message: `${what}: colours outside the tokens` }).toEqual([]);
        const result = await audit(page);
        expect(result.lowContrast, `${what}: low contrast`).toEqual([]);
        expect(result.hardCoded, `${what}: colours outside the tokens`).toEqual([]);
      };
      // The Community edition shows no watermark and needs no licence key.
      await expect(page.locator('.ag-watermark')).toHaveCount(0);
      await check('grid');
      await page.getByTestId('grid-group').selectOption('tag');
      await expect(page.getByTestId('grid-group-row').first()).toBeVisible();
      await page.locator('.ag-row .ag-selection-checkbox input').first().check();
      await page.getByTestId('grid-filter-tag').first().click();
      await page.getByTestId('grid-filter-status-todo').click();
      await expect(page.getByTestId('grid-bulk')).toBeVisible();
      await check('groups, selection, bulk bar, pressed chips');
      // The select editor of the status cell, open.
      await page.locator('.ag-cell[col-id="status"]').first().dblclick();
      await expect(page.locator('.ag-cell-inline-editing, .ag-popup-editor').first()).toBeVisible();
      await check('select editor');
      await page.keyboard.press('Escape');
      await page.getByTestId('grid-columns').locator('summary').click();
      await check('column menu');
      await page.getByTestId('view-tab').filter({ hasText: SEED_VIEWS.stale }).click();
      await expect(page.getByTestId('view-warning')).toBeVisible();
      await check('view warning');
      await page.getByTestId('nav-settings').click();
      await page.getByTestId('settings-nav-tags').click();
      await expect(page.getByTestId('tag-row').first()).toBeVisible();
      await check('Settings → Tags');
    });
  });
}

test('the tree of the workspace is unchanged by opening and leaving the Tasks screen (no write on read)', async ({ page, instance }) => {
  const w = await workspaceId(instance);
  const before = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const views = await viewsOf(instance, w);
  await openGrid(page, instance);
  await page.getByTestId('view-tab').first().click();
  await page.getByTestId('nav-overview').click();
  expect(TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json())).toEqual(before);
  expect(await viewsOf(instance, w)).toEqual(views);
});
