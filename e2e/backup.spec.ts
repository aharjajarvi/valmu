// Settings → Backups and Status (task T-029 C5, T-047; spec § 6 "Backups & status"): set up the key and see the
// passphrase once, "Back up now" adds a backup to the list with its verification result, the
// download is the encrypted file of the backup folder, and a restore leaves a pre-restore snapshot.
// The keystore is the test kit's in-memory stand-in; the backup folder is inside the instance's
// temporary data directory.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { type IsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { expect, test } from './fixtures.ts';
import { expectSecretGone, heapHolds } from './secret-scan.ts';
import { audit, MESSAGES, openApp as openShell, setLanguage } from './shell-helpers.ts';

const en = MESSAGES.en;

async function openSettings(page: Page, instance: IsolatedInstance): Promise<void> {
  await openShell(page, instance, '/settings/backups');
  await setLanguage(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
}

async function workspaceId(instance: IsolatedInstance): Promise<string> {
  const list = (await (await instance.api('/api/workspaces')).json()) as { workspaces: { id: string; settings: { name: string } | null }[] };
  const w = list.workspaces.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  if (!w) throw new Error('seeded workspace missing');
  return w.id;
}

test('T-029 C5: "Back up now" lists the backup with its verification; the download is the encrypted file; a restore keeps a snapshot', async ({ page, instance }) => {
  const consoleLines: string[] = [];
  page.on('console', (m) => consoleLines.push(m.text()));
  await openSettings(page, instance);
  const section = page.getByTestId('settings-backups');
  await expect(section.getByRole('heading', { name: en['settings.section.backups'], exact: true })).toBeVisible();
  await expect(section.getByTestId('backup-now')).toBeDisabled();

  // The key: the passphrase is shown once.
  await section.getByRole('button', { name: en['backup.key.setUp'] }).click();
  const passphrase = (await section.getByTestId('backup-passphrase').textContent()) ?? '';
  expect(passphrase).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){5}$/);
  // Until "I have stored it" no backup counts as protected: "Back up now" stays off, the status warns.
  await expect(section.getByTestId('backup-now')).toBeDisabled();
  // The heap search finds the passphrase while it is shown (the check below can see it).
  expect(await heapHolds(page, passphrase)).toBe(true);
  await expect(section.locator('[data-warning="passphrase-not-confirmed"]')).toHaveText(en['backup.warning.notConfirmed']);
  await section.getByRole('button', { name: en['backup.key.stored'] }).click();
  await expect(section.getByTestId('backup-passphrase')).toHaveCount(0);
  await expect(section.getByTestId('backup-key-ready')).toBeVisible();
  await expect(section.locator('[data-warning="passphrase-not-confirmed"]')).toHaveCount(0);
  // The tiles warn that the default folder is on the data's disk and that the test stand-in forgets
  // the key at a stop.
  await expect(section.locator('[data-warning="target-same-disk"]')).toHaveText(en['backup.warning.sameDisk']);
  await expect(section.locator('[data-warning="key-not-kept"]')).toHaveText(en['backup.warning.keyNotKept']);
  // The passphrase is nowhere once the dialog closed: not in the URL or the page, not in the browser's
  // storage, and not in the JavaScript heap (React Query's cache included) after a garbage collection.
  await expectSecretGone(page, [instance], consoleLines, passphrase);

  await expect(section.getByTestId('backup-row')).toHaveCount(0);
  await section.getByTestId('backup-now').click();
  const row = section.getByTestId('backup-row');
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('backup-verification')).toHaveText(/^Verified: \d+ invariants, \d+ rows$/);
  const name = (await row.getAttribute('data-backup-name')) ?? '';
  expect(name).toMatch(/^valmu-[0-9A-Z]{26}-\d{8}T\d{9}Z\.vbak$/);

  const w = await workspaceId(instance);
  const onDisk = readFileSync(path.join(instance.dataDir, 'backups', w, name));
  const downloading = page.waitForEvent('download');
  await row.getByRole('button', { name: /^Download the backup of / }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(name);
  const bytes = readFileSync((await download.path()) ?? '');
  expect(bytes.equals(onDisk)).toBe(true);
  expect(bytes.includes(Buffer.from('SQLite format 3', 'latin1'))).toBe(false);

  // Restore, in the block of destructive actions: the key of this install reads it, so no passphrase
  // field; a snapshot of the state before.
  await section.getByTestId('restore-block').getByTestId('restore-select').selectOption(name);
  await section.getByTestId('restore-block').getByTestId('restore-open').click();
  const panel = section.getByTestId('restore-panel');
  await expect(panel.getByTestId('restore-passphrase')).toHaveCount(0);
  await panel.getByTestId('restore-confirm').click();
  await expect(panel).toHaveCount(0);
  await expect(section.getByTestId('snapshot-row').filter({ hasText: en['backup.snapshotRestore'] })).toHaveCount(1);
  await expect(section.getByTestId('backup-error')).toHaveCount(0);

  // No console line of the page and no line of the server holds the passphrase.
  expect(consoleLines.filter((l) => l.includes(passphrase))).toEqual([]);
  expect(instance.log.filter((l) => l.text.includes(passphrase))).toEqual([]);

  // Colours only through the theme tokens, with enough contrast (spec § 12.5 "Themes").
  const result = await audit(page);
  expect(result.lowContrast).toEqual([]);
  expect(result.hardCoded).toEqual([]);

  // Settings → Status names the keystore and the last backup.
  await page.getByTestId('settings-nav-status').click();
  const status = page.getByTestId('settings-status');
  await expect(status.getByTestId('status-keystore')).toHaveText(en['backup.keystore.memory']);
  await expect(status.getByTestId('backup-status')).toContainText(en['status.lastBackup']);
  expect((await audit(page)).lowContrast).toEqual([]);
});

