// Sites and locations end to end (task T-013 C2–C5; spec UC6, UC32, § 6 Task editor "one click …
// site", Project "Tasks (optionally grouped by site)", Tasks "site filter chips", Settings "sites …
// locations per site", § 12.5 "Feature toggles"), and T-012 O7 (`+site` in the capture line, the
// paste dialog and the palette) and O10 (no capture code of digits only). The seed
// (packages/testkit/src/seed.ts, `SEED_SITES`): Pohjala (`pj`, default site of Energiamittaus),
// Kivilahti (`kl`), Kivikoski, Vanha tehdas (`vt`, archived); the open tasks of Pohjala are in two
// projects (trap T1).
import type { Locator, Page } from '@playwright/test';
import { SitesResponse, type Task, TaskListResponse, TreeResponse, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_LOCATIONS, SEED_SITE_TASKS, SEED_SITES, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, closeEditor, lateAnswers, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

interface Seeded {
  w: string;
  inbox: string;
  covec: string;
  energy: string;
}

async function seeded(instance: IsolatedInstance): Promise<Seeded> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const energy = tree.items.find((i) => i.name === SEED_ITEMS.energy)?.id;
  if (!covec || !energy) throw new Error('seed');
  return { w, inbox: tree.inbox.id, covec, energy };
}

async function sites(instance: IsolatedInstance, w: string) {
  return SitesResponse.parse(await (await instance.api(`/api/w/${w}/sites/all`)).json());
}

async function tasksIn(instance: IsolatedInstance, w: string, containerId: string): Promise<Task[]> {
  return TaskListResponse.parse(await (await instance.api(`/api/w/${w}/tasks?containerId=${containerId}`)).json()).tasks;
}

/** The app in English on the workspace with every feature. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.getByTestId('tree-item').first()).toBeVisible();
}

const input = (page: Page) => page.getByTestId('capture-input');
const siteChip = (page: Page) => page.getByTestId('capture-chips').locator('[data-testid="capture-chip"][data-kind="site"]');
const siteRow = (page: Page, name: string) => page.getByTestId('site-row').filter({ has: page.getByTestId('site-name').getByText(name, { exact: true }) });

/** T-047: chooses `entry` in the "more" menu of a site or location row. */
async function rowAction(row: Locator, entry: string): Promise<void> {
  const location = entry.startsWith('location-') && entry !== 'location-new';
  await row.getByTestId(location ? 'location-more' : 'site-more').first().click();
  await row.getByTestId(entry).first().click();
}

async function openEditor(page: Page, title: string): Promise<void> {
  await page.getByTestId('task-row-title').filter({ hasText: title }).click();
  await expect(page.getByTestId('task-editor').getByTestId('task-title')).toHaveValue(title);
}

