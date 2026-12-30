// Custom themes end to end (task T-067 C1, C2, C3, C5; spec § 6.2, `D-102`): the editor in Settings →
// Appearance and language, the lists of themes, another browser, the colour audit of every screen with
// a custom theme on each base, and a print layout, which stays the built-in light theme.
import type { Page } from '@playwright/test';
import { CustomThemeResponse, TreeResponse, UserSettings, WorkspaceListResponse } from '@valmu/schema';
import { type IsolatedInstance, SEED_ITEMS, SEED_NOTES, SEED_THEME, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { appReady, audit, MESSAGES, openApp, openScreen, SCREENS, setTheme } from './shell-helpers.ts';

const en = MESSAGES.en;

const SOLAR = { background: '#fdf6e3', panel: '#eee8d5', line: '#93a1a1', text: '#073642', secondaryText: '#4b5f66' };
const FOREST = { background: '#10201a', panel: '#24453a', line: '#4d7a68', text: '#f0f7f3', secondaryText: '#b9d1c6' };

const THEMES = [
  { name: 'Aurinko', base: 'light', colours: SOLAR },
  { name: 'Metsä', base: 'dark', colours: FOREST },
  // The colours are the opposite of the base, so most derived colours have to change.
  { name: 'Yö vaalealla pohjalla', base: 'light', colours: FOREST },
] as const;

const rgb = (hex: string): string => `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const me = async (instance: IsolatedInstance) => UserSettings.parse(await (await instance.api('/api/me/settings')).json());

async function createTheme(instance: IsolatedInstance, body: unknown): Promise<string> {
  const res = await instance.api('/api/me/themes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status).toBe(201);
  return CustomThemeResponse.parse(await res.json()).theme.id;
}

async function fillColours(page: Page, colours: Readonly<Record<string, string>>): Promise<void> {
  for (const [key, value] of Object.entries(colours)) await page.getByTestId(`custom-theme-${key}`).fill(value);
}

const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test('T-067 C1, C2: a theme is made, chosen, renamed, changed, duplicated and deleted; it is there after a reload and in another browser', async ({ page, instance, browser }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page, instance, '/settings/appearance');
  const section = page.getByTestId('settings-appearance');
  const rows = section.getByTestId('custom-theme-row');
  const dialog = page.getByTestId('custom-theme-dialog');
  await expect(rows).toHaveCount(0);

  // New: starts with the colours of the base, follows the base while they are unchanged.
  await section.getByTestId('custom-theme-new').click();
  await expect(dialog.getByTestId('custom-theme-background')).toHaveValue('#f5f6f8');
  await dialog.getByTestId('custom-theme-base').selectOption('dark');
  await expect(dialog.getByTestId('custom-theme-background')).toHaveValue('#0f1318');
  await expect(dialog.getByTestId('custom-theme-save')).toBeDisabled();
  await dialog.getByTestId('custom-theme-name').fill('Metsä');
  await fillColours(page, FOREST);
  // The preview has the unsaved colours; the page does not.
  await expect(dialog.getByTestId('custom-theme-preview').locator('> div')).toHaveCSS('background-color', rgb(FOREST.background));
  expect(await background(page)).not.toBe(rgb(FOREST.background));
  await dialog.getByTestId('custom-theme-save').click();
  await expect(dialog).toHaveCount(0);
  await expect(rows).toHaveText([/Metsä/]);
  const id = (await me(instance)).customThemes[0]?.id ?? '';

  // Both lists have it, by name; the choice applies at once and its button states it.
  await expect(section.getByTestId('settings-theme').locator('option')).toHaveText([en['settings.theme.system'], en['settings.theme.light'], en['settings.theme.dark'], 'Metsä']);
  const button = page.getByTestId('theme-button');
  await button.click();
  await expect(page.getByTestId('theme-menu').getByRole('menuitemradio')).toHaveText([en['settings.theme.system'], en['settings.theme.light'], en['settings.theme.dark'], 'Metsä']);
  await page.getByTestId(`theme-option-${id}`).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => background(page)).toBe(rgb(FOREST.background));
  await expect(button).toHaveAccessibleName(en['shell.theme'].replace('{setting}', 'Metsä'));
  await expect(button.locator('svg')).toHaveClass(/\blucide-palette\b/);
  await expect(section.getByTestId('settings-theme')).toHaveValue(id);
  await expect.poll(async () => (await me(instance)).customThemeId).toBe(id);

  // Rename and change it while it is in use.
  await rows.getByTestId('custom-theme-edit').click();
  await dialog.getByTestId('custom-theme-name').fill('Syvä metsä');
  await dialog.getByTestId('custom-theme-background').fill('#0a1512');
  await dialog.getByTestId('custom-theme-save').click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => background(page)).toBe(rgb('#0a1512'));
  await expect(button).toHaveAccessibleName(en['shell.theme'].replace('{setting}', 'Syvä metsä'));

  // A duplicate starts with the same colours and a free name; a name in use is refused.
  await rows.getByTestId('custom-theme-more').click();
  await page.getByTestId('custom-theme-duplicate').click();
  await expect(dialog.getByTestId('custom-theme-name')).toHaveValue(`Syvä metsä (${en['customTheme.copy']})`);
  await expect(dialog.getByTestId('custom-theme-background')).toHaveValue('#0a1512');
  await dialog.getByTestId('custom-theme-name').fill('SYVÄ METSÄ');
  await expect(dialog.getByTestId('custom-theme-name-taken')).toHaveText(en['customTheme.error.nameTaken']);
  await expect(dialog.getByTestId('custom-theme-save')).toBeDisabled();
  await dialog.getByTestId('custom-theme-name').fill('Kopio');
  await dialog.getByTestId('custom-theme-save').click();
  await expect(rows).toHaveText([/Kopio/, /Syvä metsä/]);

  await page.reload();
  await appReady(page);
  await expect(button).toHaveAttribute('data-setting', id);
  expect(await background(page)).toBe(rgb('#0a1512'));
  // Another browser: the same themes and choice, and not the theme of the instance's other user.
  const other = await browser.newContext({ colorScheme: 'light', locale: 'en-US' });
  try {
    const second = await other.newPage();
    await second.goto(instance.url);
    await appReady(second);
    await expect(second.getByTestId('theme-button')).toHaveAttribute('data-setting', id);
    expect(await background(second)).toBe(rgb('#0a1512'));
    await second.getByTestId('theme-button').click();
    const names = await second.getByTestId('theme-menu').getByRole('menuitemradio').allTextContents();
    expect(names.slice(3)).toEqual(['Kopio', 'Syvä metsä']);
    expect(names).not.toContain(SEED_THEME);
  } finally {
    await other.close();
  }

  // Deleting the theme in use returns to the built-in theme of its base.
  await rows.nth(1).getByTestId('custom-theme-more').click();
  await page.getByTestId('custom-theme-delete').click();
  await page.getByTestId('custom-theme-delete-confirm').click();
  await expect(rows).toHaveText([/Kopio/]);
  await expect(button).toHaveAttribute('data-setting', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await background(page)).toBe(rgb('#0f1318'));
  expect(await me(instance)).toMatchObject({ theme: 'dark', customThemeId: null });
});

test('T-067 C3: the editor refuses unreadable text, and names the pair and its ratio', async ({ page, instance }) => {
  await openApp(page, instance, '/settings/appearance');
  await page.getByTestId('custom-theme-new').click();
  const dialog = page.getByTestId('custom-theme-dialog');
  await dialog.getByTestId('custom-theme-name').fill('Harmaa');
  await expect(dialog.getByTestId('custom-theme-save')).toBeEnabled();
  await dialog.getByTestId('custom-theme-secondaryText').fill('#777777');
  // #777777 on white is 4.478:1, shown rounded down, so it never looks like 4.5.
  await expect(dialog.getByTestId('custom-theme-problem-secondaryText-panel')).toHaveText(
    en['customTheme.pair'].replace('{text}', en['customTheme.colour.secondaryText']).replace('{background}', en['customTheme.colour.panel']).replace('{ratio}', '4.47'),
  );
  await expect(dialog.getByTestId('custom-theme-refused').getByRole('listitem')).toHaveCount(3);
  await expect(dialog.getByTestId('custom-theme-save')).toBeDisabled();
  await dialog.getByTestId('custom-theme-secondaryText').fill('#77');
  await expect(dialog.getByTestId('custom-theme-invalid')).toBeVisible();
  await expect(dialog.getByTestId('custom-theme-save')).toBeDisabled();
  await dialog.getByTestId('custom-theme-secondaryText').fill('#555555');
  await expect(dialog.getByTestId('custom-theme-refused')).toHaveCount(0);
  await expect(dialog.getByTestId('custom-theme-save')).toBeEnabled();
  expect((await me(instance)).customThemes).toEqual([]);
});

for (const theme of THEMES) {
  test(`T-067 C5, T2: every screen passes the colour audit with the custom theme ${theme.name} (${theme.base})`, async ({ page, instance }) => {
    const id = await createTheme(instance, theme);
    await openApp(page, instance, '/');
    await setTheme(page, id);
    for (const screen of SCREENS) {
      await openScreen(page, screen);
      await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText(en[screen.label]);
      // T2: the custom theme is applied on this screen, not the built-in one.
      await expect.poll(() => background(page)).toBe(rgb(theme.colours.background));
      const result = await audit(page);
      expect(result.textElements, `${screen.id}: text measured`).toBeGreaterThan(20);
      expect(result.lowContrast, `${screen.id}: low contrast`).toEqual([]);
      expect(result.hardCoded, `${screen.id}: colours outside the tokens`).toEqual([]);
    }
    await page.goto('/settings/appearance');
    await appReady(page);
    await expect(page.getByTestId('custom-theme-row')).toHaveCount(1);
    const settings = await audit(page);
    expect([settings.lowContrast, settings.hardCoded]).toEqual([[], []]);
  });
}

test('T-067 C5: a print layout has the same colours with and without a custom theme, on the screen and in print media', async ({ page, instance }) => {
  const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const tree = TreeResponse.parse(await (await instance.api(`/api/w/${w}/tree`)).json());
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  const { notes } = (await (await instance.api(`/api/w/${w}/notes?containerId=${covec}`)).json()) as { notes: { id: string; title: string | null }[] };
  const note = notes.find((n) => n.title === SEED_NOTES.install);
  const id = await createTheme(instance, THEMES[1]);

  /** Every colour of the layout; in print media also those of the page itself. */
  const colours = async () => {
    await page.getByTestId('print-open').click();
    await expect(page.getByTestId('print-sheet')).toBeVisible();
    const read = () =>
      page.evaluate(() => {
        const print = window.matchMedia('print').matches;
        const sheet = document.querySelector('.valmu-print-root');
        const all = [...(print ? [document.documentElement, document.body] : []), ...(sheet ? [sheet, ...Array.from(sheet.querySelectorAll('*'))] : [])];
        return all.map((el) => {
          const s = getComputedStyle(el);
          return `${el.tagName} ${s.color} ${s.backgroundColor} ${s.borderTopColor} ${s.colorScheme}`;
        });
      });
    const screen = await read();
    await page.emulateMedia({ media: 'print' });
    const print = await read();
    await page.emulateMedia({ media: null });
    return { screen, print };
  };
  await openApp(page, instance, `/notes/${note?.id}`);
  await setTheme(page, 'light');
  const builtIn = await colours();
  expect(builtIn.print.length).toBeGreaterThan(20);
  await page.keyboard.press('Escape');
  await setTheme(page, id);
  await expect.poll(() => background(page)).toBe(rgb(FOREST.background));
  expect(await colours()).toEqual(builtIn);
});
