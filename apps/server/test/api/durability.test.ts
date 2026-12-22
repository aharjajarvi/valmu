// Spec § 12.4 "Backup, restore and durability tests" (task T-029 C1, C3, C6): a backup taken while a
// script writes continuously; a restore into an empty install; a crash during writes, several hundred
// times. Trap T2: every data directory and backup target is a temporary folder of this test.
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BackupFileResponse,
  BackupRestoreResponse,
  HealthResponse,
  InvariantCheckResponse,
  SetUpKeyResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import {
  cleanEnv,
  DEFAULT_TEST_CLOCK,
  dumpDatabaseFile,
  isErrorLine,
  type IsolatedInstance,
  prng,
  REPO_ROOT,
  seedDataDirectory,
  startIsolatedInstance,
} from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptFile, deriveMasterKey, type KdfParams } from '../../src/backup/format.ts';
import { hashFile } from '../../src/attachments/store.ts';
import { checkInvariants } from '../../src/db/invariants.ts';
import { openDatabase } from '../../src/db/sqlite.ts';
import { integrityProblems } from '../../src/db/verify.ts';
import { call } from './helpers/json.ts';

const CHILD = path.join(import.meta.dirname, 'helpers', 'crash-writer.ts');
const instances: IsolatedInstance[] = [];
const folders: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) await i.stop();
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  folders.push(dir);
  return dir;
}

async function start(options: Parameters<typeof startIsolatedInstance>[0]): Promise<IsolatedInstance> {
  const i = await startIsolatedInstance(options);
  instances.push(i);
  return i;
}

async function stop(i: IsolatedInstance, expectedErrors?: RegExp): Promise<void> {
  expect(i.log.filter(isErrorLine).filter((l) => !expectedErrors?.test(l.text)), 'server error lines').toEqual([]);
  instances.splice(instances.indexOf(i), 1);
  await i.stop();
}

async function workspaces(i: IsolatedInstance) {
  return WorkspaceListResponse.parse((await call(i, 'GET', '/api/workspaces')).body).workspaces;
}

/** How long a round of the HTTP crash test waits for its confirmed writes before it fails (T-056); 3 times the 20 000 of T-056 (D-097). */
const CONFIRM_LIMIT_MS = 60_000;

/**
 * One round of the HTTP crash test (T-056): ten writers send tasks until the server is killed. The
 * kill comes at once when this round has `3 + 2n` writes answered 201, not after a fixed time: on a
 * slow machine the round lasts longer and still ends with confirmed writes and others in flight.
 * `sendDelayMs` makes each writer wait before every write; the ten writers then send together, so
 * the kill comes after `3 + n` answers, inside that first batch of ten, while the rest are in flight.
 * Every write answered 201 goes into `acknowledged`.
 */
async function crashRound(
  i: IsolatedInstance,
  tasksPath: string,
  inboxId: string,
  n: number,
  acknowledged: Set<string>,
  sendDelayMs: number,
): Promise<{ firstMs: number; killMs: number; confirmed: number; inFlight: number }> {
  const wanted = sendDelayMs > 0 ? 3 + n : 3 + 2 * n;
  const started = Date.now();
  let alive = true;
  let confirmed = 0;
  let inFlight = 0;
  let firstMs = -1;
  let atKill = { killMs: -1, inFlight: 0 };
  const kill = (): void => {
    if (!alive) return;
    alive = false;
    atKill = { killMs: Date.now() - started, inFlight };
    i.process.kill('SIGKILL');
  };
  const writers = Array.from({ length: 10 }, async (_, k) => {
    for (let m = 0; alive; m++) {
      if (sendDelayMs > 0) await new Promise((r) => setTimeout(r, sendDelayMs));
      if (!alive) return;
      inFlight++;
      const res = await call<{ task: { id: string } }>(i, 'POST', tasksPath, { containerId: inboxId, title: `http ${n}.${k}.${m}` }).catch(() => null);
      inFlight--;
      if (res?.status !== 201) return;
      acknowledged.add(res.body.task.id);
      confirmed++;
      if (firstMs < 0) firstMs = Date.now() - started;
      if (confirmed >= wanted) kill();
    }
  });
  const limit = setTimeout(kill, CONFIRM_LIMIT_MS);
  await Promise.all(writers);
  clearTimeout(limit);
  // Writers that stopped on a refusal leave the server running; it goes down before the round is judged.
  kill();
  expect(confirmed, `round ${n}: writes answered 201 within ${CONFIRM_LIMIT_MS} ms`).toBeGreaterThanOrEqual(wanted);
  return { firstMs, killMs: atKill.killMs, confirmed, inFlight: atKill.inFlight };
}