/** The key set up over the API; the passphrase is not in the page. */
async function setUpKey(instance: IsolatedInstance): Promise<string> {
  const post = (url: string) => instance.api(url, { method: 'POST' });
  const { passphrase } = (await (await post('/api/backup/key')).json()) as { passphrase: string };
  await post('/api/backup/key/confirm');
  return passphrase;
}

test.describe('T-069 with a wrong passphrase', () => {
  // The browser logs the refused check.
  test.use({ expectedConsoleErrors: /status of 400/ });

  test('T-069 C1, C3, C4: check the passphrase, change it to an own one and to a generated one', async ({ page, instance }) => {
    const consoleLines: string[] = [];
    page.on('console', (m) => consoleLines.push(m.text()));
    const passphrase = await setUpKey(instance);
    await openSettings(page, instance);
    const section = page.getByTestId('settings-backups');
    const result = section.getByTestId('backup-check-result');
    const check = async (p: string) => {
      await section.getByTestId('backup-check-passphrase').fill(p);
      await section.getByTestId('backup-check-run').click();
    };
    await check(passphrase);
    await expect(result).toContainText(en['backup.check.current']);
    await expect(section.getByTestId('backup-check-untested')).toHaveText(en['backup.check.untested']);
    await check('not the passphrase');
    await expect(section.getByTestId('backup-error')).toHaveText(en['backup.error.wrongPassphrase']);
    await expect(result).toHaveCount(0);

    // An own passphrase: too short, too few different characters, typed differently, then accepted.
    await section.getByTestId('backup-change-open').click();
    const own = 'correct horse battery staple';
    await section.getByTestId('backup-change-current').fill(passphrase);
    await section.getByTestId('backup-change-own').check();
    const problem = section.getByTestId('backup-change-problem');
    const send = section.getByTestId('backup-change-send');
    await section.getByTestId('backup-change-new').fill('too short');
    await expect(problem).toHaveText('Too short: at least 12 characters.');
    await section.getByTestId('backup-change-new').fill('aaaaaaaaaaaaaaaa');
    await expect(problem).toHaveText('Too few different characters: at least 6.');
    await section.getByTestId('backup-change-new').fill(own);
    await expect(problem).toHaveText(en['backup.key.differs']);
    await expect(send).toBeDisabled();
    await section.getByTestId('backup-change-repeat').fill(own);
    await expect(problem).toHaveText('');
    await send.click();
    const changed = section.getByTestId('backup-key-changed');
    await expect(changed).toContainText('New backups written: 3.');
    await expect(section.getByTestId('backup-row')).toHaveCount(1);
    for (const p of [passphrase, own]) await expectSecretGone(page, [instance], consoleLines, p);

    await check(passphrase);
    await expect(result).toContainText(en['backup.check.older']);
    await check(own);
    await expect(result).toContainText(en['backup.check.current']);
    await expect(section.locator('[data-testid="backup-check-row"][data-result="ok"]')).toHaveCount(3);

    // A generated one: shown once, in use after "I have stored it".
    await section.getByTestId('backup-change-open').click();
    await section.getByTestId('backup-change-current').fill(own);
    await section.getByTestId('backup-change-send').click();
    const fresh = (await section.getByTestId('backup-passphrase').textContent()) ?? '';
    expect(fresh).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){5}$/);
    await expect(section.getByTestId('backup-row')).toHaveCount(1);
    await section.getByRole('button', { name: en['backup.key.stored'] }).click();
    await expect(changed).toContainText('New backups written: 3.');
    await expect(section.getByTestId('backup-row')).toHaveCount(2);
    await expectSecretGone(page, [instance], consoleLines, fresh);

    const colours = await audit(page);
    expect(colours.lowContrast).toEqual([]);
    expect(colours.hardCoded).toEqual([]);
  });
});

