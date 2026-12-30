// Check, change and reset of the backup passphrase, the key storage and who may use them, over HTTP
// (task T-069 C1–C6, C9–C12; `D-104`). `VALMU_KEYSTORE=file` is the stand-in that keeps its keys over
// a restart (trap T4); every folder is a temporary one.
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type ApiErrorBody, BackupFileResponse, CheckPassphraseResponse, FirstStartRestoreState, InstanceBackupStatus, KeyChangeResponse, SetUpKeyResponse, WorkspaceBackupsResponse, WorkspaceListResponse } from '@valmu/schema';
import { DEFAULT_TEST_CLOCK, dumpDatabaseFile, isErrorLine, type IsolatedInstance, seedDataDirectory, startIsolatedInstance } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptFile, deriveMasterKey, readBackupHeader } from '../../src/backup/format.ts';
import { call } from './helpers/json.ts';

const OWN = 'correct horse battery';
const WRONG = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF';
/** Windows is offered neither the key file nor a passphrase file; `check` allows no skipped test, so these exist on Linux only (T6: CI and the check container run them). */
const onLinux: (name: string, fn: () => Promise<void>) => void = process.platform === 'win32' ? () => undefined : it;
const instances: IsolatedInstance[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function temp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'valmu-test-'));
  folders.push(dir);
  return dir;
}

function seeded() {
  const dataDir = temp();
  return { dataDir, seed: seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK }) };
}

async function start(dataDir: string, env: Record<string, string> = {}): Promise<IsolatedInstance> {
  const i = await startIsolatedInstance({ dataDir, env: { VALMU_KEYSTORE: 'file', ...env } });
  instances.push(i);
  return i;
}

async function stop(i: IsolatedInstance): Promise<void> {
  expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
  instances.splice(instances.indexOf(i), 1);
  await i.stop();
}

const status = async (i: IsolatedInstance) => InstanceBackupStatus.parse((await call(i, 'GET', '/api/backup/status')).body);
const workspaces = async (i: IsolatedInstance) => WorkspaceListResponse.parse((await call(i, 'GET', '/api/workspaces')).body).workspaces;
const post = (i: IsolatedInstance, action: string, body: unknown = {}) => call<ApiErrorBody>(i, 'POST', `/api/backup/key${action}`, body);

async function setUp(i: IsolatedInstance): Promise<string> {
  const { passphrase } = SetUpKeyResponse.parse((await call(i, 'POST', '/api/backup/key')).body);
  expect((await call(i, 'POST', '/api/backup/key/confirm')).status).toBe(200);
  return passphrase ?? '';
}

async function backUp(i: IsolatedInstance, scope: string): Promise<string> {
  const res = await call(i, 'POST', '/api/backup/run', { scope });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return BackupFileResponse.parse(res.body).backup.name;
}

async function check(i: IsolatedInstance, passphrase: string): Promise<CheckPassphraseResponse> {
  const res = await post(i, '/check', { passphrase });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return CheckPassphraseResponse.parse(res.body);
}

/** Every file under `dir` with its size and content, except the logs (a check is logged). */
function content(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'logs') walk(full);
      } else if (e.isFile() && !/\.db(-wal|-shm)?$|\.lock$/.test(e.name)) out.set(path.relative(dir, full), readFileSync(full).toString('base64'));
    }
  };
  walk(dir);
  return out;
}

/** True when the typed passphrase alone decrypts the file. */
async function opens(file: string, passphrase: string): Promise<boolean> {
  const header = await readBackupHeader(file);
  const out = path.join(temp(), 'plain.db');
  return decryptFile(file, out, () => deriveMasterKey(passphrase, header.kdf)).then(
    () => true,
    () => false,
  );
}

const newest = (dir: string): string => {
  const seq = (n: string) => Number(/Z-(\d+)\.vbak$/.exec(n)?.[1] ?? '1');
  const names = readdirSync(dir).filter((n) => n.endsWith('.vbak'));
  return path.join(dir, names.sort((a, b) => seq(b) - seq(a))[0] ?? '');
};

