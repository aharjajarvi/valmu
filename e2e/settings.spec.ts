// T-047 (`D-076`; spec § 6 "Settings", "Backups & status", § 6.1, § 3.1): Settings as a list of
// sections in three groups, one section open, each with its own address; the setting row and the save
// rule; one row form for the lists; the Backups tiles; Status as its own section; the links into
// Settings. The traps of docs/tasks/T-047.md:
// T1 each address is opened and the heading of the open section is checked;
// T2 the test switches to the second seeded workspace and checks the group heading and a tag only it has;
// T3 a value that saves at once, and a group saved with Save, is read again after a reload or through the API;
// T4 each tile is checked with and without its warning (the other disk is a stand-in answer of the API);
// T5 the Files tab and the `?` overlay have no file-root form and no rebinding;
// T6 the actions of the "more" menus that the older specs do not use are used here.
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { FeatureRowsResponse, UserSettings, WorkspaceBackupsResponse, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_LOCATIONS, SEED_SITES, SEED_TAGS, WORKSPACE_NAMES } from '@valmu/testkit';
import { FEATURE_KEYS } from '@valmu/schema';
import { listedSections, SETTINGS_SECTIONS } from '../apps/web/src/settings/sections.ts';
import { expect, test } from './fixtures.ts';
import { appReady, audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

async function ids(instance: IsolatedInstance): Promise<{ work: string; other: string }> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const work = list.find((w) => w.settings?.name === WORKSPACE_NAMES[0])?.id;
  const other = list.find((w) => w.settings?.name === WORKSPACE_NAMES[1])?.id;
  if (!work || !other) throw new Error('the seeded workspaces are missing');
  return { work, other };
}

async function workspaceSettings(instance: IsolatedInstance, id: string) {
  const settings = WorkspaceResponse.parse(await (await instance.api(`/api/w/${id}/settings`)).json()).workspace.settings;
  if (!settings) throw new Error('no settings');
  return settings;
}

/** The app in English on the seeded workspace with every feature, at `path`. */
async function openApp(page: Page, instance: IsolatedInstance, path: string): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
}

const heading = (page: Page) => page.getByTestId('settings-section-heading');
const crumbs = (page: Page) => page.getByTestId('breadcrumb').getByTestId('breadcrumb-part');

/** Every setting row of `scope` has a label and one line of help. */
async function expectRowsWithHelp(scope: Locator): Promise<void> {
  const rows = scope.locator('[data-setting-row]');
  const count = await rows.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    await expect(row.locator('label, span').first()).not.toBeEmpty();
    await expect(row.getByTestId('setting-help')).toHaveCount(1);
    await expect(row.getByTestId('setting-help')).not.toBeEmpty();
  }
}

test('C1, T1: each address opens its section with its heading; /settings opens General; the path is Settings › section', async ({ page, instance }) => {
  await openApp(page, instance, '/settings');
  await expect(heading(page)).toHaveText(en['settings.section.general']);
  await expect(crumbs(page)).toHaveText([en['nav.settings'], en['settings.section.general']]);
  await expect(page.getByTestId('settings-nav-general')).toHaveAttribute('aria-current', 'page');
  // The list holds every section, in the order of the table (the workspace has every feature on).
  await expect(page.getByTestId('settings-nav').getByRole('link')).toHaveCount(SETTINGS_SECTIONS.length);
  for (const [i, s] of SETTINGS_SECTIONS.entries()) await expect(page.getByTestId('settings-nav').getByRole('link').nth(i)).toHaveAttribute('data-testid', `settings-nav-${s.id}`);

  for (const s of SETTINGS_SECTIONS) {
    await page.goto(`/settings/${s.id}`);
    await appReady(page);
    await expect(heading(page), s.id).toHaveText(en[s.label]);
    await expect(page.locator(`[data-section="${s.id}"]`), s.id).toHaveCount(1);
    await expect(page.getByTestId(`settings-nav-${s.id}`), s.id).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('[data-testid^="settings-nav-"][aria-current="page"]'), s.id).toHaveCount(1);
    await expect(crumbs(page), s.id).toHaveText([en['nav.settings'], en[s.label]]);
  }
  // A click in the list opens the address of the section.
  await page.getByTestId('settings-nav-tags').click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/tags');
  await expect(heading(page)).toHaveText(en['settings.section.tags']);
  // An address that is no section says so.
  await page.goto('/settings/no-such-section');
  await appReady(page);
  await expect(page.getByTestId('settings-unknown')).toHaveText(en['settings.unknownSection']);
});

