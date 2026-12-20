// Backups, the backup key and restore over HTTP (task T-029 C1, C2, C3, C7; spec § 3 "Backups", § 3.3
// "Encryption", § 6 "Backups & status", § 12.5 "Backup encryption"). Trap T2: every backup target is
// a folder inside the isolated instance's own temporary directory; the keystore is the in-memory
// stand-in (`VALMU_KEYSTORE=memory` of the test kit), so a restart empties it.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type ApiErrorBody,
  BackupFileResponse,
  BackupRestoreResponse,
  HealthResponse,
  InstanceBackupStatus,
  InvariantCheckResponse,
  SetUpKeyResponse,
  UploadResponse,
  WorkspaceBackupsResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import {
  DEFAULT_TEST_CLOCK,
  dumpDatabaseFile,
  isErrorLine,
  type IsolatedInstance,
  seedDataDirectory,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { decryptFile, deriveMasterKey, encryptFile, type KdfParams, readBackupHeader } from '../../src/backup/format.ts';
import { call } from './helpers/json.ts';

const SQLITE_HEADER = Buffer.from('SQLite format 3\u0000', 'latin1');
const MARKER = 'T029-MARKER-a7d1-åäö';

const instances: IsolatedInstance[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A seeded data directory that outlives a restart; removed after the test. */
function seededDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'valmu-test-'));
  folders.push(dir);
  seedDataDirectory(dir, { seed: 1, clock: DEFAULT_TEST_CLOCK });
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

