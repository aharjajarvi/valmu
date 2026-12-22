// "Restore from a backup" on the first-start screen (task T-039 C1, C2; spec § 12.4, § 3.1). Each test
// starts from an empty install whose keystore is the empty in-memory stand-in of the test kit (trap
// T1): the restore works from the passphrase alone. The backup set comes from a seeded install of the
// test, backed up into a temporary folder outside every data directory.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { BackupFileResponse, InstanceBackupStatus, SetUpKeyResponse, type WorkspaceSummary, WorkspaceListResponse } from '@valmu/schema';
import { DEFAULT_TEST_CLOCK, dumpDatabaseFile, isErrorLine, type IsolatedInstance, seedDataDirectory, startIsolatedInstance, WEB_DIST } from '@valmu/testkit';
import { decryptFile, deriveMasterKey, type KdfParams } from '../apps/server/src/backup/format.ts';
import { expect, test } from './fixtures.ts';
import { expectNoSecretInFiles, expectSecretGone } from './secret-scan.ts';
import { appReady, audit, MESSAGES } from './shell-helpers.ts';

const en = MESSAGES.en;
const folders: string[] = [];

test.afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
}

interface Source {
  root: string;
  passphrase: string;
  workspaces: WorkspaceSummary[];
  names: Map<string, string>;
  dumps: Map<string, unknown>;
}

/** A seeded install of `count` workspaces, backed up (instance and each workspace) into a folder of its own, then stopped. */
async function backupSet(count = 2): Promise<Source> {
  const dataDir = temp('valmu-test-');
  seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces: count });
  const root = temp('valmu-test-backups-');
  const a = await startIsolatedInstance({ dataDir, env: { VALMU_BACKUP_DIR: root } });
  try {
    const json = async (p: string, body?: unknown) => (await a.api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
    const passphrase = SetUpKeyResponse.parse(await json('/api/backup/key')).passphrase ?? '';
    await json('/api/backup/key/confirm');
    const workspaces = WorkspaceListResponse.parse(await (await a.api('/api/workspaces')).json()).workspaces;
    const names = new Map<string, string>();
    for (const scope of ['instance', ...workspaces.map((w) => w.id)]) names.set(scope, BackupFileResponse.parse(await json('/api/backup/run', { scope })).backup.name);
    expect(a.log.filter(isErrorLine)).toEqual([]);
    await a.stop();
    const dumps = new Map<string, unknown>([['instance', dumpDatabaseFile(path.join(dataDir, 'instance.db'))]]);
    for (const w of workspaces) dumps.set(w.id, dumpDatabaseFile(path.join(dataDir, w.dir, 'data.db')));
    return { root, passphrase, workspaces, names, dumps };
  } finally {
    await a.stop();
  }
}

/** T1: the empty install has no backup key, in the keystore or set up. */
async function expectNoKey(instance: IsolatedInstance): Promise<void> {
  const status = InstanceBackupStatus.parse(await (await instance.api('/api/backup/status')).json());
  expect(status.key).toMatchObject({ configured: false, available: false, keystore: 'memory' });
}

async function openRestore(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByTestId('first-start')).toBeVisible();
  await page.getByTestId('first-start-restore-open').click();
  await expect(page.getByRole('heading', { name: en['firstStart.restore.title'] })).toBeVisible();
}

function workspaceStep(page: Page, id: string) {
  return page.locator(`[data-testid="restore-step-workspace"][data-workspace-id="${id}"]`);
}

