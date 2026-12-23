// Projects, areas, folders and pins in the client (task T-010 C4, C5; spec UC30, § 6 Sidebar,
// Project and Area rows; § 12.5 Themes for the new screens). The instance is seeded: each
// workspace has the folders and items of SEED_FOLDERS and SEED_ITEMS (packages/testkit/src/seed.ts).
import type { Page } from '@playwright/test';
import { type IsolatedInstance, SEED_FOLDERS, SEED_ITEMS, SEED_MEETINGS, SEED_NOTES, SEED_SWITCHED, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const LIVE = [SEED_ITEMS.covec, SEED_ITEMS.energy, SEED_ITEMS.factoryIt, SEED_ITEMS.atex, SEED_ITEMS.heating] as const;
const AREAS = [SEED_ITEMS.factoryIt, SEED_ITEMS.atex, SEED_ITEMS.heating];

/** Opens the app on the seeded workspace with every feature (T-033's `openApp`), in English, with the tree loaded. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.getByTestId('tree-item').first()).toBeVisible();
}

/** The ID of the workspace `openApp` opens. */
async function activeWorkspaceId(instance: IsolatedInstance): Promise<string> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  if (!w) throw new Error('seeded workspace missing');
  return w.id;
}

const treeNames = (page: Page) => page.getByTestId('tree').getByTestId('tree-item');

