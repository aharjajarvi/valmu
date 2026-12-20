// T-033: the workspace client (spec § 3.1, UC19, § 6) and the Playwright parts of spec § 12.5,
// rows "Workspaces" and "Feature toggles", and the end-to-end line "Workspace switch shows no data
// from the other workspace". The workspace tests run with 1 and with 5 seeded workspaces whose
// names hold `åäö`, quotes, an emoji and a double space (packages/testkit WORKSPACE_NAMES); no
// name, count or order is assumed: the expected values are read from the API.
//
// Trap T1: each seeded workspace has its own name, capture prefix and colour, and after every
// switch the test looks for the name and the prefix of every OTHER workspace on the page.
import path from 'node:path';
import { readdirSync, rmSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { type WorkspaceSummary, WorkspaceListResponse, WorkspaceResponse, FeatureRowsResponse } from '@valmu/schema';
import { dumpDatabaseFile, type IsolatedInstance } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { accentVariant } from '../apps/web/src/theme/accent.ts';
import { expect, test } from './fixtures.ts';
import { appReady, audit, MESSAGES, visibleTexts } from './shell-helpers.ts';

const en = MESSAGES.en;

async function workspaces(instance: IsolatedInstance): Promise<WorkspaceSummary[]> {
  return WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
}

/** The switcher's entries as the client builds them: not archived, in the API's order. */
async function entries(instance: IsolatedInstance): Promise<WorkspaceSummary[]> {
  return (await workspaces(instance)).filter((w) => !w.settings?.archivedAt);
}

/** The canonical dump of a workspace database without its settings row (which a toggle changes). */
function contentDump(instance: IsolatedInstance, w: WorkspaceSummary) {
  const dump = dumpDatabaseFile(path.join(instance.dataDir, w.dir, 'data.db'));
  const { workspace_settings: _settings, ...tables } = dump.tables;
  return { schema: dump.schema, tables };
}

async function rootAccent(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim());
}

async function theme(page: Page): Promise<'light' | 'dark'> {
  return (await page.locator('html').getAttribute('data-theme')) === 'dark' ? 'dark' : 'light';
}

/** The header and the switcher show `w`, the page accent is its variant, and no other workspace's name or prefix is on the page (T1). */
async function expectActive(page: Page, w: WorkspaceSummary, all: readonly WorkspaceSummary[]): Promise<void> {
  const s = w.settings;
  if (!s) throw new Error('expected a workspace with settings');
  await expect(page.getByTestId('workspace-header-name')).toHaveText(s.name);
  // T-043: the header's name is the label of the switcher's button in the top bar.
  await expect(page.getByTestId('workspace-switcher-button')).toHaveAccessibleName(en['workspace.switcher.label'].replace('{name}', s.name));
  await expect(page.getByTestId('top-bar').getByTestId('workspace-switcher-button').getByTestId('workspace-header-name')).toHaveText(s.name);
  await expect(page.getByTestId('workspace-menu')).toHaveCount(0);
  if (s.capturePrefix) await expect(page.getByTestId('workspace-header-prefix')).toContainText(s.capturePrefix);
  else await expect(page.getByTestId('workspace-header-prefix')).toHaveCount(0);
  expect(await rootAccent(page)).toBe(accentVariant(s.accentColour, await theme(page)).accent);

  const others = all.filter((o) => o.id !== w.id && o.settings).flatMap((o) => [o.settings?.name ?? '', o.settings?.capturePrefix ?? '']).filter(Boolean);
  const texts = await visibleTexts(page);
  expect(texts.length).toBeGreaterThan(10);
  expect(
    texts.filter((t) => others.some((o) => t.includes(o))),
    `text of another workspace while ${s.name} is active`,
  ).toEqual([]);
}

/** T-047: opens the "more" menu of the row of `name` in Settings → Workspaces and chooses `entry`. */
async function rowAction(page: Page, name: string, entry: 'workspace-up' | 'workspace-down' | 'workspace-archive'): Promise<void> {
  await page.getByTestId('settings-workspaces').getByRole('button', { name: `More actions: ${name}` }).click();
  await page.getByTestId('workspace-more-menu').getByTestId(entry).click();
}

