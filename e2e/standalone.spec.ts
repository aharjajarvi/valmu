// Standalone and linked notes and meetings in the client (task T-020 C1, C2, and the pages of O3,
// O4; spec UC31, UC30 "The tree stays short"). Seeded: SEED_NOTES, SEED_MEETINGS and SEED_SWITCHED of
// packages/testkit/src/seed.ts; no seeded note or meeting stands alone outside a series, so the
// tree's "All" view starts with projects and areas only.
import type { Page } from '@playwright/test';
import { EntriesResponse, TaskListResponse, TreeResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_FOLDERS, SEED_ITEMS, SEED_MEETINGS, SEED_NOTES, SEED_SWITCHED, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

/** Opens the app on the seeded workspace with every feature, in English. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

async function seeded(instance: IsolatedInstance): Promise<{ w: string; covec: string; empty: string }> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  if (!w) throw new Error('seeded workspace missing');
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const empty = tree.folders.find((f) => f.name === SEED_FOLDERS.empty)?.id;
  if (!covec || !empty) throw new Error('seed items missing');
  return { w, covec, empty };
}

const treeEntry = (page: Page, title: string) => page.getByTestId('folder-tree-section').getByTestId('tree-entry').filter({ hasText: title });

/** Creates a standalone note from the tree's "+" (T-045: the create dialog), in the folder `folderId`; the note page opens. */
async function createStandaloneNote(page: Page, title: string, folderId: string): Promise<string> {
  await page.getByTestId('tree-new').click();
  const form = page.getByTestId('create-dialog');
  await form.getByTestId('create-name').fill(title);
  await form.getByTestId('create-kind').selectOption('note');
  await expect(form.getByTestId('create-capture-code')).toHaveCount(0);
  await form.getByTestId('create-inside').selectOption(folderId);
  await form.getByTestId('create-submit').click();
  await expect(page.getByTestId('note-page')).toBeVisible();
  const id = await page.getByTestId('note-page').getAttribute('data-note-id');
  if (!id) throw new Error('no note page');
  return id;
}

test.describe('T-020: standalone and linked notes and meetings', () => {
  test('C1: a standalone note is in the tree; a linked note is listed inside its project and not in the "All" view', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, '/');
    // The seeded linked notes, the meetings of a series and the switched item are not in the tree.
    await expect(page.getByTestId('tree-item').first()).toBeVisible();
    await expect(page.getByTestId('tree-entry')).toHaveCount(0);

    await createStandaloneNote(page, 'Idea: uusi linja "Ö"', s.empty);
    const entry = treeEntry(page, 'Idea: uusi linja "Ö"');
    await expect(entry).toHaveCount(1);
    await expect(entry.getByTestId('type-marker')).toHaveAttribute('data-marker', 'note');
    await expect(entry.getByTestId('type-marker')).toHaveAccessibleName(en['item.type.note']);

    // The linked note of Covec-linja is in its "Notes and meetings" tab and not in the tree.
    await page.goto(`/projects/${s.covec}`);
    await page.getByTestId('item-tab-notes').click();
    await expect(page.getByTestId('note-row').getByTestId('note-row-title')).toHaveText([SEED_NOTES.install]);
    await expect(treeEntry(page, SEED_NOTES.install)).toHaveCount(0);
    await expect(treeEntry(page, SEED_SWITCHED.title)).toHaveCount(0);
    // Opening the standalone note from the tree.
    await entry.click();
    await expect(page.getByTestId('note-title')).toHaveValue('Idea: uusi linja "Ö"');
    await expect(page.getByTestId('note-link')).toHaveValue('');
  });

  test('C2: linking and unlinking moves the item between the tree and the tab of the project', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, '/');
    const id = await createStandaloneNote(page, 'Muistio linkitettäväksi', s.empty);
    await expect(treeEntry(page, 'Muistio linkitettäväksi')).toHaveCount(1);

    // Link: the picker of the note page.
    await page.getByTestId('note-link').selectOption(s.covec);
    await expect(treeEntry(page, 'Muistio linkitettäväksi')).toHaveCount(0);
    await expect(page.getByTestId('note-folder')).toHaveCount(0);
    await page.goto(`/projects/${s.covec}`);
    await page.getByTestId('item-tab-notes').click();
    await expect(page.getByTestId('note-row-title')).toContainText(['Muistio linkitettäväksi']);

    // Unlink: back in the tree, in the folder of Covec-linja, and out of its tab.
    await page.getByTestId('note-row').filter({ hasText: 'Muistio linkitettäväksi' }).click();
    await expect(page.getByTestId('note-page')).toHaveAttribute('data-note-id', id);
    await page.getByTestId('note-link').selectOption('');
    await expect(treeEntry(page, 'Muistio linkitettäväksi')).toHaveCount(1);
    await expect(page.getByTestId('note-folder')).toHaveValue(/.+/);
    await page.goto(`/projects/${s.covec}`);
    await page.getByTestId('item-tab-notes').click();
    await expect(page.getByTestId('note-row-title')).toHaveText([SEED_NOTES.install]);

    // "+ Meeting" in the tab: a single meeting linked to the project, listed in the tab.
    await page.getByTestId('notes-new-meeting').click();
    await expect(page.getByTestId('meeting-page')).toBeVisible();
    await page.goto(`/projects/${s.covec}`);
    await page.getByTestId('item-tab-notes').click();
    await expect(page.locator('[data-testid="note-row"][data-entity="meeting"]')).toHaveCount(1);
  });

  test('O3, O4: a note switched to a meeting and back on its page, then turned into a project with its open action items as tasks', async ({ page, instance }) => {
    const s = await seeded(instance);
    await openApp(page, instance, '/');
    const id = await createStandaloneNote(page, 'Toimittajatapaaminen', s.empty);
    const editor = page.getByTestId('note-editor');
    await editor.click();
    await page.keyboard.type('Sovittiin:');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- [ ] Pyydä tarjous');
    // The text is saved before the switch reads the note.
    await expect
      .poll(async () => {
        const res = await instance.api(`/api/w/${s.w}/notes/${id}`);
        return ((await res.json()) as { note: { bodyMd: string } }).note.bodyMd;
      })
      .toContain('Pyydä tarjous');

    // Note → meeting: the same ID on the meeting page, with its text; it is an `M` in the tree.
    await page.getByTestId('note-type').selectOption('meeting');
    await expect(page.getByTestId('meeting-page')).toHaveAttribute('data-meeting-id', id);
    await expect(page.getByTestId('meeting-title')).toHaveValue('Toimittajatapaaminen');
    await expect(treeEntry(page, 'Toimittajatapaaminen').getByTestId('type-marker')).toHaveAttribute('data-marker', 'meeting');
    await expect(page.getByTestId('history-panel-other')).toBeVisible();

    // Meeting → note again.
    await page.getByTestId('meeting-type').selectOption('note');
    await expect(page.getByTestId('note-page')).toHaveAttribute('data-note-id', id);
    await expect(treeEntry(page, 'Toimittajatapaaminen').getByTestId('type-marker')).toHaveAttribute('data-marker', 'note');

    // Turn into project: confirmed, the project opens; the note is in its tab and the action item is its task.
    await page.getByTestId('turn-into-project').click();
    await page.getByTestId('turn-into-project-yes').click();
    await expect(page).toHaveURL(/\/projects\//);
    const projectId = page.url().split('/projects/')[1]?.split(/[?#]/)[0] ?? '';
    await expect(treeEntry(page, 'Toimittajatapaaminen')).toHaveCount(0);
    await expect(page.getByTestId('tree-item').filter({ hasText: 'Toimittajatapaaminen' })).toHaveCount(1);
    const entries = EntriesResponse.parse(await (await instance.api(`/api/w/${s.w}/entries?containerId=${projectId}`)).json()).entries;
    expect(entries.map((e) => [e.id, e.entity])).toEqual([[id, 'note']]);
    const tasks = TaskListResponse.parse(await (await instance.api(`/api/w/${s.w}/tasks?containerId=${projectId}`)).json()).tasks;
    expect(tasks.map((t) => [t.title, t.sourceRef])).toEqual([['Pyydä tarjous', id]]);
  });

  test('a meeting of a series that stands alone is not in the "All" view; the seeded switched note opens as a note with its meeting history kept', async ({ page, instance }) => {
    const s = await seeded(instance);
    const all = EntriesResponse.parse(await (await instance.api(`/api/w/${s.w}/entries`)).json()).entries;
    const seriesMeeting = all.find((e) => e.entity === 'meeting' && e.seriesId !== null && e.containerId === null && e.date === SEED_MEETINGS.dates[0]);
    const switched = all.find((e) => e.title === SEED_SWITCHED.title);
    if (!seriesMeeting || !switched) throw new Error('seeded entries missing');
    await openApp(page, instance, `/meetings/${switched.id}`);
    // The meeting address of the switched item opens the note.
    await expect(page.getByTestId('note-page')).toHaveAttribute('data-note-id', switched.id);
    await expect(page.getByTestId('note-link')).toBeVisible();
    await expect(page.getByTestId('history-panel-other')).toBeVisible();
    await expect(page.getByTestId('tree-entry')).toHaveCount(0);
  });
});