describe('§ 12.4 Backup under load: a backup taken while a script writes continuously passes integrity_check and the invariants (C1)', () => {
  it('five backups during continuous writes; each decrypted copy is clean and holds a consistent state', { timeout: 360_000 }, async () => {
    const i = await start({});
    const [w] = (await workspaces(i)).filter((x) => x.settings?.features.length);
    if (!w) throw new Error('no workspace');
    const passphrase = SetUpKeyResponse.parse((await call(i, 'POST', '/api/backup/key')).body).passphrase ?? '';
    await call(i, 'POST', '/api/backup/key/confirm');
    const tree = (await call<{ inbox: { id: string } }>(i, 'GET', `/api/w/${w.id}/tree`)).body;
    let writing = true;
    let written = 0;
    const writer = (async () => {
      while (writing) {
        const res = await call(i, 'POST', `/api/w/${w.id}/tasks`, { containerId: tree.inbox.id, title: `load ${written}` });
        expect(res.status).toBe(201);
        written++;
      }
    })();
    const names: string[] = [];
    const before: number[] = [];
    for (let n = 0; n < 5; n++) {
      // Let some writes land between the backups.
      const target = written + 5;
      while (written < target) await new Promise((r) => setTimeout(r, 5));
      before.push(written);
      const res = await call(i, 'POST', '/api/backup/run', { scope: w.id });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      names.push(BackupFileResponse.parse(res.body).backup.name);
    }
    writing = false;
    await writer;
    expect(written).toBeGreaterThan(25);

    const meta = JSON.parse(readFileSync(path.join(i.dataDir, 'backup-key.json'), 'utf8')) as { kdf: KdfParams };
    const key = await deriveMasterKey(passphrase, meta.kdf);
    const out = temp('valmu-test-load-');
    const instanceDb = new Database(path.join(i.dataDir, 'instance.db'), { readonly: true });
    const counts: number[] = [];
    try {
      for (const name of names) {
        const file = path.join(out, `${name}.db`);
        await decryptFile(path.join(i.dataDir, 'backups', w.id, name), file, () => key);
        const db = new Database(file, { readonly: true });
        try {
          expect(integrityProblems(db), name).toEqual([]);
          const result = checkInvariants({ kind: 'workspace', db, dataDir: i.dataDir, instanceDb, workspaceId: w.id, workspaceDir: w.dir });
          expect(result.violations, name).toEqual([]);
          expect(result.checked).toBeGreaterThan(20);
          counts.push(db.prepare("SELECT count(*) FROM task WHERE title LIKE 'load %'").pluck().get() as number);
        } finally {
          db.close();
        }
      }
    } finally {
      instanceDb.close();
    }
    // Each copy holds at least the writes acknowledged before it began, and the copies grow.
    for (const [n, c] of counts.entries()) expect(c).toBeGreaterThanOrEqual(before[n] ?? 0);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(counts.at(-1)).toBeGreaterThan(counts[0] ?? 0);
    await stop(i);
  });
});

