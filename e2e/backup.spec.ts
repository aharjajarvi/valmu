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