test.describe('C4: the tree lists projects and areas, filters by type and name, and shows the pins of the current user', () => {
  test('lists the live projects and areas in their folders, with a type icon that is a drawing, not a colour', async ({ page, instance }) => {
    await openApp(page, instance);
    // Tree order: each folder (its subfolders, then its items), then the items at the top level.
    await expect(treeNames(page)).toHaveText([SEED_ITEMS.covec, SEED_ITEMS.factoryIt, SEED_ITEMS.heating, SEED_ITEMS.energy, SEED_ITEMS.atex]);
    await expect(page.getByTestId('tree')).not.toContainText(SEED_ITEMS.trashed);
    const folders = page.getByTestId('tree-folder');
    await expect(folders).toHaveText([/Tehdas/, /Linjat/, /Toiminimi/, /Tyhjä/]);
    await expect(page.getByTestId('tree')).not.toContainText(SEED_FOLDERS.deleted);
    for (const name of LIVE) {
      const row = page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: name });
      const area = (AREAS as readonly string[]).includes(name);
      await expect(row.getByTestId('type-marker')).toHaveAttribute('data-marker', area ? 'area' : 'project');
      await expect(row.getByRole('img', { name: area ? en['item.type.area'] : en['item.type.project'] })).toBeVisible();
    }
    // A folder closes and opens.
    const factory = folders.filter({ hasText: SEED_FOLDERS.factory });
    await factory.click();
    await expect(factory).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('tree')).not.toContainText(SEED_ITEMS.covec);
    await factory.click();
    await expect(page.getByTestId('tree')).toContainText(SEED_ITEMS.covec);
  });

  test('filters by type with counts, and by name or capture code', async ({ page, instance }) => {
    await openApp(page, instance);
    // T-043 C4: the filters are closed until the filter button opens them.
    await expect(page.getByTestId('tree-filters')).toHaveCount(0);
    await page.getByTestId('tree-filter-toggle').click();
    await expect(page.getByTestId('type-filter-all')).toHaveText(`${en['tree.type.all']}5`);
    await expect(page.getByTestId('type-filter-project')).toHaveText(`${en['tree.type.projects']}2`);
    await expect(page.getByTestId('type-filter-area')).toHaveText(`${en['tree.type.areas']}3`);

    await page.getByTestId('type-filter-area').click();
    await expect(page.getByTestId('type-filter-area')).toHaveAttribute('aria-pressed', 'true');
    await expect(treeNames(page)).toHaveCount(3);
    for (const name of AREAS) await expect(page.getByTestId('tree')).toContainText(name);
    // Folders without a matching item are hidden while a filter is on.
    await expect(page.getByTestId('tree-folder')).toHaveText([/Tehdas/, /Toiminimi/]);

    await page.getByTestId('type-filter-project').click();
    await expect(treeNames(page)).toHaveCount(2);
    await expect(page.getByTestId('tree')).not.toContainText(SEED_ITEMS.factoryIt);

    await page.getByTestId('type-filter-all').click();
    await page.getByTestId('tree-filter').fill('LÄMM');
    await expect(treeNames(page)).toHaveText([SEED_ITEMS.heating]);
    await expect(page.getByTestId('type-filter-all')).toHaveText(`${en['tree.type.all']}1`);
    await page.getByTestId('tree-filter').fill('covec');
    await expect(treeNames(page)).toHaveText([SEED_ITEMS.covec]);
    await page.getByTestId('tree-filter').fill('zzz');
    await expect(page.getByTestId('folder-tree')).toContainText(en['tree.noMatch']);
    await page.getByTestId('tree-filter').fill('');
    await expect(treeNames(page)).toHaveCount(5);
  });

  test('T-040 C1: Notes and Meetings of the type filter have a count and list all of them, also the linked ones', async ({ page, instance }) => {
    const w = await activeWorkspaceId(instance);
    // Seeded: two linked notes, a linked meeting switched to a note, and three meetings of a series (one linked).
    // A standalone note makes the counts of notes and meetings differ, and "All" list one entry.
    const standalone = 'Irrallinen muistio "Ö"';
    const created = await instance.api(`/api/w/${w}/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'note', title: standalone, containerId: null, folderId: null }),
    });
    expect(created.status).toBe(201);
    const notes = [SEED_NOTES.install, SEED_NOTES.reference, SEED_SWITCHED.title, standalone];
    const meetings = SEED_MEETINGS.dates.map(() => SEED_MEETINGS.series);
    const entries = page.getByTestId('tree').getByTestId('tree-entry');
    const note = page.getByTestId('type-filter-note');
    const meeting = page.getByTestId('type-filter-meeting');

    await openApp(page, instance);
    await page.getByTestId('tree-filter-toggle').click();
    await expect(page.getByTestId('type-filter').getByRole('button')).toHaveText([
      `${en['tree.type.all']}6`,
      `${en['tree.type.projects']}2`,
      `${en['tree.type.areas']}3`,
      `${en['notes.standalone.filter']}${notes.length}`,
      `${en['meetings.standalone.filter']}${meetings.length}`,
    ]);
    await expect(entries).toHaveText([standalone]);

    await note.click();
    await expect(note).toHaveAttribute('aria-pressed', 'true');
    await expect(entries).toHaveText([...notes].sort((a, b) => a.localeCompare(b, 'fi')));
    await expect(page.getByTestId('tree').locator('[data-testid="tree-entry"][data-entity="note"]')).toHaveCount(notes.length);
    await expect(treeNames(page)).toHaveCount(0);

    await meeting.click();
    await expect(meeting).toHaveAttribute('aria-pressed', 'true');
    await expect(entries).toHaveText(meetings);
    await expect(page.getByTestId('tree').locator('[data-testid="tree-entry"][data-entity="meeting"]')).toHaveCount(meetings.length);
    await expect(treeNames(page)).toHaveCount(0);

    // The counts follow the name filter.
    await page.getByTestId('tree-filter').fill(SEED_NOTES.reference.toUpperCase());
    await expect(note).toHaveText(`${en['notes.standalone.filter']}1`);
    await expect(meeting).toHaveText(`${en['meetings.standalone.filter']}0`);
    await page.getByTestId('tree-filter').fill('');
    await expect(entries).toHaveCount(meetings.length);

    // Spec § 3.1: with the feature `meetings` switched off its chip is gone, and its filter does not stay set.
    const { workspace } = (await (await instance.api(`/api/w/${w}/settings`)).json()) as { workspace: { settings: { version: number; features: string[] } } };
    const off = await instance.api(`/api/w/${w}/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: workspace.settings.version, features: workspace.settings.features.filter((f) => f !== 'meetings') }),
    });
    expect(off.status).toBe(200);
    await expect(meeting).toHaveCount(0);
    await expect(note).toHaveText(`${en['notes.standalone.filter']}${notes.length}`);
    await expect(page.getByTestId('type-filter-all')).toHaveAttribute('aria-pressed', 'true');
    await expect(treeNames(page)).toHaveCount(5);
    await expect(entries).toHaveText([standalone]);
  });

  test("shows the current user's pins, and a pin made on an item page", async ({ page, instance }) => {
    await openApp(page, instance);
    const pinned = page.getByTestId('pinned-section').getByTestId('tree-item');
    await expect(pinned).toHaveText([SEED_ITEMS.covec, SEED_ITEMS.factoryIt]);
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.heating }).click();
    await expect(page.getByTestId('item-name')).toHaveText(SEED_ITEMS.heating);
    await page.getByTestId('item-pin').click();
    await expect(pinned).toHaveText([SEED_ITEMS.covec, SEED_ITEMS.factoryIt, SEED_ITEMS.heating]);
    // T-046: pin is an icon button; its name and tooltip say what a click does.
    await expect(page.getByTestId('item-pin')).toHaveAccessibleName(en['project.unpin']);
    await expect(page.getByTestId('item-pin')).toHaveAttribute('title', en['project.unpin']);
    await page.getByTestId('item-pin').click();
    await expect(pinned).toHaveText([SEED_ITEMS.covec, SEED_ITEMS.factoryIt]);
  });
});