describe('T-069 C1, C2: check the passphrase', () => {
  it('before a backup, after one, wrong with the right key in memory (T1), damaged in the last chunk (T2), of an older key; nothing changes and no plain copy is left', async () => {
    const { dataDir } = seeded();
    const i = await start(dataDir);
    const passphrase = await setUp(i);
    const list = await workspaces(i);
    const scopes = ['instance', ...list.map((w) => w.id)].sort();
    expect(await check(i, passphrase)).toEqual({ passphrase: 'current', backups: expect.arrayContaining(scopes.map((scope) => ({ scope, createdAt: null, result: 'none' }))) });
    for (const s of scopes) await backUp(i, s);

    const before = content(dataDir);
    const dumps = list.map((w) => dumpDatabaseFile(path.join(dataDir, w.dir, 'data.db')));
    const good = await check(i, passphrase);
    expect(good.passphrase).toBe('current');
    expect(good.backups.map((b) => b.scope).sort()).toEqual(scopes);
    expect(good.backups.every((b) => b.result === 'ok')).toBe(true);
    expect((await status(i)).key.available).toBe(true);
    const wrong = await post(i, '/check', { passphrase: WRONG });
    expect([wrong.status, wrong.body.error]).toEqual([400, 'wrong-passphrase']);
    expect(content(dataDir)).toEqual(before);
    expect(list.map((w) => dumpDatabaseFile(path.join(dataDir, w.dir, 'data.db')))).toEqual(dumps);

    const damaged = newest(path.join(dataDir, 'backups', list[0]?.id ?? ''));
    const bytes = readFileSync(damaged);
    const last = bytes.length - 1;
    bytes[last] = (bytes[last] ?? 0) ^ 1;
    writeFileSync(damaged, bytes);
    const found = await check(i, passphrase);
    expect(found.backups.map((b) => [b.scope, b.result])).toEqual(found.backups.map((b) => [b.scope, b.scope === list[0]?.id ? 'damaged' : 'ok']));
    // An unreadable header is a damaged newest backup too, not a missing one.
    writeFileSync(damaged, 'x');
    expect((await check(i, passphrase)).backups.find((b) => b.scope === list[0]?.id)?.result).toBe('damaged');
    expect(existsSync(path.join(dataDir, '.backup-tmp')) ? readdirSync(path.join(dataDir, '.backup-tmp')) : []).toEqual([]);

    expect((await post(i, '/change', { current: passphrase, passphrase: OWN })).status).toBe(200);
    const older = await check(i, passphrase);
    expect(older.passphrase).toBe('older');
    expect(older.backups.every((b) => b.result === 'other-passphrase')).toBe(true);
    expect((await check(i, OWN)).passphrase).toBe('current');
    // The limit is shared with the other checks of a passphrase.
    for (let n = 0; n < 5; n++) expect((await post(i, '/check', { passphrase: WRONG })).status).toBe(400);
    expect((await post(i, '/unlock', { passphrase: OWN })).status).toBe(429);
    expect(i.log.some((l) => [passphrase, OWN, WRONG].some((p) => l.text.includes(p)))).toBe(false);
  });

  it('a plain copy that a stop left is removed by the next start', async () => {
    const { dataDir } = seeded();
    mkdirSync(path.join(dataDir, '.backup-tmp'));
    writeFileSync(path.join(dataDir, '.backup-tmp', 'check-0000.db'), 'plain');
    await start(dataDir);
    expect(existsSync(path.join(dataDir, '.backup-tmp'))).toBe(false);
  });
});