async function workspaceId(i: IsolatedInstance, name = WORKSPACE_NAMES[0]): Promise<{ id: string; dir: string }> {
  const list = WorkspaceListResponse.parse((await call(i, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === name);
  if (!w) throw new Error(`no workspace ${name}`);
  return { id: w.id, dir: w.dir };
}

/** Sets up the key and confirms that its passphrase is stored (the screen's "I have stored it"). */
async function setUpKey(i: IsolatedInstance): Promise<string> {
  const res = await call(i, 'POST', '/api/backup/key');
  expect(res.status).toBe(201);
  const body = SetUpKeyResponse.parse(res.body);
  expect(body.key).toMatchObject({ configured: true, confirmed: false, available: true, keystore: 'memory' });
  expect((await call(i, 'POST', '/api/backup/key/confirm')).status).toBe(200);
  return body.passphrase ?? '';
}

async function timed<T>(fn: () => Promise<T>): Promise<{ res: T; ms: number }> {
  const t = performance.now();
  const res = await fn();
  return { res, ms: performance.now() - t };
}

async function backUp(i: IsolatedInstance, scope: string) {
  const res = await call(i, 'POST', '/api/backup/run', { scope });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return BackupFileResponse.parse(res.body).backup;
}

/** A task with the marker in its title and body: user content that must not appear in plain form. */
async function writeMarker(i: IsolatedInstance, w: string, text = MARKER): Promise<string> {
  const tree = (await call<{ inbox: { id: string } }>(i, 'GET', `/api/w/${w}/tree`)).body;
  const res = await call<{ task: { id: string } }>(i, 'POST', `/api/w/${w}/tasks`, { containerId: tree.inbox.id, title: text, bodyMd: `${text} body` });
  expect(res.status).toBe(201);
  return res.body.task.id;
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

describe('T-029 backups and the backup key (spec § 3, § 3.3)', () => {
  it('without a key no backup is written (409 backup-key-missing); the key is set up once and its passphrase shown once', async () => {
    const i = await start();
    const { id } = await workspaceId(i);
    const before = InstanceBackupStatus.parse((await call(i, 'GET', '/api/backup/status')).body);
    expect(before.key).toMatchObject({ configured: false, available: false, keystore: 'memory' });
    const refused = await call<ApiErrorBody>(i, 'POST', '/api/backup/run', { scope: id });
    expect([refused.status, refused.body.error]).toEqual([409, 'backup-key-missing']);
    expect(existsSync(path.join(i.dataDir, 'backups', id))).toBe(false);
    // Set up, not yet confirmed: no backup counts as protected, so none is written; the key may be set up again.
    const first = SetUpKeyResponse.parse((await call(i, 'POST', '/api/backup/key')).body);
    const unconfirmed = await call<ApiErrorBody>(i, 'POST', '/api/backup/run', { scope: id });
    expect([unconfirmed.status, unconfirmed.body.error]).toEqual([409, 'backup-key-unconfirmed']);
    expect(InstanceBackupStatus.parse((await call(i, 'GET', '/api/backup/status')).body).warnings).toContain('passphrase-not-confirmed');
    const second = SetUpKeyResponse.parse((await call(i, 'POST', '/api/backup/key')).body);
    expect(second.passphrase).not.toBe(first.passphrase);
    expect((await call(i, 'POST', '/api/backup/key/confirm')).status).toBe(200);
    const passphrase = second.passphrase ?? '';
    expect(passphrase).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){5}$/);
    const again = await call<ApiErrorBody>(i, 'POST', '/api/backup/key');
    expect([again.status, again.body.error]).toEqual([409, 'backup-key-exists']);
    const status = InstanceBackupStatus.parse((await call(i, 'GET', '/api/backup/status')).body);
    expect(status.key).toMatchObject({ configured: true, confirmed: true, available: true });
    // The memory keystore forgets the key at a stop, and the default target is on the data's disk: two warnings.
    expect(status.warnings.sort()).toEqual(['key-not-kept', 'target-same-disk']);
    expect((await call(i, 'POST', '/api/backup/run', { scope: id })).status).toBe(201);
    // Only non-secret metadata is in the data directory.
    const meta = JSON.parse(readFileSync(path.join(i.dataDir, 'backup-key.json'), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(meta).sort()).toEqual(['confirmedAt', 'createdAt', 'kdf', 'keyCheck', 'version']);
  });

  it('a wrong passphrase and a missing key answer the same: 400 wrong-passphrase, one message, the same delay; after 5 failures 429', async () => {
    const i = await start();
    const missing = await timed(() => call<ApiErrorBody>(i, 'POST', '/api/backup/key/unlock', { passphrase: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF' }));
    await setUpKey(i);
    const wrong = await timed(() => call<ApiErrorBody>(i, 'POST', '/api/backup/key/unlock', { passphrase: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF' }));
    expect([missing.res.status, missing.res.body.error, missing.res.body.message]).toEqual([400, 'wrong-passphrase', 'the passphrase does not fit']);
    expect([wrong.res.status, wrong.res.body.error, wrong.res.body.message]).toEqual([400, 'wrong-passphrase', 'the passphrase does not fit']);
    // Both run the KDF and wait the same added delay (750 ms): one timing class.
    for (const t of [missing.ms, wrong.ms]) expect(t).toBeGreaterThanOrEqual(700);
    expect(Math.abs(missing.ms - wrong.ms)).toBeLessThan(1500);
    for (let n = 0; n < 3; n++) expect((await call(i, 'POST', '/api/backup/key/unlock', { passphrase: `x${n}` })).status).toBe(400);
    const limited = await call<ApiErrorBody>(i, 'POST', '/api/backup/key/unlock', { passphrase: 'y' });
    expect([limited.status, limited.body.error]).toEqual([429, 'too-many-attempts']);
    // No refusal names the passphrase it was given.
    expect(i.log.some((l) => l.text.includes('AAAAA-BBBBB'))).toBe(false);
  });

  it('C1, C2, T1: "Back up now" writes a verified, encrypted backup and its attachments; the file has no SQLite header and no marker; the download is that file', async () => {
    const i = await start();
    const { id } = await workspaceId(i);
    await setUpKey(i);
    await writeMarker(i, id);
    const backup = await backUp(i, id);
    expect(backup).toMatchObject({ kind: 'workspace', workspaceId: id, ownKey: true, createdAt: DEFAULT_TEST_CLOCK });
    expect(backup.verification).toMatchObject({ integrity: 'ok' });
    expect(backup.verification?.invariants).toBeGreaterThan(20);
    expect(backup.verification?.rows).toBeGreaterThan(50);
    const target = path.join(i.dataDir, 'backups', id);
    // Trap T2: the backup target of a test is a folder of the instance's own temporary data directory.
    expect(target.startsWith(path.join(tmpdir(), 'valmu-test-'))).toBe(true);
    const file = path.join(target, backup.name);
    const bytes = readFileSync(file);
    expect(bytes.includes(SQLITE_HEADER)).toBe(false);
    expect(bytes.includes(Buffer.from(MARKER, 'utf8'))).toBe(false);
    // The attachments: each copied file once, encrypted, under a keyed name.
    const objects = readdirSync(path.join(target, 'files'));
    expect(objects.length).toBeGreaterThanOrEqual(2);
    for (const o of objects) {
      expect(o).toMatch(/^[0-9a-f]{64}\.venc$/);
      expect(readFileSync(path.join(target, 'files', o)).includes(Buffer.from('PNG', 'latin1'))).toBe(false);
    }
    // No temporary or partial file is left anywhere.
    expect(allFiles(target).filter((f) => /partial|\.db$/.test(f))).toEqual([]);
    expect(existsSync(path.join(i.dataDir, '.backup-tmp')) ? readdirSync(path.join(i.dataDir, '.backup-tmp')) : []).toEqual([]);
    // The list, and the download: the same encrypted bytes.
    const list = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${id}/backups`)).body);
    expect(list.backups.map((b) => b.name)).toEqual([backup.name]);
    expect(list.target).toMatchObject({ dir: target, isDefault: true, exists: true });
    expect(list.last.backup).toMatchObject({ ok: true, file: backup.name, trigger: 'manual' });
    const download = await i.api(`/api/w/${id}/backups/${backup.name}`);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-disposition')).toBe(`attachment; filename="${backup.name}"`);
    expect(Buffer.from(await download.arrayBuffer()).equals(bytes)).toBe(true);
    // A second backup writes no attachment again (incremental by sha256).
    const mtimes = objects.map((o) => statSync(path.join(target, 'files', o)).mtimeMs);
    await backUp(i, id);
    expect(readdirSync(path.join(target, 'files'))).toEqual(objects);
    expect(objects.map((o) => statSync(path.join(target, 'files', o)).mtimeMs)).toEqual(mtimes);
    // The instance database too.
    const instanceBackup = await backUp(i, 'instance');
    expect(instanceBackup.kind).toBe('instance');
    const instanceDownload = await i.api(`/api/backup/instance/${instanceBackup.name}`);
    expect(Buffer.from(await instanceDownload.arrayBuffer()).includes(SQLITE_HEADER)).toBe(false);
    expect(readFileSync(path.join(i.dataDir, 'logs', readdirSync(path.join(i.dataDir, 'logs'))[0] ?? ''), 'utf8')).toContain(`"msg":"backup downloaded","scope":"${id}"`);
  });

  it('C2, C3: after a restart the keystore is empty and the backup restores with the passphrase; the dump equals the dump at backup time; the state before exists as a snapshot', async () => {
    const dataDir = seededDir();
    let i = await start({ dataDir });
    const { id, dir } = await workspaceId(i);
    const passphrase = await setUpKey(i);
    await writeMarker(i, id);
    const backup = await backUp(i, id);
    const dbFile = path.join(dataDir, dir, 'data.db');
    const atBackup = dumpDatabaseFile(dbFile);
    await stop(i);

    i = await start({ dataDir });
    const later = await writeMarker(i, id, 'written after the backup');
    const beforeRestore = dumpDatabaseFile(dbFile);
    const status = InstanceBackupStatus.parse((await call(i, 'GET', '/api/backup/status')).body);
    expect(status.key).toMatchObject({ configured: true, available: false });
    const needs = await call<ApiErrorBody>(i, 'POST', '/api/backup/restore', { workspaceId: id, file: backup.name });
    expect([needs.status, needs.body.error]).toEqual([409, 'passphrase-needed']);
    const wrong = await call<ApiErrorBody>(i, 'POST', '/api/backup/restore', { workspaceId: id, file: backup.name, passphrase: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF' });
    expect([wrong.status, wrong.body.error]).toEqual([400, 'wrong-passphrase']);
    // A refused restore changed nothing and took no snapshot.
    expect(dumpDatabaseFile(dbFile)).toEqual(beforeRestore);
    const res = await call(i, 'POST', '/api/backup/restore', { workspaceId: id, file: backup.name, passphrase });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const restored = BackupRestoreResponse.parse(res.body);
    expect(restored).toMatchObject({ kind: 'workspace', workspaceId: id, restartRequired: false });
    expect(dumpDatabaseFile(dbFile)).toEqual(atBackup);
    // The state before the restore, as a snapshot next to the database.
    const snapshot = path.join(dataDir, dir, restored.snapshot ?? '');
    expect(restored.snapshot).toMatch(/^pre-restore-\d{8}T\d{9}Z\.db$/);
    const snapDump = dumpDatabaseFile(snapshot);
    expect(snapDump.tables).toEqual(beforeRestore.tables);
    expect(JSON.stringify(snapDump.tables['task'])).toContain(later);
    const list = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${id}/backups`)).body);
    expect(list.snapshots.map((s) => [s.kind, s.name])).toContainEqual(['pre-restore', restored.snapshot]);
    expect(list.last.restore).toMatchObject({ ok: true, file: backup.name });
    // The restored workspace takes writes; the task written after the backup is gone.
    expect((await call(i, 'GET', `/api/w/${id}/tasks/${later}`)).status).toBe(404);
    await writeMarker(i, id, 'after the restore');
    const health = HealthResponse.parse((await call(i, 'GET', '/api/health')).body);
    expect(health.invariants.ok).toBe(true);
  });

  it('a backup of the seed workspace with every feature, on the current schema (workspace 17), restores to an equal canonical dump: tags, saved views, sites, meetings, notes, attachments and rows in the trash', async () => {
    const i = await start();
    const { id, dir } = await workspaceId(i);
    await setUpKey(i);
    const dbFile = path.join(i.dataDir, dir, 'data.db');
    const atBackup = dumpDatabaseFile(dbFile);
    expect(atBackup.schemaVersion).toBe(17);
    const tables = ['tag', 'tag_link', 'saved_view', 'site', 'location', 'meeting_series', 'meeting', 'agenda_topic', 'decision', 'note', 'link', 'attachment', 'task', 'container', 'folder', 'person', 'organization', 'pin', 'audit_log'];
    for (const t of tables) expect(atBackup.tables[t]?.rows.length ?? 0, t).toBeGreaterThan(0);
    // Rows in the trash: a value other than NULL in deleted_at, in several tables.
    const trashed = tables.filter((t) => {
      const table = atBackup.tables[t];
      const at = table?.columns.indexOf('deleted_at') ?? -1;
      return at >= 0 && (table?.rows ?? []).some((r) => r[at] !== 'NULL');
    });
    expect(trashed).toEqual(expect.arrayContaining(['tag', 'tag_link', 'saved_view', 'site', 'location', 'agenda_topic', 'note', 'attachment', 'task', 'container', 'folder', 'person', 'organization']));
    const backup = await backUp(i, id);
    // Changes after the backup in several of those tables, then the restore.
    await writeMarker(i, id, 'after the backup');
    const tags = (await call<{ tags: { id: string; version: number }[] }>(i, 'GET', `/api/w/${id}/tags`)).body.tags;
    expect((await call(i, 'DELETE', `/api/w/${id}/tags/${tags[0]?.id}`, { expectedVersion: tags[0]?.version })).status).toBe(200);
    expect(dumpDatabaseFile(dbFile)).not.toEqual(atBackup);
    expect((await call(i, 'POST', '/api/backup/restore', { workspaceId: id, file: backup.name })).status).toBe(200);
    expect(dumpDatabaseFile(dbFile)).toEqual(atBackup);
    expect(InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body).violations).toEqual([]);
  });

  it('a damaged backup, a backup of another workspace and an unknown file are refused, and the workspace is left as it was', async () => {
    const i = await start();
    const { id, dir } = await workspaceId(i);
    const other = await workspaceId(i, WORKSPACE_NAMES[1]);
    await setUpKey(i);
    const backup = await backUp(i, id);
    const otherBackup = await backUp(i, other.id);
    const dbFile = path.join(i.dataDir, dir, 'data.db');
    await writeMarker(i, id, 'kept');
    const before = dumpDatabaseFile(dbFile);
    // One byte changed near the end of the file: the tag of the last chunk fails.
    const file = path.join(i.dataDir, 'backups', id, backup.name);
    const bytes = readFileSync(file);
    bytes[bytes.length - 20] = (bytes[bytes.length - 20] ?? 0) ^ 0xff;
    writeFileSync(file, bytes);
    const damaged = await call<ApiErrorBody>(i, 'POST', '/api/backup/restore', { workspaceId: id, file: backup.name });
    expect([damaged.status, damaged.body.error]).toEqual([409, 'backup-damaged']);
    expect(dumpDatabaseFile(dbFile)).toEqual(before);
    // The other workspace's backup, offered as a file of this workspace's folder.
    const wrong = await call<ApiErrorBody>(i, 'POST', '/api/backup/restore', { workspaceId: id, file: otherBackup.name, dir: path.join(i.dataDir, 'backups', other.id) });
    expect(wrong.status).toBe(404);
    const upload = await i.api('/api/backup/uploads', { method: 'POST', body: readFileSync(path.join(i.dataDir, 'backups', other.id, otherBackup.name)) });
    const uploaded = UploadResponse.parse(await upload.json());
    const wrongWorkspace = await call<ApiErrorBody>(i, 'POST', '/api/backup/restore', { workspaceId: id, upload: uploaded.upload.id });
    expect([wrongWorkspace.status, wrongWorkspace.body.error]).toEqual([409, 'backup-wrong-workspace']);
    const missing = await call<ApiErrorBody>(i, 'POST', '/api/backup/restore', { workspaceId: id, file: 'valmu-nothing.vbak' });
    expect(missing.status).toBe(404);
    expect(dumpDatabaseFile(dbFile)).toEqual(before);
    // The workspace still takes writes.
    await writeMarker(i, id, 'still writable');
  });

  it('a backup that decrypts but breaks an invariant is verified before the swap and refused; the live database is untouched', async () => {
    const i = await start();
    const { id, dir } = await workspaceId(i);
    const passphrase = await setUpKey(i);
    const backup = await backUp(i, id);
    const dbFile = path.join(i.dataDir, dir, 'data.db');
    const before = dumpDatabaseFile(dbFile);
    // A copy with a task in a project that does not exist, encrypted with this install's key.
    const meta = JSON.parse(readFileSync(path.join(i.dataDir, 'backup-key.json'), 'utf8')) as { kdf: KdfParams };
    const key = await deriveMasterKey(passphrase, meta.kdf);
    const work = mkdtempSync(path.join(tmpdir(), 'valmu-test-forged-'));
    folders.push(work);
    const plain = path.join(work, 'copy.db');
    const target = path.join(i.dataDir, 'backups', id);
    await decryptFile(path.join(target, backup.name), plain, () => key);
    const db = new Database(plain);
    db.pragma('foreign_keys = OFF');
    db.prepare("UPDATE task SET container_id = '01KF0E44M0ZZZZZZZZZZZZZZZZ' WHERE id = (SELECT id FROM task WHERE deleted_at IS NULL LIMIT 1)").run();
    db.close();
    const header = await readBackupHeader(path.join(target, backup.name));
    const forged = backup.name.replace('.vbak', '-9.vbak');
    await encryptFile(plain, path.join(target, forged), key, header.kdf, header.meta);
    const refused = await call<ApiErrorBody>(i, 'POST', '/api/backup/restore', { workspaceId: id, file: forged });
    expect([refused.status, refused.body.error]).toEqual([409, 'backup-verification-failed']);
    expect(dumpDatabaseFile(dbFile)).toEqual(before);
    expect(readdirSync(path.join(i.dataDir, '.restore-tmp'))).toEqual([]);
    await writeMarker(i, id, 'still writable');
  });

  it('an uploaded backup file is checked by its header before anything is written; it restores like a file of the target', async () => {
    const i = await start();
    const { id, dir } = await workspaceId(i);
    await setUpKey(i);
    const backup = await backUp(i, id);
    const atBackup = dumpDatabaseFile(path.join(i.dataDir, dir, 'data.db'));
    await writeMarker(i, id, 'after');
    const notBackup = await i.api('/api/backup/uploads', { method: 'POST', body: Buffer.concat([SQLITE_HEADER, Buffer.alloc(100)]) });
    expect([notBackup.status, ((await notBackup.json()) as ApiErrorBody).error]).toEqual([400, 'backup-invalid']);
    expect(readdirSync(path.join(i.dataDir, '.restore-tmp'))).toEqual([]);
    const upload = await i.api('/api/backup/uploads', { method: 'POST', body: readFileSync(path.join(i.dataDir, 'backups', id, backup.name)) });
    expect(upload.status).toBe(201);
    const uploaded = UploadResponse.parse(await upload.json());
    expect(uploaded.upload).toMatchObject({ kind: 'workspace', workspaceId: id, ownKey: true, createdAt: DEFAULT_TEST_CLOCK });
    const res = await call(i, 'POST', '/api/backup/restore', { workspaceId: id, upload: uploaded.upload.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(dumpDatabaseFile(path.join(i.dataDir, dir, 'data.db'))).toEqual(atBackup);
    // The upload is gone after its restore.
    expect(readdirSync(path.join(i.dataDir, '.restore-tmp'))).toEqual([]);
    const reuse = await call<ApiErrorBody>(i, 'POST', '/api/backup/restore', { workspaceId: id, upload: uploaded.upload.id });
    expect(reuse.status).toBe(404);
  });
});

describe('T-029 backup targets that fail (spec § 3: the job fails clearly, the app keeps working)', () => {
  it('a configured target that is missing or is a file fails the job with its own code; nothing is written', async () => {
    const i = await start();
    const { id } = await workspaceId(i);
    await setUpKey(i);
    const outside = mkdtempSync(path.join(tmpdir(), 'valmu-test-target-'));
    folders.push(outside);
    const settings = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${id}/backups`)).body).settings;
    const missing = path.join(outside, 'not-there');
    const patched = await call(i, 'PATCH', `/api/w/${id}/backup-settings`, { expectedVersion: settings.version, backupDir: missing });
    expect(patched.status).toBe(200);
    const refused = await call<ApiErrorBody>(i, 'POST', '/api/backup/run', { scope: id });
    expect([refused.status, refused.body.error]).toEqual([409, 'backup-target-missing']);
    expect(existsSync(missing)).toBe(false);
    const aFile = path.join(outside, 'a-file');
    writeFileSync(aFile, 'x');
    const v2 = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${id}/backups`)).body).settings.version;
    await call(i, 'PATCH', `/api/w/${id}/backup-settings`, { expectedVersion: v2, backupDir: aFile });
    const notFolder = await call<ApiErrorBody>(i, 'POST', '/api/backup/run', { scope: id });
    expect([notFolder.status, notFolder.body.error]).toEqual([409, 'backup-target-not-folder']);
    const status = WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${id}/backups`)).body);
    expect(status.last.backup).toMatchObject({ ok: false, error: 'backup-target-not-folder' });
    // A folder inside the data directory is refused as a setting.
    const v3 = status.settings.version;
    const inside = await call<ApiErrorBody>(i, 'PATCH', `/api/w/${id}/backup-settings`, { expectedVersion: v3, backupDir: path.join(i.dataDir, 'x') });
    expect([inside.status, inside.body.error]).toEqual([400, 'invalid-input']);
    // The app keeps working.
    await writeMarker(i, id, 'works');
  });

  for (const [fault, status, code] of [
    ['enospc', 507, 'backup-target-full'],
    ['eacces', 409, 'backup-target-not-writable'],
  ] as const) {
    it(`a target that is ${fault === 'enospc' ? 'full' : 'read-only'} fails with ${code}; no partial file and no plain copy is left; the app keeps working`, async () => {
      const i = await start({ env: { VALMU_TEST_BACKUP_FAULT: fault } });
      const { id } = await workspaceId(i);
      await setUpKey(i);
      const refused = await call<ApiErrorBody>(i, 'POST', '/api/backup/run', { scope: id });
      expect([refused.status, refused.body.error]).toEqual([status, code]);
      const target = path.join(i.dataDir, 'backups', id);
      expect(allFiles(target)).toEqual([]);
      expect(allFiles(path.join(i.dataDir, '.backup-tmp'))).toEqual([]);
      expect(i.log.some((l) => l.text.includes(`"msg":"backup failed","scope":"${id}","error":"${code}"`))).toBe(true);
      await writeMarker(i, id, 'works');
      expect((await call(i, 'GET', '/api/health')).status).toBe(200);
    });
  }
});

describe('T-029 the nightly jobs run from the injected clock', () => {
  it('a tick runs the backup of the instance and of every workspace once a night; a second tick at the same time runs nothing', async () => {
    const i = await start({ env: { VALMU_TEST_ROUTES: '1' } });
    await setUpKey(i);
    const first = await call<{ ran: string[] }>(i, 'POST', '/api/test/schedule/tick');
    const list = WorkspaceListResponse.parse((await call(i, 'GET', '/api/workspaces')).body).workspaces;
    expect(first.body.ran.sort()).toEqual(['backup:instance', ...list.map((w) => `backup:${w.id}`)].sort());
    const second = await call<{ ran: string[] }>(i, 'POST', '/api/test/schedule/tick');
    expect(second.body.ran).toEqual([]);
    for (const w of list) expect(WorkspaceBackupsResponse.parse((await call(i, 'GET', `/api/w/${w.id}/backups`)).body).backups).toHaveLength(1);
    expect(InstanceBackupStatus.parse((await call(i, 'GET', '/api/backup/status')).body).last.backup).toMatchObject({ ok: true, trigger: 'scheduled' });
  });
});

describe('T-029 no secret in logs, the data directory or the backup target', () => {
  it('the passphrase and the key (raw, hex, base64) are in no file of the data directory, the logs or the backup target', async () => {
    const dataDir = seededDir();
    const outside = mkdtempSync(path.join(tmpdir(), 'valmu-test-target-'));
    folders.push(outside);
    let i = await start({ dataDir, env: { VALMU_BACKUP_DIR: outside } });
    const { id } = await workspaceId(i);
    const passphrase = await setUpKey(i);
    const backup = await backUp(i, id);
    await backUp(i, 'instance');
    await stop(i);
    i = await start({ dataDir, env: { VALMU_BACKUP_DIR: outside } });
    expect((await call(i, 'POST', '/api/backup/key/unlock', { passphrase })).status).toBe(200);
    expect((await call(i, 'POST', '/api/backup/restore', { workspaceId: id, file: backup.name })).status).toBe(200);
    expect((await call(i, 'POST', '/api/backup/restore', { workspaceId: id, file: backup.name, passphrase })).status).toBe(200);
    await stop(i);
    const meta = JSON.parse(readFileSync(path.join(dataDir, 'backup-key.json'), 'utf8')) as { kdf: KdfParams };
    const key = await deriveMasterKey(passphrase, meta.kdf);
    const needles = [Buffer.from(passphrase, 'utf8'), Buffer.from(passphrase.replace(/-/g, ''), 'utf8'), key, Buffer.from(key.toString('hex')), Buffer.from(key.toString('base64'))];
    const files = [...allFiles(dataDir), ...allFiles(outside)];
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((f) => f.includes(`${path.sep}logs${path.sep}`))).toBe(true);
    for (const f of files) {
      const content = readFileSync(f);
      for (const needle of needles) expect(content.includes(needle), `${f} holds a secret`).toBe(false);
    }
    // And no line the server wrote holds it.
    const output = i.log.map((l) => l.text).join('\n');
    expect(output.includes(passphrase)).toBe(false);
    expect(output.includes(key.toString('hex'))).toBe(false);
    expect(output.includes(key.toString('base64'))).toBe(false);
  });
});
