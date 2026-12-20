// Reorder and move projects, areas and folders, and move a project or an area to the trash, in the
// client (task T-034 C1–C3; spec UC30, § 6 Sidebar and Project rows, § 6.1 `Alt+↑/↓`). The instance
// is seeded: each workspace has the folders and items of SEED_FOLDERS and SEED_ITEMS
// (packages/testkit/src/seed.ts). Top level in rank order: `Energiamittaus "Ö" 🔌`, then `ATEX`.
import type { Locator, Page } from '@playwright/test';
import { type ContainerItem, type Folder, TreeResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_FOLDERS, SEED_ITEMS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

/** Opens `path` on the seeded workspace with every feature, in English, with the tree loaded. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/projects'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.getByTestId('tree-item').first()).toBeVisible();
}

async function workspaceId(instance: IsolatedInstance): Promise<string> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  if (!w) throw new Error('seeded workspace missing');
  return w.id;
}

async function apiTree(instance: IsolatedInstance, w: string): Promise<TreeResponse> {
  return TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
}

/** The names in the sidebar tree, folders and items, in their order. */
const sidebarNames = (page: Page) => page.getByTestId('tree').locator('[data-testid="tree-folder"], [data-testid="tree-item"]');
/** The rows of the "Folders and order" list on the Projects screen. */
const orderRows = (page: Page) => page.getByTestId('folders-list').locator('[data-order-row]').getByTestId('order-name');
const itemRow = (page: Page, name: string) => page.getByTestId('order-item-row').filter({ has: page.getByTestId('order-name').getByText(name, { exact: true }) });
const folderRow = (page: Page, name: string) => page.getByTestId('folder-row').filter({ has: page.getByTestId('order-name').getByText(name, { exact: true }) });

/** Presses Tab until `target` has the focus: the keyboard alone, from wherever the focus is. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Tab never reached the target');
}

/** In an open "move to…" menu, walks with ArrowDown from the first destination to `name` and chooses it with Enter. */
async function chooseDestination(page: Page, row: Locator, name: string): Promise<void> {
  const menu = row.getByTestId('order-menu');
  await expect(menu).toBeVisible();
  const enabled = menu.locator('[role="menuitem"]:not(:disabled)');
  await expect(enabled.first()).toBeFocused();
  const labels = (await enabled.allTextContents()).map((s) => s.trim());
  const index = labels.indexOf(name);
  expect(index, `destination ${name} in ${labels.join(', ')}`).toBeGreaterThanOrEqual(0);
  for (let i = 0; i < index; i++) await page.keyboard.press('ArrowDown');
  await expect(enabled.nth(index)).toBeFocused();
  await page.keyboard.press('Enter');
}

const topLevelNames = (tree: TreeResponse) => tree.items.filter((i) => i.folderId === null).map((i) => i.name);
const folderShape = (folders: readonly Folder[]) => folders.map((f) => ({ id: f.id, parent: f.parentFolderId, rank: f.rank, version: f.version }));
const itemShape = (items: readonly ContainerItem[]) => items.map((i) => ({ id: i.id, folder: i.folderId, rank: i.rank, version: i.version }));

test.describe('C1: an item is reordered inside its folder and the order survives a reload', () => {
  test('trap T1: the new order is neither the order by name nor the order before; it is the same in the sidebar and after a reload', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    // A third project at the top level, created last: rank order Energiamittaus, ATEX, Bravo.
    const created = await instance.api(`/api/w/${w}/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'project', name: 'Bravo' }),
    });
    expect(created.status).toBe(201);
    // T-021: an active project without an open task is flagged ("no next step") and would sort
    // first in the sidebar tree; with a task it keeps its manual place, which this test is about.
    const bravo = ((await created.json()) as { item: { id: string } }).item.id;
    const task = await instance.api(`/api/w/${w}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ containerId: bravo, title: 'Bravon tehtävä' }),
    });
    expect(task.status).toBe(201);
    const before = topLevelNames(await apiTree(instance, w));
    expect(before).toEqual([SEED_ITEMS.energy, SEED_ITEMS.atex, 'Bravo']);

    await openApp(page, instance);
    await itemRow(page, 'Bravo').getByTestId('order-up').click();
    const expected = [SEED_ITEMS.energy, 'Bravo', SEED_ITEMS.atex];
    // Trap T1: the target order differs from the name order and from the order before the move.
    const byName = [...expected].sort((a, b) => a.localeCompare(b, 'en'));
    expect(expected).not.toEqual(byName);
    expect(expected).not.toEqual(before);

    const allExpected = [SEED_FOLDERS.factory, SEED_FOLDERS.lines, SEED_ITEMS.covec, SEED_ITEMS.factoryIt, SEED_FOLDERS.business, SEED_ITEMS.heating, SEED_FOLDERS.empty, ...expected];
    await expect(orderRows(page)).toHaveText(allExpected);
    await expect(sidebarNames(page)).toHaveText(allExpected.map((n) => new RegExp(`${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)));
    await expect(page.getByTestId('order-error')).toHaveCount(0);
    expect(topLevelNames(await apiTree(instance, w))).toEqual(expected);

    await page.reload();
    await expect(orderRows(page)).toHaveText(allExpected);
    await expect(sidebarNames(page).filter({ hasText: 'Bravo' })).toHaveCount(1);
    expect(topLevelNames(await apiTree(instance, w))).toEqual(expected);

    // The first row of a level cannot go up, the last cannot go down.
    await expect(itemRow(page, SEED_ITEMS.energy).getByTestId('order-up')).toBeDisabled();
    await expect(itemRow(page, SEED_ITEMS.atex).getByTestId('order-down')).toBeDisabled();
    await itemRow(page, SEED_ITEMS.energy).getByTestId('order-down').click();
    await expect(orderRows(page)).toHaveText([...allExpected.slice(0, -3), 'Bravo', SEED_ITEMS.energy, SEED_ITEMS.atex]);
  });

  test('an item moves to another folder with the "move to…" menu and the mouse; it goes last there', async ({ page, instance }) => {
    await openApp(page, instance);
    const row = itemRow(page, SEED_ITEMS.atex);
    await row.getByTestId('order-move').click();
    await expect(row.getByTestId('order-destination').filter({ hasText: en['tree.order.currentFolder'].replace('{name}', en['tree.topLevel']) })).toBeDisabled();
    await row.getByTestId('order-destination').filter({ hasText: SEED_FOLDERS.factory }).first().click();
    await expect(orderRows(page)).toHaveText([
      SEED_FOLDERS.factory,
      SEED_FOLDERS.lines,
      SEED_ITEMS.covec,
      SEED_ITEMS.factoryIt,
      SEED_ITEMS.atex,
      SEED_FOLDERS.business,
      SEED_ITEMS.heating,
      SEED_FOLDERS.empty,
      SEED_ITEMS.energy,
    ]);
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.atex }).click();
    // T-044: the folder path is in the breadcrumb.
    await expect(page.getByTestId('breadcrumb').locator('a[data-testid="breadcrumb-part"][href*="folder="]')).toHaveText([SEED_FOLDERS.factory]);
  });
});

test.describe('C2: a folder is moved under another folder and reordered, with the keyboard alone', () => {
  test('move to another folder with the menu, reorder with Alt+↑ and the buttons, Esc closes the menu; the focus stays on the row', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openApp(page, instance);
    const empty = folderRow(page, SEED_FOLDERS.empty);
    const move = empty.getByTestId('order-move');

    await tabTo(page, move);
    await page.keyboard.press('Enter');
    await expect(empty.getByTestId('order-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(empty.getByTestId('order-menu')).toHaveCount(0);
    await expect(move).toBeFocused();

    // Tyhjä under Tehdas: it goes last among Tehdas's subfolders, after Linjat.
    await page.keyboard.press('Enter');
    await chooseDestination(page, empty, SEED_FOLDERS.factory);
    const underFactory = [SEED_FOLDERS.factory, SEED_FOLDERS.lines, SEED_ITEMS.covec, SEED_FOLDERS.empty, SEED_ITEMS.factoryIt, SEED_FOLDERS.business];
    await expect(orderRows(page)).toHaveText([...underFactory, SEED_ITEMS.heating, SEED_ITEMS.energy, SEED_ITEMS.atex]);
    await expect(page.getByTestId('tree-folder')).toHaveText([/Tehdas/, /Linjat/, /Tyhjä/, /Toiminimi/]);
    await expect(move).toBeFocused();
    const factoryId = (await apiTree(instance, w)).folders.find((f) => f.name === SEED_FOLDERS.factory)?.id;
    expect((await apiTree(instance, w)).folders.find((f) => f.name === SEED_FOLDERS.empty)?.parentFolderId).toBe(factoryId);

    // Alt+↑ while the row has the focus: Tyhjä before Linjat. It is first now, so the row keeps the focus.
    await page.keyboard.press('Alt+ArrowUp');
    await expect(page.getByTestId('tree-folder')).toHaveText([/Tehdas/, /Tyhjä/, /Linjat/, /Toiminimi/]);
    await expect(empty.getByTestId('order-up')).toBeDisabled();
    await expect(empty).toBeFocused();

    // Alt+↓ moves it back after Linjat; then the "up" button, reached with Tab, moves it first again.
    await page.keyboard.press('Alt+ArrowDown');
    await expect(page.getByTestId('tree-folder')).toHaveText([/Tehdas/, /Linjat/, /Tyhjä/, /Toiminimi/]);
    await tabTo(page, empty.getByTestId('order-up'));
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tree-folder')).toHaveText([/Tehdas/, /Tyhjä/, /Linjat/, /Toiminimi/]);

    await page.reload();
    await expect(page.getByTestId('tree-folder')).toHaveText([/Tehdas/, /Tyhjä/, /Linjat/, /Toiminimi/]);
    const folders = (await apiTree(instance, w)).folders;
    expect(folders.filter((f) => f.parentFolderId === factoryId).map((f) => f.name)).toEqual([SEED_FOLDERS.empty, SEED_FOLDERS.lines]);
  });
});

test.describe('C2: a move into its own subfolder is refused and nothing changes', () => {
  // The browser logs the refused request (400 invalid-input) as a console error; it is the point of this test.
  test.use({ expectedConsoleErrors: /status of 400 \(Bad Request\)/ });

  test('Tehdas into its subfolder Linjat, with the keyboard: 400 invalid-input, the row says why, the tree is unchanged', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const before = await apiTree(instance, w);
    await openApp(page, instance);
    const factory = folderRow(page, SEED_FOLDERS.factory);
    const rowsBefore = await orderRows(page).allTextContents();

    await tabTo(page, factory.getByTestId('order-move'));
    await page.keyboard.press('Enter');
    const refused = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/move'));
    await chooseDestination(page, factory, SEED_FOLDERS.lines);
    const res = await refused;
    expect(res.status()).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid-input');
    await expect(factory.getByTestId('order-error')).toHaveText(en['folder.error.intoItself']);

    const after = await apiTree(instance, w);
    expect(folderShape(after.folders)).toEqual(folderShape(before.folders));
    expect(itemShape(after.items)).toEqual(itemShape(before.items));
    await expect(orderRows(page)).toHaveText(rowsBefore);
    await expect(page.getByTestId('tree-folder')).toHaveText([/Tehdas/, /Linjat/, /Toiminimi/, /Tyhjä/]);
  });
});

test.describe('C3: a project deleted from its page is gone from the tree and the pins, and is in the trash', () => {
  test('the pinned project Covec-linja: cancel with Esc, then confirm; the Projects screen opens and the item is in the trash', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    await openApp(page, instance, '/');
    const pinned = page.getByTestId('pinned-section').getByTestId('tree-item');
    await expect(pinned).toHaveText([SEED_ITEMS.covec, SEED_ITEMS.factoryIt]);
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.covec }).click();
    await expect(page.getByTestId('item-name')).toHaveText(SEED_ITEMS.covec);
    const id = page.url().slice(page.url().lastIndexOf('/') + 1);

    // Esc closes the confirmation and nothing changes. T-046: "Move to trash" is in the "more" menu.
    await page.getByTestId('item-more').click();
    await page.getByTestId('item-trash').click();
    const dialog = page.getByTestId('item-trash-confirm');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading')).toHaveText(en['project.trash.title'].replace('{name}', SEED_ITEMS.covec));
    await expect(page.getByTestId('item-trash-cancel')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(pinned).toHaveText([SEED_ITEMS.covec, SEED_ITEMS.factoryIt]);

    await page.getByTestId('item-more').click();
    await page.getByTestId('item-trash').click();
    await page.getByTestId('item-trash-yes').click();
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByTestId('tree')).not.toContainText(SEED_ITEMS.covec);
    await expect(pinned).toHaveText([SEED_ITEMS.factoryIt]);
    await expect(page.getByTestId('projects-table')).not.toContainText(SEED_ITEMS.covec);

    const tree = await apiTree(instance, w);
    expect(tree.items.map((i) => i.id)).not.toContain(id);
    expect(tree.pins.map((p) => p.containerId)).not.toContain(id);
    const item = (await (await instance.api(`/api/w/${w}/items/${id}`)).json()) as { item: { deletedAt: string | null } };
    expect(item.item.deletedAt).not.toBeNull();

    // Its page still opens and says it is in the trash, without the actions.
    await page.goto(`/projects/${id}`);
    await expect(page.getByTestId('item-header')).toContainText(en['project.inTrash']);
    await expect(page.getByTestId('item-more')).toHaveCount(0);
    await expect(page.getByTestId('item-trash')).toHaveCount(0);
  });

  test('an area, with the keyboard alone: Tab to "more", Enter, End to the row, Enter, Tab to the confirmation, Enter', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const area = (await apiTree(instance, w)).items.find((i) => i.name === SEED_ITEMS.atex);
    if (!area) throw new Error('seeded area missing');
    await openApp(page, instance, `/areas/${area.id}`);
    await expect(page.getByTestId('item-name')).toHaveText(SEED_ITEMS.atex);
    // T-046: the "more" menu opens with Enter, its first row has the focus, End moves to the last.
    await tabTo(page, page.getByTestId('item-more'));
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('item-move')).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByTestId('item-trash')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('item-trash-cancel')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('item-trash-yes')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/projects$/);
    await expect(page.getByTestId('tree')).not.toContainText(SEED_ITEMS.atex);
    expect((await apiTree(instance, w)).items.map((i) => i.id)).not.toContain(area.id);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the order list with an open "move to…" menu, and the trash confirmation, in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, instance);
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await folderRow(page, SEED_FOLDERS.lines).getByTestId('order-move').click();
    await expect(page.getByTestId('order-menu')).toBeVisible();
    const check = async (where: string) => {
      // No hover colour, and no colour transition half-way, when the colours are measured.
      await page.mouse.move(0, 0);
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
      const result = await audit(page);
      expect(result.textElements).toBeGreaterThan(20);
      expect(result.lowContrast, `${scheme}, ${where}: low contrast`).toEqual([]);
      expect(result.hardCoded, `${scheme}, ${where}: colours outside the tokens`).toEqual([]);
    };
    await check('order list');

    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.energy }).click();
    await page.getByTestId('item-more').click();
    await page.getByTestId('item-trash').click();
    await expect(page.getByTestId('item-trash-confirm')).toBeVisible();
    await check('trash confirmation');
  });
}
