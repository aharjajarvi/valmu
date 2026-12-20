// The Search screen and "jump to" in the command palette (task T-028 C3; spec § 6 "Search: full-text
// search across everything … with type filters", § 6.1 `/` and `Ctrl+K`, § 3.3 "Search in Finnish").
// The seeded workspace with every feature (packages/testkit/src/seed.ts) has the task `Asennus`, the
// note `Asennusohje` and the project `Covec-linja`.
import type { Page } from '@playwright/test';
import type { IsolatedInstance } from '@valmu/testkit';
import { SEED_ITEMS, SEED_NOTES, SEED_TASKS } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

/** Opens the app on the seeded workspace with every feature, in English. */
async function openApp(page: Page, instance: IsolatedInstance, path = '/'): Promise<void> {
  await openShell(page, instance, path);
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

const results = (page: Page) => page.getByTestId('search-result');
const result = (page: Page, title: string) => results(page).filter({ has: page.getByTestId('search-result-title').getByText(title, { exact: true }) });

/** Opens the Search screen with `/` from the Overview and types `text`. */
async function searchFor(page: Page, text: string): Promise<void> {
  await page.locator('body').press('/');
  await expect(page.getByTestId('search-screen')).toBeVisible();
  await expect(page.getByTestId('search-input')).toBeFocused();
  await page.getByTestId('search-input').fill(text);
}

test.describe('C3: the Search screen finds a task, a note and a project, filters by type and opens the result', () => {
  test('/ opens it; "asennus" finds the task, the note and (by a word form) more; the type filters narrow the list; Enter and a click open the item', async ({ page, instance }) => {
    await openApp(page, instance, '/');
    await searchFor(page, 'asennus');
    await expect(result(page, SEED_TASKS.install)).toBeVisible();
    await expect(result(page, SEED_NOTES.install)).toBeVisible();
    // The exact word ranks above the word form: the task `Asennus` comes before the note `Asennusohje`.
    const titles = await page.getByTestId('search-result-title').allTextContents();
    expect(titles.indexOf(SEED_TASKS.install)).toBeLessThan(titles.indexOf(SEED_NOTES.install));
    await expect(result(page, SEED_TASKS.install)).toHaveAttribute('data-tier', 'exact');
    await expect(result(page, SEED_TASKS.install).getByTestId('search-mark').first()).toHaveText(SEED_TASKS.install);

    // Type filters.
    await page.getByTestId('search-filter').filter({ hasText: en['search.filter.notes'] }).click();
    await expect(page.getByTestId('search-filter').filter({ hasText: en['search.filter.notes'] })).toHaveAttribute('aria-pressed', 'true');
    await expect(result(page, SEED_NOTES.install)).toBeVisible();
    await expect(result(page, SEED_TASKS.install)).toHaveCount(0);
    for (const type of await results(page).evaluateAll((rows) => rows.map((r) => r.getAttribute('data-type')))) expect(['note', 'log', 'reference', 'journal']).toContain(type);
    await page.getByTestId('search-filter').filter({ hasText: en['search.filter.tasks'] }).click();
    await expect(result(page, SEED_TASKS.install)).toBeVisible();
    await expect(result(page, SEED_NOTES.install)).toHaveCount(0);

    // Enter opens the highlighted result: a task opens in the editor dialog over the results.
    await expect(page.getByTestId('search-input')).toBeFocused();
    const first = await results(page).first().getAttribute('data-id');
    await page.getByTestId('search-input').press('Enter');
    await expect(page.getByTestId('task-editor')).toBeVisible();
    await expect(page.getByTestId('task-editor').getByRole('textbox', { name: en['task.field.title'] })).toHaveValue(SEED_TASKS.install);
    expect(first).not.toBeNull();
    await expect(page.getByTestId('search-screen')).toBeVisible();
    // T-053: the editor is a modal dialog; it closes before the filters are used.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('editor-dialog')).toBeHidden();

    // A project opens its page.
    await page.getByTestId('search-filter').filter({ hasText: en['search.filter.projects'] }).click();
    await page.getByTestId('search-input').fill('covec');
    await result(page, SEED_ITEMS.covec).click();
    await expect(page).toHaveURL(/\/projects\//);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(SEED_ITEMS.covec);

    // Back on the Search screen the text is still there; a note opens its page.
    await page.locator('body').press('/');
    await expect(page.getByTestId('search-input')).toHaveValue('covec');
    await page.getByTestId('search-filter').filter({ hasText: en['search.filter.all'] }).click();
    await page.getByTestId('search-input').fill('asennusohje');
    await result(page, SEED_NOTES.install).click();
    await expect(page).toHaveURL(/\/notes\//);
  });

  test('a Finnish word form and a part number: "kompressori" finds "Kompressorin huolto", "SD25" finds "SD2500"; nothing found says so', async ({ page, instance }) => {
    const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
    const w = list.workspaces[0]?.id;
    const tree = (await (await instance.api(`/api/w/${w}/tree`)).json()) as { inbox: { id: string } };
    for (const workspace of list.workspaces) {
      const t = (await (await instance.api(`/api/w/${workspace.id}/tree`)).json()) as { inbox: { id: string } };
      const res = await instance.api(`/api/w/${workspace.id}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ containerId: t.inbox.id, title: 'Kompressorin huolto', bodyMd: 'Vaihdettu osa SD2500.' }),
      });
      expect(res.status).toBe(201);
    }
    expect(tree.inbox.id).toBeTruthy();
    await openApp(page, instance, '/search');
    await page.getByTestId('search-input').fill('kompressori');
    await expect(result(page, 'Kompressorin huolto')).toHaveAttribute('data-tier', 'stem');
    await expect(result(page, 'Kompressorin huolto').getByTestId('search-result-place')).toHaveText(en['nav.inbox']);
    await page.getByTestId('search-input').fill('SD25');
    await expect(result(page, 'Kompressorin huolto').getByTestId('search-result-snippet').getByTestId('search-mark')).toHaveText('SD2500');
    await page.getByTestId('search-input').fill('xyzzy-ei-ole');
    await expect(page.getByTestId('search-status')).toHaveText(en['search.empty'].replace('{q}', 'xyzzy-ei-ole'));
    await expect(results(page)).toHaveCount(0);
  });

  test('"jump to" in the command palette uses the search: a task found by a word of its text', async ({ page, instance }) => {
    const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
    for (const workspace of list.workspaces) {
      const t = (await (await instance.api(`/api/w/${workspace.id}/tree`)).json()) as { inbox: { id: string } };
      await instance.api(`/api/w/${workspace.id}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ containerId: t.inbox.id, title: 'Soita urakoitsijalle', bodyMd: 'Lämmönvaihtimen vuoto' }),
      });
    }
    await openApp(page, instance, '/');
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('lämmönvaihdin');
    const option = page.getByTestId('palette-option').filter({ hasText: 'Soita urakoitsijalle' });
    await expect(option).toHaveAttribute('data-kind', 'task');
    await option.click();
    await expect(page.getByTestId('task-editor')).toBeVisible();
    await expect(page).toHaveURL(/\/inbox$/);
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test(`§ 12.5 Themes: the Search screen with marked matches in ${scheme}: contrast at least 4.5:1, only token colours`, async ({ page, instance }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openApp(page, instance, '/search');
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    await page.getByTestId('search-input').fill('asennus');
    await expect(result(page, SEED_TASKS.install)).toBeVisible();
    await expect(page.getByTestId('search-mark').first()).toBeVisible();
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    const r = await audit(page);
    expect(r.textElements).toBeGreaterThan(20);
    expect(r.lowContrast, `${scheme}: low contrast`).toEqual([]);
    expect(r.hardCoded, `${scheme}: colours outside the tokens`).toEqual([]);
  });
}
