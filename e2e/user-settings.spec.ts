// T-033 C6 (and T-009 O5): language, theme and key bindings are stored on the server
// (`UserSetting`, `/api/me/settings`) and survive a new browser profile.
// Trap T2: the second page runs in a NEW browser context without storage, so nothing can come
// from the first context's local storage; and the first context's local storage holds none of
// the settings.
import { UserSettings } from '@valmu/schema';
import { expect, test } from './fixtures.ts';
import { MESSAGES, openApp, setTheme, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const fi = MESSAGES.fi;

test('T-033 C6: language, theme and key bindings survive a new browser profile', async ({ page, instance, browser }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page, instance, '/');
  await setTheme(page, 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  // Rebind "go to Tasks" to q and switch the single-key shortcuts off as a group (Settings → Shortcuts, T-047).
  await page.getByTestId('top-bar').getByTestId('nav-settings').click();
  await page.getByTestId('settings-nav-shortcuts').click();
  const dialog = page.getByTestId('settings-shortcuts');
  const row = dialog.getByTestId('shortcut-goto.tasks');
  await row.getByRole('button', { name: en['shortcuts.change'], exact: false }).click();
  await page.keyboard.press('q');
  await expect(row.getByTestId('shortcut-keys')).toHaveText('q');
  await expect(dialog.getByTestId('shortcut-bindings-saved')).toHaveText(en['settings.saved']);
  await dialog.getByRole('switch', { name: en['shortcuts.singleKey'] }).uncheck();
  await expect(dialog.getByTestId('shortcut-single-key-saved')).toHaveText(en['settings.saved']);

  await setLanguage(page, 'fi');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fi');

  // Stored on the server.
  await expect
    .poll(async () => UserSettings.parse(await (await instance.api('/api/me/settings')).json()))
    .toEqual({ language: 'fi', theme: 'dark', customThemeId: null, customThemes: [], keyBindings: { 'goto.tasks': 'q', 'single-key-shortcuts': 'off' } });
  // And not in this browser's storage.
  const stored = await page.evaluate(() => Object.keys(window.localStorage).map((k) => `${k}=${window.localStorage.getItem(k)}`));
  expect(stored.filter((entry) => /theme|language|bindings|goto\.tasks|single/i.test(entry))).toEqual([]);

  // A new browser profile: a new context with empty storage, light system theme, English browser.
  const other = await browser.newContext({ colorScheme: 'light', locale: 'en-US' });
  const errors: string[] = [];
  try {
    const second = await other.newPage();
    second.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    second.on('pageerror', (err) => errors.push(err.message));
    await second.goto(instance.url);
    await expect(second.getByTestId('workspace-header-name')).not.toHaveText('…');
    // The new profile's storage is empty: no switch was made there.
    expect(await second.evaluate(() => Object.keys(window.localStorage))).toEqual([]);

    await expect(second.locator('html')).toHaveAttribute('lang', 'fi');
    await expect(second.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(second.getByTestId('theme-button')).toHaveAttribute('data-setting', 'dark');
    await expect(second.getByTestId('language-button')).toHaveAttribute('data-setting', 'fi');
    await second.getByTestId('open-shortcuts').click();
    const overlay = second.getByRole('dialog', { name: fi['shortcuts.title'] });
    await expect(overlay.getByTestId('shortcut-goto.tasks').getByTestId('shortcut-keys')).toHaveText('q');
    await overlay.getByTestId('shortcut-help-settings').click();
    await expect(second.getByTestId('settings-shortcuts').getByRole('switch', { name: fi['shortcuts.singleKey'] })).not.toBeChecked();
  } finally {
    await other.close();
  }
  expect(errors).toEqual([]);
});