test.describe('C5: a project is created, renamed and given a status and a status line from its page', () => {
  test('create in a folder, rename, status line, review date, status, change to area and back, move', async ({ page, instance }) => {
    await openApp(page, instance);
    await page.getByTestId('new-button').click();
    await page.getByTestId('new-project').click();
    const form = page.getByTestId('create-dialog');
    await form.getByTestId('create-name').fill('Uusi linja åäö');
    await form.getByTestId('create-inside').selectOption({ label: SEED_FOLDERS.factory });
    await form.getByTestId('create-submit').click();

    await expect(page).toHaveURL(/\/projects\/[0-9A-Z]{26}$/);
    const url = page.url();
    const id = url.slice(url.lastIndexOf('/') + 1);
    await expect(page.getByTestId('item-name')).toHaveText('Uusi linja åäö');
    // T-044: the folder path is in the breadcrumb.
    await expect(page.getByTestId('breadcrumb').locator('a[data-testid="breadcrumb-part"][href*="folder="]')).toHaveText([SEED_FOLDERS.factory]);
    await expect(page.getByTestId('item-status-text')).toHaveAttribute('data-status', 'active');
    await expect(page.getByTestId('tree')).toContainText('Uusi linja åäö');

    await page.getByTestId('item-edit').click();
    const edit = page.getByTestId('item-edit-form');
    await edit.getByTestId('edit-name').fill('Linja 3 "Ö" 🏭');
    await edit.getByTestId('edit-status-line').fill('Asennus alkaa.\nKoeajo viikolla 9.');
    await edit.getByTestId('edit-review-date').fill('2026-02-01');
    await edit.getByTestId('edit-capture-code').fill('L3');
    await edit.getByTestId('edit-save').click();
    await expect(edit).toBeHidden();
    await expect(page.getByTestId('item-name')).toHaveText('Linja 3 "Ö" 🏭');
    await expect(page.getByTestId('item-capture-code')).toHaveText('#l3');
    await expect(page.getByTestId('item-status-line')).toHaveText('Asennus alkaa.\nKoeajo viikolla 9.', { useInnerText: true });
    await expect(page.getByTestId('item-review-date')).toHaveText(/1 Feb 2026/);
    await expect(page.getByTestId('tree')).toContainText('Linja 3 "Ö" 🏭');

    // T-046: the status is a pill; it changes from the pill's menu.
    await page.getByTestId('item-status').click();
    await page.getByTestId('item-status-menu').getByTestId('item-status-waiting').click();
    await expect(page.getByTestId('item-status-text')).toHaveAttribute('data-status', 'waiting');
    await expect(page.getByTestId('item-status')).toHaveAccessibleName(`Status: ${en['project.status.waiting']}`);
    await page.reload();
    await expect(page.getByTestId('item-status-text')).toHaveAttribute('data-status', 'waiting');
    await expect(page.getByTestId('item-name')).toHaveText('Linja 3 "Ö" 🏭');

    // Project ↔ area keeps the ID; the status is kept, hidden, while it is an area. T-046: in the "more" menu.
    await page.getByTestId('item-more').click();
    await page.getByTestId('item-change-kind').click();
    await expect(page).toHaveURL(new RegExp(`/areas/${id}$`));
    await expect(page.getByTestId('item-page')).toHaveAttribute('data-kind', 'area');
    await expect(page.getByTestId('item-status')).toHaveCount(0);
    await expect(page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: 'Linja 3' })).toHaveAttribute('data-kind', 'area');
    await page.getByTestId('item-more').click();
    await page.getByTestId('item-change-kind').click();
    await expect(page).toHaveURL(new RegExp(`/projects/${id}$`));
    await expect(page.getByTestId('item-status-text')).toHaveAttribute('data-status', 'waiting');

    await page.getByTestId('item-more').click();
    await page.getByTestId('item-move').click();
    await page.getByTestId('item-move-select').selectOption('');
    await expect(page.getByTestId('breadcrumb').locator('a[data-testid="breadcrumb-part"][href*="folder="]')).toHaveCount(0);
    await expect(page.getByTestId('breadcrumb').getByTestId('breadcrumb-part').first()).toHaveText(en['nav.projects']);

    // The tabs are there (Tasks: T-011, Notes and Log: T-015); Files (T-016) lists no file of a new project.
    await page.getByTestId('item-tab-files').click();
    await expect(page.getByTestId('item-tab-files')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('files-tab').getByTestId('files-empty')).toContainText(en['empty.tabFiles.text']);
  });

  test('a change made in another tab appears on the open page (live refresh)', async ({ page, instance }) => {
    await openApp(page, instance);
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.energy }).click();
    await expect(page.getByTestId('item-name')).toHaveText(SEED_ITEMS.energy);
    const id = page.url().slice(page.url().lastIndexOf('/') + 1);
    await page.getByTestId('item-edit').click();
    // Another tab renames it meanwhile.
    const w = await activeWorkspaceId(instance);
    const current = (await (await instance.api(`/api/w/${w}/items/${id}`)).json()) as { item: { version: number } };
    const res = await instance.api(`/api/w/${w}/items/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: current.item.version, name: 'Toisen välilehden nimi' }),
    });
    expect(res.status).toBe(200);
    await expect(page.getByTestId('item-name')).toHaveText('Toisen välilehden nimi');
  });

  test('a folder is created from "New", renamed on the Projects screen, and refused while it is not empty', async ({ page, instance }) => {
    await openApp(page, instance);
    await page.getByTestId('new-button').click();
    await page.getByTestId('new-folder').click();
    const form = page.getByTestId('create-dialog');
    await expect(form.getByTestId('create-kind')).toHaveValue('folder');
    await form.getByTestId('create-name').fill('Pakkaukset');
    await form.getByTestId('create-submit').click();
    await expect(page.getByTestId('tree-folder').filter({ hasText: 'Pakkaukset' })).toBeVisible();

    await page.getByTestId('nav-projects').click();
    await expect(page.getByTestId('projects-row')).toHaveCount(5);
    const lines = page.getByTestId('folder-row').filter({ hasText: SEED_FOLDERS.lines });
    await lines.getByTestId('folder-delete').click();
    await expect(lines.getByRole('alert')).toHaveText(en['folder.notEmpty']);
    const row = page.getByTestId('folder-row').filter({ hasText: 'Pakkaukset' });
    await row.getByTestId('folder-rename').click();
    await page.getByTestId('folder-name-input').fill('Pakkaukset ja tarrat');
    await page.getByTestId('folder-rename-save').click();
    await expect(page.getByTestId('tree-folder').filter({ hasText: 'Pakkaukset ja tarrat' })).toBeVisible();
    await page.getByTestId('folder-row').filter({ hasText: 'Pakkaukset ja tarrat' }).getByTestId('folder-delete').click();
    await expect(page.getByTestId('tree-folder').filter({ hasText: 'Pakkaukset' })).toHaveCount(0);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the project page, its edit form and the filters in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, instance);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await page.getByTestId('tree-filter-toggle').click();
    await page.getByTestId('type-filter-project').click();
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.covec }).click();
    await expect(page.getByTestId('item-name')).toHaveText(SEED_ITEMS.covec);
    await page.getByTestId('item-edit').click();
    await page.getByTestId('item-more').click();
    await page.getByTestId('item-move').click();
    // T-045: the create dialog, opened from the tree's "+".
    await page.getByTestId('tree-new').click();
    await expect(page.getByTestId('create-dialog')).toBeVisible();
    // No hover colour, and no colour transition half-way, when the colours are measured.
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    const result = await audit(page);
    expect(result.textElements).toBeGreaterThan(40);
    expect(result.lowContrast, `${scheme}: low contrast`).toEqual([]);
    expect(result.hardCoded, `${scheme}: colours outside the tokens`).toEqual([]);
  });
}

test.describe('a refused change is shown to the user', () => {
  // The browser logs the refused request (409) as a console error; it is the point of this test.
  test.use({ expectedConsoleErrors: /status of 409 \(Conflict\)/ });

  test('a capture code that another project has is refused with 409 capture-code-taken, shown in the header, and nothing changes', async ({ page, instance }) => {
    await openApp(page, instance);
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.atex }).click();
    await expect(page.getByTestId('item-name')).toHaveText(SEED_ITEMS.atex);
    const refused = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes('/items/'));
    await page.getByTestId('item-edit').click();
    // `covec` belongs to the seeded project Covec-linja.
    await page.getByTestId('edit-capture-code').fill('COVEC');
    await page.getByTestId('edit-save').click();
    const res = await refused;
    expect(res.status()).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('capture-code-taken');
    await expect(page.getByTestId('item-error')).toHaveText(en['project.error.captureCodeTaken']);
    await expect(page.getByTestId('item-capture-code')).toHaveCount(0);
  });
});
