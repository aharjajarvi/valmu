// Creating in centred dialogs from one "New" button (task T-045; spec § 6 "Top bar", "Create dialogs",
// "Task editor", "Sidebar"; `D-074`). The instance is seeded: `Covec-linja` is a project in the folder
// Tehdas › Linjat, two levels deep (packages/testkit/src/seed.ts).
//
// Traps of the task file: T1 opens "New" on that project and checks the folder and the project of each
// created item; T2 checks that the side panel is hidden from `n` until the task exists; T3 checks the
// focus in the project dialog opened from "New" and from a folder's "+"; T4 measures the two edges at
// three window widths.
import type { Locator, Page } from '@playwright/test';
import { type Folder, TreeResponse, WorkspaceResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_FOLDERS, SEED_ITEMS, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

interface Seeded {
  w: string;
  inbox: string;
  covec: string;
  factory: string;
  lines: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seeded workspace missing');
  const tree = await treeOf(instance, w);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const factory = tree.folders.find((f) => f.name === SEED_FOLDERS.factory)?.id;
  const lines = tree.folders.find((f) => f.name === SEED_FOLDERS.lines)?.id;
  if (!covec || !factory || !lines) throw new Error('seed items missing');
  return { w, inbox: tree.inbox.id, covec, factory, lines };
}

async function treeOf(instance: IsolatedInstance, w: string) {
  return TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
}

async function json(instance: IsolatedInstance, path: string): Promise<Record<string, unknown>> {
  const res = await instance.api(path);
  expect(res.status, path).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

async function taskTitled(instance: IsolatedInstance, s: Seeded, title: string): Promise<{ containerId: string } | undefined> {
  for (const containerId of [s.inbox, ...(await treeOf(instance, s.w)).items.map((i) => i.id)]) {
    const { tasks } = (await json(instance, `/api/w/${s.w}/tasks?containerId=${containerId}`)) as { tasks: { title: string; containerId: string }[] };
    const found = tasks.find((t) => t.title === title);
    if (found) return found;
  }
  return undefined;
}

async function post(instance: IsolatedInstance, path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await instance.api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(201);
  return (await res.json()) as Record<string, unknown>;
}

/** Opens "New" in the top bar and chooses a kind. */
async function openNew(page: Page, kind: string): Promise<void> {
  await page.getByTestId('new-button').click();
  await page.getByTestId(`new-${kind}`).click();
}

const itemDialog = (page: Page) => page.getByTestId('create-dialog');
const taskDialog = (page: Page) => page.getByTestId('task-create-dialog');

/** The dialog is in the middle of the window: its centre within 2 px of the window's centre, left to right. */
async function expectCentred(page: Page, dialog: Locator): Promise<void> {
  const box = await dialog.boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  if (!box) throw new Error('the dialog has no box');
  expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThanOrEqual(2);
  expect(box.y).toBeGreaterThan(0);
}

async function openCovec(page: Page): Promise<void> {
  await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.covec }).click();
  await expect(page.getByTestId('item-name')).toHaveText(SEED_ITEMS.covec);
}

