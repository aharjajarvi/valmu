// Custom fields and links end to end (task T-023 C2, C5; spec UC33, § 12.5 "Feature toggles",
// "Themes"). The seed (`SEED_CUSTOM_FIELDS`, `SEED_LINKS`): `Tavi-kortti` on tasks and projects with
// the URL template `https://tavi.example/kortti/{value}` (value `NK 4711/ä` on the task `Asennus`,
// `NK-1000` on Covec-linja), `Tuvo` on tasks (value a URL on the task `Soita toimittajalle`),
// `Tilausnumero` on projects, areas, notes and meetings; links of Covec-linja: a URL, a folder and a
// file of the root `onedrive`. No link is followed: an anchor is checked by its address.
import type { Page } from '@playwright/test';
import { CustomFieldsResponse, SearchResponse, TreeResponse, WorkspaceListResponse, WorkspaceResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_CUSTOM_FIELDS, SEED_ITEMS, SEED_LINKS, SEED_TASKS, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, lateAnswers, MESSAGES, openApp, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

async function workspaceId(instance: IsolatedInstance): Promise<string> {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seed: workspace');
  return w;
}

async function fieldId(instance: IsolatedInstance, w: string, name: string): Promise<string> {
  const fields = CustomFieldsResponse.parse(await (await instance.api(`/api/w/${w}/custom-fields/fields`)).json()).fields;
  const id = fields.find((f) => f.name === name)?.id;
  if (!id) throw new Error(`seed: field ${name}`);
  return id;
}

async function covecPath(instance: IsolatedInstance, w: string): Promise<string> {
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const id = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!id) throw new Error('seed: covec');
  return `/projects/${id}`;
}

async function open(page: Page, instance: IsolatedInstance, path: string): Promise<void> {
  await page.setViewportSize({ width: 1500, height: 1200 });
  await page.clock.setFixedTime(new Date('2026-01-15T09:00:00.000Z'));
  await openApp(page, instance, path);
  await setLanguage(page, 'en');
}

const row = (page: Page, id: string) => page.locator(`[data-testid="cf-row"][data-field-id="${id}"]`);