test('T-069 C5: a reset starts only after the user confirms what it means', async ({ page, instance }) => {
  await setUpKey(instance);
  await openSettings(page, instance);
  const block = page.getByTestId('settings-danger').getByTestId('backup-reset-block');
  await expect(block.getByTestId('danger-text')).toHaveText(en['backup.reset.text']);
  await block.getByTestId('backup-reset-open').click();
  await expect(block.getByTestId('backup-reset-send')).toBeDisabled();
  await block.getByTestId('backup-reset-understood').check();
  await block.getByTestId('backup-reset-send').click();
  await expect(block.getByTestId('backup-passphrase')).toHaveText(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){5}$/);
  await block.getByRole('button', { name: en['backup.key.stored'] }).click();
  await expect(block.getByTestId('backup-key-changed')).toContainText('New backups written: 3.');
});

test('T-069 C8, C9: the reason a keyring cannot be used, "Try again", the file of "Remember on this computer", and the choice of storage', async ({ page, instance }) => {
  const passphrase = await setUpKey(instance);
  // The keyring of a Linux desktop, on any machine: the server's status with the key fields of one.
  let key: Record<string, unknown> = {};
  await page.route('**/api/backup/status', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { key: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, key: { ...body.key, ...key } } });
  });
  const posted: { url: string; body: string | null }[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/backup/key')) posted.push({ url: new URL(r.url()).pathname, body: r.postData() });
  });
  key = { available: false, persistent: false, keystore: 'session', storageChoices: ['system', 'file', 'ask'], problem: 'locked' };
  await openSettings(page, instance);
  const section = page.getByTestId('settings-backups');
  const problem = section.getByTestId('backup-key-problem');
  for (const [code, text] of [
    ['locked', en['backup.problem.locked']],
    ['no-tool', en['backup.problem.noTool']],
    ['no-session', en['backup.problem.noSession']],
    ['no-answer', en['backup.problem.noAnswer']],
    ['failed', en['backup.problem.failed']],
  ] as const) {
    key['problem'] = code;
    await section.getByTestId('backup-key-retry').click();
    await expect(problem).toHaveAttribute('data-problem', code);
    await expect(problem).toContainText(text);
  }
  expect(posted.every((p) => p.url === '/api/backup/key/retry')).toBe(true);
  expect((await audit(page)).lowContrast).toEqual([]);
  // Unlock with "Remember on this computer": sent with the passphrase. The test machine may not offer it (Windows).
  // The key is there only once the request arrived: a late refresh of the status must not close the form before.
  await page.route('**/api/backup/key/unlock', (route) => {
    key = { storageChoices: ['system', 'file', 'ask'] };
    return route.fulfill({ json: {} });
  });
  await section.getByTestId('backup-unlock-remember').check();
  await section.getByTestId('backup-unlock-passphrase').fill(passphrase);
  await section.getByTestId('backup-unlock-send').click();
  await expect(section.getByTestId('backup-key-ready')).toBeVisible();
  expect(JSON.parse(posted.at(-1)?.body ?? '{}')).toEqual({ passphrase, remember: true });

  // The choice of storage goes to the server.
  key = {};
  await expect(section.getByTestId('backup-storage-system')).toBeChecked();
  await section.getByTestId('backup-storage-ask').click();
  await expect(section.getByTestId('backup-storage-ask')).toBeChecked();
  await expect(section.getByTestId('backup-key-ready')).toContainText(en['backup.keystore.session']);
});