describe('T-069 C3, C4, C5: an own passphrase, the change and the reset', () => {
  it('a change needs the current passphrase; each database has a new backup that opens with the new one only; a failed backup is told', async () => {
    const { dataDir } = seeded();
    const i = await start(dataDir);
    const weak = await post(i, '', { passphrase: 'too short' });
    expect([weak.status, weak.body.error]).toEqual([400, 'passphrase-too-weak']);
    const own = SetUpKeyResponse.parse((await post(i, '', { passphrase: OWN })).body);
    expect([own.passphrase, own.key.confirmed]).toEqual([null, true]);
    const [first, second] = await workspaces(i);
    if (!first || !second) throw new Error('seed');
    const refused = await post(i, '/change', { current: WRONG, passphrase: 'another long passphrase' });
    expect([refused.status, refused.body.error]).toEqual([400, 'wrong-passphrase']);
    expect((await post(i, '/change', { passphrase: 'another long passphrase' })).status).toBe(400);

    // The second workspace's backup folder is gone.
    const gone = temp();
    const { settings } = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${second.id}/backups`)).body);
    expect((await call(i, 'PATCH', `/api/w/${second.id}/backup-settings`, { expectedVersion: settings.version, backupDir: gone })).status).toBe(200);
    rmSync(gone, { recursive: true });

    // Generated: the old key is in use until the confirmation.
    const shown = KeyChangeResponse.parse((await post(i, '/change', { current: OWN })).body);
    expect(shown.backups).toBeNull();
    const fresh = shown.passphrase ?? '';
    const during = path.join(dataDir, 'backups', first.id, await backUp(i, first.id));
    expect([await opens(during, OWN), await opens(during, fresh)]).toEqual([true, false]);
    const done = KeyChangeResponse.parse((await post(i, '/confirm', { change: shown.change })).body);
    expect(done.passphrase).toBeNull();
    expect(new Map(done.backups?.map((b) => [b.scope, b.error]))).toEqual(new Map([['instance', null], [first.id, null], [second.id, 'backup-target-missing']]));
    for (const scope of ['instance', first.id]) {
      const file = newest(path.join(dataDir, 'backups', scope));
      expect([scope, await opens(file, fresh), await opens(file, OWN)]).toEqual([scope, true, false]);
    }
    const expired = await post(i, '/confirm', { change: shown.change });
    expect([expired.status, expired.body.error]).toEqual([409, 'key-change-expired']);
  });

  it('a reset needs no old passphrase, but the confirmation of what it means', async () => {
    const { dataDir } = seeded();
    const i = await start(dataDir);
    await setUp(i);
    expect((await post(i, '/reset', { passphrase: OWN })).status).toBe(400);
    expect((await post(i, '/reset', { understood: false, passphrase: OWN })).status).toBe(400);
    const done = KeyChangeResponse.parse((await post(i, '/reset', { understood: true, passphrase: OWN })).body);
    expect(done.backups?.every((b) => b.ok)).toBe(true);
    expect(await opens(newest(path.join(dataDir, 'backups', 'instance')), OWN)).toBe(true);
  });
});

describe('T-069 C6, C10: old backups after a change', () => {
  it('after a restart an old backup restores without a passphrase, its attachments from the backup folder (T3, T4); on an empty install with the old passphrase', { timeout: 240_000 }, async () => {
    const { dataDir } = seeded();
    const root = temp();
    let i = await start(dataDir, { VALMU_BACKUP_DIR: root });
    const passphrase = await setUp(i);
    const list = await workspaces(i);
    const w = list[0];
    if (!w) throw new Error('seed');
    const names = new Map<string, string>();
    for (const scope of ['instance', ...list.map((x) => x.id)]) names.set(scope, await backUp(i, scope));
    const dbFile = path.join(dataDir, w.dir, 'data.db');
    const atBackup = dumpDatabaseFile(dbFile);
    // The old set as it was, for the empty install.
    const oldSet = temp();
    cpSync(root, oldSet, { recursive: true });
    expect((await post(i, '/reset', { understood: true, passphrase: OWN })).status).toBe(200);
    await stop(i);

    i = await start(dataDir, { VALMU_BACKUP_DIR: root });
    const old = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${w.id}/backups`)).body).backups.find((b) => b.name === names.get(w.id));
    expect(old?.ownKey).toBe(true);
    const files = path.join(dataDir, w.dir, 'files');
    const attached = readdirSync(files).filter((n) => /^[0-9a-f]{64}$/.test(n));
    expect(attached.length).toBeGreaterThan(0);
    for (const n of attached) rmSync(path.join(files, n));
    const res = await call(i, 'POST', '/api/backup/restore', { workspaceId: w.id, file: names.get(w.id) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(dumpDatabaseFile(dbFile)).toEqual(atBackup);
    expect(readdirSync(files).sort()).toEqual(expect.arrayContaining(attached.sort()));
    await stop(i);

    const empty = await startIsolatedInstance({ dataDir: temp(), empty: true });
    instances.push(empty);
    const step = (name: string, body: unknown = {}) => call(empty, 'POST', `/api/backup/first-start/${name}`, body);
    expect((await step('folder', { dir: oldSet })).status).toBe(200);
    expect((await step('instance', { passphrase: OWN })).status).toBe(400);
    const staged = await step('instance', { passphrase });
    expect(staged.status, JSON.stringify(staged.body)).toBe(200);
    expect(FirstStartRestoreState.parse(staged.body).run?.phase).toBe('instance-staged');
  });

  it('the attachment copies of the old key go when no backup in the folder uses it, never before; an unreadable backup stops the removal', async () => {
    const { dataDir } = seeded();
    const i = await start(dataDir);
    const passphrase = await setUp(i);
    const w = (await workspaces(i))[0]?.id ?? '';
    const target = path.join(dataDir, 'backups', w);
    const files = path.join(target, 'files');
    const old = path.join(target, await backUp(i, w));
    const oldCopies = readdirSync(files);
    expect(oldCopies.length).toBeGreaterThan(0);
    // A copy of another install that shares the folder: not this install's to remove.
    const other = `${'f'.repeat(64)}.venc`;
    const otherDir = seeded().dataDir;
    const j = await start(otherDir);
    await setUp(j);
    const w2 = (await workspaces(j))[0]?.id ?? '';
    await backUp(j, w2);
    copyFileSync(path.join(otherDir, 'backups', w2, 'files', readdirSync(path.join(otherDir, 'backups', w2, 'files'))[0] ?? ''), path.join(files, other));

    expect((await post(i, '/change', { current: passphrase, passphrase: OWN })).status).toBe(200);
    const has = () => oldCopies.filter((n) => existsSync(path.join(files, n))).length;
    expect(has()).toBe(oldCopies.length);
    // A renamed copy of the old backup still counts.
    const renamed = path.join(target, 'kept by the user.vbak');
    renameSync(old, renamed);
    await backUp(i, w);
    expect(has()).toBe(oldCopies.length);
    writeFileSync(path.join(target, 'broken.vbak'), 'x');
    rmSync(renamed);
    await backUp(i, w);
    expect(has()).toBe(oldCopies.length);
    rmSync(path.join(target, 'broken.vbak'));
    await backUp(i, w);
    expect(has()).toBe(0);
    expect(existsSync(path.join(files, other))).toBe(true);
    expect(readdirSync(files)).toHaveLength(oldCopies.length + 1);
    expect(await check(i, OWN)).toMatchObject({ passphrase: 'current' });
  });
});