describe('§ 12.4 Restore: a backup restores into an empty install; the canonical dump equals the dump at backup time; attachments present and hash-verified (C3)', () => {
  it('the instance backup (applied at the next start), then every workspace from its backup folder, with the passphrase', { timeout: 360_000 }, async () => {
    const source = temp('valmu-test-');
    seedDataDirectory(source, { seed: 1, clock: DEFAULT_TEST_CLOCK });
    const a = await start({ dataDir: source });
    const passphrase = SetUpKeyResponse.parse((await call(a, 'POST', '/api/backup/key')).body).passphrase ?? '';
    await call(a, 'POST', '/api/backup/key/confirm');
    const list = await workspaces(a);
    const names = new Map<string, string>();
    for (const scope of ['instance', ...list.map((w) => w.id)]) {
      const res = await call(a, 'POST', '/api/backup/run', { scope });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      names.set(scope, BackupFileResponse.parse(res.body).backup.name);
    }
    await stop(a);
    const atBackup = new Map<string, unknown>([['instance', dumpDatabaseFile(path.join(source, 'instance.db'))]]);
    for (const w of list) atBackup.set(w.id, dumpDatabaseFile(path.join(source, w.dir, 'data.db')));
    const attachmentFiles = new Map(list.map((w) => [w.id, readdirSync(path.join(source, w.dir, 'files')).sort()]));
    const backupRoot = path.join(source, 'backups');

    // An empty install: a new data directory, a new local user, no key.
    const target = temp('valmu-test-');
    let b = await start({ dataDir: target, empty: true });
    expect((await call<{ firstStart: boolean }>(b, 'GET', '/api/me')).body.firstStart).toBe(true);
    const staged = await call(b, 'POST', '/api/backup/restore', { file: names.get('instance'), dir: path.join(backupRoot, 'instance'), passphrase });
    expect(staged.status, JSON.stringify(staged.body)).toBe(200);
    expect(BackupRestoreResponse.parse(staged.body)).toMatchObject({ kind: 'instance', restartRequired: true });
    await stop(b);

    const missing = /registered workspace database is missing/;
    b = await start({ dataDir: target });
    expect(b.log.some((l) => l.text.includes('"msg":"instance database restored"'))).toBe(true);
    expect(readdirSync(target).filter((n) => n.startsWith('pre-restore-instance-'))).toHaveLength(1);
    expect((await workspaces(b)).map((w) => [w.id, w.state])).toEqual(list.map((w) => [w.id, 'missing']));
    for (const w of list) {
      const res = await call(b, 'POST', '/api/backup/restore', { workspaceId: w.id, file: names.get(w.id), dir: path.join(backupRoot, w.id), passphrase });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(BackupRestoreResponse.parse(res.body)).toMatchObject({ kind: 'workspace', snapshot: null });
    }
    expect((await workspaces(b)).map((w) => w.state)).toEqual(list.map(() => 'ok'));
    const check = InvariantCheckResponse.parse((await call(b, 'POST', '/api/invariants/check')).body);
    expect(check.violations).toEqual([]);
    expect(HealthResponse.parse((await call(b, 'GET', '/api/health')).body).invariants.ok).toBe(true);
    await stop(b, missing);

    expect(dumpDatabaseFile(path.join(target, 'instance.db'))).toEqual(atBackup.get('instance'));
    for (const w of list) {
      expect(dumpDatabaseFile(path.join(target, w.dir, 'data.db')), w.id).toEqual(atBackup.get(w.id));
      const files = readdirSync(path.join(target, w.dir, 'files')).sort();
      expect(files).toEqual(attachmentFiles.get(w.id));
      for (const f of files) expect(hashFile(path.join(target, w.dir, 'files', f))).toBe(f);
    }
  });
});

interface Lane {
  file: string;
  dataDir: string;
  workspaceId: string;
  workspaceDir: string;
  userId: string;
  containerId: string;
}

/**
 * The writer as one plain JavaScript file, built once: a start under `tsx` takes about a second, which
 * made 300 kills take minutes (T-038). `better-sqlite3` stays outside and is loaded from the repository.
 */