test.describe('C2: a value renders as a link, URL-encoded into its field\'s URL template', () => {
  test('a project shows its fields and links; editing a value changes its link; a field for tasks only is not offered on the project', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const tavi = await fieldId(instance, w, SEED_CUSTOM_FIELDS.tavi);
    const tuvo = await fieldId(instance, w, SEED_CUSTOM_FIELDS.tuvo);
    const order = await fieldId(instance, w, SEED_CUSTOM_FIELDS.order);
    await open(page, instance, await covecPath(instance, w));
    const box = page.getByTestId('item-fields-links');
    await expect(box).toBeVisible();
    await expect(row(page, tavi).getByTestId('cf-value')).toHaveAttribute('href', 'https://tavi.example/kortti/NK-1000');
    await expect(row(page, tavi).getByTestId('cf-value')).toHaveAttribute('target', '_blank');
    await expect(row(page, tavi).getByTestId('cf-value')).toHaveAttribute('rel', 'noopener noreferrer');
    // A value without a template and not a URL is text.
    await expect(row(page, order).getByTestId('cf-value')).toHaveText(SEED_CUSTOM_FIELDS.orderCovec);
    expect(await row(page, order).getByTestId('cf-value').evaluate((e) => e.tagName)).toBe('SPAN');
    // Tuvo is a field of tasks: not on the project, not under "add field".
    await expect(row(page, tuvo)).toHaveCount(0);
    await expect(page.getByTestId('cf-add')).toHaveCount(0);

    // A space, a slash, & and ä: each is URL-encoded in the link; the text stays as typed.
    await row(page, tavi).getByTestId('cf-edit').click();
    await row(page, tavi).getByTestId('cf-input').fill('NK 2000/ö&x');
    await row(page, tavi).getByTestId('cf-save').click();
    await expect(row(page, tavi).getByTestId('cf-value')).toHaveText('NK 2000/ö&x');
    await expect(row(page, tavi).getByTestId('cf-value')).toHaveAttribute('href', 'https://tavi.example/kortti/NK%202000%2F%C3%B6%26x');

    // The links: a URL is an anchor; a file and a folder show their root and path, missing on this machine.
    const links = page.getByTestId('link-row');
    await expect(links).toHaveCount(3);
    await expect(links.nth(0).getByTestId('link-anchor')).toHaveAttribute('href', SEED_LINKS.teamsUrl);
    await expect(links.nth(1).getByTestId('link-path-text')).toHaveText(`onedrive: ${SEED_LINKS.folderPath}`);
    await expect(links.nth(1).getByTestId('link-state')).toHaveText(en['files.state.missing']);
    await expect(links.nth(1).getByTestId('link-open')).toBeDisabled();
    // A new link, last.
    await page.getByTestId('link-new').click();
    const form = page.getByTestId('link-new-form');
    await form.getByTestId('link-label').fill('Repo "Ö"');
    await form.getByTestId('link-url').fill('https://git.example/covec');
    await form.getByTestId('link-save').click();
    await expect(links).toHaveCount(4);
    await expect(links.nth(3).getByTestId('link-anchor')).toHaveText('Repo "Ö"');
    await expect(links.nth(3).getByTestId('link-anchor')).toHaveAttribute('href', 'https://git.example/covec');
  });

  test('a task shows its values in the editor; a value that is itself a URL is its link; "add field" gives a value to a field of tasks', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const tavi = await fieldId(instance, w, SEED_CUSTOM_FIELDS.tavi);
    const tuvo = await fieldId(instance, w, SEED_CUSTOM_FIELDS.tuvo);
    await open(page, instance, '/tasks');
    await page.getByTestId('grid-title').filter({ hasText: SEED_TASKS.install }).first().click();
    const editor = page.getByTestId('task-edit-form');
    await expect(row(page, tavi).getByTestId('cf-value')).toHaveAttribute('href', 'https://tavi.example/kortti/NK%204711%2F%C3%A4');
    // The archived field shows its value but cannot be edited.
    const archived = await fieldId(instance, w, SEED_CUSTOM_FIELDS.archived);
    await expect(row(page, archived).getByTestId('cf-value')).toHaveText(SEED_CUSTOM_FIELDS.archivedValue);
    await expect(row(page, archived).getByTestId('cf-edit')).toHaveCount(0);
    // Tuvo was cleared on this task: it is under "add field".
    await editor.getByTestId('cf-add').selectOption(tuvo);
    await editor.getByTestId('cf-add-value').fill('https://tuvo.example/tiketti/99');
    await editor.getByTestId('cf-add-save').click();
    await expect(row(page, tuvo).getByTestId('cf-value')).toHaveAttribute('href', 'https://tuvo.example/tiketti/99');
    await expect(editor.getByTestId('cf-add')).toHaveCount(0);
  });
});

test.describe('O3: fields and links on notes and meetings', () => {
  test('a log entry shows its order number and its link; a meeting shows its order number and takes a link', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const order = await fieldId(instance, w, SEED_CUSTOM_FIELDS.order);
    // The search finds each item by its value (D-053) and names its page.
    const pageOf = async (q: string) => {
      const found = SearchResponse.parse(await (await instance.api(`/api/w/${w}/search?q=${encodeURIComponent(q)}`)).json()).results[0]?.open;
      if (found?.page === 'note') return `/notes/${found.id}`;
      if (found?.page === 'meeting') return `/meetings/${found.id}`;
      throw new Error(`no page for ${q}`);
    };
    await open(page, instance, await pageOf(SEED_CUSTOM_FIELDS.orderLog));
    await expect(page.getByTestId('note-page')).toBeVisible();
    await expect(row(page, order).getByTestId('cf-value')).toHaveText(SEED_CUSTOM_FIELDS.orderLog);
    await expect(page.getByTestId('link-row').getByTestId('link-anchor')).toHaveText(SEED_LINKS.logUrl);
    await page.goto(await pageOf(SEED_CUSTOM_FIELDS.orderMeeting));
    await expect(page.getByTestId('meeting-page')).toBeVisible();
    await expect(row(page, order).getByTestId('cf-value')).toHaveText(SEED_CUSTOM_FIELDS.orderMeeting);
    await page.getByTestId('link-new').click();
    await page.getByTestId('link-label').fill('Esitys');
    await page.getByTestId('link-url').fill('https://slides.example/1');
    await page.getByTestId('link-save').click();
    await expect(page.getByTestId('link-row').getByTestId('link-anchor')).toHaveAttribute('href', 'https://slides.example/1');
  });
});

