// T-009 C4 and spec § 12.5 "Shortcuts" (end-to-end part): `?` lists the bindings in the UI
// language, "go to" sequences navigate, single-key shortcuts do not fire while typing or when
// switched off, and a rebound key works and the overlay shows it. T-047: the switch and the
// rebinding are in Settings → Shortcuts; the overlay lists the bindings and links there.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { appReady, MESSAGES, openApp, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;
const fi = MESSAGES.fi;

const path = (page: Page): string => new URL(page.url()).pathname;

async function openHelp(page: Page, title = en['shortcuts.title']) {
  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: title });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('T-009 C4: ? opens the help overlay with every binding in the UI language; Esc closes it', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  let dialog = await openHelp(page);
  await expect(dialog.getByTestId('shortcut-goto.tasks')).toContainText(en['nav.tasks']);
  await expect(dialog.getByTestId('shortcut-goto.tasks').getByTestId('shortcut-keys')).toHaveText(`g${en['shortcuts.then']}t`);
  await expect(dialog.getByTestId('shortcut-global.palette')).toContainText(en['shortcuts.action.palette']);
  await expect(dialog.getByTestId('shortcut-global.workspace3')).toContainText('Switch to workspace 3');
  await expect(dialog.getByRole('heading', { name: en['shortcuts.scope.meeting'] })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await setLanguage(page, 'fi');
  dialog = await openHelp(page, fi['shortcuts.title']);
  await expect(dialog.getByTestId('shortcut-goto.tasks')).toContainText(fi['nav.tasks']);
  await expect(dialog.getByTestId('shortcut-list.priority2')).toContainText('Prioriteetti 2');
  await expect(dialog.getByRole('heading', { name: fi['shortcuts.scope.list'] })).toBeVisible();
  await dialog.getByRole('button', { name: fi['shortcuts.close'], exact: true }).click();
  await expect(dialog).toBeHidden();
});

test('T-051 C1: while the time journal is not built, Alt+Shift+T does nothing and neither the help overlay nor Settings lists the timer', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  const timer = en['shortcuts.action.timer'];
  const dialog = await openHelp(page);
  await expect(dialog.getByTestId('shortcut-global.help')).toBeVisible();
  await expect(dialog.getByTestId('shortcut-global.timer')).toHaveCount(0);
  await expect(dialog).not.toContainText(timer);
  await expect(dialog).not.toContainText('Alt+Shift+T');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  // The key reaches the page untouched: no handler, no default prevented, nothing opens or moves.
  await page.evaluate(() => {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyT' && e.altKey && e.shiftKey) document.body.dataset['t051Prevented'] = String(e.defaultPrevented);
    });
  });
  await page.keyboard.press('Alt+Shift+T');
  await expect(page.locator('body')).toHaveAttribute('data-t051-prevented', 'false');
  expect(path(page)).toBe('/');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await openApp(page, instance, '/settings/shortcuts');
  const section = page.getByTestId('settings-shortcuts');
  await expect(section.getByTestId('shortcut-global.help')).toBeVisible();
  await expect(section.getByTestId('shortcut-global.timer')).toHaveCount(0);
  await expect(section).not.toContainText(timer);
});

test('T-009 C4: the help overlay opens from the top bar button too', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  await page.getByTestId('top-bar').getByTestId('open-shortcuts').click();
  await expect(page.getByRole('dialog', { name: en['shortcuts.title'] })).toBeVisible();
});

test('T-009 C4: "go to" sequences and / navigate', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/tasks$/);
  await page.keyboard.press('g');
  await page.keyboard.press('i');
  await expect(page).toHaveURL(/\/inbox$/);
  await page.keyboard.press('/');
  await expect(page).toHaveURL(/\/search$/);
  // T-028: the Search screen puts the focus in its text field, where single keys are text; leave it first.
  await expect(page.getByTestId('search-input')).toBeFocused();
  await page.getByTestId('search-input').blur();
  await page.keyboard.press('g');
  await page.keyboard.press('o');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(en['nav.overview']);
  expect(path(page)).toBe('/');
});

