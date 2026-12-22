// The restore on the first-start screen over HTTP (task T-039 C1, C2; spec § 12.4, § 3.1). Every run
// starts from an empty install whose keystore is the empty in-memory stand-in (trap T1): the restore
// works from the passphrase alone. Every data directory and backup folder is a temporary folder of
// this test.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type ApiErrorBody,
  BackupFileResponse,
  FirstStartRestoreState,
  InstanceBackupStatus,
  InvariantCheckResponse,
  SetUpKeyResponse,
  type WorkspaceSummary,
  WorkspaceListResponse,
} from '@valmu/schema';
import { DEFAULT_TEST_CLOCK, dumpDatabaseFile, isErrorLine, type IsolatedInstance, seedDataDirectory, startIsolatedInstance } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { hashFile } from '../../src/attachments/store.ts';
import { attachmentObjectName, decryptFile, deriveMasterKey, encryptFile, type KdfParams, newKdfParams, readBackupHeader } from '../../src/backup/format.ts';
import { acquireInstanceLock } from '../../src/instance-lock.ts';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const folders: string[] = [];
const BASE = '/api/backup/first-start';

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function temp(prefix = 'valmu-test-'): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
}

async function start(options: Parameters<typeof startIsolatedInstance>[0] = {}): Promise<IsolatedInstance> {
  const i = await startIsolatedInstance(options);
  instances.push(i);
  return i;
}

async function stop(i: IsolatedInstance): Promise<void> {
  expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
  instances.splice(instances.indexOf(i), 1);
  await i.stop();
}

function allFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const s = statSync(full);
    if (s.isDirectory()) out.push(...allFiles(full));
    else if (s.isFile()) out.push(full);
  }
  return out;
}

interface Source {
  /** The backup root: `instance/` and one folder per workspace, outside every data directory. */
  root: string;
  passphrase: string;
  workspaces: WorkspaceSummary[];
  names: Map<string, string>;
  dumps: Map<string, unknown>;
  files: Map<string, string[]>;
  kdf: KdfParams;
}

/** A seeded install with two workspaces, backed up (instance and each workspace) into a folder of its own, then stopped. */
async function backupSet(): Promise<Source> {
  const dataDir = temp();
  seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK });
  const root = temp('valmu-test-backups-');
  const a = await start({ dataDir, env: { VALMU_BACKUP_DIR: root } });
  const key = await call(a, 'POST', '/api/backup/key');
  const passphrase = SetUpKeyResponse.parse(key.body).passphrase ?? '';
  expect((await call(a, 'POST', '/api/backup/key/confirm')).status).toBe(200);
  const workspaces = WorkspaceListResponse.parse((await call(a, 'GET', '/api/workspaces')).body).workspaces;
  expect(workspaces).toHaveLength(2);
  const names = new Map<string, string>();
  for (const scope of ['instance', ...workspaces.map((w) => w.id)]) {
    const res = await call(a, 'POST', '/api/backup/run', { scope });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    names.set(scope, BackupFileResponse.parse(res.body).backup.name);
  }
  await stop(a);
  const dumps = new Map<string, unknown>([['instance', dumpDatabaseFile(path.join(dataDir, 'instance.db'))]]);
  const files = new Map<string, string[]>();
  for (const w of workspaces) {
    dumps.set(w.id, dumpDatabaseFile(path.join(dataDir, w.dir, 'data.db')));
    files.set(w.id, readdirSync(path.join(dataDir, w.dir, 'files')).sort());
  }
  const kdf = (JSON.parse(readFileSync(path.join(dataDir, 'backup-key.json'), 'utf8')) as { kdf: KdfParams }).kdf;
  return { root, passphrase, workspaces, names, dumps, files, kdf };
}

async function state(i: IsolatedInstance): Promise<FirstStartRestoreState> {
  const res = await call(i, 'GET', BASE);
  expect(res.status).toBe(200);
  return FirstStartRestoreState.parse(res.body);
}

async function post<T = ApiErrorBody>(i: IsolatedInstance, step: string, body: unknown = {}) {
  return call<T>(i, 'POST', `${BASE}/${step}`, body);
}

async function firstStart(i: IsolatedInstance): Promise<boolean> {
  return (await call<{ firstStart: boolean }>(i, 'GET', '/api/me')).body.firstStart;
}

function listening(i: IsolatedInstance): string[] {
  return i.log.map((l) => l.text).filter((t) => t.includes('"msg":"listening"'));
}