describe('T-069 C9, C11: key storage and the passphrase file', () => {
  it('"Ask after every start" and back: the choice is kept, the key only where it was chosen', async () => {
    const { dataDir } = seeded();
    let i = await start(dataDir);
    const passphrase = await setUp(i);
    const keyFile = path.join(dataDir, 'backup-key.local');
    expect(existsSync(keyFile)).toBe(true);
    expect((await post(i, '/storage', { storage: 'ask' })).status).toBe(200);
    expect(existsSync(keyFile)).toBe(false);
    expect((await status(i)).warnings).toContain('key-not-kept');
    await stop(i);
    i = await start(dataDir);
    expect((await status(i)).key).toMatchObject({ available: false, storage: 'ask' });
    expect((await post(i, '/storage', { storage: 'system' })).body.error).toBe('passphrase-needed');
    expect((await post(i, '/unlock', { passphrase })).status).toBe(200);
    expect((await post(i, '/storage', { storage: 'system' })).status).toBe(200);
    expect(existsSync(keyFile)).toBe(true);
  });

  onLinux('Linux: "Remember on this computer" writes the key file with mode 0600; it is in no backup and no export', async () => {
    const { dataDir } = seeded();
    const root = temp();
    const out = temp();
    const i = await start(dataDir, { VALMU_KEYSTORE: 'memory', VALMU_BACKUP_DIR: root });
    await setUp(i);
    expect((await status(i)).key.storageChoices).toEqual(['system', 'file', 'ask']);
    expect((await post(i, '/storage', { storage: 'file' })).status).toBe(200);
    const file = path.join(dataDir, 'backup-key.local');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const key = readFileSync(file, 'utf8').trim();
    const w = (await workspaces(i))[0]?.id ?? '';
    const { settings } = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${w}/backups`)).body);
    expect((await call(i, 'PATCH', `/api/w/${w}/backup-settings`, { expectedVersion: settings.version, exportDir: out })).status).toBe(200);
    await backUp(i, w);
    expect((await call(i, 'POST', '/api/backup/export', { workspaceId: w })).status).toBe(201);
    for (const dir of [root, out]) {
      const files = content(dir);
      expect(files.size).toBeGreaterThan(0);
      for (const [name, body] of files) {
        expect(name).not.toContain('backup-key');
        const bytes = Buffer.from(body, 'base64');
        expect(bytes.includes(Buffer.from(key)) || bytes.includes(Buffer.from(key, 'base64'))).toBe(false);
      }
    }
  });

  onLinux('Linux: another passphrase in the passphrase file is told and can be used, without editing backup-key.json', async () => {
    const { dataDir } = seeded();
    const file = path.join(temp(), 'passphrase');
    writeFileSync(file, 'the first passphrase\n');
    const env = { VALMU_KEYSTORE: 'system', VALMU_BACKUP_PASSPHRASE_FILE: file };
    let i = await start(dataDir, env);
    expect((await post(i, '')).status).toBe(201);
    await stop(i);
    writeFileSync(file, 'the second passphrase\n');
    i = await start(dataDir, env);
    expect((await status(i)).key).toMatchObject({ available: false, external: true, fileDiffers: true });
    expect((await call<ApiErrorBody>(i, 'POST', '/api/backup/run', { scope: 'instance' })).body.error).toBe('passphrase-needed');
    const done = KeyChangeResponse.parse((await post(i, '/use-file')).body);
    expect(done.backups?.every((b) => b.ok)).toBe(true);
    expect(done.key).toMatchObject({ available: true, fileDiffers: false });
    expect(await opens(newest(path.join(dataDir, 'backups', 'instance')), 'the second passphrase')).toBe(true);
    expect((await post(i, '/change', { current: 'the second passphrase', passphrase: OWN })).body.error).toBe('backup-key-from-file');
  });
});

describe('T-069 C12: who may use the key', () => {
  it('an owner of one of two workspaces gets 403 from every route of the key, and the status says so', async () => {
    const { dataDir, seed } = seeded();
    const second = seed.users[1];
    if (!second) throw new Error('seed');
    const db = new Database(path.join(dataDir, 'instance.db'));
    db.prepare("UPDATE membership SET role = 'owner' WHERE user_id = ?").run(second.id);
    db.prepare('UPDATE instance_settings SET local_user_id = ?').run(second.id);
    db.close();
    const i = await start(dataDir);
    expect((await workspaces(i)).map((w) => w.role)).toEqual(['owner']);
    expect((await status(i)).keyActions).toBe(false);
    for (const [action, body] of [
      ['', {}],
      ['/confirm', {}],
      ['/check', { passphrase: OWN }],
      ['/unlock', { passphrase: OWN }],
      ['/change', { current: OWN, passphrase: OWN }],
      ['/reset', { understood: true, passphrase: OWN }],
      ['/use-file', {}],
      ['/storage', { storage: 'ask' }],
      ['/retry', {}],
    ] as const) {
      const res = await post(i, action, body);
      expect([action, res.status, res.body.error]).toEqual([action, 403, 'forbidden-role']);
    }
    expect(existsSync(path.join(dataDir, 'backup-key.json'))).toBe(false);
  });
});