async function switchWithMenu(page: Page, n: number): Promise<void> {
  await page.getByTestId('workspace-switcher-button').click();
  await page.getByTestId(`workspace-option-${n}`).click();
}

test.describe('first start', () => {
  test.use({ instanceOptions: { empty: true } });

  test('T-033 C1: the first start asks for the name of the first workspace, then the shell shows it', async ({ page, instance }) => {
    await page.goto('/');
    await expect(page.getByTestId('first-start')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(en['firstStart.title']);
    await expect(page.getByTestId('first-start-create')).toBeDisabled();
    const name = 'Työ  åäö "eka" 🏠';
    await page.getByLabel(en['firstStart.nameLabel']).fill(name);
    await page.getByTestId('first-start-create').click();

    await appReady(page);
    await expect(page.getByTestId('workspace-header-name')).toHaveText(name);
    const list = await workspaces(instance);
    expect(list.map((w) => w.settings?.name)).toEqual([name]);
    expect((await (await instance.api('/api/me')).json()).firstStart).toBe(false);
    await expectActive(page, list[0] as WorkspaceSummary, list);
    // Created with the preset `everything`: the built optional screens are in the navigation.
    await expect(page.getByTestId('nav-meetings')).toBeVisible();
  });
});

for (const count of [1, 5]) {
  test.describe(`${count} workspace(s)`, () => {
    test.use({ instanceOptions: { workspaces: count } });

    test(`T-033 C1, C2: the switcher and Alt+Shift+n switch in sort order; no data of the other workspace; a reload keeps the choice (${count})`, async ({ page, instance }) => {
      const all = await workspaces(instance);
      const list = await entries(instance);
      expect(list).toHaveLength(count);
      await page.goto('/tasks');
      await appReady(page);
      // Without a stored choice the first workspace in sort order is active.
      await expectActive(page, list[0] as WorkspaceSummary, all);

      await page.getByTestId('workspace-switcher-button').click();
      const menu = page.getByTestId('workspace-menu');
      await expect(menu.getByRole('button')).toHaveCount(count);
      for (const [i, w] of list.entries()) {
        await expect(menu.getByTestId(`workspace-option-${i + 1}`)).toContainText(w.settings?.name ?? '');
        await expect(menu.getByTestId(`workspace-option-${i + 1}`)).toContainText(`Alt+Shift+${i + 1}`);
      }
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);

      // Each workspace in turn: by the menu, then by its shortcut, then from the last back to the first.
      for (const [i, w] of list.entries()) {
        await switchWithMenu(page, i + 1);
        await expectActive(page, w, all);
        expect(new URL(page.url()).pathname).toBe('/tasks');
      }
      for (const [i, w] of [...list.entries()].reverse()) {
        await page.keyboard.press(`Alt+Shift+${i + 1}`);
        await expectActive(page, w, all);
      }
      // A number without a workspace does nothing.
      await page.keyboard.press(`Alt+Shift+${count + 1}`);
      await expectActive(page, list[0] as WorkspaceSummary, all);

      const last = list.at(-1) as WorkspaceSummary;
      await page.keyboard.press(`Alt+Shift+${count}`);
      await expectActive(page, last, all);
      await page.reload();
      await appReady(page);
      await expectActive(page, last, all);
    });

    test(`T-033 C3: create, rename, reorder and archive from Settings → Workspaces (${count})`, async ({ page, instance }) => {
      await page.goto('/settings/workspaces');
      await appReady(page);
      const section = page.getByTestId('settings-workspaces');
      await expect(section.getByTestId('workspace-row')).toHaveCount(count);

      // Create in the dialog of "New workspace" (T-047), with the preset `Minimal`, a colour suggestion and a prefix.
      await section.getByTestId('workspace-new-open').click();
      const form = page.getByTestId('workspace-new-dialog').getByTestId('workspace-new');
      const name = 'Uusi  tila åäö';
      await form.getByLabel(en['settings.workspaces.name']).fill(name);
      await form.getByLabel(en['settings.workspaces.new.start']).selectOption({ label: en['settings.workspaces.new.minimal'] });
      await form.getByLabel(en['settings.workspaces.prefix']).fill('uu:');
      await form.getByRole('button', { name: 'Use the colour #6d3fc4' }).click();
      await form.getByTestId('new-create').click();
      await expect(page.getByTestId('workspace-new-dialog')).toBeHidden();
      await expect(section.getByTestId('workspace-created')).toContainText(name);
      await expect(section.getByTestId('workspace-row')).toHaveCount(count + 1);
      let created = (await workspaces(instance)).find((w) => w.settings?.name === name);
      expect(created?.settings).toMatchObject({ features: [], capturePrefix: 'uu:', accentColour: '#6d3fc4' });
      // It is in the switcher, last in sort order.
      await page.getByTestId('workspace-switcher-button').click();
      await expect(page.getByTestId(`workspace-option-${count + 1}`)).toContainText(name);
      await page.keyboard.press('Escape');

      // Rename: the edit button opens the workspace's own page (T-047).
      await section.getByRole('button', { name: `Edit: ${name}` }).click();
      await expect(page).toHaveURL((url) => url.pathname === `/settings/workspaces/${created?.id}`);
      const editor = page.getByTestId('workspace-editor');
      const renamed = `${name} 2 "x"`;
      await editor.getByLabel(en['settings.workspaces.name']).fill(renamed);
      await editor.getByTestId('editor-save').click();
      await expect(editor.getByTestId('workspace-editor-saved')).toBeVisible();
      created = (await workspaces(instance)).find((w) => w.id === created?.id);
      expect(created?.settings?.name).toBe(renamed);
      await page.getByTestId('settings-nav-workspaces').click();
      await expect(section.getByTestId('workspace-row').last()).toContainText(renamed);

      // Reorder with the "more" menu: move the new workspace to the top; Alt+Shift+1 then opens it.
      for (let i = 0; i < count; i++) {
        await rowAction(page, renamed, 'workspace-up');
        await expect(section.getByTestId('workspace-row').nth(count - 1 - i)).toContainText(renamed);
      }
      await expect(section.getByTestId('workspace-row').first()).toContainText(renamed);
      await section.getByRole('button', { name: `More actions: ${renamed}` }).click();
      await expect(page.getByTestId('workspace-more-menu').getByTestId('workspace-up')).toBeDisabled();
      await page.keyboard.press('Escape');
      expect((await entries(instance))[0]?.id).toBe(created?.id);
      await page.keyboard.press('Alt+Shift+1');
      await expect(page.getByTestId('workspace-header-name')).toHaveText(renamed);

      // Archive: gone from the switcher, still listed in Settings; the active workspace moves to another one.
      await rowAction(page, renamed, 'workspace-archive');
      await expect(section.getByTestId('workspace-row').first()).toContainText(en['settings.workspaces.archived']);
      await expect(page.getByTestId('workspace-header-name')).not.toHaveText(renamed);
      await page.getByTestId('workspace-switcher-button').click();
      await expect(page.getByTestId('workspace-menu').getByRole('button')).toHaveCount(count);
      await expect(page.getByTestId('workspace-menu')).not.toContainText(renamed);
      await page.keyboard.press('Escape');
      expect((await workspaces(instance)).find((w) => w.id === created?.id)?.settings?.archivedAt).not.toBeNull();

      // The page passes the colour audit.
      const result = await audit(page);
      expect(result.lowContrast).toEqual([]);
      expect(result.hardCoded).toEqual([]);
    });

    test.describe('stale edit', () => {
      // The browser logs the refused request (409) as a console error; it is the point of this test.
      test.use({ expectedConsoleErrors: /status of 409 \(Conflict\)/ });

    test(`T-033 C3: a stale edit is refused and the form shows the current values (${count})`, async ({ page, instance }) => {
      const target = (await entries(instance))[0] as WorkspaceSummary;
      // T-047: `/settings` opens General of the active workspace (the first in sort order).
      await page.goto('/settings');
      await appReady(page);
      const editor = page.getByTestId('settings-general').getByTestId('workspace-editor');
      await expect(editor.getByLabel(en['settings.workspaces.name'])).toHaveValue(target.settings?.name ?? '');

      // Another tab or client changes the name meanwhile.
      const elsewhere = 'Muutettu muualla åäö';
      const res = await instance.api(`/api/w/${target.id}/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: target.settings?.version, name: elsewhere }),
      });
      expect(res.status).toBe(200);

      await editor.getByLabel(en['settings.workspaces.vat']).fill('14');
      await editor.getByTestId('editor-save').click();
      await expect(editor.getByTestId('workspace-editor-conflict')).toHaveText(en['settings.workspaces.conflict']);
      await expect(editor.getByLabel(en['settings.workspaces.name'])).toHaveValue(elsewhere);
      await expect(editor.getByLabel(en['settings.workspaces.vat'])).not.toHaveValue('14');
      const stored = WorkspaceResponse.parse(await (await instance.api(`/api/w/${target.id}/settings`)).json()).workspace.settings;
      expect(stored?.vatBasisPoints).toBe(target.settings?.vatBasisPoints);
    });
    });
  });
}

test('§ 6.2 / T-033: the colour picker refuses a colour below 4.5:1 and shows both contrast ratios', async ({ page, instance }) => {
  const target = (await entries(instance))[0] as WorkspaceSummary;
  await page.goto('/settings/general');
  await appReady(page);
  const editor = page.getByTestId('workspace-editor');
  await editor.getByTestId('editor-accent-text').fill('#f1c40f');
  await expect(editor.getByTestId('editor-accent-refused')).toBeVisible();
  await expect(editor.getByTestId('editor-save')).toBeDisabled();
  await editor.getByTestId('editor-accent-text').fill('#0a6e7c');
  await expect(editor.getByTestId('editor-accent-refused')).toHaveCount(0);
  await expect(editor.getByTestId('editor-accent-ratios')).toHaveText(/^Contrast: light \d+\.\d:1, dark \d+\.\d:1$/);
  await editor.getByTestId('editor-save').click();
  await expect(editor.getByTestId('workspace-editor-saved')).toBeVisible();
  // The edited workspace is the active one (the first in sort order): the page accent follows.
  await expect(page.getByTestId('workspace-header-name')).toHaveText(target.settings?.name ?? '');
  const expected = accentVariant('#0a6e7c', await theme(page)).accent;
  await expect.poll(() => rootAccent(page)).toBe(expected);
});

test.describe('feature toggles', () => {
  for (const count of [1, 5]) {
    test.describe(`${count} workspace(s)`, () => {
      test.use({ instanceOptions: { workspaces: count } });

      test(`T-033 C4: switching off a feature with rows shows the count and asks; the navigation entry is gone; re-enabled the rows are there (${count})`, async ({ page, instance }) => {
        // The workspace with the preset `everything` (the first seeded one) is made active.
        const target = (await workspaces(instance)).find((w) => w.settings?.features.includes('time-journal') && w.settings.features.includes('schedule')) as WorkspaceSummary;
        const n = (await entries(instance)).findIndex((w) => w.id === target.id) + 1;
        // Two rows of the time journal through its (development-only) feature route.
        for (let i = 0; i < 2; i++) {
          const res = await instance.api(`/api/w/${target.id}/test/features/time-journal/items`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ kind: 'project' }),
          });
          expect(res.status).toBe(201);
        }
        const before = contentDump(instance, target);
        await page.goto('/settings/features');
        await appReady(page);
        await page.keyboard.press(`Alt+Shift+${n}`);
        await expect(page.getByTestId('workspace-header-name')).toHaveText(target.settings?.name ?? '');
        // T-043: the time journal and the Gantt are not built, so they have no entry; the entry of a
        // built feature screen (Meetings) shows how a feature toggle hides and shows it.
        await expect(page.getByTestId('nav-meetings')).toBeVisible();
        await expect(page.getByTestId('nav-time')).toHaveCount(0);

        // T-047: Settings → Features, one switch per feature, saved at once.
        const editor = page.getByTestId('settings-features');
        const timeJournal = editor.getByTestId('editor-feature-time-journal');
        const confirm = page.getByTestId('feature-off-confirm');

        // Cancel keeps the feature on.
        await timeJournal.click();
        await expect(confirm).toBeVisible();
        await expect(confirm.getByRole('heading')).toHaveText(`Switch off ${en['workspace.feature.time-journal']}?`);
        await expect(confirm.getByTestId('feature-off-rows')).toContainText('2 rows');
        await confirm.getByTestId('feature-off-confirm-no').click();
        await expect(confirm).toBeHidden();
        await expect(timeJournal).toBeChecked();

        // Confirm switches it off; a feature without rows goes off without a question.
        await timeJournal.click();
        await confirm.getByTestId('feature-off-confirm-yes').click();
        await expect(timeJournal).not.toBeChecked();
        await expect(editor.getByTestId('feature-row-time-journal').getByTestId('feature-saved')).toHaveText(en['settings.saved']);
        await expect(editor.getByTestId('editor-feature-schedule')).toBeEnabled();
        await editor.getByTestId('editor-feature-schedule').click();
        await expect(confirm).toBeHidden();
        await expect(editor.getByTestId('editor-feature-schedule')).not.toBeChecked();
        await expect(editor.getByTestId('feature-row-schedule').getByTestId('feature-saved')).toHaveText(en['settings.saved']);
        // The seeded meetings are rows of the feature `meetings`: it asks too.
        await editor.getByTestId('editor-feature-meetings').click();
        await confirm.getByTestId('feature-off-confirm-yes').click();
        await expect(editor.getByTestId('editor-feature-meetings')).not.toBeChecked();
        await expect(editor.getByTestId('feature-row-meetings').getByTestId('feature-saved')).toHaveText(en['settings.saved']);

        await expect(page.getByTestId('nav-meetings')).toHaveCount(0);
        await expect(page.getByTestId('nav-tasks')).toBeVisible();
        // Its "go to" shortcut is gone, and its route says that it is off, with a link to where it is switched on.
        await page.keyboard.press('g');
        await page.keyboard.press('m');
        expect(new URL(page.url()).pathname).toBe('/settings/features');
        await page.goto('/meetings');
        await appReady(page);
        await expect(page.getByTestId('feature-off')).toHaveText(en['workspace.featureOff']);
        await expect(page.getByTestId('feature-off-settings')).toHaveAttribute('href', '/settings/features');
        // A screen that is not built says so, whether its feature is on or off (T-043 C5).
        await page.goto('/time');
        await appReady(page);
        await expect(page.getByTestId('not-in-version')).toHaveText(en['shell.notInVersion']);
        // The routes answer "feature disabled"; the rows stay.
        expect((await instance.api(`/api/w/${target.id}/test/features/time-journal/items`)).status).toBe(403);
        const rows = FeatureRowsResponse.parse(await (await instance.api(`/api/w/${target.id}/feature-rows`)).json()).rows;
        expect(rows['time-journal']).toBe(2);

        // Switched on again: the entry is back and so are the rows.
        await page.goto('/meetings');
        await appReady(page);
        await page.getByTestId('feature-off-settings').click();
        await expect(page).toHaveURL((url) => url.pathname === '/settings/features');
        await editor.getByTestId('editor-feature-time-journal').click();
        await expect(editor.getByTestId('feature-row-time-journal').getByTestId('feature-saved')).toHaveText(en['settings.saved']);
        await editor.getByTestId('editor-feature-meetings').click();
        await expect(editor.getByTestId('feature-row-meetings').getByTestId('feature-saved')).toHaveText(en['settings.saved']);
        await expect(page.getByTestId('nav-meetings')).toBeVisible();
        const back = await instance.api(`/api/w/${target.id}/test/features/time-journal/items`);
        expect(back.status).toBe(200);
        // Spec § 12.5 "Feature toggles": disable with data, re-enable → data unchanged (canonical dump equal).
        expect(contentDump(instance, target)).toEqual(before);
      });
    });
  }
});

/** Damages two of five seeded workspaces before the start: one folder removed, one file left with an unverified migration. */
function damage(dataDir: string): void {
  for (const dir of readdirSync(dataDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const file = path.join(dataDir, dir.name, 'data.db');
    let name: string;
    try {
      const db = new Database(file, { fileMustExist: true });
      name = db.prepare('SELECT name FROM workspace_settings WHERE id = 1').pluck().get() as string;
      if (name === 'Viides  tila') {
        // The newest migration was committed but never verified, and no snapshot exists: the
        // start opens the file read-only (spec § 12.1 step 6).
        db.prepare('UPDATE schema_migration SET verified_at = NULL WHERE version = (SELECT max(version) FROM schema_migration)').run();
      }
      db.close();
    } catch {
      continue;
    }
    if (name === 'Neljäs tila') rmSync(path.join(dataDir, dir.name), { recursive: true });
  }
}

test.describe('a missing and a read-only workspace', () => {
  test.use({
    instanceOptions: { workspaces: 5, beforeStart: damage },
    // The start reports both on purpose.
    expectedServerErrors: /"msg":"(database opened read-only after a failed update|registered workspace database is missing)"/,
  });

  test('T-033 O4: the switcher marks a read-only workspace and cannot open a missing one; Settings shows both', async ({ page, instance }) => {
    const list = await entries(instance);
    const readOnly = list.find((w) => w.state === 'read-only') as WorkspaceSummary;
    const missing = list.find((w) => w.state === 'missing') as WorkspaceSummary;
    expect(readOnly?.settings?.name).toBe('Viides  tila');
    expect(missing).toBeDefined();
    const nReadOnly = list.indexOf(readOnly) + 1;
    const nMissing = list.indexOf(missing) + 1;

    await page.goto('/');
    await appReady(page);
    await page.getByTestId('workspace-switcher-button').click();
    await expect(page.getByTestId(`workspace-option-${nMissing}`)).toBeDisabled();
    await expect(page.getByTestId(`workspace-option-${nMissing}`)).toContainText(en['workspace.state.missing']);
    await expect(page.getByTestId(`workspace-option-${nReadOnly}`)).toContainText(en['workspace.state.read-only']);
    await page.keyboard.press('Escape');

    const before = await page.getByTestId('workspace-header-name').textContent();
    await page.keyboard.press(`Alt+Shift+${nMissing}`);
    await expect(page.getByTestId('workspace-header-name')).toHaveText(before ?? '');

    await page.keyboard.press(`Alt+Shift+${nReadOnly}`);
    await expect(page.getByTestId('workspace-header-name')).toHaveText('Viides  tila');
    await expect(page.getByTestId('workspace-header-read-only')).toHaveText(en['workspace.header.readOnly']);

    await page.goto('/settings/workspaces');
    await appReady(page);
    const rows = page.getByTestId('workspace-row');
    await expect(rows.filter({ hasText: `Folder ${missing.dir} is missing` })).toHaveCount(1);
    await page.getByRole('button', { name: 'Edit: Viides  tila' }).click();
    await expect(page.getByTestId('settings-workspace')).toContainText(en['settings.workspaces.readOnlyNote']);
    const editor = page.getByTestId('workspace-editor');
    await expect(editor.getByLabel(en['settings.workspaces.name'])).toBeDisabled();
    await expect(editor.getByTestId('editor-save')).toBeDisabled();
  });
});