test.describe('T-039 restore on the first-start screen', () => {
  // The restart closes the server for a moment: the page's change stream and its wait for the
  // server see refused connections, which the browser reports on the console.
  test.use({ instanceOptions: { empty: true }, expectedConsoleErrors: /ERR_CONNECTION_REFUSED|Failed to load resource|Failed to fetch/ });

  test('C1, T1, O5: a backup folder and the passphrase restore two workspaces, with the restart, and set up the backup key; the dumps equal those at backup time; old and new backups open with the one passphrase; the passphrase is kept nowhere', async ({ page, instance }) => {
    test.setTimeout(540_000);
    const consoleLines: string[] = [];
    page.on('console', (m) => consoleLines.push(m.text()));
    const src = await backupSet();
    await expectNoKey(instance);
    await openRestore(page);

    // With the keyboard: the folder field has the focus; Enter looks in the folder.
    await expect(page.getByTestId('restore-folder')).toBeFocused();
    await page.keyboard.insertText(src.root);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('restore-found-instance')).toContainText('Instance database: backup of');
    const found = page.getByTestId('restore-found-workspace');
    await expect(found).toHaveCount(2);
    for (const w of src.workspaces) await expect(found.filter({ hasText: w.id })).toHaveCount(1);
    await expect(page.getByTestId('restore-step-instance')).toHaveAttribute('data-state', 'pending');

    await page.getByTestId('restore-passphrase').fill(src.passphrase);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('restore-finished')).toBeVisible({ timeout: 270_000 });
    await expect(page.getByTestId('restore-step-instance')).toHaveAttribute('data-state', 'applied');
    await expect(page.getByTestId('restore-step-restart')).toContainText(en['firstStart.restore.restarted']);
    for (const w of src.workspaces) {
      await expect(workspaceStep(page, w.id)).toHaveAttribute('data-state', 'restored');
      await expect(workspaceStep(page, w.id)).toContainText(`${w.settings?.name}: ${en['firstStart.restore.step.restored']}`);
    }
    await expect(page.getByTestId('restore-error')).toHaveCount(0);
    // O5: backup encryption is set up from the same passphrase, and the screen says so.
    await expect(page.getByTestId('restore-step-key')).toHaveAttribute('data-state', 'set-up');
    await expect(page.getByTestId('restore-step-key')).toContainText(`${en['firstStart.restore.step.key']}: ${en['firstStart.restore.step.keySetUp']}`);
    await expect(page.getByTestId('restore-key-set-up')).toHaveText(en['firstStart.restore.keySetUp']);
    await expect(page.getByTestId('restore-key-failed')).toHaveCount(0);
    const status = InstanceBackupStatus.parse(await (await instance.api('/api/backup/status')).json());
    expect(status.key).toMatchObject({ configured: true, confirmed: true, available: true, keystore: 'memory' });
    // The key in its encodings, for the file scans (the restored set's own parameters).
    const keyMeta = JSON.parse(readFileSync(path.join(instance.dataDir, 'backup-key.json'), 'utf8')) as { kdf: KdfParams };
    const key = await deriveMasterKey(src.passphrase, keyMeta.kdf);
    const needles = [src.passphrase, src.passphrase.replace(/-/g, ''), key, key.toString('hex'), key.toString('base64')];
    // The stored step of the run (removed at the end) and the rest of the data directory hold no secret now.
    expect(existsSync(path.join(instance.dataDir, 'first-start-restore', 'state.json'))).toBe(true);
    expectNoSecretInFiles([instance.dataDir], needles);
    // The restart was the server's own, in the same process and on the same port.
    expect(instance.log.filter((l) => l.text.includes('"msg":"listening"'))).toHaveLength(2);
    expect(instance.process.exitCode).toBeNull();

    // The passphrase: the field is empty, and it is nowhere in the page, storage, heap, console or server log.
    await expect(page.getByTestId('restore-passphrase')).toHaveCount(0);
    await expectSecretGone(page, [instance], consoleLines, src.passphrase);
    const colours = await audit(page);
    expect(colours.lowContrast).toEqual([]);
    expect(colours.hardCoded).toEqual([]);

    // The databases equal those at backup time, and every invariant holds.
    const check = (await (await instance.api('/api/invariants/check', { method: 'POST' })).json()) as { ok: boolean; violations: unknown[] };
    expect(check.violations).toEqual([]);
    expect(dumpDatabaseFile(path.join(instance.dataDir, 'instance.db'))).toEqual(src.dumps.get('instance'));
    for (const w of src.workspaces) expect(dumpDatabaseFile(path.join(instance.dataDir, w.dir, 'data.db')), w.id).toEqual(src.dumps.get(w.id));

    await page.getByTestId('restore-finish').click();
    await appReady(page);
    await expect(page.getByTestId('workspace-header-name')).toHaveText(src.workspaces[0]?.settings?.name ?? '');
    expect(existsSync(path.join(instance.dataDir, 'first-start-restore'))).toBe(false);

    // O5: new backups without any further key set-up; the old and the new backup of each database
    // open with the one passphrase and hold the restored data.
    const opened = temp('valmu-test-opened-');
    for (const scope of ['instance', ...src.workspaces.map((w) => w.id)]) {
      const res = await instance.api('/api/backup/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scope }) });
      expect(res.status).toBe(201);
      const name = BackupFileResponse.parse(await res.json()).backup.name;
      const headers: string[] = [];
      for (const [label, file] of [
        ['old', path.join(src.root, scope, src.names.get(scope) ?? '')],
        ['new', path.join(instance.dataDir, 'backups', scope, name)],
      ] as const) {
        const out = path.join(opened, `${scope}-${label}.db`);
        const { header } = await decryptFile(file, out, (h) => deriveMasterKey(src.passphrase, h.kdf));
        headers.push(JSON.stringify([header.kdf, header.keyCheck]));
        expect(dumpDatabaseFile(out), `${scope} ${label}`).toEqual(src.dumps.get(scope));
      }
      // One master key: the same KDF parameters, salt and key check in both headers.
      expect(headers[1], scope).toBe(headers[0]);
    }
    expect(expectNoSecretInFiles([instance.dataDir, src.root], needles)).toBeGreaterThan(0);
    await expectSecretGone(page, [instance], consoleLines, src.passphrase);
  });

  test('O5: the backup key cannot be set up: the restore is kept, and the screen says to set up backup encryption by hand', async ({ page, instance }) => {
    test.setTimeout(540_000);
    const src = await backupSet(1);
    await expectNoKey(instance);
    // The key metadata cannot be written: a folder where its temporary file goes.
    mkdirSync(path.join(instance.dataDir, 'backup-key.json.tmp'));
    await openRestore(page);
    await page.getByTestId('restore-folder').fill(src.root);
    await page.getByTestId('restore-look').click();
    await expect(page.getByTestId('restore-found-workspace')).toHaveCount(1);
    await page.getByTestId('restore-passphrase').fill(src.passphrase);
    await page.getByTestId('restore-start').click();
    await expect(page.getByTestId('restore-finished')).toBeVisible({ timeout: 270_000 });
    const [only] = src.workspaces;
    if (!only) throw new Error('a workspace expected');
    await expect(workspaceStep(page, only.id)).toHaveAttribute('data-state', 'restored');
    await expect(page.getByTestId('restore-step-key')).toHaveAttribute('data-state', 'failed');
    await expect(page.getByTestId('restore-step-key')).toContainText(en['workspace.error.internal']);
    await expect(page.getByTestId('restore-key-failed')).toHaveText(en['firstStart.restore.keyFailed']);
    await expect(page.getByTestId('restore-key-set-up')).toHaveCount(0);
    await expect(page.getByTestId('restore-error')).toHaveCount(0);
    await expectNoKey(instance);
    expect(dumpDatabaseFile(path.join(instance.dataDir, only.dir, 'data.db'))).toEqual(src.dumps.get(only.id));
    await page.getByTestId('restore-finish').click();
    await appReady(page);
    await expect(page.getByTestId('workspace-header-name')).toHaveText(only.settings?.name ?? '');
  });

  test('C2: uploaded files; a wrong passphrase leaves the install empty; a damaged and a missing workspace backup each say so, and the rest is kept', async ({ page, instance }) => {
    test.setTimeout(540_000);
    const src = await backupSet(3);
    const [good, damaged, missing] = src.workspaces;
    if (!good || !damaged || !missing) throw new Error('three workspaces expected');
    const partial = temp('valmu-test-backups-');
    cpSync(src.root, partial, { recursive: true });
    const damagedFile = path.join(partial, damaged.id, src.names.get(damaged.id) ?? '');
    const bytes = readFileSync(damagedFile);
    const at = Math.floor(bytes.length / 2);
    bytes[at] = (bytes[at] ?? 0) ^ 0x01;
    writeFileSync(damagedFile, bytes);
    rmSync(path.join(partial, missing.id), { recursive: true });
    await expectNoKey(instance);
    await openRestore(page);

    // The folder chooser: the newest backup of each database and every attachment file are uploaded.
    await page.getByTestId('restore-upload-folder').setInputFiles(partial);
    await expect(page.getByTestId('restore-found-workspace')).toHaveCount(2);
    await expect(page.getByTestId('restore-found-instance')).toBeVisible();
    expect(existsSync(path.join(instance.dataDir, 'first-start-restore', 'uploads'))).toBe(true);

    await page.getByTestId('restore-passphrase').fill('WRONG-WRONG-WRONG');
    await page.getByTestId('restore-start').click();
    await expect(page.getByTestId('restore-error')).toHaveText(en['backup.error.wrongPassphrase']);
    await expect(page.getByTestId('restore-still-empty')).toHaveText(en['firstStart.restore.stillEmpty']);
    await expect(page.getByTestId('restore-step-instance')).toHaveAttribute('data-state', 'failed');
    expect((await (await instance.api('/api/me')).json()).firstStart).toBe(true);
    expect(readdirSync(instance.dataDir).filter((n) => /^[0-9A-Z]{26}$/.test(n) || n === 'restore-pending')).toEqual([]);

    await page.getByTestId('restore-passphrase').fill(src.passphrase);
    await page.getByTestId('restore-start').click();
    await expect(workspaceStep(page, good.id)).toHaveAttribute('data-state', 'restored', { timeout: 270_000 });
    await expect(workspaceStep(page, damaged.id)).toHaveAttribute('data-state', 'failed');
    await expect(workspaceStep(page, damaged.id)).toContainText(en['backup.error.damaged']);
    await expect(workspaceStep(page, missing.id)).toHaveAttribute('data-state', 'no-backup');
    await expect(workspaceStep(page, missing.id)).toContainText(en['firstStart.restore.step.noBackup']);
    await expect(page.getByTestId('restore-kept')).toHaveText(en['firstStart.restore.keptSome']);
    await expect(page.getByTestId('restore-step-key')).toHaveAttribute('data-state', 'set-up');
    await expect(page.getByTestId('restore-error')).toHaveText(en['backup.error.damaged']);
    expect(existsSync(path.join(instance.dataDir, damaged.dir, 'data.db'))).toBe(false);
    expect(dumpDatabaseFile(path.join(instance.dataDir, good.dir, 'data.db'))).toEqual(src.dumps.get(good.id));

    await page.getByTestId('restore-finish-without').click();
    await appReady(page);
    await expect(page.getByTestId('workspace-header-name')).toHaveText(good.settings?.name ?? '');
    const list = WorkspaceListResponse.parse(await (await instance.api('/api/workspaces')).json()).workspaces;
    expect(Object.fromEntries(list.map((w) => [w.id, w.state]))).toEqual({ [good.id]: 'ok', [damaged.id]: 'missing', [missing.id]: 'missing' });
    // The uploads and the stored step are gone.
    expect(existsSync(path.join(instance.dataDir, 'first-start-restore'))).toBe(false);
  });

  test('a restart by hand: the screen says so, and after the next start it goes on from the stored step', async ({ page, instance }) => {
    test.setTimeout(540_000);
    const src = await backupSet();
    // An install of this test on the port of the fixture's (the page may reach only that host), on a
    // data directory that outlives a stop.
    const port = instance.port;
    await instance.stop();
    const dataDir = temp('valmu-test-');
    const startHere = async (): Promise<IsolatedInstance> => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await startIsolatedInstance({ dataDir, empty: true, webDir: WEB_DIST, env: { VALMU_PORT: String(port) } });
        } catch (err) {
          if (attempt >= 10) throw err;
          await new Promise((r) => setTimeout(r, 300));
        }
      }
    };
    let own = await startHere();
    try {
      await expectNoKey(own);
      // This run mode cannot restart by itself (the stand-in answer of the server).
      await page.route('**/api/backup/first-start/restart', (route) => route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ restart: 'manual' }) }));
      await openRestore(page);
      await page.getByTestId('restore-folder').fill(src.root);
      await page.getByTestId('restore-look').click();
      await expect(page.getByTestId('restore-found-workspace')).toHaveCount(2);
      await page.getByTestId('restore-passphrase').fill(src.passphrase);
      await page.getByTestId('restore-start').click();
      await expect(page.getByTestId('restore-restart-manual')).toHaveText(en['firstStart.restore.restartManual'], { timeout: 180_000 });
      await expect(page.getByTestId('restore-step-instance')).toHaveAttribute('data-state', 'staged');
      expect(own.log.filter(isErrorLine)).toEqual([]);
      await own.stop();

      own = await startHere();
      expect(own.log.some((l) => l.text.includes('"msg":"instance database restored"'))).toBe(true);
      await page.reload();
      await expect(page.getByTestId('restore-step-instance')).toHaveAttribute('data-state', 'applied');
      for (const w of src.workspaces) await expect(workspaceStep(page, w.id)).toHaveAttribute('data-state', 'pending');
      await page.getByTestId('restore-passphrase').fill(src.passphrase);
      await expect(page.getByTestId('restore-start')).toHaveText(en['firstStart.restore.continue']);
      await page.getByTestId('restore-start').click();
      await expect(page.getByTestId('restore-finished')).toBeVisible({ timeout: 180_000 });
      // O5: the key step runs with the passphrase entered after the restart by hand.
      await expect(page.getByTestId('restore-step-key')).toHaveAttribute('data-state', 'set-up');
      await page.getByTestId('restore-finish').click();
      await appReady(page);
      for (const w of src.workspaces) expect(dumpDatabaseFile(path.join(dataDir, w.dir, 'data.db')), w.id).toEqual(src.dumps.get(w.id));
      expect(own.log.filter(isErrorLine)).toEqual([]);
    } finally {
      await own.stop();
    }
  });
});