test('§ 12.5 Shortcuts: single-key shortcuts do not fire while typing', async ({ page, instance }) => {
  await openApp(page, instance, '/');
  // The shell has no text field of its own yet (the capture line is T-012); add one to the page.
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-testid', 'probe-input');
    document.querySelector('[data-testid=capture-line]')?.appendChild(input);
  });
  const input = page.getByTestId('probe-input');
  await input.focus();
  await page.keyboard.type('gt?/');
  await expect(input).toHaveValue('gt?/');
  expect(path(page)).toBe('/');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Outside the field the same keys work.
  await input.blur();
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/tasks$/);
});

test('§ 6.1: single-key shortcuts can be switched off as a group', async ({ page, instance }) => {
  await openApp(page, instance, '/settings/shortcuts');
  const section = page.getByTestId('settings-shortcuts');
  await section.getByRole('switch', { name: en['shortcuts.singleKey'] }).uncheck();
  await expect(section.getByTestId('shortcut-single-key-saved')).toHaveText(en['settings.saved']);
  await page.getByTestId('top-bar').getByTestId('nav-search').click();
  await page.getByTestId('search-input').blur();
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await page.keyboard.press('?');
  expect(path(page)).toBe('/search');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('T-009 C4: a rebound key works, the overlay shows it, and it is kept over a reload', async ({ page, instance }) => {
  await openApp(page, instance, '/settings/shortcuts');
  const section = page.getByTestId('settings-shortcuts');
  const row = section.getByTestId('shortcut-goto.tasks');
  await row.getByRole('button', { name: `${en['shortcuts.change']}`, exact: false }).click();
  await expect(row.getByTestId('shortcut-keys')).toHaveText(en['shortcuts.pressKey']);
  await page.keyboard.press('q');
  await expect(row.getByTestId('shortcut-keys')).toHaveText('q');
  await expect(section.getByTestId('shortcut-bindings-saved')).toHaveText(en['settings.saved']);

  await page.keyboard.press('q');
  await expect(page).toHaveURL(/\/tasks$/);
  // The old default no longer opens Tasks.
  await page.keyboard.press('g');
  await page.keyboard.press('o');
  await expect(page).toHaveURL((url) => url.pathname === '/');
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  expect(path(page)).toBe('/');

  await page.reload();
  await appReady(page);
  await page.keyboard.press('q');
  await expect(page).toHaveURL(/\/tasks$/);
  const again = await openHelp(page);
  await expect(again.getByTestId('shortcut-goto.tasks').getByTestId('shortcut-keys')).toHaveText('q');
  // The overlay only lists: no rebinding there; its link opens Settings → Shortcuts.
  await expect(again.getByRole('button', { name: en['shortcuts.change'], exact: false })).toHaveCount(0);
  await again.getByTestId('shortcut-help-settings').click();
  await expect(again).toBeHidden();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/shortcuts');
  await section.getByRole('button', { name: en['shortcuts.resetAll'] }).click();
  await expect(section.getByTestId('shortcut-goto.tasks').getByTestId('shortcut-keys')).toHaveText(`g${en['shortcuts.then']}t`);
});

test('§ 6.1: rebinding refuses a browser-reserved key and a key in use; Esc cancels it', async ({ page, instance }) => {
  await openApp(page, instance, '/settings/shortcuts');
  const dialog = page.getByTestId('settings-shortcuts');
  const row = dialog.getByTestId('shortcut-goto.tasks');
  const change = row.getByRole('button', { name: `${en['shortcuts.change']}`, exact: false });

  await change.click();
  await page.keyboard.press('Control+t');
  await expect(dialog.getByRole('alert')).toHaveText('Ctrl+T is reserved by the browser.');

  await change.click();
  await page.keyboard.press('?');
  await expect(dialog.getByRole('alert')).toHaveText(`? is already used by: ${en['shortcuts.action.help']}.`);

  await change.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(row.getByTestId('shortcut-keys')).toHaveText(`g${en['shortcuts.then']}t`);
});