test.describe('Settings → Sites (UC32: add, rename, reorder, archive, merge and delete; locations of a site)', () => {
  test('C2: add a site with a code, rename it, reorder, archive and un-archive; a site in use says why it cannot be deleted; merge; locations', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, '/settings/sites');
    const section = page.getByTestId('settings-sites');
    await expect(section.getByTestId('site-name')).toHaveText([SEED_SITES.main, SEED_SITES.second, SEED_SITES.similar, SEED_SITES.archived]);

    // Add in a dialog (T-047), with a code; a code of digits only is refused with the reason (T-012 O10).
    await section.getByTestId('site-new-open').click();
    const dialog = page.getByTestId('site-new-dialog');
    await dialog.getByTestId('site-new-name').fill('Rantala');
    await dialog.getByTestId('site-new-code').fill('123');
    await dialog.getByTestId('site-new-save').click();
    await expect(section.getByTestId('sites-error')).toHaveText(en['site.code.needsLetter']);
    await dialog.getByTestId('site-new-code').fill('RT');
    await dialog.getByTestId('site-new-save').click();
    await expect(dialog).toBeHidden();
    await expect(siteRow(page, 'Rantala').getByTestId('site-code')).toHaveText('+rt');

    // Rename: everywhere at once.
    await siteRow(page, 'Rantala').getByTestId('site-edit').click();
    await siteRow(page, 'Rantala').getByTestId('site-edit-form-name').fill('Rantala 2');
    await siteRow(page, 'Rantala').getByTestId('site-edit-form-save').click();
    await expect(siteRow(page, 'Rantala 2')).toHaveCount(1);

    // Reorder: up one place.
    await rowAction(siteRow(page, 'Rantala 2'), 'site-up');
    await expect(section.getByTestId('site-name')).toHaveText([SEED_SITES.main, SEED_SITES.second, SEED_SITES.similar, 'Rantala 2', SEED_SITES.archived]);

    // Archive and un-archive.
    await rowAction(siteRow(page, SEED_SITES.archived), 'site-archive');
    await expect(siteRow(page, SEED_SITES.archived).getByTestId('site-archived')).toHaveCount(0);
    await rowAction(siteRow(page, SEED_SITES.archived), 'site-archive');
    await expect(siteRow(page, SEED_SITES.archived).getByTestId('site-archived')).toHaveText(en['site.archived']);

    // In use: the row says why, and nothing is deleted.
    await rowAction(siteRow(page, SEED_SITES.main), 'site-delete');
    await expect(siteRow(page, SEED_SITES.main).getByTestId('site-in-use')).toContainText('archive the site or merge it');
    expect((await sites(instance, s.w)).sites.map((x) => x.name)).toContain(SEED_SITES.main);

    // Merge Pohjala into Kivikoski: its tasks, project and locations move; it leaves the list.
    await rowAction(siteRow(page, SEED_SITES.main), 'site-merge');
    await siteRow(page, SEED_SITES.main).getByTestId('site-merge-form-into').selectOption({ label: SEED_SITES.similar });
    await siteRow(page, SEED_SITES.main).getByTestId('site-merge-form-confirm').click();
    await expect(section.getByTestId('site-name')).toHaveText([SEED_SITES.second, SEED_SITES.similar, 'Rantala 2', SEED_SITES.archived]);
    await expect(siteRow(page, SEED_SITES.similar).getByTestId('location-name')).toHaveText([SEED_LOCATIONS.first, SEED_LOCATIONS.second, SEED_LOCATIONS.archived]);
    const after = await sites(instance, s.w);
    const similar = after.sites.find((x) => x.name === SEED_SITES.similar);
    expect(similar).toMatchObject({ captureCode: 'pj', usage: { openTasks: 2, projects: 1 } });

    // Unused: deleted.
    await rowAction(siteRow(page, 'Rantala 2'), 'site-delete');
    await expect(siteRow(page, 'Rantala 2')).toHaveCount(0);

    // Locations: add, rename, archive, delete.
    const row = siteRow(page, SEED_SITES.second);
    await rowAction(row, 'location-new');
    await row.getByTestId('location-new-form-name').fill('Pakkaamo');
    await row.getByTestId('location-new-form-save').click();
    await expect(row.getByTestId('location-name')).toHaveText([SEED_LOCATIONS.ofSecond, 'Pakkaamo']);
    const location = row.getByTestId('location-row').filter({ hasText: 'Pakkaamo' });
    await rowAction(location, 'location-up');
    await expect(row.getByTestId('location-name')).toHaveText(['Pakkaamo', SEED_LOCATIONS.ofSecond]);
    await location.getByTestId('location-rename').click();
    await location.getByTestId('location-rename-form-name').fill('Pakkaamo B');
    await location.getByTestId('location-rename-form-save').click();
    const renamed = row.getByTestId('location-row').filter({ hasText: 'Pakkaamo B' });
    await rowAction(renamed, 'location-archive');
    await expect(renamed.getByTestId('location-archived')).toHaveText(en['site.archived']);
    await rowAction(renamed, 'location-delete');
    await expect(row.getByTestId('location-name')).toHaveText([SEED_LOCATIONS.ofSecond]);
    // The pointer leaves the last button, and the audit waits for its hover colour transition to end.
    await page.mouse.move(0, 0);
    await expect.poll(async () => (await audit(page)).hardCoded, { message: 'colours outside the tokens' }).toEqual([]);
    const colours = await audit(page);
    expect(colours.lowContrast, 'low contrast').toEqual([]);
    expect(colours.hardCoded, 'colours outside the tokens').toEqual([]);
  });
});