async function bundleWriter(outDir: string): Promise<string> {
  const { build } = await import('vite');
  const sqlite = pathToFileURL(createRequire(path.join(REPO_ROOT, 'package.json')).resolve('better-sqlite3')).href;
  await build({
    configFile: false,
    root: REPO_ROOT,
    logLevel: 'error',
    publicDir: false,
    ssr: { noExternal: true, external: ['better-sqlite3'], target: 'node' },
    build: {
      ssr: CHILD,
      outDir,
      emptyOutDir: false,
      target: 'node22',
      minify: false,
      sourcemap: false,
      copyPublicDir: false,
      rollupOptions: {
        external: ['better-sqlite3', /^node:/],
        onwarn: (warning, warn) => (warning.code === 'INVALID_ANNOTATION' ? undefined : warn(warning)),
        output: { format: 'es', entryFileNames: 'crash-writer.mjs', inlineDynamicImports: true, paths: { 'better-sqlite3': sqlite } },
      },
    },
  });
  return path.join(outDir, 'crash-writer.mjs');
}

/** Starts the writer, waits for `acks` acknowledgements, kills it hard; resolves with the acknowledged IDs. */
function crashOnce(writer: string, lane: Lane, acks: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [writer, JSON.stringify({ file: lane.file, userId: lane.userId, containerId: lane.containerId })], {
      cwd: REPO_ROOT,
      env: cleanEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const acked: string[] = [];
    let buffer = '';
    let err = '';
    let killed = false;
    child.stdout.on('data', (d: Buffer) => {
      buffer += d.toString();
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
        if (line.startsWith('ACK ')) acked.push(...line.slice(4).split(' '));
        if (!killed && acked.length >= acks) {
          killed = true;
          // A hard kill: TerminateProcess on Windows, SIGKILL elsewhere. No handler of the child runs.
          child.kill('SIGKILL');
        }
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      err += d.toString();
    });
    child.on('close', () => (killed ? resolve(acked) : reject(new Error(`the writer ended before it was killed: ${err}`))));
  });
}