test.describe('C1: "New" in the top bar lists the kinds; each opens a centred dialog; creating opens the new page', () => {
  test('six kinds with meetings on, five with meetings off; a project, area, note and meeting open their page, a folder and a task open none', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, '/inbox');
    await page.getByTestId('new-button').click();
    await expect(page.getByTestId('new-menu').getByRole('menuitem')).toHaveText([
      en['create.kind.task'],
      en['create.kind.project'],
      en['create.kind.area'],
      en['create.kind.note'],
      en['create.kind.meeting'],
      en['create.kind.folder'],
    ]);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('new-menu')).toHaveCount(0);
    await expect(page.getByTestId('new-button')).toBeFocused();

    const cases = [
      { kind: 'project', name: 'Dialogiprojekti', url: /\/projects\/[0-9A-Z]{26}$/, page: 'item-name' },
      { kind: 'area', name: 'Dialogialue', url: /\/areas\/[0-9A-Z]{26}$/, page: 'item-name' },
      { kind: 'note', name: 'Dialogimuistio', url: /\/notes\/[0-9A-Z]{26}$/, page: 'note-page' },
      { kind: 'meeting', name: 'Dialogikokous', url: /\/meetings\/[0-9A-Z]{26}$/, page: 'meeting-page' },
    ];
    for (const c of cases) {
      // From the Inbox each time: on the new item's page the defaults would be that item's (C3).
      await page.getByTestId('nav-inbox').click();
      await expect(page).toHaveURL(/\/inbox$/);
      await openNew(page, c.kind);
      await expect(itemDialog(page)).toBeVisible();
      await expect(itemDialog(page).getByRole('heading')).toHaveText(en[`create.title.${c.kind}` as keyof typeof en]);
      await expectCentred(page, itemDialog(page));
      await page.keyboard.type(c.name);
      await page.keyboard.press('Enter');
      await expect(itemDialog(page)).toBeHidden();
      await expect(page).toHaveURL(c.url);
      await expect(page.getByTestId(c.page)).toBeVisible();
    }

    // A folder opens no page.
    await page.getByTestId('nav-inbox').click();
    await expect(page).toHaveURL(/\/inbox$/);
    const before = page.url();
    await openNew(page, 'folder');
    await expectCentred(page, itemDialog(page));
    await page.keyboard.type('Dialogikansio');
    await page.keyboard.press('Enter');
    await expect(itemDialog(page)).toBeHidden();
    await expect(page.getByTestId('tree-folder').filter({ hasText: 'Dialogikansio' })).toBeVisible();
    expect(page.url()).toBe(before);
    // A task opens no page.
    await openNew(page, 'task');
    await expectCentred(page, taskDialog(page));
    await page.keyboard.type('Dialogitehtävä');
    await page.keyboard.press('Enter');
    await expect(taskDialog(page)).toBeHidden();
    expect(page.url()).toBe(before);
    await expect.poll(async () => (await taskTitled(instance, s, 'Dialogitehtävä'))?.containerId).toBe(s.inbox);

    // The feature `meetings` off: no meeting in the list.
    const current = WorkspaceResponse.parse(await json(instance, `/api/w/${s.w}/settings`)).workspace.settings;
    const res = await instance.api(`/api/w/${s.w}/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: current?.version, features: (current?.features ?? []).filter((f) => f !== 'meetings') }),
    });
    expect(res.status).toBe(200);
    await page.reload();
    await page.getByTestId('new-button').click();
    await expect(page.getByTestId('new-menu').getByRole('menuitem')).toHaveText([
      en['create.kind.task'],
      en['create.kind.project'],
      en['create.kind.area'],
      en['create.kind.note'],
      en['create.kind.folder'],
    ]);
    await page.getByTestId('new-project').click();
    await expect(itemDialog(page).getByTestId('create-kind').locator('option')).toHaveText([
      en['create.kind.project'],
      en['create.kind.area'],
      en['create.kind.note'],
      en['create.kind.folder'],
    ]);
  });
});

test.describe('C2: focus, Enter, Esc and refusals in the dialogs', () => {
  test.use({ expectedConsoleErrors: /status of 409/ });

  test('trap T3: the project dialog from "New" and from a folder\'s "+": the focus in the name, Esc creates nothing and gives the focus back', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    const itemsBefore = (await treeOf(instance, s.w)).items.length;
    const foldersBefore = (await treeOf(instance, s.w)).folders.length;

    // Every kind from "New": the focus in the first field; Esc closes; the focus is back on "New".
    for (const kind of ['task', 'project', 'area', 'note', 'meeting', 'folder']) {
      await openNew(page, kind);
      const dialog = kind === 'task' ? taskDialog(page) : itemDialog(page);
      await expect(dialog.getByTestId(kind === 'task' ? 'task-title' : 'create-name')).toBeFocused();
      await page.keyboard.type(`Ei luoda ${kind}`);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId('new-button')).toBeFocused();
    }
    // The project dialog has more than one field: name, type, capture code, folder.
    await openNew(page, 'project');
    await expect(itemDialog(page).getByTestId('create-name')).toBeFocused();
    await expect(itemDialog(page).getByTestId('create-capture-code')).toBeVisible();
    await expect(itemDialog(page).getByTestId('create-inside')).toBeVisible();
    await page.keyboard.press('Escape');

    // From the "+" of the folder Linjat.
    const linesRow = page.getByTestId('tree').getByTestId('tree-folder').filter({ hasText: SEED_FOLDERS.lines });
    const plus = linesRow.locator('xpath=following-sibling::button[@data-testid="tree-folder-new"]');
    await linesRow.hover();
    await plus.click();
    await expect(itemDialog(page).getByTestId('create-name')).toBeFocused();
    await expect(itemDialog(page).getByTestId('create-inside')).toHaveValue(s.lines);
    await page.keyboard.type('Ei tätäkään');
    await page.keyboard.press('Escape');
    await expect(itemDialog(page)).toBeHidden();
    await expect(plus).toBeFocused();

    expect((await treeOf(instance, s.w)).items.length).toBe(itemsBefore);
    expect((await treeOf(instance, s.w)).folders.length).toBe(foldersBefore);
    expect((await json(instance, `/api/w/${s.w}/entries`)).entries).not.toContainEqual(expect.objectContaining({ title: expect.stringMatching(/^Ei /) }));
    expect(await taskTitled(instance, s, 'Ei luoda task')).toBeUndefined();
  });

  test('a code of digits only and a taken code are refused inside the dialog, which keeps its values', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    await openNew(page, 'project');
    const dialog = itemDialog(page);
    await page.keyboard.type('Numeroprojekti');
    await dialog.getByTestId('create-capture-code').fill('1234');
    await dialog.getByTestId('create-capture-code').press('Enter');
    await expect(dialog.getByTestId('create-error')).toHaveText(en['site.code.needsLetter']);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('create-name')).toHaveValue('Numeroprojekti');
    await expect(dialog.getByTestId('create-capture-code')).toHaveValue('1234');

    await dialog.getByTestId('create-capture-code').fill('covec');
    await dialog.getByTestId('create-capture-code').press('Enter');
    await expect(dialog.getByTestId('create-error')).toHaveText(en['project.error.captureCodeTaken']);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('create-name')).toHaveValue('Numeroprojekti');
    await expect(dialog.getByTestId('create-capture-code')).toHaveValue('covec');
    expect((await treeOf(instance, s.w)).items.map((i) => i.name)).not.toContain('Numeroprojekti');

    await dialog.getByTestId('create-capture-code').fill('np');
    await dialog.getByTestId('create-capture-code').press('Enter');
    await expect(page.getByTestId('item-name')).toHaveText('Numeroprojekti');
    expect((await treeOf(instance, s.w)).items.find((i) => i.name === 'Numeroprojekti')?.captureCode).toBe('np');
  });
});

test.describe('C3: the defaults of the dialog come from the open page', () => {
  test('trap T1: on a project two folders deep, on its note, on a standalone note in a folder and on the Overview', async ({ page, instance }) => {
    const s = await seeded(instance);
    // A standalone note in the folder Tehdas.
    const standalone = (await post(instance, `/api/w/${s.w}/notes`, { type: 'note', title: 'Kansion muistio', folderId: s.factory })).note as { id: string };
    await openApp(page, instance);
    await openCovec(page);

    // On the project page: the task, the note and the meeting belong to the project.
    await openNew(page, 'task');
    await expect(taskDialog(page).getByTestId('task-container-picker')).toHaveValue(SEED_ITEMS.covec);
    await page.keyboard.type('Projektin tehtävä');
    await page.keyboard.press('Enter');
    await expect(taskDialog(page)).toBeHidden();
    await expect.poll(async () => (await taskTitled(instance, s, 'Projektin tehtävä'))?.containerId).toBe(s.covec);

    await openNew(page, 'meeting');
    await expect(itemDialog(page).getByTestId('create-container')).toHaveValue(s.covec);
    await expect(itemDialog(page).getByTestId('create-inside')).toHaveCount(0);
    await page.keyboard.type('Projektin kokous');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/meetings\/[0-9A-Z]{26}$/);
    const meetingId = page.url().slice(page.url().lastIndexOf('/') + 1);
    expect((await json(instance, `/api/w/${s.w}/meetings/meetings/${meetingId}`)).meeting).toMatchObject({ containerId: s.covec, folderId: null });

    await openCovec(page);
    await openNew(page, 'note');
    await expect(itemDialog(page).getByTestId('create-container')).toHaveValue(s.covec);
    await page.keyboard.type('Projektin muistio');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('note-page')).toBeVisible();
    const noteId = await page.getByTestId('note-page').getAttribute('data-note-id');
    expect((await json(instance, `/api/w/${s.w}/notes/${noteId}`)).note).toMatchObject({ containerId: s.covec, folderId: null });

    // On the note of the project: the defaults of its project. A project, area and folder go to Linjat.
    await openNew(page, 'task');
    await expect(taskDialog(page).getByTestId('task-container-picker')).toHaveValue(SEED_ITEMS.covec);
    await page.keyboard.press('Escape');
    for (const kind of ['project', 'area', 'folder'] as const) {
      await openNew(page, kind);
      await expect(itemDialog(page).getByTestId('create-inside')).toHaveValue(s.lines);
      await page.keyboard.type(`Linjojen ${kind}`);
      await page.keyboard.press('Enter');
      await expect(itemDialog(page)).toBeHidden();
      if (kind !== 'folder') {
        await expect(page.getByTestId('item-name')).toHaveText(`Linjojen ${kind}`);
        // Back to the note of the project for the next kind.
        await page.goBack();
        await expect(page.getByTestId('note-page')).toBeVisible();
      }
    }
    const tree = await treeOf(instance, s.w);
    expect(tree.items.find((i) => i.name === 'Linjojen project')).toMatchObject({ kind: 'project', folderId: s.lines });
    expect(tree.items.find((i) => i.name === 'Linjojen area')).toMatchObject({ kind: 'area', folderId: s.lines });
    expect(tree.folders.find((f: Folder) => f.name === 'Linjojen folder')).toMatchObject({ parentFolderId: s.lines });

    // On a standalone note in the folder Tehdas: a task to the Inbox, the rest to Tehdas.
    await page.goto(`/notes/${standalone.id}`);
    await expect(page.getByTestId('note-page')).toBeVisible();
    await openNew(page, 'task');
    await expect(taskDialog(page).getByTestId('task-container-picker')).toHaveValue(en['nav.inbox']);
    await page.keyboard.press('Escape');
    await openNew(page, 'note');
    await expect(itemDialog(page).getByTestId('create-container')).toHaveValue('');
    await expect(itemDialog(page).getByTestId('create-inside')).toHaveValue(s.factory);
    await page.keyboard.type('Toinen kansion muistio');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('note-page')).toBeVisible();
    const second = await page.getByTestId('note-page').getAttribute('data-note-id');
    expect((await json(instance, `/api/w/${s.w}/notes/${second}`)).note).toMatchObject({ containerId: null, folderId: s.factory });
    await openNew(page, 'project');
    await expect(itemDialog(page).getByTestId('create-inside')).toHaveValue(s.factory);
    await page.keyboard.press('Escape');

    // On any other page: the Inbox and the top level.
    await page.getByTestId('nav-overview').click();
    await openNew(page, 'task');
    await expect(taskDialog(page).getByTestId('task-container-picker')).toHaveValue(en['nav.inbox']);
    await page.keyboard.press('Escape');
    for (const kind of ['project', 'note', 'folder'] as const) {
      await openNew(page, kind);
      await expect(itemDialog(page).getByTestId('create-inside')).toHaveValue('');
      if (kind === 'note') await expect(itemDialog(page).getByTestId('create-container')).toHaveValue('');
      await page.keyboard.press('Escape');
    }
  });
});

test.describe('C4: a "+" in the heading "Projects" and on each folder row; no create form under the tree', () => {
  test('the heading\'s "+" at the top level; a folder\'s "+" on hover and on keyboard focus, with that folder', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    const section = page.getByTestId('folder-tree-section');
    // No form, field or create button under the tree: only the filter, the "+" buttons and the rows.
    await expect(section.locator('form, select, input:not([type="search"])')).toHaveCount(0);
    const testIds = await section.locator('button').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(new Set(testIds)).toEqual(new Set(['tree-new', 'tree-filter-toggle', 'tree-folder', 'tree-folder-new']));

    await section.getByTestId('tree-new').click();
    await expect(itemDialog(page).getByTestId('create-kind')).toHaveValue('project');
    await expect(itemDialog(page).getByTestId('create-inside')).toHaveValue('');
    await page.keyboard.type('Ylätason projekti');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('item-name')).toHaveText('Ylätason projekti');
    expect((await treeOf(instance, s.w)).items.find((i) => i.name === 'Ylätason projekti')?.folderId).toBeNull();

    // The "+" of a folder row is hidden until the row is hovered or the "+" has the keyboard focus.
    const factoryRow = section.getByTestId('tree-folder').filter({ hasText: SEED_FOLDERS.factory }).first();
    const factoryPlus = factoryRow.locator('xpath=following-sibling::button[@data-testid="tree-folder-new"]');
    const opacity = (l: Locator) => l.evaluate((el) => getComputedStyle(el).opacity);
    await page.mouse.move(0, 0);
    expect(await opacity(factoryPlus)).toBe('0');
    await factoryRow.hover();
    expect(await opacity(factoryPlus)).toBe('1');
    await page.mouse.move(0, 0);
    expect(await opacity(factoryPlus)).toBe('0');
    await factoryRow.focus();
    await page.keyboard.press('Tab');
    await expect(factoryPlus).toBeFocused();
    expect(await opacity(factoryPlus)).toBe('1');
    await page.keyboard.press('Enter');
    await expect(itemDialog(page).getByTestId('create-inside')).toHaveValue(s.factory);
    await itemDialog(page).getByTestId('create-kind').selectOption('area');
    await itemDialog(page).getByTestId('create-name').fill('Tehtaan alue');
    await itemDialog(page).getByTestId('create-name').press('Enter');
    await expect(page.getByTestId('item-name')).toHaveText('Tehtaan alue');
    expect((await treeOf(instance, s.w)).items.find((i) => i.name === 'Tehtaan alue')).toMatchObject({ kind: 'area', folderId: s.factory });
  });
});

test.describe('C5: n and "New" → task open the new-task dialog with the fields of the task editor', () => {
  test('trap T2: the side panel stays hidden from n until the task exists; "create and add another" keeps the project', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, '/inbox');
    await expect(page.getByTestId('task-row-title').first()).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('n');
    const dialog = taskDialog(page);
    await expect(dialog.getByTestId('task-title')).toBeFocused();
    await expect(page.getByTestId('side-panel')).toBeHidden();
    // The fields of the editor: title, project picker, priority, due date with its quick choices.
    for (const id of ['task-title', 'task-container-picker', 'task-priority-1', 'task-priority-none', 'task-due-today', 'task-due-date', 'task-add-another']) {
      await expect(dialog.getByTestId(id)).toBeVisible();
    }
    await expect(dialog.getByTestId('task-container-picker')).toHaveValue(en['nav.inbox']);

    // Another project, then "create and add another": the dialog stays open with that project.
    await dialog.getByTestId('task-container-picker').fill('Covec');
    await dialog.getByTestId('task-container-picker').press('Enter');
    await expect(dialog.getByTestId('task-container-picker')).toHaveValue(SEED_ITEMS.covec);
    await dialog.getByTestId('task-add-another').check();
    await dialog.getByTestId('task-priority-2').click();
    await dialog.getByTestId('task-title').fill('Ensimmäinen');
    await dialog.getByTestId('task-title').press('Enter');
    await expect(dialog.getByTestId('task-created')).toHaveText('Created: Ensimmäinen');
    await expect.poll(async () => (await taskTitled(instance, s, 'Ensimmäinen'))?.containerId).toBe(s.covec);
    await expect(page.getByTestId('side-panel')).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('task-title')).toBeFocused();
    await expect(dialog.getByTestId('task-container-picker')).toHaveValue(SEED_ITEMS.covec);
    await page.keyboard.type('Toinen');
    await page.keyboard.press('Enter');
    await expect(dialog.getByTestId('task-created')).toHaveText('Created: Toinen');
    await expect.poll(async () => (await taskTitled(instance, s, 'Toinen'))?.containerId).toBe(s.covec);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('side-panel')).toBeHidden();

    // "New" → task: the same dialog; Enter creates, the dialog closes and no panel opens.
    await openNew(page, 'task');
    await expect(dialog.getByTestId('task-title')).toBeFocused();
    await page.keyboard.type('Uudesta valikosta');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await taskTitled(instance, s, 'Uudesta valikosta'))?.containerId).toBe(s.inbox);
    await expect(page.getByTestId('side-panel')).toBeHidden();
    await expect(page.getByTestId('task-row-title').filter({ hasText: 'Uudesta valikosta' })).toBeVisible();
    await expect(page.getByTestId('new-button')).toBeFocused();
  });
});

test.describe('C6: the side panel is 440 px wide and beside a content column of at most 1 200 px', () => {
  test('trap T4: the edges at window widths 1 280, 1 920 and 2 560; the full width with the panel closed', async ({ page, instance }) => {
    await openApp(page, instance, '/inbox');
    const column = page.getByTestId('content-column');
    const panel = page.getByTestId('side-panel');
    for (const width of [1280, 1920, 2560]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(panel).toBeHidden();
      const full = await page.evaluate(() => document.documentElement.clientWidth);
      await expect.poll(async () => {
        const box = await column.boundingBox();
        return box ? Math.round(box.x + box.width) : 0;
      }).toBe(full);

      await page.getByTestId('task-row-title').filter({ hasText: SEED_TASKS.call }).click();
      await expect(panel).toBeVisible();
      const p = await panel.boundingBox();
      const c = await column.boundingBox();
      if (!p || !c) throw new Error('no box');
      expect(Math.round(p.width), `panel width at ${width}`).toBe(440);
      expect(Math.round(c.width), `column width at ${width}`).toBeLessThanOrEqual(1200);
      expect(Math.round(p.x), `panel's left edge at the column's right edge at ${width}`).toBe(Math.round(c.x + c.width));
      if (width >= 1920) expect(Math.round(c.width)).toBe(1200);
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
    }
  });
});