test.describe('the site of a task and of a project', () => {
  test('one click sets the site in the editor; "needs presence" is a box; the row shows both; an archived site is offered only on its own task (C3)', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-tab-tasks').click();
    await openEditor(page, SEED_TASKS.waiting);
    const editor = page.getByTestId('task-editor');
    await expect(editor.getByTestId('task-site-option')).toHaveText([SEED_SITES.main, SEED_SITES.second, SEED_SITES.similar]);
    await expect(editor.getByTestId('task-site-none')).toHaveAttribute('aria-pressed', 'true');
    await editor.getByTestId('task-site-option').filter({ hasText: SEED_SITES.second }).click();
    await expect(editor.getByTestId('task-site-option').filter({ hasText: SEED_SITES.second })).toHaveAttribute('aria-pressed', 'true');
    // The box shows the saved value: it turns on once the server has the change.
    await editor.getByTestId('task-needs-presence').click();
    await expect(editor.getByTestId('task-needs-presence')).toBeChecked();
    const row = page.getByTestId('task-row').filter({ hasText: SEED_TASKS.waiting });
    await expect(row.getByTestId('task-row-site')).toContainText('+kl');
    await expect(row.getByTestId('task-row-presence')).toHaveText(en['site.presenceMark']);
    expect((await tasksIn(instance, s.w, s.covec)).find((t) => t.title === SEED_TASKS.waiting)).toMatchObject({ needsPresence: true });
    // T-053: the editor is a modal dialog; it closes before the tree is used.
    await closeEditor(page);

    // An archived site stays on the task that has it, marked, and is not offered elsewhere.
    await page.getByTestId('tree').getByTestId('tree-item').filter({ hasText: SEED_ITEMS.energy }).click();
    await page.getByTestId('item-tab-tasks').click();
    await openEditor(page, SEED_SITE_TASKS.onArchived);
    await expect(editor.getByTestId('task-site-option')).toHaveText([SEED_SITES.main, SEED_SITES.second, SEED_SITES.similar, `${SEED_SITES.archived} (archived)`]);
    await expect(editor.getByTestId('task-site-option').last()).toHaveAttribute('aria-pressed', 'true');
    await closeEditor(page);
    await openEditor(page, SEED_SITE_TASKS.readings);
    await expect(editor.getByTestId('task-site-option')).toHaveText([SEED_SITES.main, SEED_SITES.second, SEED_SITES.similar]);
  });

  test('C1, C5: the project page has its default site; its task list groups by site with open counts and filters by site', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.energy}`);
    await expect(page.getByTestId('item-site')).toHaveValue((await sites(instance, s.w)).sites[0]?.id ?? '');
    await page.getByTestId('item-tab-tasks').click();
    const list = page.getByTestId('task-list');
    await list.getByTestId('task-group-by-site').click();
    const groups = list.getByTestId('task-site-group');
    await expect(groups.getByTestId('task-site-group-name')).toHaveText([SEED_SITES.main, SEED_SITES.second, `${SEED_SITES.archived} (archived)`]);
    await expect(groups.getByTestId('task-site-group-open')).toHaveText(['Open: 1', 'Open: 1', 'Open: 1']);
    await expect(groups.first().getByTestId('task-row-title')).toHaveText([SEED_SITE_TASKS.meter, SEED_SITE_TASKS.dropped]);
    // Each task once, in its one group.
    await expect(list.getByTestId('task-row-title')).toHaveCount(4);
    // The filter chips: the sites the tasks have, archived ones left out.
    await expect(list.getByTestId('task-site-filter')).toHaveText([SEED_SITES.main, SEED_SITES.second]);
    await list.getByTestId('task-site-filter').filter({ hasText: SEED_SITES.second }).click();
    await expect(list.getByTestId('task-row-title')).toHaveText([SEED_SITE_TASKS.readings]);
    await list.getByTestId('task-site-filter-all').click();
    await list.getByTestId('task-group-by-site').click();
    await expect(list.getByTestId('task-site-group')).toHaveCount(0);

    // A new task from the list takes the project's default site (C1).
    await page.getByTestId('item-site').selectOption({ label: SEED_SITES.second });
    await expect(page.getByTestId('item-site')).toHaveValue((await sites(instance, s.w)).sites[1]?.id ?? '');
    await list.getByTestId('task-new').click();
    // T-045: the new task is created in the create dialog; then it is opened in the editor dialog.
    await page.getByTestId('task-create-dialog').getByTestId('task-title').fill('Uusi oletuksella');
    await page.getByTestId('task-create-dialog').getByTestId('task-create').click();
    await expect(page.getByTestId('task-create-dialog')).toBeHidden();
    await list.getByTestId('task-row-title').getByText('Uusi oletuksella', { exact: true }).click();
    await expect(page.getByTestId('task-editor').getByTestId('task-site-option').filter({ hasText: SEED_SITES.second })).toHaveAttribute('aria-pressed', 'true');
  });

  test('C5, trap T1: the open tasks of one site across projects, each once, from the Site visit screen and the palette', async ({ page, instance }) => {
    await openApp(page, instance, '/site-visit');
    await expect(page.getByTestId('site-visit-link')).toHaveText([SEED_SITES.main, SEED_SITES.second, SEED_SITES.similar]);
    await expect(page.getByTestId('site-visit-open')).toHaveText(['Open: 2', 'Open: 1', 'Open: 0']);
    await page.getByTestId('site-visit-link').first().click();
    await expect(page.getByTestId('site-page-name')).toHaveText(SEED_SITES.main);
    await expect(page.getByTestId('site-task-title')).toHaveText([SEED_SITE_TASKS.meter, SEED_TASKS.install]);
    await expect(page.getByTestId('site-task-container')).toHaveText([SEED_ITEMS.energy, SEED_ITEMS.covec]);
    await expect(page.getByTestId('site-task-presence')).toHaveCount(1);
    // A task opens in the editor; done there, it leaves the list.
    await page.getByTestId('site-task-title').filter({ hasText: SEED_TASKS.install }).click();
    await page.getByTestId('task-editor').getByTestId('task-status-done').click();
    await expect(page.getByTestId('site-task-title')).toHaveText([SEED_SITE_TASKS.meter]);

    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await page.keyboard.type(SEED_SITES.second);
    await expect(page.getByTestId('palette').getByTestId('palette-option').first()).toHaveAttribute('data-kind', 'site');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('site-page-name')).toHaveText(SEED_SITES.second);
    await expect(page.getByTestId('site-task-title')).toHaveText([SEED_SITE_TASKS.readings]);
    // The pointer leaves the last button, and the audit waits for its hover colour transition to end.
    await page.mouse.move(0, 0);
    await expect.poll(async () => (await audit(page)).hardCoded, { message: 'colours outside the tokens' }).toEqual([]);
    const colours = await audit(page);
    expect(colours.lowContrast, 'low contrast').toEqual([]);
    expect(colours.hardCoded, 'colours outside the tokens').toEqual([]);
  });
});

test.describe('T-012 O7: +site in capture', () => {
  test('the + picker with Tab takes a site code; an archived site is not offered (C3); the default site of the open project shows as a chip', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.energy}`);
    await input(page).fill('Sivulta');
    await expect(page.getByTestId('capture-chips').getByTestId('capture-chip-site-default')).toHaveText(`Site: ${SEED_SITES.main} (project default)`);
    await input(page).fill('');
    await input(page).click();
    await page.keyboard.type('Mittaa +kivil');
    await expect(page.getByTestId('capture-suggestion')).toHaveText([new RegExp(SEED_SITES.second)]);
    await page.keyboard.press('Tab');
    await expect(input(page)).toHaveValue('Mittaa +kl ');
    await expect(siteChip(page)).toHaveText(`+ ${SEED_SITES.second}`);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Mittaa → ${SEED_ITEMS.energy}`);
    const second = (await sites(instance, s.w)).sites.find((x) => x.name === SEED_SITES.second);
    expect((await tasksIn(instance, s.w, s.energy)).find((t) => t.title === 'Mittaa')?.siteId).toBe(second?.id);
    // The archived site's code is not a site in capture.
    await input(page).fill('Vanha +vt');
    await expect(siteChip(page)).toHaveAttribute('data-state', 'unknown');
    // An ambiguous prefix lists its candidates and saves nothing until one is chosen.
    await input(page).fill('Kumpi +kivi');
    await expect(siteChip(page)).toHaveAttribute('data-state', 'ambiguous');
    await siteChip(page).getByTestId('capture-choice').filter({ hasText: SEED_SITES.similar }).click();
    await expect(siteChip(page)).toHaveText(`+ ${SEED_SITES.similar}`);
  });

  test('C4: an unknown +xyz creates no site without the click on its chip; the click creates it and the chip names it', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    const count = async () => (await sites(instance, s.w)).sites.length;
    const before = await count();
    await input(page).fill('Tarkista +Rantala');
    await expect(siteChip(page)).toHaveAttribute('data-state', 'unknown');
    await expect(siteChip(page).getByTestId('capture-create-site')).toHaveText('Create site Rantala');
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Tarkista +Rantala → ${en['nav.inbox']}`);
    expect(await count()).toBe(before);
    expect((await tasksIn(instance, s.w, s.inbox)).find((t) => t.title === 'Tarkista +Rantala')?.siteId).toBeNull();

    await input(page).fill('Mittaa +Rantala');
    await siteChip(page).getByTestId('capture-create-site').click();
    await expect(siteChip(page)).toHaveText('+ Rantala');
    expect(await count()).toBe(before + 1);
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Mittaa → ${en['nav.inbox']}`);
    const created = (await sites(instance, s.w)).sites.find((x) => x.name === 'Rantala');
    expect((await tasksIn(instance, s.w, s.inbox)).find((t) => t.title === 'Mittaa')?.siteId).toBe(created?.id);
  });

  test('the paste dialog and the palette resolve +site and offer "create site" too', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance);
    await input(page).focus();
    await input(page).evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, 'Rivi yksi +pj\nRivi kaksi +Uusikylä');
    const dialog = page.getByTestId('paste-dialog');
    const lines = dialog.getByTestId('paste-line');
    await expect(lines.nth(0).locator('[data-testid="capture-chip"][data-kind="site"]')).toHaveText(`+ ${SEED_SITES.main}`);
    await lines.nth(1).getByTestId('capture-create-site').click();
    await expect(lines.nth(1).locator('[data-testid="capture-chip"][data-kind="site"]')).toHaveText('+ Uusikylä');
    await dialog.getByTestId('paste-create').click();
    await expect(dialog).toBeHidden();
    const inbox = await tasksIn(instance, s.w, s.inbox);
    const all = await sites(instance, s.w);
    expect(inbox.find((t) => t.title === 'Rivi yksi')?.siteId).toBe(all.sites.find((x) => x.name === SEED_SITES.main)?.id);
    expect(inbox.find((t) => t.title === 'Rivi kaksi')?.siteId).toBe(all.sites.find((x) => x.name === 'Uusikylä')?.id);

    await page.keyboard.press('Control+k');
    await page.keyboard.type('Paletista +kl');
    const palette = page.getByTestId('palette');
    await expect(palette.getByTestId('palette-chips').locator('[data-testid="capture-chip"][data-kind="site"]')).toHaveText(`+ ${SEED_SITES.second}`);
    await page.keyboard.press('Enter');
    await expect(palette).toBeHidden();
    expect((await tasksIn(instance, s.w, s.inbox)).find((t) => t.title === 'Paletista')?.siteId).toBe(all.sites.find((x) => x.name === SEED_SITES.second)?.id);
  });

  test('T-012 O10: the project forms say why a capture code of digits only is refused', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, `/projects/${s.covec}`);
    await page.getByTestId('item-edit').click();
    await page.getByTestId('edit-capture-code').fill('2025');
    await page.getByTestId('edit-save').click();
    await expect(page.getByTestId('edit-capture-code-error')).toHaveText(en['site.code.needsLetter']);
    await expect(page.getByTestId('item-capture-code')).toHaveText('#covec');
  });
});

test.describe('feature toggles: sites off (spec § 3.1 "A disabled feature disappears completely", § 12.5)', () => {
  test('no site field, column, chip, group, filter, picker, palette entry, settings section, trash filter or screen; +pj is plain text', async ({ page, instance }) => {
    const s = await seeded(instance);
    // T-037 O6: a site's page, read while the feature is on.
    const mainId = (await sites(instance, s.w)).sites.find((x) => x.name === SEED_SITES.main)?.id;
    if (!mainId) throw new Error('seed: site');
    // T-050 C1, trap T1: with the feature on, the Sites widget of the Overview links to Site visit
    // (since T-043 its only link); the same check with the feature off follows.
    await openApp(page, instance, '/');
    await expect(page.getByTestId('overview-counters')).toBeVisible();
    await expect(page.getByTestId('overview-sites').getByTestId('overview-sites-open')).toHaveAttribute('href', '/site-visit');
    const current = WorkspaceResponse.parse(await (await instance.api(`/api/w/${s.w}/settings`)).json()).workspace.settings;
    const features = (current?.features ?? []).filter((f) => f !== 'sites');
    const res = await instance.api(`/api/w/${s.w}/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: current?.version, features }),
    });
    expect(res.status).toBe(200);
    const main = (await (await instance.api(`/api/w/${s.w}/sites/all`)).json()) as { error: string };
    expect(main.error).toBe('feature-disabled');

    // T-050 C1: the Overview has its data and no Sites widget, so no link to Site visit.
    await openApp(page, instance, '/');
    await expect(page.getByTestId('overview-counters')).toBeVisible();
    await expect(page.getByTestId('overview-sites')).toHaveCount(0);
    await expect(page.getByTestId('overview-sites-open')).toHaveCount(0);

    await openApp(page, instance, `/projects/${s.covec}`);
    await expect(page.getByTestId('item-site')).toHaveCount(0);
    await page.getByTestId('item-tab-tasks').click();
    await expect(page.getByTestId('task-site-controls')).toHaveCount(0);
    await expect(page.getByTestId('task-row-site')).toHaveCount(0);
    await openEditor(page, SEED_TASKS.install);
    await expect(page.getByTestId('task-site-field')).toHaveCount(0);
    await page.keyboard.press('Escape');

    await input(page).fill('Mittaa +pj');
    await expect(page.getByTestId('capture-chips').getByTestId('capture-chip')).toHaveCount(0);
    await input(page).fill('Mittaa +');
    await expect(page.getByTestId('capture-suggestions')).toHaveCount(0);
    await input(page).fill('Mittaa +pj');
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Mittaa +pj → ${SEED_ITEMS.covec}`);

    await page.keyboard.press('Control+k');
    await page.keyboard.type(SEED_SITES.main);
    await expect(page.getByTestId('palette').locator('[data-kind="site"]')).toHaveCount(0);
    await page.keyboard.press('Escape');

    // T-047: Settings does not list Sites, and its address says the feature is off.
    await page.goto('/settings');
    await expect(page.getByTestId('settings-general')).toBeVisible();
    await expect(page.getByTestId('settings-nav-sites')).toHaveCount(0);
    await page.goto('/settings/sites');
    await expect(page.getByTestId('settings-section-off')).toBeVisible();
    await expect(page.getByTestId('settings-sites')).toHaveCount(0);
    await page.goto('/trash');
    await expect(page.getByTestId('trash-screen')).toBeVisible();
    await expect(page.getByTestId('trash-filter-site')).toHaveCount(0);
    await expect(page.getByTestId('trash-row').and(page.locator('[data-entity="site"], [data-entity="location"]'))).toHaveCount(0);
    await page.goto('/site-visit');
    await expect(page.getByTestId('feature-off')).toBeVisible();
    const site = (await sites(instance, s.w).catch(() => null))?.sites[0]?.id ?? '01KF0E44M0ZZZZZZZZZZZZZZZZ';
    await page.goto(`/sites/${site}`);
    await expect(page.getByTestId('feature-off')).toBeVisible();
    // T-037 O6, C6: on a site's page with the feature off, the placeholder names no `+site` and a
    // capture gets no site and no site chip.
    await page.goto(`/sites/${mainId}`);
    await expect(page.getByTestId('feature-off')).toBeVisible();
    await expect(input(page)).toHaveAttribute('placeholder', en['capture.input.placeholder']);
    await input(page).fill('Kohdesivulta');
    await expect(page.getByTestId('capture-chip-site-default')).toHaveCount(0);
    await input(page).press('Enter');
    await expect(page.getByTestId('capture-status')).toHaveText(`Saved: Kohdesivulta → ${en['nav.inbox']}`);
    expect((await tasksIn(instance, s.w, s.inbox)).find((t) => t.title === 'Kohdesivulta')?.siteId).toBeNull();
  });
});

test.describe("CI runs 43641062306 and 43570984275: `j` pressed on a site's page before its tasks have arrived", () => {
  test('`j` `j` pressed while the site page loads move the focus to the second task once the tasks arrive', async ({ page, instance }) => {
    await openApp(page, instance, '/site-visit');
    await expect(page.getByTestId('site-visit-link').first()).toHaveText(SEED_SITES.main);
    // The page gets the site's tasks 800 ms after the server has answered.
    const late = await lateAnswers(page, (url) => /\/sites\/sites\/[^/]+\/tasks$/.test(url.pathname), 'GET', 800);
    await page.getByTestId('site-visit-link').first().click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    // The keys were pressed before the tasks came.
    expect(late.answered()).toBe(0);
    await expect(page.getByTestId('site-task-title')).toHaveText([SEED_SITE_TASKS.meter, SEED_TASKS.install]);
    await expect(page.getByTestId('site-task-title').nth(1)).toBeFocused();
  });
});