describe('§ 12.4 Crash during writes: killed mid-write several hundred times; after each restart integrity_check is clean, the invariants hold and every acknowledged write is there (C6)', () => {
  it('300 hard kills of a process writing through the write path, in parallel lanes of their own data directory', { timeout: 1_800_000 }, async () => {
    const seed = temp('valmu-test-crash-');
    seedDataDirectory(seed, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces: 1 });
    const instance = new Database(path.join(seed, 'instance.db'), { readonly: true });
    const ws = instance.prepare('SELECT id, dir FROM workspace').get() as { id: string; dir: string };
    const userId = instance.prepare('SELECT local_user_id FROM instance_settings').pluck().get() as string;
    instance.close();
    const probe = new Database(path.join(seed, ws.dir, 'data.db'), { readonly: true });
    const containerId = probe.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    probe.close();

    const writer = await bundleWriter(temp('valmu-test-writer-'));
    const ITERATIONS = 300;
    // More than 4 lanes made each kill slower on the development PC (8 lanes: 1.5 s per writer, 4 lanes: 0.5 s).
    const laneCount = Math.min(4, Math.max(2, availableParallelism()));
    const lanes: Lane[] = Array.from({ length: laneCount }, (_, n) => {
      const dataDir = temp(`valmu-test-crash-lane${n}-`);
      cpSync(seed, dataDir, { recursive: true });
      return { file: path.join(dataDir, ws.dir, 'data.db'), dataDir, workspaceId: ws.id, workspaceDir: ws.dir, userId, containerId };
    });
    const random = prng(29_029);
    const plan = Array.from({ length: ITERATIONS }, () => 1 + Math.floor(random() * 8));
    let next = 0;
    let done = 0;
    const timing = { crash: 0, check: 0 };
    const started = Date.now();
    await Promise.all(
      lanes.map(async (lane) => {
        const acknowledged = new Set<string>();
        while (next < plan.length) {
          const acks = plan[next++] ?? 1;
          const t0 = Date.now();
          for (const id of await crashOnce(writer, lane, acks)) acknowledged.add(id);
          timing.crash += Date.now() - t0;
          const t1 = Date.now();
          // The restart: open the file as the server does, then check it.
          const db = openDatabase(lane.file);
          const instanceDb = new Database(path.join(lane.dataDir, 'instance.db'), { readonly: true });
          try {
            expect(integrityProblems(db)).toEqual([]);
            const result = checkInvariants({ kind: 'workspace', db, dataDir: lane.dataDir, instanceDb, workspaceId: lane.workspaceId, workspaceDir: lane.workspaceDir });
            expect(result.violations).toEqual([]);
            const present = new Set(db.prepare("SELECT id FROM task WHERE title LIKE 'crash %'").pluck().all() as string[]);
            const lost = [...acknowledged].filter((id) => !present.has(id));
            expect(lost, 'acknowledged writes missing after the crash').toEqual([]);
          } finally {
            instanceDb.close();
            db.close();
          }
          timing.check += Date.now() - t1;
          done++;
        }
      }),
    );
    expect(done).toBe(ITERATIONS);
    // The time this test takes, for the task log (T-038: the CI runners are 3 to 4 times slower).
    process.stdout.write(`crash test: ${ITERATIONS} kills in ${laneCount} lanes, ${((Date.now() - started) / 1000).toFixed(1)} s (writer ${timing.crash} ms, checks ${timing.check} ms, summed over lanes)\n`);
  });

  it('5 hard kills of the server itself mid-write over HTTP: every write it answered 201 is there after the restart', { timeout: 360_000 }, async () => {
    const dataDir = temp('valmu-test-');
    seedDataDirectory(dataDir, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces: 1 });
    const acknowledged = new Set<string>();
    const rounds: string[] = [];
    for (let n = 0; n < 5; n++) {
      const i = await startIsolatedInstance({ dataDir });
      const [w] = await workspaces(i);
      if (!w) throw new Error('no workspace');
      const tree = (await call<{ inbox: { id: string } }>(i, 'GET', `/api/w/${w.id}/tree`)).body;
      const check = InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body);
      expect(check.violations).toEqual([]);
      const ids = (await call<{ tasks: { id: string }[] }>(i, 'GET', `/api/w/${w.id}/tasks?containerId=${tree.inbox.id}`)).body.tasks.map((t) => t.id);
      expect([...acknowledged].filter((id) => !ids.includes(id))).toEqual([]);
      // Every second round each write is sent 300 ms late: fewer writes in the same time, as on a slow runner (T-056 C1).
      const round = await crashRound(i, `/api/w/${w.id}/tasks`, tree.inbox.id, n, acknowledged, n % 2 === 1 ? 300 : 0);
      rounds.push(`round ${n}: first 201 after ${round.firstMs} ms, killed after ${round.killMs} ms with ${round.confirmed} confirmed and ${round.inFlight} in flight${n % 2 === 1 ? ' (writes sent 300 ms late)' : ''}`);
      // T-056 trap T2: the kill lands while writes are still in flight.
      expect(round.inFlight, `round ${n}: requests in flight at the kill`).toBeGreaterThan(0);
      await i.stop();
    }
    // The timings, for the task log (T-056 C2).
    process.stdout.write(`http crash test:\n  ${rounds.join('\n  ')}\n`);
    expect(acknowledged.size).toBeGreaterThan(10);
    const i = await start({ dataDir });
    const [w] = await workspaces(i);
    const tree = (await call<{ inbox: { id: string } }>(i, 'GET', `/api/w/${w?.id}/tree`)).body;
    const ids = (await call<{ tasks: { id: string }[] }>(i, 'GET', `/api/w/${w?.id}/tasks?containerId=${tree.inbox.id}`)).body.tasks.map((t) => t.id);
    expect([...acknowledged].filter((id) => !ids.includes(id))).toEqual([]);
    expect(InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body).violations).toEqual([]);
    await stop(i);
  });
});