/** Asks for the restart and waits until the server listens again (in the same process). */
async function restart(i: IsolatedInstance): Promise<void> {
  const before = listening(i).length;
  const res = await post<{ restart: string }>(i, 'restart');
  expect([res.status, res.body.restart]).toEqual([202, 'automatic']);
  const end = Date.now() + 90_000;
  while (listening(i).length === before) {
    if (Date.now() > end) throw new Error('the server did not listen again');
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The empty install of a run, with the empty keystore stand-in (T1). */
async function emptyInstall(): Promise<IsolatedInstance> {
  const b = await start({ dataDir: temp(), empty: true });
  const key = InstanceBackupStatus.parse((await call(b, 'GET', '/api/backup/status')).body).key;
  // T1: no key in the keystore and none set up; the restore can only work from the passphrase.
  expect(key).toMatchObject({ configured: false, available: false, keystore: 'memory' });
  expect(await firstStart(b)).toBe(true);
  return b;
}

function expectEmpty(b: IsolatedInstance): void {
  expect(readdirSync(b.dataDir).filter((n) => /^[0-9A-Z]{26}$/.test(n) || n === 'restore-pending')).toEqual([]);
}

describe('T-039 C1: an empty install restores a backup set of two workspaces from the first-start routes', () => {
  it('folder → instance (staged) → restart in the same process and port, lock held → backup key (O5) → each workspace → end → new backups; dumps equal, invariants hold, old and new backups open with the one passphrase, T1', { timeout: 720_000 }, async () => {
    const src = await backupSet();
    const b = await emptyInstall();
    const pid = b.process.pid;
    const initial = await state(b);
    expect(initial).toEqual({ offered: true, restart: 'automatic', run: null });

    // What was found, from the headers only: before any passphrase.
    const found = FirstStartRestoreState.parse((await post(b, 'folder', { dir: src.root })).body);
    const run = found.run;
    if (!run) throw new Error('no run');
    expect(run.phase).toBe('chosen');
    expect(run.source).toEqual({ kind: 'folder', dir: expect.any(String) });
    expect(run.found.instance).toMatchObject({ name: src.names.get('instance'), kind: 'instance', newer: false, createdAt: DEFAULT_TEST_CLOCK });
    expect(run.found.workspaces.map((w) => [w.workspaceId, w.name])).toEqual(src.workspaces.map((w) => [w.id, src.names.get(w.id)]).sort());
    expect(run.found.workspaces.every((w) => w.verification !== null && w.attachments > 0)).toBe(true);
    expect([run.found.skipped, run.found.sameKey]).toEqual([0, true]);
    expect(run.workspaces.map((w) => w.state)).toEqual(['pending', 'pending']);
    // O5: no key step before the instance database is applied.
    const early = await post(b, 'key', { passphrase: src.passphrase });
    expect([early.status, early.body.error]).toEqual([409, 'restore-step-order']);

    // The instance step, checked with the passphrase and staged; nothing is created meanwhile.
    const staged = await post(b, 'instance', { passphrase: src.passphrase });
    expect(staged.status, JSON.stringify(staged.body)).toBe(200);
    expect(FirstStartRestoreState.parse(staged.body).run).toMatchObject({ phase: 'instance-staged', instance: { state: 'staged', error: null } });
    const beforeRestart = await post(b, 'key', { passphrase: src.passphrase });
    expect([beforeRestart.status, beforeRestart.body.error]).toEqual([409, 'restore-step-order']);
    expect(existsSync(path.join(b.dataDir, 'backup-key.json'))).toBe(false);
    expect(existsSync(path.join(b.dataDir, 'restore-pending', 'manifest.json'))).toBe(true);
    const create = await call<ApiErrorBody>(b, 'POST', '/api/workspaces', { name: 'Not now' });
    expect([create.status, create.body.error]).toEqual([409, 'restore-in-progress']);

    // The restart: the same process, the same port; the lock is held by it before and after.
    await restart(b);
    expect(b.process.pid).toBe(pid);
    expect(b.process.exitCode).toBeNull();
    expect(listening(b).map((l) => (JSON.parse(l) as { url: string }).url)).toEqual([b.url, b.url]);
    const held = await acquireInstanceLock(b.dataDir);
    if (held.status === 'acquired') {
      await held.lock.release();
      throw new Error('the instance lock was free after the restart');
    }
    expect([held.pid, held.url]).toEqual([pid, b.url]);
    expect(b.log.some((l) => l.text.includes('"msg":"instance database restored"'))).toBe(true);
    // The workspaces wait for their restore: a warning, not an error.
    expect(b.log.filter((l) => l.text.includes('awaits its restore from a backup'))).toHaveLength(2);

    const applied = await state(b);
    expect(applied.run).toMatchObject({ phase: 'instance-applied', instance: { state: 'applied' }, key: { state: 'pending', error: null } });
    expect(applied.run?.workspaces.map((w) => [w.workspaceId, w.state])).toEqual(src.workspaces.map((w) => [w.id, 'pending']).sort());
    expect(await firstStart(b)).toBe(true);

    // O5: the backup key from the same passphrase. Until now none is set up (T1).
    expect(InstanceBackupStatus.parse((await call(b, 'GET', '/api/backup/status')).body).key).toMatchObject({ configured: false, available: false });
    const keyed = await post(b, 'key', { passphrase: src.passphrase });
    expect(keyed.status, JSON.stringify(keyed.body)).toBe(200);
    expect(FirstStartRestoreState.parse(keyed.body).run?.key).toEqual({ state: 'set-up', error: null });
    expect(InstanceBackupStatus.parse((await call(b, 'GET', '/api/backup/status')).body).key).toMatchObject({
      configured: true,
      confirmed: true,
      available: true,
      keystore: 'memory',
    });
    // The key of the restored set: its KDF parameters, salt and key check, counted as confirmed.
    const instanceHeader = await readBackupHeader(path.join(src.root, 'instance', src.names.get('instance') ?? ''));
    const keyMeta = JSON.parse(readFileSync(path.join(b.dataDir, 'backup-key.json'), 'utf8')) as { kdf: KdfParams; keyCheck: string; confirmedAt: string | null };
    expect([keyMeta.kdf, keyMeta.keyCheck]).toEqual([instanceHeader.kdf, instanceHeader.keyCheck]);
    expect(keyMeta.kdf).toEqual(src.kdf);
    expect(keyMeta.confirmedAt).toBe(DEFAULT_TEST_CLOCK);
    const twice = await post(b, 'key', { passphrase: src.passphrase });
    expect([twice.status, twice.body.error]).toEqual([409, 'restore-step-order']);
    // The stored step is read now for the secret scan below (the end removes it).
    const storedStep = readFileSync(path.join(b.dataDir, 'first-start-restore', 'state.json'));

    for (const w of src.workspaces) {
      const res = await post(b, 'workspace', { workspaceId: w.id, passphrase: src.passphrase });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const step = FirstStartRestoreState.parse(res.body).run?.workspaces.find((s) => s.workspaceId === w.id);
      expect(step).toMatchObject({ state: 'restored', error: null, name: w.settings?.name });
    }
    // A second try of a restored workspace never overwrites it.
    const again = await post(b, 'workspace', { workspaceId: src.workspaces[0]?.id, passphrase: src.passphrase });
    expect([again.status, again.body.error]).toEqual([409, 'workspace-file-exists']);

    const ended = await post<{ outcome: string }>(b, 'end');
    expect([ended.status, ended.body.outcome]).toEqual([200, 'kept']);
    expect(existsSync(path.join(b.dataDir, 'first-start-restore'))).toBe(false);
    expect(await firstStart(b)).toBe(false);
    expect((await state(b)).offered).toBe(false);
    const check = InvariantCheckResponse.parse((await call(b, 'POST', '/api/invariants/check')).body);
    expect(check.violations).toEqual([]);
    expect(check.ok).toBe(true);
    // O5: new backups, without any further key set-up.
    const newNames = new Map<string, string>();
    for (const scope of ['instance', ...src.workspaces.map((w) => w.id)]) {
      const res = await call(b, 'POST', '/api/backup/run', { scope });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      newNames.set(scope, BackupFileResponse.parse(res.body).backup.name);
    }
    await stop(b);

    // O5: the old and the new backup of each database open with the one passphrase (each key derived
    // from the file's own header), share one master key, and hold the restored data.
    const opened = temp('valmu-test-opened-');
    for (const [scope, name] of newNames) {
      const oldFile = path.join(src.root, scope, src.names.get(scope) ?? '');
      const newFile = path.join(b.dataDir, 'backups', scope, name);
      const [oldOut, newOut] = [path.join(opened, `${scope}-old.db`), path.join(opened, `${scope}-new.db`)];
      const oldOpen = await decryptFile(oldFile, oldOut, (h) => deriveMasterKey(src.passphrase, h.kdf));
      const newOpen = await decryptFile(newFile, newOut, (h) => deriveMasterKey(src.passphrase, h.kdf));
      expect([newOpen.header.kdf, newOpen.header.keyCheck], scope).toEqual([oldOpen.header.kdf, oldOpen.header.keyCheck]);
      expect(newOpen.header.fileSalt).not.toBe(oldOpen.header.fileSalt);
      expect(dumpDatabaseFile(newOut), scope).toEqual(src.dumps.get(scope));
      expect(dumpDatabaseFile(oldOut), scope).toEqual(src.dumps.get(scope));
    }
    // The same master key names each attachment the same: the new backups' objects are the old ones'
    // names, and an object of each opens with the passphrase to the same bytes.
    for (const w of src.workspaces) {
      const oldObjects = readdirSync(path.join(src.root, w.id, 'files')).sort();
      expect(readdirSync(path.join(b.dataDir, 'backups', w.id, 'files')).sort(), w.id).toEqual(oldObjects);
      const object = oldObjects[0] ?? '';
      const [oldOut, newOut] = [path.join(opened, `${w.id}-object-old`), path.join(opened, `${w.id}-object-new`)];
      await decryptFile(path.join(src.root, w.id, 'files', object), oldOut, (h) => deriveMasterKey(src.passphrase, h.kdf));
      await decryptFile(path.join(b.dataDir, 'backups', w.id, 'files', object), newOut, (h) => deriveMasterKey(src.passphrase, h.kdf));
      expect(readFileSync(newOut).equals(readFileSync(oldOut))).toBe(true);
    }

    expect(dumpDatabaseFile(path.join(b.dataDir, 'instance.db'))).toEqual(src.dumps.get('instance'));
    for (const w of src.workspaces) {
      expect(dumpDatabaseFile(path.join(b.dataDir, w.dir, 'data.db')), w.id).toEqual(src.dumps.get(w.id));
      const files = readdirSync(path.join(b.dataDir, w.dir, 'files')).sort();
      expect(files).toEqual(src.files.get(w.id));
      for (const f of files) expect(hashFile(path.join(b.dataDir, w.dir, 'files', f))).toBe(f);
    }
    // The lock is released with the stop.
    const after = await acquireInstanceLock(b.dataDir);
    expect(after.status).toBe('acquired');
    if (after.status === 'acquired') await after.lock.release();

    // No secret anywhere: the data directory (with the key metadata and the new backups), its logs,
    // the backup folder, the stored step of the run as it was after the key step, the server's output.
    const key = await deriveMasterKey(src.passphrase, src.kdf);
    const needles = [Buffer.from(src.passphrase), Buffer.from(src.passphrase.replace(/-/g, '')), key, Buffer.from(key.toString('hex')), Buffer.from(key.toString('base64'))];
    const scanned = [...allFiles(b.dataDir), ...allFiles(src.root)];
    expect(scanned.some((f) => f.includes(`${path.sep}logs${path.sep}`))).toBe(true);
    expect(scanned.some((f) => f.endsWith('backup-key.json'))).toBe(true);
    for (const f of scanned) {
      const content = readFileSync(f);
      for (const needle of needles) expect(content.includes(needle), `${f} holds a secret`).toBe(false);
    }
    for (const needle of needles) expect(storedStep.includes(needle), 'state.json holds a secret').toBe(false);
    const output = b.log.map((l) => l.text).join('\n');
    for (const needle of [src.passphrase, key.toString('hex'), key.toString('base64')]) expect(output.includes(needle)).toBe(false);
  });

  it('a stop instead of the restart (a restart by hand), and a stop between two workspaces: each next start goes on from the stored step', { timeout: 540_000 }, async () => {
    const src = await backupSet();
    let b = await emptyInstall();
    const dataDir = b.dataDir;
    await post(b, 'folder', { dir: src.root });
    expect((await post(b, 'instance', { passphrase: src.passphrase })).status).toBe(200);
    await stop(b);
    b = await start({ dataDir });
    const applied = await state(b);
    expect(applied.run).toMatchObject({ phase: 'instance-applied', instance: { state: 'applied' } });
    expect(await firstStart(b)).toBe(true);
    const [one, two] = src.workspaces;
    if (!one || !two) throw new Error('two workspaces expected');
    expect((await post(b, 'workspace', { workspaceId: one.id, passphrase: src.passphrase })).status).toBe(200);
    await stop(b);
    b = await start({ dataDir });
    const steps = (await state(b)).run?.workspaces ?? [];
    expect(Object.fromEntries(steps.map((s) => [s.workspaceId, s.state]))).toEqual({ [one.id]: 'restored', [two.id]: 'pending' });
    expect(b.log.filter((l) => l.text.includes('awaits its restore from a backup'))).toHaveLength(1);
    expect((await post(b, 'workspace', { workspaceId: two.id, passphrase: src.passphrase })).status).toBe(200);
    expect((await post(b, 'end')).status).toBe(200);
    await stop(b);
    for (const w of src.workspaces) expect(dumpDatabaseFile(path.join(dataDir, w.dir, 'data.db'))).toEqual(src.dumps.get(w.id));
    expect(dumpDatabaseFile(path.join(dataDir, 'instance.db'))).toEqual(src.dumps.get('instance'));
  });
});

describe('T-039 C2: a wrong passphrase, a damaged file and a missing workspace backup each say so; the install stays empty or keeps what was restored', () => {
  it('a wrong passphrase and a damaged instance backup leave the install empty; five wrong passphrases are refused with 429', { timeout: 540_000 }, async () => {
    const src = await backupSet();
    const damaged = temp('valmu-test-backups-');
    cpSync(src.root, damaged, { recursive: true });
    const instanceFile = path.join(damaged, 'instance', src.names.get('instance') ?? '');
    const bytes = readFileSync(instanceFile);
    bytes[bytes.length - 40] = (bytes[bytes.length - 40] ?? 0) ^ 0xff;
    writeFileSync(instanceFile, bytes);

    const b = await emptyInstall();
    await post(b, 'folder', { dir: damaged });
    const broken = await post(b, 'instance', { passphrase: src.passphrase });
    expect([broken.status, broken.body.error]).toEqual([409, 'backup-damaged']);
    expect((await state(b)).run).toMatchObject({ phase: 'chosen', instance: { state: 'failed', error: 'backup-damaged' } });
    expectEmpty(b);
    expect(await firstStart(b)).toBe(true);

    await post(b, 'folder', { dir: src.root });
    expect((await state(b)).run?.instance).toEqual({ state: 'pending', error: null });
    for (let n = 1; n <= 5; n++) {
      const wrong = await post(b, 'instance', { passphrase: `WRONG-${n}` });
      expect([wrong.status, wrong.body.error, wrong.body.message]).toEqual([400, 'wrong-passphrase', 'the passphrase does not fit']);
    }
    const limited = await post(b, 'instance', { passphrase: src.passphrase });
    expect([limited.status, limited.body.error]).toEqual([429, 'too-many-attempts']);
    expect((await state(b)).run).toMatchObject({ phase: 'chosen', instance: { state: 'failed', error: 'too-many-attempts' } });
    expectEmpty(b);
    expect(await firstStart(b)).toBe(true);
    // A cancel leaves the install empty and nothing of the run.
    expect((await post<{ outcome: string }>(b, 'end')).body.outcome).toBe('empty');
    expect(existsSync(path.join(b.dataDir, 'first-start-restore'))).toBe(false);
  });

  it('a damaged workspace backup and a missing one: the instance and the other workspace are kept and verified; the two say why', { timeout: 540_000 }, async () => {
    const src = await backupSet();
    const [one, two] = src.workspaces;
    if (!one || !two) throw new Error('two workspaces expected');
    const partial = temp('valmu-test-backups-');
    cpSync(src.root, partial, { recursive: true });
    // `one`: its backup damaged in the middle; `two`: its backup folder gone.
    const oneFile = path.join(partial, one.id, src.names.get(one.id) ?? '');
    const bytes = readFileSync(oneFile);
    const at = Math.floor(bytes.length / 2);
    bytes[at] = (bytes[at] ?? 0) ^ 0x01;
    writeFileSync(oneFile, bytes);
    rmSync(path.join(partial, two.id), { recursive: true });

    const b = await emptyInstall();
    const chosen = FirstStartRestoreState.parse((await post(b, 'folder', { dir: partial })).body);
    expect(chosen.run?.found.workspaces.map((w) => w.workspaceId)).toEqual([one.id]);
    expect((await post(b, 'instance', { passphrase: src.passphrase })).status).toBe(200);
    await restart(b);
    const steps = (await state(b)).run?.workspaces ?? [];
    expect(Object.fromEntries(steps.map((s) => [s.workspaceId, s.state]))).toEqual({ [one.id]: 'pending', [two.id]: 'no-backup' });
    const res = await post(b, 'workspace', { workspaceId: one.id, passphrase: src.passphrase });
    expect([res.status, res.body.error]).toEqual([409, 'backup-damaged']);
    const after = (await state(b)).run?.workspaces ?? [];
    expect(after.find((s) => s.workspaceId === one.id)).toMatchObject({ state: 'failed', error: 'backup-damaged' });
    // Nothing of `one` was written; the restored instance database is kept.
    expect(existsSync(path.join(b.dataDir, one.dir, 'data.db'))).toBe(false);
    expect(readdirSync(path.join(b.dataDir, '.restore-tmp'))).toEqual([]);
    // The missing one has no step to run.
    const none = await post(b, 'workspace', { workspaceId: two.id, passphrase: src.passphrase });
    expect([none.status, none.body.error]).toEqual([404, 'not-found']);

    // Another folder with the good backup of `one`: the run goes on for it.
    await post(b, 'folder', { dir: src.root });
    expect((await post(b, 'workspace', { workspaceId: one.id, passphrase: src.passphrase })).status).toBe(200);
    expect((await post<{ outcome: string }>(b, 'end')).body.outcome).toBe('kept');
    const list = WorkspaceListResponse.parse((await call(b, 'GET', '/api/workspaces')).body).workspaces;
    expect(Object.fromEntries(list.map((w) => [w.id, w.state]))).toEqual({ [one.id]: 'ok', [two.id]: 'missing' });
    await stop(b);
    expect(dumpDatabaseFile(path.join(b.dataDir, 'instance.db'))).toEqual(src.dumps.get('instance'));
    expect(dumpDatabaseFile(path.join(b.dataDir, one.dir, 'data.db'))).toEqual(src.dumps.get(one.id));
  });
});

describe('T-039 O5: the backup key from the restore passphrase', () => {
  it('a wrong passphrase leaves the key step waiting; a key set-up that fails keeps the restore valid, and backup encryption is set up by hand', { timeout: 540_000 }, async () => {
    const src = await backupSet();
    const b = await emptyInstall();
    await post(b, 'folder', { dir: src.root });
    expect((await post(b, 'instance', { passphrase: src.passphrase })).status).toBe(200);
    await restart(b);

    const wrong = await post(b, 'key', { passphrase: 'WRONG-WRONG-WRONG' });
    expect([wrong.status, wrong.body.error, wrong.body.message]).toEqual([400, 'wrong-passphrase', 'the passphrase does not fit']);
    expect((await state(b)).run?.key).toEqual({ state: 'pending', error: null });
    expect(existsSync(path.join(b.dataDir, 'backup-key.json'))).toBe(false);

    // The key metadata cannot be written (a folder where its temporary file goes).
    const blocker = path.join(b.dataDir, 'backup-key.json.tmp');
    mkdirSync(blocker);
    const failed = await post(b, 'key', { passphrase: src.passphrase });
    expect(failed.status, JSON.stringify(failed.body)).toBe(200);
    expect(FirstStartRestoreState.parse(failed.body).run?.key).toEqual({ state: 'failed', error: 'internal' });
    expect(b.log.some((l) => l.text.includes('the backup key was not set up; the restored databases are kept'))).toBe(true);
    expect(InstanceBackupStatus.parse((await call(b, 'GET', '/api/backup/status')).body).key).toMatchObject({ configured: false, available: false });

    // The restore goes on and stays valid.
    for (const w of src.workspaces) expect((await post(b, 'workspace', { workspaceId: w.id, passphrase: src.passphrase })).status).toBe(200);
    expect((await post<{ outcome: string }>(b, 'end')).body.outcome).toBe('kept');
    expect(InvariantCheckResponse.parse((await call(b, 'POST', '/api/invariants/check')).body).ok).toBe(true);
    const [one] = src.workspaces;
    if (!one) throw new Error('a workspace expected');
    const refused = await call<ApiErrorBody>(b, 'POST', '/api/backup/run', { scope: one.id });
    expect([refused.status, refused.body.error]).toEqual([409, 'backup-key-missing']);

    // By hand, as on the Backups & status screen: a new key, confirmed, then backups.
    rmSync(blocker, { recursive: true });
    const byHand = await call(b, 'POST', '/api/backup/key');
    expect(byHand.status).toBe(201);
    expect((await call(b, 'POST', '/api/backup/key/confirm')).status).toBe(200);
    expect((await call(b, 'POST', '/api/backup/run', { scope: one.id })).status).toBe(201);
    await stop(b);
    expect(dumpDatabaseFile(path.join(b.dataDir, 'instance.db'))).toEqual(src.dumps.get('instance'));
    for (const w of src.workspaces) expect(dumpDatabaseFile(path.join(b.dataDir, w.dir, 'data.db')), w.id).toEqual(src.dumps.get(w.id));
  });

  it('a set written with two keys: the install takes the key of the instance backup; the other workspace opens with its own passphrase; new backups open with the first', { timeout: 540_000 }, async () => {
    const src = await backupSet();
    const [one, two] = src.workspaces;
    if (!one || !two) throw new Error('two workspaces expected');
    // `two`: its backup and attachment objects written again with a second key (another passphrase and salt).
    const mixed = temp('valmu-test-backups-');
    cpSync(src.root, mixed, { recursive: true });
    const key1 = await deriveMasterKey(src.passphrase, src.kdf);
    const passphrase2 = 'SECND-PASSP-HRASE-OFTHE-OTHER-KEY22';
    const kdf2 = newKdfParams();
    const key2 = await deriveMasterKey(passphrase2, kdf2);
    const plainDir = temp('valmu-test-plain-');
    const twoFile = path.join(mixed, two.id, src.names.get(two.id) ?? '');
    const plain = path.join(plainDir, 'two.db');
    const { header } = await decryptFile(twoFile, plain, () => key1);
    rmSync(twoFile);
    await encryptFile(plain, twoFile, key2, kdf2, header.meta);
    const objects = path.join(mixed, two.id, 'files');
    for (const name of readdirSync(objects)) {
      const out = path.join(plainDir, name);
      const object = await decryptFile(path.join(objects, name), out, () => key1);
      rmSync(path.join(objects, name));
      await encryptFile(out, path.join(objects, `${attachmentObjectName(key2, hashFile(out))}.venc`), key2, kdf2, object.header.meta);
    }

    const b = await emptyInstall();
    const chosen = FirstStartRestoreState.parse((await post(b, 'folder', { dir: mixed })).body);
    expect(chosen.run?.found.sameKey).toBe(false);
    expect((await post(b, 'instance', { passphrase: src.passphrase })).status).toBe(200);
    await restart(b);
    // The second passphrase opens no backup of the instance key: the key step refuses it.
    const other = await post(b, 'key', { passphrase: passphrase2 });
    expect([other.status, other.body.error]).toEqual([400, 'wrong-passphrase']);
    expect((await post(b, 'key', { passphrase: src.passphrase })).status).toBe(200);
    expect((await post(b, 'workspace', { workspaceId: one.id, passphrase: src.passphrase })).status).toBe(200);
    const withFirst = await post(b, 'workspace', { workspaceId: two.id, passphrase: src.passphrase });
    expect([withFirst.status, withFirst.body.error]).toEqual([400, 'wrong-passphrase']);
    expect((await post(b, 'workspace', { workspaceId: two.id, passphrase: passphrase2 })).status).toBe(200);
    expect((await post(b, 'end')).status).toBe(200);
    const meta = JSON.parse(readFileSync(path.join(b.dataDir, 'backup-key.json'), 'utf8')) as { kdf: KdfParams };
    expect(meta.kdf).toEqual(src.kdf);
    const res = await call(b, 'POST', '/api/backup/run', { scope: two.id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const name = BackupFileResponse.parse(res.body).backup.name;
    await stop(b);
    const out = path.join(plainDir, 'two-new.db');
    await decryptFile(path.join(b.dataDir, 'backups', two.id, name), out, (h) => deriveMasterKey(src.passphrase, h.kdf));
    expect(dumpDatabaseFile(out)).toEqual(src.dumps.get(two.id));
  });
});

describe('T-039 guards: only an empty install, the folder rules, no overwrite, verification before the swap, uploads', () => {
  it('an install with a workspace is offered no restore and refuses every step', async () => {
    const b = await start();
    expect(await state(b)).toEqual({ offered: false, restart: 'automatic', run: null });
    const dir = temp('valmu-test-backups-');
    const folder = await post(b, 'folder', { dir });
    expect([folder.status, folder.body.error]).toEqual([409, 'install-not-empty']);
    const instance = await post(b, 'instance', { passphrase: 'X' });
    expect([instance.status, instance.body.error]).toEqual([409, 'restore-step-order']);
    const restarted = await post(b, 'restart');
    expect([restarted.status, restarted.body.error]).toEqual([409, 'restore-step-order']);
    // O5: the key step only in a run whose instance database is applied.
    const key = await post(b, 'key', { passphrase: 'X' });
    expect([key.status, key.body.error]).toEqual([409, 'restore-step-order']);
    expect(existsSync(path.join(b.dataDir, 'backup-key.json'))).toBe(false);
    expect(existsSync(path.join(b.dataDir, 'first-start-restore'))).toBe(false);
  });

  it('a folder that is missing, a file, the data directory, inside it or around it is refused; links to other folders are not followed', { timeout: 360_000 }, async () => {
    const src = await backupSet();
    const b = await emptyInstall();
    const refuse = async (dir: string, status: number, code: string) => {
      const res = await post(b, 'folder', { dir });
      expect([res.status, res.body.error], dir).toEqual([status, code]);
    };
    await refuse(path.join(src.root, 'not-there'), 400, 'backup-folder-invalid');
    await refuse(path.join(src.root, 'instance', src.names.get('instance') ?? ''), 400, 'backup-folder-invalid');
    await refuse(b.dataDir, 400, 'backup-folder-in-data-dir');
    mkdirSync(path.join(b.dataDir, 'backups-copy'));
    await refuse(path.join(b.dataDir, 'backups-copy'), 400, 'backup-folder-in-data-dir');
    await refuse(path.dirname(b.dataDir), 400, 'backup-folder-in-data-dir');
    const relative = await post(b, 'folder', { dir: 'backups' });
    expect([relative.status, relative.body.error]).toEqual([400, 'invalid-input']);
    // A folder whose subfolder is a link (junction) to the real backups: the link is not followed.
    const linked = temp('valmu-test-linked-');
    symlinkSync(path.join(src.root, 'instance'), path.join(linked, 'instance'), 'junction');
    const res = FirstStartRestoreState.parse((await post(b, 'folder', { dir: linked })).body);
    expect(res.run?.found).toMatchObject({ instance: null, workspaces: [] });
    const noInstance = await post(b, 'instance', { passphrase: src.passphrase });
    expect([noInstance.status, noInstance.body.error]).toEqual([409, 'no-instance-backup']);
    expectEmpty(b);
  });

  it('a workspace whose file appeared is never overwritten; a backup that breaks an invariant is refused before the swap', { timeout: 540_000 }, async () => {
    const src = await backupSet();
    const [one, two] = src.workspaces;
    if (!one || !two) throw new Error('two workspaces expected');
    // `two`: a backup that decrypts but breaks an invariant (a task in a project that does not exist).
    const forged = temp('valmu-test-backups-');
    cpSync(src.root, forged, { recursive: true });
    const key = await deriveMasterKey(src.passphrase, src.kdf);
    const twoFile = path.join(forged, two.id, src.names.get(two.id) ?? '');
    const plain = path.join(temp('valmu-test-forged-'), 'copy.db');
    await decryptFile(twoFile, plain, () => key);
    const db = new Database(plain);
    db.pragma('foreign_keys = OFF');
    db.prepare("UPDATE task SET container_id = '01KF0E44M0ZZZZZZZZZZZZZZZZ' WHERE id = (SELECT id FROM task WHERE deleted_at IS NULL LIMIT 1)").run();
    db.close();
    const header = await readBackupHeader(twoFile);
    rmSync(twoFile);
    await encryptFile(plain, twoFile, key, header.kdf, header.meta);

    const b = await emptyInstall();
    await post(b, 'folder', { dir: forged });
    expect((await post(b, 'instance', { passphrase: src.passphrase })).status).toBe(200);
    await restart(b);

    // `one`: a database file appears in its folder before its step.
    mkdirSync(path.join(b.dataDir, one.dir), { recursive: true });
    const intruder = path.join(b.dataDir, one.dir, 'data.db');
    writeFileSync(intruder, 'not to be overwritten');
    const exists = await post(b, 'workspace', { workspaceId: one.id, passphrase: src.passphrase });
    expect([exists.status, exists.body.error]).toEqual([409, 'workspace-file-exists']);
    expect(readFileSync(intruder, 'utf8')).toBe('not to be overwritten');

    const invalid = await post(b, 'workspace', { workspaceId: two.id, passphrase: src.passphrase });
    expect([invalid.status, invalid.body.error]).toEqual([409, 'backup-verification-failed']);
    expect(existsSync(path.join(b.dataDir, two.dir, 'data.db'))).toBe(false);
    expect(readdirSync(path.join(b.dataDir, '.restore-tmp'))).toEqual([]);
    const steps = (await state(b)).run?.workspaces ?? [];
    expect(steps.find((s) => s.workspaceId === two.id)).toMatchObject({ state: 'failed', error: 'backup-verification-failed' });
    rmSync(intruder);
    expect((await post(b, 'end')).status).toBe(200);
  });

  it('uploads: checked by name and header, kept in the run folder only until the restore or a cancel', { timeout: 540_000 }, async () => {
    const src = await backupSet();
    const upload = async (b: IsolatedInstance, name: string, body: Uint8Array) => {
      const res = await b.api('/api/backup/first-start/uploads', { method: 'POST', headers: { 'x-valmu-file-name': encodeURIComponent(name), 'content-type': 'application/octet-stream' }, body });
      return { status: res.status, body: (await res.json()) as ApiErrorBody & FirstStartRestoreState };
    };
    const setFiles = allFiles(src.root).filter((f) => /\.(vbak|venc)$/.test(f));
    const uploadAll = async (b: IsolatedInstance) => {
      for (const f of setFiles) {
        const res = await upload(b, path.basename(f), readFileSync(f));
        expect(res.status, JSON.stringify(res.body)).toBe(201);
      }
    };

    let b = await emptyInstall();
    const runDir = path.join(b.dataDir, 'first-start-restore');
    // Wrong names and contents are refused, and nothing of them is kept.
    const pathName = await upload(b, `..${path.sep}${src.names.get('instance')}`, new Uint8Array(10));
    expect([pathName.status, pathName.body.error]).toEqual([400, 'invalid-input']);
    const otherName = await upload(b, 'notes.txt', new Uint8Array(10));
    expect([otherName.status, otherName.body.error]).toEqual([400, 'invalid-input']);
    const sqlite = await upload(b, src.names.get('instance') ?? '', Buffer.concat([Buffer.from('SQLite format 3\u0000', 'latin1'), Buffer.alloc(100)]));
    expect([sqlite.status, sqlite.body.error]).toEqual([400, 'backup-invalid']);
    const [one] = src.workspaces;
    if (!one) throw new Error('a workspace expected');
    const swapped = await upload(b, src.names.get('instance') ?? '', readFileSync(path.join(src.root, one.id, src.names.get(one.id) ?? '')));
    expect([swapped.status, swapped.body.error]).toEqual([400, 'backup-invalid']);
    expect(allFiles(runDir)).toEqual([]);

    await uploadAll(b);
    const chosen = await state(b);
    expect(chosen.run).toMatchObject({ source: { kind: 'upload' }, phase: 'chosen', uploadsKept: true });
    expect(chosen.run?.found.workspaces).toHaveLength(2);
    // One file per name (two workspaces may share an attachment object), and the stored step.
    expect(allFiles(runDir).length).toBe(new Set(setFiles.map((f) => path.basename(f))).size + 1);
    // A cancel: the install stays empty, the uploads are gone.
    expect((await post<{ outcome: string }>(b, 'end')).body.outcome).toBe('empty');
    expect(existsSync(runDir)).toBe(false);
    expectEmpty(b);
    await stop(b);

    // A full run from uploads: the uploads go after the last workspace, the run folder at the end.
    b = await emptyInstall();
    await uploadAll(b);
    expect((await post(b, 'instance', { passphrase: src.passphrase })).status).toBe(200);
    await restart(b);
    for (const w of src.workspaces) expect((await post(b, 'workspace', { workspaceId: w.id, passphrase: src.passphrase })).status).toBe(200);
    expect((await state(b)).run?.uploadsKept).toBe(false);
    expect(existsSync(path.join(b.dataDir, 'first-start-restore', 'uploads'))).toBe(false);
    expect((await post(b, 'end')).status).toBe(200);
    expect(existsSync(path.join(b.dataDir, 'first-start-restore'))).toBe(false);
    await stop(b);
    for (const w of src.workspaces) expect(dumpDatabaseFile(path.join(b.dataDir, w.dir, 'data.db'))).toEqual(src.dumps.get(w.id));
  });
});