test('C2, T2: the groups have their headings; the first follows a switch of workspace; Sites and Custom fields are listed only while their feature is on', async ({ page, instance }) => {
  const { work, other } = await ids(instance);
  const onlyOther = 'vain toiminimellä';
  const onlyWork = 'vain työssä';
  for (const [w, name] of [
    [other, onlyOther],
    [work, onlyWork],
  ] as const) {
    const created = await instance.api(`/api/w/${w}/tags`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    expect(created.status).toBe(201);
  }

  await openApp(page, instance, '/settings/tags');
  const workspaceName = page.getByTestId('settings-group-workspace-name');
  await expect(workspaceName).toHaveText(WORKSPACE_NAMES[0] ?? '');
  await expect(page.getByTestId('settings-group-workspace').getByTestId('workspace-dot')).toHaveCount(1);
  await expect(page.getByTestId('settings-group-personal')).toHaveText(en['settings.group.personal']);
  await expect(page.getByTestId('settings-group-installation')).toHaveText(en['settings.group.installation']);
  const groupOf = async (id: string) => (await page.getByTestId(`settings-nav-${id}`).locator('xpath=ancestor::ul/preceding-sibling::h2').getAttribute('data-testid')) ?? '';
  for (const s of SETTINGS_SECTIONS) expect(await groupOf(s.id), s.id).toBe(`settings-group-${s.group}`);
  await expect(page.getByTestId('settings-nav-sites')).toBeVisible();
  await expect(page.getByTestId('settings-nav-custom-fields')).toBeVisible();
  const chips = page.getByTestId('settings-tags').getByTestId('tag-row-chip');
  await expect(chips.filter({ hasText: SEED_TAGS.urgent })).toHaveCount(1);
  await expect(chips.filter({ hasText: onlyWork })).toHaveCount(1);
  await expect(chips.filter({ hasText: onlyOther })).toHaveCount(0);

  // The second seeded workspace (first in sort order, no optional feature).
  await page.keyboard.press('Alt+Shift+1');
  await expect(workspaceName).toHaveText(WORKSPACE_NAMES[1] ?? '');
  await expect(page).toHaveURL((url) => url.pathname === '/settings/tags');
  await expect(chips.filter({ hasText: onlyOther })).toHaveCount(1);
  await expect(chips.filter({ hasText: onlyWork })).toHaveCount(0);
  await expect(page.getByTestId('settings-nav-sites')).toHaveCount(0);
  await expect(page.getByTestId('settings-nav-custom-fields')).toHaveCount(0);
  expect(listedSections([]).map((s) => s.id)).not.toContain('sites');

  // Switched on in Features, Sites is listed; switched off, it is gone again.
  await page.getByTestId('settings-nav-features').click();
  const sites = page.getByTestId('editor-feature-sites');
  await sites.check();
  await expect(page.getByTestId('feature-row-sites').getByTestId('feature-saved')).toHaveText(en['settings.saved']);
  await expect(page.getByTestId('settings-nav-sites')).toBeVisible();
  await expect(page.getByTestId('settings-nav-custom-fields')).toHaveCount(0);
  // The seed gives this workspace site rows too: switching off asks first.
  const rows = FeatureRowsResponse.parse(await (await instance.api(`/api/w/${other}/feature-rows`)).json()).rows.sites ?? 0;
  await sites.uncheck();
  if (rows > 0) await page.getByTestId('feature-off-confirm').getByTestId('feature-off-confirm-yes').click();
  await expect(page.getByTestId('feature-row-sites').getByTestId('feature-saved')).toHaveText(en['settings.saved']);
  await expect(page.getByTestId('settings-nav-sites')).toHaveCount(0);
});

test.describe('the save rule', () => {
  test('C3, C6, T3: General is one group with one Save, enabled while a value differs and is valid; Features has one row per feature, saved at once', async ({ page, instance }) => {
    const { work } = await ids(instance);
    await openApp(page, instance, '/settings/general');
    const general = page.getByTestId('settings-general');
    await expectRowsWithHelp(general);
    for (const id of ['editor-name', 'editor-accent-text', 'editor-prefix', 'editor-time-zone', 'editor-currency', 'editor-vat']) await expect(general.getByTestId(id)).toBeVisible();
    const save = general.getByTestId('editor-save');
    await expect(general.getByTestId('editor-save')).toHaveCount(1);
    await expect(save).toBeDisabled();
    await general.getByTestId('editor-vat').fill('24');
    await expect(save).toBeEnabled();
    await general.getByTestId('editor-vat').fill('abc');
    await expect(save).toBeDisabled();
    await general.getByTestId('editor-vat').fill('25,5');
    await expect(save).toBeDisabled();
    await general.getByTestId('editor-vat').fill('24');
    await general.getByTestId('editor-currency').fill('SEK');
    await save.click();
    await expect(general.getByTestId('workspace-editor-saved')).toHaveText(en['settings.saved']);
    await expect(save).toBeDisabled();
    expect(await workspaceSettings(instance, work)).toMatchObject({ vatBasisPoints: 2400, currency: 'SEK' });
    await page.reload();
    await appReady(page);
    await expect(general.getByTestId('editor-vat')).toHaveValue('24');
    await expect(general.getByTestId('editor-currency')).toHaveValue('SEK');
    // The archive is in the block of destructive actions, with a sentence.
    await expect(general.getByTestId('settings-danger').getByTestId('danger-text')).toHaveText(en['settings.workspaces.archiveText']);
    await expect(general.getByTestId('settings-danger').getByTestId('editor-archive')).toBeVisible();

    await page.getByTestId('settings-nav-features').click();
    const features = page.getByTestId('settings-features');
    await expectRowsWithHelp(features);
    await expect(features.locator('[data-setting-row]')).toHaveCount(FEATURE_KEYS.length);
    for (const key of FEATURE_KEYS) {
      const row = features.getByTestId(`feature-row-${key}`);
      await expect(row.getByTestId('setting-help'), key).toHaveText(en[`settings.features.help.${key}` as keyof typeof en]);
      await expect(row.getByTestId('feature-rows'), key).toHaveText(/^\d+ rows$/);
      await expect(row.getByRole('switch'), key).toHaveCount(1);
    }
    await expect(features.getByTestId('feature-row-meetings').getByTestId('feature-rows')).not.toHaveText('0 rows');
    await expect(features.getByRole('button', { name: en['settings.save'] })).toHaveCount(0);
    // A switch saves at once: no Save, "Saved", and the stored value after a reload.
    await features.getByTestId('editor-feature-sheet-blocks').uncheck();
    await expect(features.getByTestId('feature-row-sheet-blocks').getByTestId('feature-saved')).toHaveText(en['settings.saved']);
    expect((await workspaceSettings(instance, work)).features).not.toContain('sheet-blocks');
    await page.reload();
    await appReady(page);
    await expect(features.getByTestId('editor-feature-sheet-blocks')).not.toBeChecked();
    await features.getByTestId('editor-feature-sheet-blocks').check();
    await expect(features.getByTestId('feature-row-sheet-blocks').getByTestId('feature-saved')).toHaveText(en['settings.saved']);
    expect((await workspaceSettings(instance, work)).features).toContain('sheet-blocks');
    // The two forms share the version: Save of General after a switch is not refused as a conflict.
    await page.getByTestId('settings-nav-general').click();
    await general.getByTestId('editor-vat').fill('10');
    await general.getByTestId('editor-save').click();
    await expect(general.getByTestId('workspace-editor-saved')).toBeVisible();
    expect((await workspaceSettings(instance, work)).vatBasisPoints).toBe(1000);
  });

  test('C6, T3: the attention thresholds and the backup folders are groups with one Save; "Export every night" saves at once', async ({ page, instance }) => {
    const { work } = await ids(instance);
    await openApp(page, instance, '/settings/attention');
    const attention = page.getByTestId('settings-attention');
    await expectRowsWithHelp(attention);
    const save = attention.getByTestId('attention-settings-save');
    const dueSoon = attention.getByLabel(en['overview.settings.dueSoonDays']);
    await expect(save).toBeDisabled();
    await dueSoon.fill('0');
    await expect(save).toBeDisabled();
    await dueSoon.fill('12');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(attention.getByTestId('attention-settings-message')).toHaveText(en['overview.settings.saved']);
    await page.reload();
    await appReady(page);
    await expect(attention.getByLabel(en['overview.settings.dueSoonDays'])).toHaveValue('12');
    await expect(attention.getByTestId('attention-settings-save')).toBeDisabled();

    await page.getByTestId('settings-nav-backups').click();
    const backups = page.getByTestId('settings-backups');
    await expectRowsWithHelp(backups);
    const folders = backups.getByTestId('backup-folders');
    const saveFolders = folders.getByTestId('backup-save-folders');
    await expect(saveFolders).toBeDisabled();
    await folders.getByTestId('export-folder').fill('vienti');
    await expect(saveFolders).toBeDisabled();
    await expect(backups).toContainText(en['settings.backups.folderInvalid']);
    // An export folder beside the data directory (one inside it is refused), removed at the end.
    const exportDir = path.join(path.dirname(instance.dataDir), `${path.basename(instance.dataDir)}-vienti`);
    mkdirSync(exportDir, { recursive: true });
    test.info().attach('export folder', { body: exportDir });
    await folders.getByTestId('export-folder').fill(exportDir);
    await expect(saveFolders).toBeEnabled();
    await saveFolders.click();
    await expect(backups.getByTestId('backup-folders-saved')).toHaveText(en['settings.saved']);
    const stored = async () => WorkspaceBackupsResponse.parse(await (await instance.api(`/api/w/${work}/backups`)).json()).settings;
    expect((await stored()).exportDir).toBe(exportDir);
    // A switch: saved at once, with "Saved".
    await backups.getByTestId('export-enabled').check();
    await expect(backups.getByTestId('export-enabled-saved')).toHaveText(en['settings.saved']);
    expect((await stored()).exportEnabled).toBe(true);
    await page.reload();
    await appReady(page);
    await expect(backups.getByTestId('export-enabled')).toBeChecked();
    await expect(backups.getByTestId('export-folder')).toHaveValue(exportDir);
    rmSync(exportDir, { recursive: true, force: true });
  });
});

test('C4: Workspaces lists every workspace; "New" opens a dialog; a workspace that is not active opens its General and Features with its name; move down', async ({ page, instance }) => {
  const { work, other } = await ids(instance);
  await openApp(page, instance, '/settings/workspaces');
  const section = page.getByTestId('settings-workspaces');
  await expect(section.getByTestId('workspace-row')).toHaveCount(2);
  for (const row of await section.getByTestId('workspace-row').all()) {
    await expect(row.getByTestId('workspace-edit')).toBeVisible();
    await expect(row.getByTestId('workspace-more')).toBeVisible();
  }
  await section.getByTestId('workspace-new-open').click();
  const dialog = page.getByTestId('workspace-new-dialog');
  await expect(dialog.getByRole('heading')).toHaveText(en['settings.workspaces.new.title']);
  await expect(dialog.getByTestId('workspace-new')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The workspace that is not active: Toiminimi, with no optional feature.
  const name = WORKSPACE_NAMES[1] ?? '';
  await section.getByRole('button', { name: `Edit: ${name}` }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/settings/workspaces/${other}`);
  const own = page.getByTestId('settings-workspace');
  await expect(own.getByTestId('settings-section-heading')).toHaveText(en['settings.workspaces.editTitle'].replace('{name}', name));
  await expect(own.getByRole('heading', { name: en['settings.section.general'], exact: true })).toBeVisible();
  await expect(own.getByRole('heading', { name: en['settings.section.features'], exact: true })).toBeVisible();
  await expect(own.getByTestId('editor-name')).toHaveValue(name);
  await expect(own.getByTestId('editor-time-zone')).toHaveValue('America/Los_Angeles');
  await expect(own.locator('[data-testid^="feature-row-"]')).toHaveCount(FEATURE_KEYS.length);
  for (const key of FEATURE_KEYS) await expect(own.getByTestId(`editor-feature-${key}`)).not.toBeChecked();
  await expect(crumbs(page)).toHaveText([en['nav.settings'], en['settings.section.workspaces'], name]);
  await expect(page.getByTestId('settings-nav-workspaces')).toHaveAttribute('aria-current', 'page');
  // The active workspace stays the active one.
  await expect(page.getByTestId('workspace-header-name')).toHaveText(WORKSPACE_NAMES[0] ?? '');
  // A switch there saves that workspace, not the active one.
  await own.getByTestId('editor-feature-ideas').check();
  await expect(own.getByTestId('feature-row-ideas').getByTestId('feature-saved')).toBeVisible();
  expect((await workspaceSettings(instance, other)).features).toEqual(['ideas']);
  expect((await workspaceSettings(instance, work)).features).toContain('ideas');

  // Move down (T6): Toiminimi is first in sort order.
  await page.getByTestId('settings-nav-workspaces').click();
  await expect(section.getByTestId('workspace-row-name')).toHaveText([name, WORKSPACE_NAMES[0] ?? '']);
  await section.getByRole('button', { name: `More actions: ${name}` }).click();
  await section.getByTestId('workspace-down').click();
  await expect(section.getByTestId('workspace-row-name')).toHaveText([WORKSPACE_NAMES[0] ?? '', name]);
  const order = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces.map((w) => w.id);
  expect(order).toEqual([work, other]);
});

test('C5, T3, T5: theme and language in Appearance and language follow the top bar; rebinding only in Shortcuts; the file roots only in File folders', async ({ page, instance }) => {
  const s = await ids(instance);
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page, instance, '/settings/appearance');
  const section = page.getByTestId('settings-appearance');
  await expectRowsWithHelp(section);
  const theme = section.getByTestId('settings-theme');
  await theme.selectOption('dark');
  await expect(section.getByTestId('settings-theme-saved')).toHaveText(en['settings.saved']);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByTestId('theme-button')).toHaveAttribute('data-setting', 'dark');
  const me = async () => UserSettings.parse(await (await instance.api('/api/me/settings')).json());
  expect((await me()).theme).toBe('dark');
  // The top-bar button changes the same setting.
  await page.getByTestId('theme-button').click();
  await expect(theme).toHaveValue('system');
  await expect.poll(async () => (await me()).theme).toBe('system');
  await page.reload();
  await appReady(page);
  await expect(theme).toHaveValue('system');

  const language = section.getByTestId('settings-language');
  await language.selectOption('fi');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fi');
  await expect(page.getByTestId('language-button')).toHaveAttribute('data-setting', 'fi');
  await expect(section.getByTestId('settings-language-saved')).toHaveText(MESSAGES.fi['settings.saved']);
  expect((await me()).language).toBe('fi');
  await setLanguage(page, 'en');
  await expect(language).toHaveValue('en');

  // The `?` overlay lists the bindings, has no rebinding and no switch, and links to Shortcuts.
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: en['shortcuts.title'] });
  await expect(help.getByTestId('shortcut-goto.tasks')).toBeVisible();
  await expect(help.getByRole('button', { name: en['shortcuts.change'], exact: false })).toHaveCount(0);
  await expect(help.getByRole('switch')).toHaveCount(0);
  await expect(help.getByRole('checkbox')).toHaveCount(0);
  await expect(help.getByRole('button', { name: en['shortcuts.resetAll'] })).toHaveCount(0);
  await help.getByTestId('shortcut-help-settings').click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/shortcuts');
  const shortcuts = page.getByTestId('settings-shortcuts');
  await expectRowsWithHelp(shortcuts);
  await expect(shortcuts.getByRole('switch', { name: en['shortcuts.singleKey'] })).toBeChecked();
  await expect(shortcuts.getByTestId('shortcut-goto.tasks').getByRole('button', { name: en['shortcuts.change'], exact: false })).toBeVisible();

  // The Files tab has no file-root form; it links to File folders, which has it.
  const tree = (await (await instance.api(`/api/w/${s.work}/tree`)).json()) as { items: { id: string; name: string | null }[] };
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  await page.goto(`/projects/${covec}/files`);
  await appReady(page);
  await expect(page.getByTestId('files-roots-settings')).toBeVisible();
  await expect(page.getByTestId('file-root-form')).toHaveCount(0);
  await expect(page.getByTestId('file-roots')).toHaveCount(0);
  await page.getByTestId('files-roots-settings').click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/folders');
  await expect(page.getByTestId('file-roots').getByTestId('file-root-form')).toBeVisible();
});

test('C7, T6: every list row has an edit button and a "more" menu; the remaining menu actions work', async ({ page, instance }) => {
  await openApp(page, instance, '/settings/sites');
  const sites = page.getByTestId('settings-sites');
  const siteRow = (name: string) => sites.getByTestId('site-row').filter({ has: page.getByTestId('site-name').getByText(name, { exact: true }) });
  const main = siteRow(SEED_SITES.main);
  for (const row of [main, main.getByTestId('location-row').first()]) {
    await expect(row.locator('[data-testid$="-more"]').first()).toBeVisible();
  }
  await expect(main.getByTestId('site-edit')).toHaveAccessibleName(en['settings.sites.edit'].replace('{name}', SEED_SITES.main));
  // Site down.
  await expect(sites.getByTestId('site-name').first()).toHaveText(SEED_SITES.main);
  await main.getByTestId('site-more').click();
  await expect(main.getByTestId('site-more-menu').getByRole('menuitem')).toHaveText([
    en['settings.moveUp'],
    en['settings.moveDown'],
    en['site.locations.add'],
    en['site.archive'],
    en['site.merge'],
    en['site.delete'],
  ]);
  await main.getByTestId('site-down').click();
  await expect(sites.getByTestId('site-name').nth(1)).toHaveText(SEED_SITES.main);
  // Location down, then merge.
  const location = (name: string) => main.getByTestId('location-row').filter({ hasText: name });
  await expect(main.getByTestId('location-name').first()).toHaveText(SEED_LOCATIONS.first);
  await location(SEED_LOCATIONS.first).getByTestId('location-more').click();
  await location(SEED_LOCATIONS.first).getByTestId('location-down').click();
  await expect(main.getByTestId('location-name').nth(1)).toHaveText(SEED_LOCATIONS.first);
  await location(SEED_LOCATIONS.first).getByTestId('location-more').click();
  await location(SEED_LOCATIONS.first).getByTestId('location-merge').click();
  await page.getByTestId('location-merge-form-into').selectOption({ label: SEED_LOCATIONS.second });
  await page.getByTestId('location-merge-form-confirm').click();
  await expect(location(SEED_LOCATIONS.first)).toHaveCount(0);
  await expect(sites.getByTestId('sites-error')).toHaveCount(0);

  // Custom field up.
  await page.getByTestId('settings-nav-custom-fields').click();
  const fields = page.getByTestId('settings-custom-fields');
  const second = (await fields.getByTestId('cf-field-row-name').nth(1).textContent()) ?? '';
  const secondRow = fields.getByTestId('cf-field-row').filter({ has: page.getByTestId('cf-field-row-name').getByText(second, { exact: true }) });
  await expect(secondRow.getByTestId('cf-field-edit')).toBeVisible();
  await expect(secondRow.getByTestId('cf-field-row-uses')).toBeVisible();
  await secondRow.getByTestId('cf-field-more').click();
  await secondRow.getByTestId('cf-field-up').click();
  await expect(fields.getByTestId('cf-field-row-name').first()).toHaveText(second);

  // Tags: name, count, edit, "more".
  await page.getByTestId('settings-nav-tags').click();
  const tag = page.getByTestId('tag-row').first();
  for (const id of ['tag-row-chip', 'tag-row-uses', 'tag-edit', 'tag-more']) await expect(tag.getByTestId(id)).toBeVisible();
  await page.mouse.move(0, 0);
  const colours = await audit(page);
  expect(colours.lowContrast).toEqual([]);
  expect(colours.hardCoded).toEqual([]);
});

test('C8, T4: the three tiles of Backups, each with and without its warning; the mark in the section list; restore in the block of destructive actions', async ({ page, instance }) => {
  await openApp(page, instance, '/settings/backups');
  const section = page.getByTestId('settings-backups');
  const tile = (name: 'encryption' | 'target' | 'last') => section.getByTestId(`backup-tile-${name}`);
  const mark = page.getByTestId('settings-nav-backups').getByTestId('settings-nav-mark');
  // Before: no key, the default folder on the data's disk, no backup.
  await expect(tile('encryption')).toHaveAttribute('data-state', 'warning');
  await expect(tile('encryption').getByTestId('backup-key-set-up')).toHaveText(en['backup.key.setUp']);
  await expect(tile('target')).toHaveAttribute('data-state', 'warning');
  await expect(tile('target').getByTestId('backup-target-state')).toHaveText(en['settings.backups.target.sameDisk']);
  await tile('target').getByTestId('backup-choose-folder').click();
  await expect(section.getByTestId('backup-target')).toBeFocused();
  await expect(tile('last')).toHaveAttribute('data-state', 'warning');
  await expect(tile('last').getByTestId('backup-last')).toHaveText(en['settings.backups.never']);
  await expect(mark).toBeVisible();
  // The mark is in every section's list, not only in Backups.
  await page.getByTestId('settings-nav-tags').click();
  await expect(mark).toBeVisible();
  await page.getByTestId('settings-nav-backups').click();

  // The key set up: the encryption tile is fine.
  await tile('encryption').getByTestId('backup-key-set-up').click();
  await expect(tile('encryption').getByTestId('backup-passphrase')).not.toBeEmpty();
  await tile('encryption').getByRole('button', { name: en['backup.key.stored'] }).click();
  await expect(tile('encryption')).toHaveAttribute('data-state', 'ok');
  await expect(tile('encryption').getByTestId('backup-key-ready')).toBeVisible();
  await expect(tile('encryption').getByTestId('backup-key-set-up')).toHaveCount(0);
  // A backup: the last tile shows its time.
  await tile('last').getByTestId('backup-now').click();
  await expect(tile('last')).toHaveAttribute('data-state', 'ok');
  await expect(tile('last').getByTestId('backup-last')).toHaveText(/^\d{1,2} \w{3} \d{4} \d{2}:\d{2}$/);
  // The folder is still on the data's disk: still marked.
  await expect(tile('target')).toHaveAttribute('data-state', 'warning');
  await expect(mark).toBeVisible();

  // The stand-in for a folder on another disk: the API's answer for the folder says so.
  await page.route('**/api/w/*/backups', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = WorkspaceBackupsResponse.parse(await response.json());
    await route.fulfill({ response, json: { ...body, target: { ...body.target, sameDisk: false }, warnings: body.warnings.filter((w) => w !== 'target-same-disk') } });
  });
  await page.reload();
  await appReady(page);
  await expect(tile('target')).toHaveAttribute('data-state', 'ok');
  await expect(tile('target').getByTestId('backup-target-state')).toHaveText(en['settings.backups.target.otherDisk']);
  await expect(tile('target').getByTestId('backup-choose-folder')).toHaveCount(0);
  await expect(tile('encryption')).toHaveAttribute('data-state', 'ok');
  await expect(tile('last')).toHaveAttribute('data-state', 'ok');
  await expect(mark).toHaveCount(0);

  // Restore: in the block of destructive actions at the end, with what it replaces.
  const danger = section.getByTestId('settings-danger');
  await expect(danger.getByTestId('restore-block').getByTestId('danger-text')).toHaveText(en['settings.backups.restoreText']);
  await expect(danger.getByTestId('restore-select').locator('option')).toHaveCount(1);
  await expect(danger.getByTestId('restore-open')).toHaveText(en['backup.restore']);
  await expect(danger.getByTestId('backup-upload')).toBeAttached();
  await expect(section.getByTestId('backup-row').getByRole('button', { name: en['backup.restore'] })).toHaveCount(0);
  await page.mouse.move(0, 0);
  expect((await audit(page)).lowContrast).toEqual([]);
});

test('C9: Status is its own section: version, database sizes, last backup, export and restore, invariants with "Check now", log folder; no "last restore check"', async ({ page, instance }) => {
  await openApp(page, instance, '/settings/status');
  const status = page.getByTestId('settings-status');
  await expect(status.getByTestId('status-app-version')).toHaveText(/version \d+\.\d+\.\d+, schema \d+ \(instance\) and \d+ \(workspace\)/);
  await expect(status.getByTestId('status-database')).toHaveCount(3);
  for (const label of ['status.lastBackup', 'status.lastExport', 'status.lastRestore', 'status.invariants', 'status.logFolder'] as const) await expect(status).toContainText(en[label]);
  await expect(status.getByTestId('status-log-folder')).not.toBeEmpty();
  await expect(status).not.toContainText(/restore check/i);
  await expect(page.getByTestId('settings-backups')).toHaveCount(0);
  const before = await status.getByTestId('status-invariants').textContent();
  await status.getByTestId('status-check-now').click();
  await expect(status.getByTestId('status-invariants')).toHaveText(/checks passed/);
  await expect(status.getByTestId('backup-error')).toHaveCount(0);
  expect(before).toMatch(/checks passed/);
});

test('C10: the command palette lists each section of Settings and opens it; the page of a feature that is off links to Features', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  for (const s of SETTINGS_SECTIONS) {
    await page.keyboard.press('Control+k');
    const palette = page.getByTestId('palette');
    await palette.getByTestId('palette-input').fill(en[s.label]);
    const option = palette.getByTestId('palette-option').and(page.locator('[data-kind="setting"]')).filter({ has: page.getByText(en[s.label], { exact: true }) });
    await expect(option, s.id).toHaveCount(1);
    await expect(option).toContainText(en['settings.palette.kind']);
    await option.click();
    await expect(page, s.id).toHaveURL((url) => url.pathname === `/settings/${s.id}`);
    await expect(heading(page)).toHaveText(en[s.label]);
  }
  // In the workspace without optional features, Sites is no palette entry.
  await page.keyboard.press('Alt+Shift+1');
  await expect(page.getByTestId('workspace-header-name')).toHaveText(WORKSPACE_NAMES[1] ?? '');
  await page.keyboard.press('Control+k');
  await page.getByTestId('palette-input').fill(en['settings.section.sites']);
  await expect(page.getByTestId('palette-option').and(page.locator('[data-kind="setting"]'))).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.goto('/meetings');
  await appReady(page);
  await expect(page.getByTestId('feature-off-settings')).toHaveText(en['shell.featureOff.settings']);
  await page.getByTestId('feature-off-settings').click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/features');
});