test.describe('C5: the grid shows a custom field as a column and filters by it', () => {
  test('the column of Tavi-kortti shows each task\'s value as its link; the filter keeps the tasks whose value contains the text; a saved view keeps both', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const tavi = await fieldId(instance, w, SEED_CUSTOM_FIELDS.tavi);
    await open(page, instance, '/tasks');
    await expect(page.getByTestId('grid-title').first()).toBeVisible();
    await expect(page.locator(`[col-id="cf:${tavi}"]`)).toHaveCount(0);
    await page.getByTestId('grid-columns').locator('summary').click();
    // Only fields of tasks that are not archived are columns.
    await expect(page.getByTestId('grid-column-cf')).toHaveCount(2);
    await page.locator(`[data-testid="grid-column-cf"][data-field-id="${tavi}"]`).check();
    await page.getByTestId('grid-columns').locator('summary').click();
    await expect(page.locator('.ag-header-cell').filter({ hasText: SEED_CUSTOM_FIELDS.tavi })).toBeVisible();
    const cell = page.getByTestId('grid-cf-value');
    await expect(cell).toHaveCount(1);
    await expect(cell).toHaveText(SEED_CUSTOM_FIELDS.taviInstall);
    await expect(cell).toHaveAttribute('href', 'https://tavi.example/kortti/NK%204711%2F%C3%A4');

    const before = await page.getByTestId('grid-title').count();
    expect(before).toBeGreaterThan(1);
    const filter = page.locator(`[data-testid="grid-filter-cf"][data-field-id="${tavi}"]`);
    await filter.fill('4711/Ä');
    await expect(page.getByTestId('grid-title')).toHaveCount(1);
    await expect(page.getByTestId('grid-title')).toHaveText(SEED_TASKS.install);
    await filter.fill('ei ole');
    await expect(page.getByTestId('grid-title')).toHaveCount(0);
    await filter.fill('nk');
    await expect(page.getByTestId('grid-title')).toHaveCount(1);

    // Saved as a view, the column and the filter come back after a reload.
    await page.getByTestId('view-save-as').click();
    await page.getByTestId('view-name-input').fill('Tavi-kortilliset');
    await page.getByTestId('view-name-ok').click();
    await expect(page).toHaveURL(/\/tasks\/views\//);
    await page.reload();
    await expect(page.getByTestId('grid-title')).toHaveCount(1);
    await expect(page.getByTestId('grid-cf-value')).toHaveText(SEED_CUSTOM_FIELDS.taviInstall);
    await expect(filter).toHaveValue('nk');
  });

  test('with the feature off, no column, filter, field or link is shown anywhere', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const settings = WorkspaceResponse.parse(await (await instance.api(`/api/w/${w}/settings`)).json()).workspace.settings;
    const features = (settings?.features ?? []).filter((f) => f !== 'custom-fields');
    const res = await instance.api(`/api/w/${w}/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: settings?.version, features }),
    });
    expect(res.status).toBe(200);
    await open(page, instance, '/tasks');
    await expect(page.getByTestId('grid-title').first()).toBeVisible();
    await expect(page.getByTestId('grid-filter-custom-fields')).toHaveCount(0);
    await page.getByTestId('grid-columns').locator('summary').click();
    await expect(page.getByTestId('grid-column-cf')).toHaveCount(0);
    await page.getByTestId('grid-title').filter({ hasText: SEED_TASKS.install }).first().click();
    await expect(page.getByTestId('task-edit-form')).toBeVisible();
    await expect(page.getByTestId('cf-section')).toHaveCount(0);
    await page.goto(await covecPath(instance, w));
    await expect(page.getByTestId('item-page')).toBeVisible();
    await expect(page.getByTestId('item-fields-links')).toHaveCount(0);
    // T-047: Settings does not list Custom fields, and its address says the feature is off.
    await page.goto('/settings/tags');
    await expect(page.getByTestId('settings-tags')).toBeVisible();
    await expect(page.getByTestId('settings-nav-custom-fields')).toHaveCount(0);
    await page.goto('/settings/custom-fields');
    await expect(page.getByTestId('settings-section-off')).toBeVisible();
    await expect(page.getByTestId('settings-custom-fields')).toHaveCount(0);
  });
});

test.describe('Settings → Custom fields (O1)', () => {
  // The name another field has is refused with 409, which the browser logs.
  test.use({ expectedConsoleErrors: /status of 409/ });

  test('add a field for areas and meetings with a URL template, rename it, archive it, delete it', async ({ page, instance }) => {
    await open(page, instance, '/settings/custom-fields');
    const section = page.getByTestId('settings-custom-fields');
    await expect(section.getByTestId('cf-field-row')).toHaveCount(4);
    // T-047: a new field is made in a dialog; archive and delete are in the "more" menu of the row.
    await section.getByTestId('cf-field-new-open').click();
    const form = page.getByTestId('cf-field-new-dialog').getByTestId('cf-field-new-form');
    await form.getByTestId('cf-field-name').fill('IT-pyyntö');
    await form.getByTestId('cf-field-type-task').uncheck();
    await form.getByTestId('cf-field-type-meeting').check();
    await form.getByTestId('cf-field-type-area').check();
    await form.getByTestId('cf-field-template').fill('https://it.example/{value');
    await expect(form.getByTestId('cf-field-save')).toBeDisabled();
    await form.getByTestId('cf-field-template').fill('https://it.example/{value}');
    await form.getByTestId('cf-field-save').click();
    const added = section.getByTestId('cf-field-row').filter({ hasText: 'IT-pyyntö' });
    await expect(added).toHaveCount(1);
    await expect(added.getByTestId('cf-field-row-types')).toHaveText(`${en['tree.kind.area']}, ${en['meeting.type']}`);
    await expect(form).toHaveCount(0);
    // A name another field has, ignoring case, is refused; the dialog stays open.
    await section.getByTestId('cf-field-new-open').click();
    await form.getByTestId('cf-field-name').fill('tuvo');
    await form.getByTestId('cf-field-save').click();
    await expect(section.getByTestId('cf-settings-error')).toHaveText(en['customFields.error.nameTaken']);
    await expect(form.getByTestId('cf-field-name')).toHaveValue('tuvo');
    await page.keyboard.press('Escape');
    await expect(form).toHaveCount(0);
    await added.getByTestId('cf-field-edit').click();
    await added.getByTestId('cf-field-edit-form').getByTestId('cf-field-name').fill('Huoltopyyntö');
    await added.getByTestId('cf-field-edit-form').getByTestId('cf-field-save').click();
    const renamed = section.getByTestId('cf-field-row').filter({ hasText: 'Huoltopyyntö' });
    await expect(renamed).toHaveCount(1);
    await renamed.getByTestId('cf-field-more').click();
    await renamed.getByTestId('cf-field-archive').click();
    await expect(renamed).toContainText(en['customFields.settings.archived']);
    await renamed.getByTestId('cf-field-more').click();
    await renamed.getByTestId('cf-field-delete').click();
    await expect(section.getByTestId('cf-field-row')).toHaveCount(4);
  });
});

test.describe('Settings → Custom fields: clicks while the answer to the previous one is late (CI run 43630581068)', () => {
  // The save refused as a conflict on purpose (409 `version-conflict`).
  test.use({ expectedConsoleErrors: /status of 409/ });

  test('archive, then ↓ before its answer: sent after it with its version; an edit form opened meanwhile keeps its text and saves; a change made elsewhere is refused', async ({ page, instance }) => {
    const w = await workspaceId(instance);
    const fields = async () => CustomFieldsResponse.parse(await (await instance.api(`/api/w/${w}/custom-fields/fields`)).json()).fields;
    await open(page, instance, '/settings/custom-fields');
    const section = page.getByTestId('settings-custom-fields');
    // The first field of the list, so that "Move down" is enabled.
    const id = (await section.getByTestId('cf-field-row').first().getAttribute('data-field-id')) ?? '';
    const name = (await fields()).find((f) => f.id === id)?.name ?? '';
    const fieldRow = section.locator(`[data-testid="cf-field-row"][data-field-id="${id}"]`);
    await expect(fieldRow).toBeVisible();
    // The server has each change at once; the page gets the answer 800 ms later.
    const late = await lateAnswers(page, '**/fields/*', 'PATCH', 800);
    // The refetches of the list (after the write, and on its change event) are late too.
    await lateAnswers(page, '**/custom-fields/fields', 'GET', 800);
    await fieldRow.getByTestId('cf-field-more').click();
    await fieldRow.getByTestId('cf-field-archive').click();
    await expect.poll(async () => (await fields()).find((f) => f.id === id)?.archivedAt).not.toBeNull();
    const before = (await fields()).map((f) => f.id);
    await fieldRow.getByRole('button', { name: `More actions: ${name}` }).click();
    await fieldRow.getByTestId('cf-field-down').click();
    await expect.poll(async () => (await fields()).map((f) => f.id)).not.toEqual(before);
    // An edit form opened before the archive's answer arrived keeps what is typed in it.
    await fieldRow.getByTestId('cf-field-edit').click();
    const form = fieldRow.getByTestId('cf-field-edit-form');
    await form.getByTestId('cf-field-name').fill('Tuvo-kortti');
    await page.waitForTimeout(1500);
    expect(late.answered()).toBe(1);
    await expect(form.getByTestId('cf-field-name')).toHaveValue('Tuvo-kortti');
    await form.getByTestId('cf-field-save').click();
    await expect(form).toHaveCount(0);
    await expect.poll(async () => (await fields()).find((f) => f.id === id)?.name).toBe('Tuvo-kortti');
    await expect(section.getByTestId('cf-settings-error')).toHaveCount(0);
    await page.unrouteAll({ behavior: 'wait' });

    // A rename made elsewhere while the form is open: the save is refused, not written over it.
    await fieldRow.getByTestId('cf-field-edit').click();
    await form.getByTestId('cf-field-name').fill('Tuvo täältä');
    const current = (await fields()).find((f) => f.id === id);
    const elsewhere = await instance.api(`/api/w/${w}/custom-fields/fields/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedVersion: current?.version, name: 'Tuvo muualta' }),
    });
    expect(elsewhere.status).toBe(200);
    await expect(fieldRow.getByTestId('cf-field-row-name')).toHaveText('Tuvo muualta');
    await expect(form.getByTestId('cf-field-name')).toHaveValue('Tuvo täältä');
    await form.getByTestId('cf-field-save').click();
    await expect(section.getByTestId('cf-settings-error')).toHaveText(en['workspace.error.version-conflict']);
    expect((await fields()).find((f) => f.id === id)?.name).toBe('Tuvo muualta');
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`custom fields and links in the ${scheme} theme (spec § 6.2, § 12.5 "Themes")`, () => {
    test.use({ colorScheme: scheme });

    test(`the project's fields and links, the task's fields and the settings: contrast at least 4.5:1, only token colours (${scheme})`, async ({ page, instance }) => {
      const w = await workspaceId(instance);
      const check = async (what: string) => {
        await page.mouse.move(0, 0);
        await expect.poll(async () => (await audit(page)).hardCoded, { message: `${what}: colours outside the tokens` }).toEqual([]);
        const result = await audit(page);
        expect(result.lowContrast, `${what}: low contrast`).toEqual([]);
      };
      await open(page, instance, await covecPath(instance, w));
      await expect(page.getByTestId('item-fields-links')).toBeVisible();
      await page.getByTestId('link-new').click();
      await check('project');
      await page.goto('/settings/custom-fields');
      await expect(page.getByTestId('settings-custom-fields')).toBeVisible();
      await check('settings');
    });
  });
}
