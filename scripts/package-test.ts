// `npm run test:package` (`T-018` O2, spec § 12.8 "The packaged build is tested by a script"):
// the packaged-build test of the real app, built from the smoke test of spikes/packaging (T-003).
//
//   npm run test:package [-- --target <target>] [--docker <image> [--passphrase-file-only]] [--files-only] [--keep]
//
// `--docker` ends with the check of the Docker passphrase file (T-018 O12, D-050), which needs no
// host network; `--passphrase-file-only` runs only that check, so it also runs on a Windows host
// with Docker Desktop.
//
// It never starts the package on the real data directory: every start gets a new temporary data
// directory, port 0 or a free port, and an environment built from nothing in which LOCALAPPDATA,
// APPDATA, HOME and XDG_DATA_HOME also point into the temporary folder.
//
// Traps of T-018: T1 (a development build passes) — the health answer must say `production` and
// the package must refuse VALMU_CLOCK. T2 (Node.js on the path) — `node --version` must fail in
// the clean environment, and the process that serves the app must be the package's own runtime.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from '@playwright/test';
import Database from 'better-sqlite3';
import { decryptFile, deriveMasterKey } from '../apps/server/src/backup/format.ts';
import { dumpDatabase } from '../apps/server/src/db/content.ts';
import { acquireInstanceLock } from '../apps/server/src/instance-lock.ts';
import { readTarGz } from './package/archive.ts';
import { APP_VERSION, archiveName, hostTarget, PACKAGE_DIR, packageName } from './package/names.ts';
import { sha256, type Target, TARGETS } from './package/runtime.ts';

// --- arguments and reporting ----------------------------------------------------------------

const argv = process.argv.slice(2);
const keep = argv.includes('--keep');
const filesOnly = argv.includes('--files-only');
const dockerImage = argv.includes('--docker') ? argv[argv.indexOf('--docker') + 1] : undefined;
const passphraseFileOnly = argv.includes('--passphrase-file-only');
const targetArg = argv.includes('--target') ? argv[argv.indexOf('--target') + 1] : undefined;
if (targetArg !== undefined && !(TARGETS as readonly string[]).includes(targetArg)) throw new Error(`unknown target ${targetArg}`);
const target: Target = (targetArg as Target | undefined) ?? (dockerImage ? 'linux-x64' : hostTarget());
const win = target.startsWith('win');
const steps: string[] = [];

class Failed extends Error {}
function pass(step: string, detail: string): void {
  steps.push(step);
  console.log(`PASS ${step}: ${detail}`);
}
function fail(step: string, detail: string): never {
  console.error(`FAIL ${step}: ${detail}`);
  throw new Failed(step);
}
const inside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent.toLowerCase(), child.toLowerCase());
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// --- processes ------------------------------------------------------------------------------

interface Proc {
  child: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
  waitFor: (pattern: RegExp, ms: number, what: string) => Promise<RegExpMatchArray>;
}

function track(child: ChildProcess): Proc {
  let output = '';
  const listeners = new Set<() => void>();
  const onData = (d: Buffer): void => {
    output += d.toString('utf8');
    for (const l of listeners) l();
  };
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  return {
    child,
    output: () => output,
    exited,
    waitFor: (pattern, ms, what) =>
      new Promise((resolve, reject) => {
        let done = false;
        const check = (): void => {
          const m = output.match(pattern);
          if (m && !done) {
            done = true;
            listeners.delete(check);
            clearTimeout(timer);
            resolve(m);
          }
        };
        const timer = setTimeout(() => {
          listeners.delete(check);
          reject(new Error(`no ${what} within ${ms / 1000} s; output:\n${output}`));
        }, ms);
        listeners.add(check);
        void exited.then((code) => {
          check();
          if (!done) {
            clearTimeout(timer);
            reject(new Error(`exited with ${code} before ${what}; output:\n${output}`));
          }
        });
        check();
      }),
  };
}

const sysRoot = process.env['SystemRoot'] || 'C:\\Windows';
const comspec = path.join(sysRoot, 'System32', 'cmd.exe');

/** The clean environment: built from nothing, never filtered from ours. */
function cleanEnv(work: string, extra: Record<string, string>): Record<string, string> {
  const home = path.join(work, 'home');
  const tmp = path.join(work, 'tmp');
  for (const d of [home, tmp]) mkdirSync(d, { recursive: true });
  const base: Record<string, string> = win
    ? {
        SystemRoot: sysRoot,
        windir: sysRoot,
        ComSpec: comspec,
        PATH: [path.join(sysRoot, 'System32'), sysRoot, path.join(sysRoot, 'System32', 'Wbem')].join(';'),
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
        TEMP: tmp,
        TMP: tmp,
        USERPROFILE: home,
        LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
        APPDATA: path.join(home, 'AppData', 'Roaming'),
      }
    : { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, XDG_DATA_HOME: path.join(home, '.local', 'share'), LANG: 'C.UTF-8' };
  // T-029: the keystore stand-in, so no start of the test reaches the real DPAPI key of this user.
  return { ...base, VALMU_NO_PAUSE: '1', VALMU_BROWSER_OPENER: 'log', VALMU_TRAY: 'log', VALMU_KEYSTORE: 'memory', ...extra };
}

/**
 * Keeps Valmu in the started process, so a test reads its output and writes tray commands to its stdin.
 * The plain start of Windows returns when Valmu runs; windowsLauncherChecks tests it.
 */
const FOREGROUND = win ? ['--foreground'] : [];

/** Starts the package's own launcher: start.cmd on Windows, start.sh on Linux. */
function startPackage(pkg: string, env: Record<string, string>, cwd: string, args: string[] = []): Proc {
  if (win) {
    const startCmd = path.join(pkg, 'start.cmd');
    const line = `""${startCmd}"${args.map((a) => ` ${a}`).join('')}"`;
    return track(spawn(comspec, ['/d', '/s', '/c', line], { env, cwd, windowsVerbatimArguments: true, stdio: ['pipe', 'pipe', 'pipe'] }));
  }
  return track(spawn(path.join(pkg, 'start.sh'), args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] }));
}

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGKILL');
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

function portOpen(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: timeoutMs });
    s.on('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.on('error', () => resolve(false));
    s.on('timeout', () => {
      s.destroy();
      resolve(false);
    });
  });
}

async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`timed out after ${ms / 1000} s waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

// --- checks shared by the host and the Docker run -------------------------------------------

interface Health {
  status: string;
  version: string;
  build: string;
  dataDir: string;
  invariants: { ok: boolean };
}

async function checkHealth(base: string, expectedDataDir: string | undefined): Promise<void> {
  const res = await fetch(new URL('api/health', base));
  const health = (await res.json()) as Health;
  if (res.status !== 200 || health.status !== 'ok') fail('health', `HTTP ${res.status}, ${JSON.stringify(health)}`);
  // T1: a development build must not pass.
  if (health.build !== 'production') fail('T1', `health reports build "${health.build}", expected "production"`);
  if (health.version !== APP_VERSION) fail('health', `version ${health.version}, expected ${APP_VERSION}`);
  if (expectedDataDir && path.resolve(health.dataDir).toLowerCase() !== path.resolve(expectedDataDir).toLowerCase()) {
    fail('health', `data directory ${health.dataDir}, expected the test's ${expectedDataDir}`);
  }
  if (!health.invariants.ok) fail('health', `invariants not ok: ${JSON.stringify(health.invariants)}`);
  pass('health', `HTTP 200, build ${health.build}, version ${health.version}, data directory ${health.dataDir}, invariants ok`);
}

/** Loads the client like a browser, takes the token from the page, writes one project and reads it back. */
interface Written {
  workspaceId: string;
  /** Name of the project. */
  name: string;
  /** Title of the task in the Inbox. */
  task: string;
  /** Name of the file attached to the task. */
  file: string;
  /** The reference opened through the stand-in; '' when none was (the Docker run). */
  opened: string;
}

async function writeAndRead(base: string, rootDir?: string): Promise<Written> {
  const page = await fetch(base);
  const html = await page.text();
  const token = /<meta name="valmu-token" content="([^"]+)"/.exec(html)?.[1];
  const script = /<script[^>]+src="([^"]+)"/.exec(html)?.[1];
  if (page.status !== 200 || !token || !script) fail('client', `HTTP ${page.status}; token ${token ? 'present' : 'missing'}; script ${script ?? 'missing'}`);
  const js = await fetch(new URL(script, base));
  if (js.status !== 200 || !(js.headers.get('content-type') ?? '').includes('javascript')) fail('client', `${script}: HTTP ${js.status}`);
  pass('client', `index.html with the install token, and ${script} (${(await js.arrayBuffer()).byteLength} bytes)`);

  const api = (p: string, init: RequestInit = {}): Promise<Response> =>
    fetch(new URL(p, base), { ...init, headers: { 'content-type': 'application/json', 'x-valmu-token': token, ...init.headers } });
  const ws = await api('api/workspaces', { method: 'POST', body: JSON.stringify({ name: 'Package test' }) });
  const wsBody = (await ws.json()) as { workspace?: { id: string } };
  if (ws.status !== 201 || !wsBody.workspace) fail('write', `create workspace: HTTP ${ws.status} ${JSON.stringify(wsBody)}`);
  const workspaceId = wsBody.workspace.id;
  const name = `pkgtest-${randomUUID()}`;
  const created = await api(`api/w/${workspaceId}/items`, { method: 'POST', body: JSON.stringify({ kind: 'project', name }) });
  const createdBody = (await created.json()) as { item?: { id: string } };
  if (created.status !== 201 || !createdBody.item) fail('write', `create project: HTTP ${created.status} ${JSON.stringify(createdBody)}`);
  const read = await api(`api/w/${workspaceId}/items/${createdBody.item.id}`);
  const readBody = (await read.json()) as { item?: { name: string } };
  if (read.status !== 200 || readBody.item?.name !== name) fail('read', `HTTP ${read.status}, name ${readBody.item?.name}`);
  pass('write/read', `project "${name}" created in workspace ${workspaceId} and read back over HTTP`);

  // A task in the Inbox (T-011, workspace migration 5): the package runs the current schema.
  const tree = await api(`api/w/${workspaceId}/tree`);
  const treeBody = (await tree.json()) as { inbox?: { id: string } };
  if (tree.status !== 200 || !treeBody.inbox) fail('task', `tree: HTTP ${tree.status} ${JSON.stringify(treeBody).slice(0, 300)}`);
  const inboxId = treeBody.inbox.id;
  const task = `pkgtask-${randomUUID()}`;
  const made = await api(`api/w/${workspaceId}/tasks`, { method: 'POST', body: JSON.stringify({ containerId: inboxId, title: task }) });
  const madeBody = (await made.json()) as { task?: { id: string } };
  if (made.status !== 201 || !madeBody.task) fail('task', `create task: HTTP ${made.status} ${JSON.stringify(madeBody)}`);
  const got = await api(`api/w/${workspaceId}/tasks/${madeBody.task.id}`);
  const gotBody = (await got.json()) as { task?: { title: string; containerId: string } };
  if (got.status !== 200 || gotBody.task?.title !== task || gotBody.task.containerId !== inboxId) {
    fail('task', `read task: HTTP ${got.status} ${JSON.stringify(gotBody)}`);
  }
  pass('task', `task "${task}" created in the Inbox ${inboxId} and read back over HTTP`);

  // T-028: search with the bundled Finnish stemmer. "kompressorin" finds "Kompressori" only through
  // the Snowball stems (the word and substring indexes cannot), and "tehdas" finds "Tehtaan".
  const note = await api(`api/w/${workspaceId}/notes`, {
    method: 'POST',
    body: JSON.stringify({ containerId: createdBody.item.id, type: 'note', title: 'Tehtaan huolto', bodyMd: 'Kompressori tarkastettu.' }),
  });
  if (note.status !== 201) fail('T-028 search', `create note: HTTP ${note.status} ${JSON.stringify(await note.json())}`);
  for (const [q, tier] of [['kompressorin', 'stem'], ['tehdas', 'stem']] as const) {
    const found = await api(`api/w/${workspaceId}/search?${new URLSearchParams({ q }).toString()}`);
    const foundBody = (await found.json()) as { results?: { title: string; tier: string }[] };
    const hit = foundBody.results?.find((r) => r.title === 'Tehtaan huolto');
    if (found.status !== 200 || hit?.tier !== tier) fail('T-028 search', `"${q}": HTTP ${found.status} ${JSON.stringify(foundBody).slice(0, 300)}`);
  }
  pass('T-028 search', 'a note found by "kompressorin" (Snowball stem of "Kompressori") and by "tehdas" (inflection stem of "Tehtaan")');

  // An attachment (T-016, workspace migration 10): uploaded to the task and downloaded again, byte for byte.
  const file = `pkgfile-${randomUUID()} åäö.png`;
  const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(4096)]);
  const up = await api(`api/w/${workspaceId}/attachments?owner=task:${madeBody.task.id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-valmu-file-name': encodeURIComponent(file) },
    body: new Uint8Array(bytes),
  });
  const upBody = (await up.json()) as { attachment?: { id: string; sha256: string; size: number; filename: string } };
  if (up.status !== 201 || !upBody.attachment) fail('attachment', `upload: HTTP ${up.status} ${JSON.stringify(upBody)}`);
  const down = await api(`api/w/${workspaceId}/attachments/${upBody.attachment.id}/content?download=1`);
  const downBytes = Buffer.from(await down.arrayBuffer());
  if (down.status !== 200 || !downBytes.equals(bytes)) fail('attachment', `download: HTTP ${down.status}, ${downBytes.length} bytes, equal ${downBytes.equals(bytes)}`);
  if (upBody.attachment.sha256 !== sha256(bytes) || upBody.attachment.filename !== file) fail('attachment', `stored as ${JSON.stringify(upBody.attachment)}`);
  // "Open" of a reference (host run only): the launcher's VALMU_BROWSER_OPENER=log stand-in takes it,
  // and a program is refused before any opener is reached (checked in the log by `checkLogs`).
  let opened = '';
  if (rootDir) {
    mkdirSync(rootDir, { recursive: true });
    writeFileSync(path.join(rootDir, 'raportti.pdf'), '%PDF-1.4\n%%EOF\n');
    writeFileSync(path.join(rootDir, 'raportti.pdf.exe'), 'MZ');
    const root = await api(`api/w/${workspaceId}/file-roots/pkgtest`, { method: 'PUT', body: JSON.stringify({ path: rootDir }) });
    if (root.status !== 200) fail('attachment', `file root: HTTP ${root.status}`);
    const refer = async (p: string) => {
      const r = await api(`api/w/${workspaceId}/attachments/reference`, { method: 'POST', body: JSON.stringify({ owner: { entity: 'task', id: madeBody.task?.id }, root: 'pkgtest', path: p }) });
      const b = (await r.json()) as { attachment?: { id: string } };
      if (r.status !== 201 || !b.attachment) fail('attachment', `reference ${p}: HTTP ${r.status}`);
      return b.attachment.id;
    };
    opened = await refer('raportti.pdf');
    const ok = await api(`api/w/${workspaceId}/attachments/${opened}/open`, { method: 'POST', body: '{}' });
    const program = await api(`api/w/${workspaceId}/attachments/${await refer('raportti.pdf.exe')}/open`, { method: 'POST', body: '{}' });
    if (ok.status !== 200 || program.status !== 409) fail('attachment', `open: HTTP ${ok.status} for a PDF, ${program.status} for a program`);
  }
  pass(
    'attachment',
    `${bytes.length} bytes uploaded to the task and downloaded again, byte for byte (SHA-256 ${upBody.attachment.sha256.slice(0, 12)}…)${rootDir ? '; a referenced PDF opened through the stand-in, a program refused' : ''}`,
  );
  return { workspaceId, name, task, file, opened };
}

// --- T-029: backup in the package, restore into a second empty data directory ---------------

/** `fetch` of the API with the token that the client page carries. */
async function apiOf(base: string): Promise<(p: string, init?: RequestInit) => Promise<Response>> {
  const html = await (await fetch(base)).text();
  const token = /<meta name="valmu-token" content="([^"]+)"/.exec(html)?.[1] ?? '';
  return (p, init = {}) => fetch(new URL(p, base), { ...init, headers: { 'content-type': 'application/json', 'x-valmu-token': token, ...init.headers } });
}

interface Backups {
  passphrase: string;
  /** Backup file name by scope (`instance` or the workspace ID). */
  names: Map<string, string>;
  workspaceId: string;
}

/** Sets up the key and backs up the instance database and the workspace, in the running package. */
async function backUpInPackage(base: string, workspaceId: string): Promise<Backups> {
  const api = await apiOf(base);
  const key = await api('api/backup/key', { method: 'POST' });
  const keyBody = (await key.json()) as { passphrase?: string };
  if (key.status !== 201 || !keyBody.passphrase) fail('T-029 backup', `key: HTTP ${key.status} ${JSON.stringify(keyBody)}`);
  const confirmed = await api('api/backup/key/confirm', { method: 'POST' });
  if (confirmed.status !== 200) fail('T-029 backup', `confirm: HTTP ${confirmed.status}`);
  const names = new Map<string, string>();
  for (const scope of ['instance', workspaceId]) {
    const res = await api('api/backup/run', { method: 'POST', body: JSON.stringify({ scope }) });
    const body = (await res.json()) as { backup?: { name: string; verification: unknown } };
    if (res.status !== 201 || !body.backup?.verification) fail('T-029 backup', `${scope}: HTTP ${res.status} ${JSON.stringify(body)}`);
    names.set(scope, body.backup.name);
  }
  pass('T-029 backup', `key set up; verified, encrypted backups of the instance database and the workspace: ${[...names.values()].join(', ')}`);
  return { passphrase: keyBody.passphrase, names, workspaceId };
}

/** The canonical dump of a database file (the migration suite's form), read without writing. */
function dumpFile(file: string): string {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return JSON.stringify(dumpDatabase(db));
  } finally {
    db.close();
  }
}

/** Every file under `dir`, recursively. */
function allFilesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? allFilesUnder(full) : e.isFile() ? [full] : [];
  });
}

/** Stops a running package: the tray's "quit" on Windows, SIGTERM on Linux. */
async function stopPackage(p: Proc, step: string): Promise<void> {
  if (win) p.child.stdin?.write('quit\n');
  else p.child.kill('SIGTERM');
  const code = await Promise.race([p.exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
  if (code !== 0) fail(step, `stop: exit ${code}; output:\n${p.output()}`);
}

/**
 * Restores the backups into a second, empty data directory of the package: the instance database
 * (applied at the next start), then the workspace, with the passphrase (the keystore of the new
 * install is empty). The canonical dumps must equal those of the first install.
 */
async function restoreInPackage(pkg: string, work: string, cwd: string, source: string, backups: Backups): Promise<void> {
  const step = 'T-029 restore';
  const dataDir = path.join(work, 'data-restored');
  const startAt = async (): Promise<{ p: Proc; url: string }> => {
    const p = startPackage(pkg, cleanEnv(work, { VALMU_PORT: '0', VALMU_DATA_DIR: dataDir }), cwd, FOREGROUND);
    children.push(p.child);
    const url = (await p.waitFor(/"msg":"listening","url":"(http:\/\/[^"]+)"/, 30_000, 'listening line').catch((e: Error) => fail(step, e.message)))[1] ?? '';
    return { p, url };
  };
  let run = await startAt();
  let api = await apiOf(run.url);
  const staged = await api('api/backup/restore', {
    method: 'POST',
    body: JSON.stringify({ file: backups.names.get('instance'), dir: path.join(source, 'backups', 'instance'), passphrase: backups.passphrase }),
  });
  const stagedBody = (await staged.json()) as { restartRequired?: boolean };
  if (staged.status !== 200 || stagedBody.restartRequired !== true) fail(step, `instance: HTTP ${staged.status} ${JSON.stringify(stagedBody)}`);
  await stopPackage(run.p, step);
  run = await startAt();
  api = await apiOf(run.url);
  const id = backups.workspaceId;
  const restored = await api('api/backup/restore', {
    method: 'POST',
    body: JSON.stringify({ workspaceId: id, file: backups.names.get(id), dir: path.join(source, 'backups', id), passphrase: backups.passphrase }),
  });
  if (restored.status !== 200) fail(step, `workspace: HTTP ${restored.status} ${await restored.text()}`);
  const check = (await (await api('api/invariants/check', { method: 'POST' })).json()) as { ok?: boolean; violations?: unknown[] };
  await stopPackage(run.p, step);
  for (const rel of ['instance.db', path.join(id, 'data.db')]) {
    if (dumpFile(path.join(source, rel)) !== dumpFile(path.join(dataDir, rel))) fail(step, `the canonical dump of ${rel} differs after the restore`);
  }
  const files = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort().join(',') : '');
  if (files(path.join(source, id, 'files')) !== files(path.join(dataDir, id, 'files'))) fail(step, 'the attachment files differ after the restore');
  if (!check.ok) fail(step, `invariants after the restore: ${JSON.stringify(check.violations)}`);
  pass(step, `into the empty ${dataDir}: the instance database at the next start, then the workspace with the passphrase; canonical dumps equal, attachments present, invariants ok`);
}

/**
 * T-039 C3: a third, empty data directory of the package restores the same backups from its
 * first-start screen, driven in headless Chromium (Playwright's, as the end-to-end suite): the
 * backup folder of the first install, the passphrase, the steps with the restart that the server
 * does in its own process (the launcher's server process keeps its ID), then "Open Valmu". O5: the
 * run sets up the backup key from the passphrase; the restored package then writes new backups with
 * no further key set-up, and the old and the new backups open with the one passphrase.
 */
async function firstStartRestoreInPackage(pkg: string, work: string, cwd: string, source: string, backups: Backups): Promise<void> {
  const step = 'T-039 first-start restore';
  const dataDir = path.join(work, 'data-first-start');
  const p = startPackage(pkg, cleanEnv(work, { VALMU_PORT: '0', VALMU_DATA_DIR: dataDir }), cwd, FOREGROUND);
  children.push(p.child);
  const url = (await p.waitFor(/"msg":"listening","url":"(http:\/\/[^"]+)"/, 30_000, 'listening line').catch((e: Error) => fail(step, e.message)))[1] ?? '';
  const pidOf = async (): Promise<number | null> => {
    const held = await acquireInstanceLock(dataDir);
    if (held.status === 'acquired') {
      await held.lock.release();
      return null;
    }
    return held.pid;
  };
  const pidBefore = await pidOf();
  let browser: Browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    fail(step, `headless Chromium did not start (run "npx playwright install --only-shell chromium"): ${(err as Error).message.split('\n')[0]}`);
  }
  try {
    const page = await browser.newPage();
    // The page may reach the package's own address only.
    await page.route('**/*', (route) => (new URL(route.request().url()).host === new URL(url).host ? route.continue() : route.abort()));
    await page.goto(url);
    await page.getByTestId('first-start-restore-open').click({ timeout: 30_000 });
    await page.getByTestId('restore-folder').fill(path.join(source, 'backups'));
    await page.getByTestId('restore-look').click();
    await page.getByTestId('restore-found-workspace').first().waitFor({ timeout: 30_000 });
    await page.getByTestId('restore-found-instance').waitFor();
    await page.getByTestId('restore-passphrase').fill(backups.passphrase);
    await page.getByTestId('restore-start').click();
    await page.getByTestId('restore-finished').waitFor({ timeout: 120_000 }).catch(async (e: Error) => {
      const text = await page.locator('main').textContent().catch(() => '');
      fail(step, `the restore did not finish: ${e.message.split('\n')[0]}; the screen shows:\n${text}`);
    });
    const states = await page.getByTestId('restore-step-workspace').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')));
    if (states.length !== 1 || states[0] !== 'restored') fail(step, `workspace steps: ${JSON.stringify(states)}`);
    if ((await page.getByTestId('restore-passphrase').count()) !== 0) fail(step, 'the passphrase field is still shown');
    // O5: the backup key from the same passphrase.
    const keyStep = await page.getByTestId('restore-step-key').getAttribute('data-state');
    if (keyStep !== 'set-up' || (await page.getByTestId('restore-key-set-up').count()) !== 1) fail(step, `the backup key step: ${keyStep}`);
    await page.getByTestId('restore-finish').click();
    await page.getByTestId('workspace-header-name').waitFor({ timeout: 30_000 });
  } finally {
    await browser.close();
  }
  // O5: new backups in the restored package, without any further key set-up.
  const api = await apiOf(url);
  const status = (await (await api('api/backup/status')).json()) as { key?: { configured: boolean; confirmed: boolean; available: boolean; keystore: string } };
  if (!status.key?.configured || !status.key.confirmed || !status.key.available) fail(step, `the backup key after the restore: ${JSON.stringify(status.key)}`);
  const newNames = new Map<string, string>();
  for (const scope of ['instance', backups.workspaceId]) {
    const res = await api('api/backup/run', { method: 'POST', body: JSON.stringify({ scope }) });
    const body = (await res.json()) as { backup?: { name: string } };
    if (res.status !== 201 || !body.backup) fail(step, `a new backup of ${scope} without a key set-up: HTTP ${res.status} ${JSON.stringify(body)}`);
    newNames.set(scope, body.backup.name);
  }
  const listening = (p.output().match(/"msg":"listening"/g) ?? []).length;
  const pidAfter = await pidOf();
  if (listening !== 2 || pidBefore === null || pidAfter !== pidBefore || p.child.exitCode !== null) {
    fail(step, `the restart: ${listening} listening lines, server process ${pidBefore} before and ${pidAfter} after, launcher exit ${p.child.exitCode}`);
  }
  await stopPackage(p, step);
  const id = backups.workspaceId;
  for (const rel of ['instance.db', path.join(id, 'data.db')]) {
    if (dumpFile(path.join(source, rel)) !== dumpFile(path.join(dataDir, rel))) fail(step, `the canonical dump of ${rel} differs after the restore`);
  }
  if (existsSync(path.join(dataDir, 'first-start-restore'))) fail(step, 'the folder of the run was left in the data directory');
  // O5: the old and the new backup of each database open with the one passphrase (the key derived
  // from each file's own header) and hold the restored data.
  const opened = path.join(work, 'opened-backups');
  mkdirSync(opened, { recursive: true });
  for (const [scope, name] of newNames) {
    const files = { old: path.join(source, 'backups', scope, backups.names.get(scope) ?? ''), new: path.join(dataDir, 'backups', scope, name) };
    const keys: string[] = [];
    for (const [label, file] of Object.entries(files)) {
      const out = path.join(opened, `${scope}-${label}.db`);
      try {
        const { header } = await decryptFile(file, out, (h) => deriveMasterKey(backups.passphrase, h.kdf));
        keys.push(JSON.stringify([header.kdf, header.keyCheck]));
      } catch (err) {
        fail(step, `the ${label} backup of ${scope} does not open with the passphrase: ${(err as Error).message}`);
      }
      if (dumpFile(out) !== dumpFile(path.join(dataDir, scope === 'instance' ? 'instance.db' : path.join(scope, 'data.db')))) fail(step, `the ${label} backup of ${scope} differs from the restored database`);
    }
    // One master key: the same KDF parameters, salt and key check in the old and the new header.
    if (keys[0] !== keys[1]) fail(step, `the new backup of ${scope} has another key than the old one: ${keys.join(' / ')}`);
  }
  rmSync(opened, { recursive: true, force: true });
  // No passphrase in any file of the data directory (logs, key metadata, backups) or the output.
  const holders = allFilesUnder(dataDir).filter((f) => readFileSync(f).includes(Buffer.from(backups.passphrase)));
  if (holders.length > 0 || p.output().includes(backups.passphrase)) fail(step, `the passphrase is in ${holders.join(', ') || 'the output'}`);
  pass(
    step,
    `into the empty ${dataDir} from its first-start screen (headless Chromium): the backup folder, the passphrase, the instance database, the restart in the same server process (${pidBefore}), the workspace; canonical dumps equal; the backup key set up from the passphrase, new backups written without a key set-up, and the old and new backups opened with the one passphrase; no passphrase in a file of the data directory or the output`,
  );
}

/** Finds the project in the workspace database file, opened directly (not through the server). */
function checkDatabase(dataDir: string, { workspaceId, name, task }: Written): void {
  const file = path.join(dataDir, workspaceId, 'data.db');
  if (!existsSync(file)) fail('database', `${file} does not exist; data directory has ${readdirSync(dataDir).join(', ')}`);
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const row = db.prepare('SELECT id, kind FROM container WHERE name = ?').get(name) as { id: string; kind: string } | undefined;
  const taskRow = db
    .prepare("SELECT task.id AS id, container.kind AS kind FROM task JOIN container ON container.id = task.container_id WHERE task.title = ?")
    .get(task) as { id: string; kind: string } | undefined;
  db.close();
  if (!row) fail('database', `project "${name}" is not in ${file}`);
  if (taskRow?.kind !== 'inbox') fail('database', `task "${task}" is not in the Inbox in ${file}: ${JSON.stringify(taskRow)}`);
  pass('database', `project (id ${row.id}) and Inbox task (id ${taskRow.id}) found in ${file}`);
}

function checkLogs(dataDir: string, { name, task, file, opened }: Written): void {
  const logDir = path.join(dataDir, 'logs');
  const files = existsSync(logDir) ? readdirSync(logDir).filter((f) => /^valmu-\d{4}-\d{2}-\d{2}\.log$/.test(f)) : [];
  if (files.length === 0) fail('logs', `no log file in ${logDir}`);
  const text = files.map((f) => readFileSync(path.join(logDir, f), 'utf8')).join('');
  if (!text.includes('"build":"production"')) fail('logs', 'the log has no listening line with build production');
  if (text.includes(name) || text.includes(task)) fail('logs', 'a project name or task title (user content) is in the log');
  if (text.includes(file.slice(0, 20)) || text.includes(encodeURIComponent(file).slice(0, 20))) fail('logs', 'a file name (user content) is in the log');
  // T-016: the real file opener is never reached; the stand-in logged the one opened reference.
  if (text.includes('"opener":"system"')) fail('logs', 'the real opener (browser or file) was reached');
  if (opened && !text.includes(`"msg":"open file","opener":"log","attachment":"${opened}"`)) fail('logs', 'no stand-in line for the opened reference');
  if (text.includes('raportti.pdf')) fail('logs', 'a referenced file name is in the log');
  pass('logs', `${files.join(', ')}: listening line with build production; no user content`);
}

/** C2: the notices file names every bundled package and holds the Node.js licence. */
function checkPackageFiles(pkg: string): void {
  const info = JSON.parse(readFileSync(path.join(pkg, 'build-info.json'), 'utf8')) as {
    build: string;
    version: string;
    notices: string[];
    files: Record<string, string>;
  };
  if (info.build !== 'production' || info.version !== APP_VERSION) fail('build-info', `build ${info.build}, version ${info.version}`);
  const listed = Object.keys(info.files);
  for (const [file, hash] of Object.entries(info.files)) {
    if (sha256(readFileSync(path.join(pkg, file))) !== hash) fail('build-info', `${file} differs from its SHA-256 in build-info.json`);
  }
  pass('build-info', `${listed.length} files match their SHA-256`);

  const notices = readFileSync(path.join(pkg, 'THIRD-PARTY-NOTICES.md'), 'utf8').replace(/\r\n/g, '\n');
  const nodeLicence = readFileSync(path.join(pkg, 'runtime', 'LICENSE'), 'utf8').replace(/\r\n/g, '\n').trim();
  if (nodeLicence.length < 1000 || !notices.includes(nodeLicence)) fail('C2', 'the Node.js licence (runtime/LICENSE) is not in THIRD-PARTY-NOTICES.md');
  const shipped = readdirSync(path.join(pkg, 'app', 'node_modules'));
  for (const name of shipped) if (!info.notices.some((n) => n.startsWith(`${name}@`))) fail('C2', `app/node_modules/${name} is not in the notices`);
  for (const entry of info.notices) {
    const at = entry.lastIndexOf('@');
    const heading = `## ${entry.slice(0, at)} ${entry.slice(at + 1)}\n`;
    const start = notices.indexOf(heading);
    if (start < 0) fail('C2', `no section for ${entry}`);
    const next = notices.indexOf('\n## ', start + 1);
    const section = next < 0 ? notices.slice(start) : notices.slice(start, next);
    if (!/````text\n[\s\S]{100,}?\n````/.test(section)) fail('C2', `the section of ${entry} has no licence text`);
  }
  for (const required of ['better-sqlite3', 'hono', 'react', 'zod', 'drizzle-orm']) {
    if (!info.notices.some((n) => n.startsWith(`${required}@`))) fail('C2', `${required} is not in the notices`);
  }
  pass('C2', `THIRD-PARTY-NOTICES.md has ${info.notices.length} sections with licence text, the Node.js licence included`);
  if (!win) checkExecutableModes(pkg);
}

/** The files of a Linux package that must be executable. */
const EXECUTABLES = ['runtime/node', 'start.sh'];

/**
 * Linux package: `runtime/node` and `start.sh` have mode 755 in the tar.gz, and in the folder too
 * where the file system keeps modes (not on Windows). The first CI run failed at the load check
 * because the folder had the runtime without its execute bit (T-018 L29).
 */
function checkExecutableModes(pkg: string): void {
  const archive = path.join(PACKAGE_DIR, archiveName(target));
  if (!existsSync(archive)) fail('modes', `missing ${archive}`);
  const top = packageName(target);
  const wanted = new Set(EXECUTABLES.map((f) => `${top}/${f}`));
  const entries = readTarGz(readFileSync(archive), wanted);
  for (const name of wanted) {
    const mode = entries.find((e) => e.name === name)?.mode;
    if (mode !== 0o755) fail('modes', `${name} has mode ${mode?.toString(8)} in ${path.basename(archive)}, expected 755`);
  }
  if (process.platform === 'win32') {
    pass('modes', `${EXECUTABLES.join(' and ')} have mode 755 in ${path.basename(archive)} (folder modes not checked on Windows)`);
    return;
  }
  for (const f of EXECUTABLES) {
    const mode = statSync(path.join(pkg, f)).mode & 0o777;
    if ((mode & 0o111) !== 0o111) fail('modes', `${f} has mode ${mode.toString(8)} in the package folder, expected it executable (755)`);
  }
  pass('modes', `${EXECUTABLES.join(' and ')} have mode 755 in ${path.basename(archive)} and are executable in the folder`);
}

// --- the host run (Windows or Linux) ----------------------------------------------------------

const children: ChildProcess[] = [];

async function hostRun(work: string): Promise<void> {
  if (target !== hostTarget()) fail('platform', `cannot run the ${target} package on ${hostTarget()}; use --docker on another platform`);
  const built = path.join(PACKAGE_DIR, packageName(target));
  if (!existsSync(built)) fail('package', `missing ${built}; run npm run package first`);
  const pkg = path.join(work, 'pkg');
  const cwd = path.join(work, 'cwd');
  cpSync(built, pkg, { recursive: true });
  mkdirSync(cwd);
  pass('copy', `package copied to ${pkg}`);
  checkPackageFiles(pkg);

  // T2: Node.js must not be reachable in the clean environment.
  const probeEnv = cleanEnv(work, {});
  const pathDirs = (probeEnv['PATH'] ?? '').split(win ? ';' : ':');
  const nodeOnPath = pathDirs.filter((d) => existsSync(path.join(d, win ? 'node.exe' : 'node')));
  if (nodeOnPath.length) fail('T2', `node found in the clean PATH: ${nodeOnPath.join(', ')}`);
  const probe = win
    ? spawnSync(comspec, ['/d', '/c', 'node --version'], { env: probeEnv, cwd, encoding: 'utf8' })
    : spawnSync('/bin/sh', ['-c', 'node --version'], { env: probeEnv, cwd, encoding: 'utf8' });
  const probeOut = `${probe.stdout}${probe.stderr}`.trim().replace(/\s+/g, ' ');
  if (probe.status === 0 || /^v\d+\./m.test(probe.stdout ?? '')) fail('T2', `"node --version" succeeded in the clean environment: ${probeOut}`);
  pass('T2', `"node --version" fails in the clean environment (exit ${probe.status}: ${probeOut})`);

  // T1: the package refuses VALMU_CLOCK and VALMU_TEST_ROUTES, and opens nothing.
  for (const [variable, value] of [['VALMU_CLOCK', '2026-01-15T09:00:00Z'], ['VALMU_TEST_ROUTES', '1']] as const) {
    const refusedDir = path.join(work, `refused-${variable}`);
    const p = startPackage(pkg, cleanEnv(work, { VALMU_PORT: '0', VALMU_DATA_DIR: refusedDir, [variable]: value }), cwd);
    children.push(p.child);
    const code = await Promise.race([p.exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
    if (code !== 2) fail('T1', `${variable}=${value}: exit ${code}, expected 2; output:\n${p.output()}`);
    if (!p.output().includes(`${variable} is only accepted by a development build`)) fail('T1', `${variable}: no refusal message; output:\n${p.output()}`);
    if (existsSync(refusedDir)) fail('T1', `${variable}: the refused start created ${refusedDir}`);
    pass('T1', `${variable}=${value} refused with exit code 2 ("${variable} is only accepted by a development build"); data directory not created`);
  }

  // Start.
  const dataDir = path.join(work, 'data');
  const first = startPackage(pkg, cleanEnv(work, { VALMU_PORT: '0', VALMU_DATA_DIR: dataDir }), cwd, FOREGROUND);
  children.push(first.child);
  const url = (await first.waitFor(/"msg":"listening","url":"(http:\/\/[^"]+)"/, 30_000, 'listening line').catch((e: Error) => fail('start', e.message)))[1] ?? '';
  const { hostname, port } = new URL(url);
  if (hostname !== '127.0.0.1') fail('loopback', `server bound to ${hostname}`);
  pass('start', `package listening at ${url}`);
  if (win) {
    await first.waitFor(/"msg":"open browser","opener":"log","url":"([^"]+)"/, 10_000, 'browser opener line').catch((e: Error) => fail('C3', e.message));
    await first.waitFor(/"msg":"tray","tray":"log"/, 10_000, 'tray stand-in line').catch((e: Error) => fail('C3', e.message));
    pass('C3 first start', 'the launcher opened the browser at the URL (stand-in) and started the tray (stand-in)');
  }

  await checkHealth(url, dataDir);

  // T2: the process that serves the app is the package's runtime, with the package's native module.
  const held = await acquireInstanceLock(dataDir);
  if (held.status !== 'held' || held.pid === null) fail('runtime', `the instance lock is not held with a PID: ${JSON.stringify(held)}`);
  const exe = win
    ? spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${held.pid}).Path; (Get-Process -Id ${held.pid}).Modules | Where-Object { $_.FileName -like '*.node' } | ForEach-Object { $_.FileName }`], { encoding: 'utf8' })
        .stdout.trim().split(/\r?\n/)
    : [readlinkSync(`/proc/${held.pid}/exe`),
        ...readFileSync(`/proc/${held.pid}/maps`, 'utf8').split('\n').filter((l) => l.endsWith('.node')).map((l) => l.split(/\s+/).pop() ?? '')];
  const [runtimeExe, ...natives] = exe;
  if (!runtimeExe || !inside(runtimeExe, pkg)) fail('T2', `the server process runs ${runtimeExe}, not the package's runtime`);
  const native = natives.find((n) => n.includes('better-sqlite3'));
  if (!native || !inside(native, pkg)) fail('T2', `the native module is loaded from ${native ?? 'nowhere'}, not the package`);
  pass('T2', `server process ${held.pid} runs ${runtimeExe}; native module ${native}`);

  const written = await writeAndRead(url, path.join(dataDir, 'pkgtest-root'));
  const backups = await backUpInPackage(url, written.workspaceId);

  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  if (lan) {
    if (await portOpen(lan.address, Number(port))) fail('loopback', `port ${port} answers on ${lan.address}`);
    pass('loopback', `port ${port} does not answer on ${lan.address}`);
  }

  // C3: a second start, on another port, opens the running instance and exits 0.
  const second = startPackage(pkg, cleanEnv(work, { VALMU_PORT: '0', VALMU_DATA_DIR: dataDir }), cwd);
  children.push(second.child);
  const secondCode = await Promise.race([second.exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
  if (secondCode !== 0) fail('C3', `second start: exit ${secondCode}; output:\n${second.output()}`);
  if (!second.output().includes(`"msg":"already running","url":"${url}"`)) fail('C3', `second start did not report the running URL; output:\n${second.output()}`);
  if (!second.output().includes(`"msg":"open browser","opener":"log","url":"${url}"`)) fail('C3', `second start did not open the browser; output:\n${second.output()}`);
  if (second.output().includes('"msg":"listening"')) fail('C3', 'second start listened');
  await checkHealth(url, dataDir);
  pass('C3 second start', `exit 0, "already running" at ${url}, browser opened there; the first instance still answers`);

  // Stop: the tray's "Quit" (stand-in: a line on the launcher's stdin) on Windows, SIGTERM on Linux.
  if (win) {
    const opens = (first.output().match(/"msg":"open browser"/g) ?? []).length;
    first.child.stdin?.write('open\n');
    await until('a second "open browser" line', 10_000, async () => ((first.output().match(/"msg":"open browser"/g) ?? []).length > opens ? true : undefined))
      .catch((e: Error) => fail('tray open', e.message));
    pass('tray open', 'the tray command "open" opened the browser (stand-in)');
    first.child.stdin?.write('quit\n');
  } else {
    first.child.kill('SIGTERM');
  }
  const code = await Promise.race([first.exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
  if (code !== 0) fail('stop', `exit ${code}, expected 0; output:\n${first.output()}`);
  if (await portOpen('127.0.0.1', Number(port))) fail('stop', `port ${port} still accepts connections`);
  const after = await acquireInstanceLock(dataDir);
  if (after.status !== 'acquired') fail('stop', 'the instance lock is still held');
  await after.lock.release();
  pass('stop', `${win ? 'tray "quit"' : 'SIGTERM'}: exit 0, port ${port} closed, lock released`);

  checkDatabase(dataDir, written);
  checkLogs(dataDir, written);
  await restoreInPackage(pkg, work, cwd, dataDir, backups);
  await firstStartRestoreInPackage(pkg, work, cwd, dataDir, backups);

  if (win) await windowsLauncherChecks(pkg, work, cwd);
  if (win) await hiddenStartChecks(pkg, work, cwd);
}

/** The URL of the instance that holds the lock of `dataDir`, once it has one. */
function runningUrl(dataDir: string): Promise<string> {
  return until('the background instance', 30_000, async () => {
    const r = await acquireInstanceLock(dataDir, 1000);
    if (r.status === 'acquired') {
      await r.lock.release();
      return undefined;
    }
    return r.url ?? undefined;
  });
}

/** The plain start, which leaves Valmu running without a window, --console and the tray commands (`T-068`). */
async function hiddenStartChecks(pkg: string, work: string, cwd: string): Promise<void> {
  const dataDir = path.join(work, 'data-hidden');
  const startup = path.join(work, 'startup-tray');
  const file = path.join(startup, 'Valmu.cmd');
  const env = cleanEnv(work, { VALMU_PORT: '0', VALMU_DATA_DIR: dataDir, VALMU_STARTUP_DIR: startup });
  const plainStart = async (what: string): Promise<string> => {
    const p = startPackage(pkg, env, cwd);
    children.push(p.child);
    const code = await Promise.race([p.exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 30_000))]);
    if (code !== 0) fail('hidden start', `${what}: exit ${code}; output:\n${p.output()}`);
    return p.output();
  };

  const output = await plainStart('start.cmd');
  const url = await runningUrl(dataDir).catch((e: Error) => fail('hidden start', e.message));
  if (!output.includes(`"msg":"listening","url":"${url}"`)) fail('hidden start', `the window did not show the listening line; output:\n${output}`);
  if (!output.includes(`"msg":"open browser","opener":"log","url":"${url}"`)) fail('hidden start', `the browser was not opened; output:\n${output}`);
  await checkHealth(url, dataDir);
  const again = await plainStart('second start.cmd');
  if (!again.includes(`"msg":"already running","url":"${url}"`) || again.includes('"msg":"listening"')) fail('hidden start', `second start; output:\n${again}`);
  await checkHealth(url, dataDir);
  pass('hidden start', `start.cmd opened the browser and returned 0; Valmu answers at ${url}; a second start opened the same one`);

  const viewer = startPackage(pkg, env, cwd, ['--console']);
  children.push(viewer.child);
  await viewer.waitFor(/"msg":"listening"/, 15_000, 'the log in the console').catch((e: Error) => fail('console', e.message));
  await viewer.waitFor(/"msg":"tray","tray":"log"/, 15_000, "the launcher's own line in the console").catch((e: Error) => fail('console', e.message));
  killTree(viewer.child);
  await viewer.exited;
  await checkHealth(url, dataDir);
  pass('console', 'start.cmd --console shows the lines of the server and the launcher; ending it leaves Valmu running');
  const stopCode = await startPackage(pkg, env, cwd, ['--stop']).exited;
  if (stopCode !== 0) fail('hidden start', `start.cmd --stop: exit ${stopCode}`);

  // The tray menu, through the stand-in on the launcher's stdin.
  const p = startPackage(pkg, { ...env, VALMU_DATA_DIR: path.join(work, 'data-tray') }, cwd, FOREGROUND);
  children.push(p.child);
  await p.waitFor(/"msg":"tray","tray":"log"/, 30_000, 'tray stand-in line').catch((e: Error) => fail('tray menu', e.message));
  if (existsSync(file)) fail('tray menu', `${file} is there before start at login was turned on`);
  p.child.stdin?.write('autostart on\n');
  await p.waitFor(/"msg":"autostart on"/, 10_000, '"autostart on" line').catch((e: Error) => fail('tray menu', e.message));
  if (!readFileSync(file, 'utf8').includes(`"${path.join(pkg, 'start.cmd')}"`)) fail('tray menu', `${file} does not start this package`);
  p.child.stdin?.write('autostart off\n');
  await p.waitFor(/"msg":"autostart off"/, 10_000, '"autostart off" line').catch((e: Error) => fail('tray menu', e.message));
  if (existsSync(file)) fail('tray menu', `${file} is still there after "autostart off"`);
  p.child.stdin?.write('console\n');
  await p.waitFor(/"msg":"open console","opener":"log"/, 10_000, '"open console" line').catch((e: Error) => fail('tray menu', e.message));
  p.child.stdin?.write('quit\n');
  if ((await p.exited) !== 0) fail('tray menu', `quit; output:\n${p.output()}`);
  pass('tray menu', '"autostart on" and "off" wrote and removed the Startup file; "console" opened the console (stand-in)');

  // A folder name outside ASCII: cmd.exe must find it when it runs the Startup file at login.
  const finnish = path.join(work, 'Hyötyohjelma');
  // Copied under an ASCII name first: cpSync of Node.js 22 did not make a runnable copy at a path with "ö".
  cpSync(pkg, path.join(work, 'pkg-copy'), { recursive: true });
  renameSync(path.join(work, 'pkg-copy'), finnish);
  const finnishEnv = { ...env, VALMU_DATA_DIR: path.join(work, 'data-finnish') };
  const on = startPackage(finnish, finnishEnv, cwd, ['--autostart', 'on']);
  if ((await on.exited) !== 0) fail('autostart path', `--autostart on; output:\n${on.output()}`);
  // A new console, as at login: chcp needs one, and it must not change the code page of this test's console.
  spawnSync(comspec, ['/d', '/c', file], { env: finnishEnv, cwd, stdio: 'ignore', windowsHide: true, timeout: 30_000 });
  await runningUrl(finnishEnv.VALMU_DATA_DIR).catch((e: Error) => fail('autostart path', e.message));
  if ((await startPackage(finnish, finnishEnv, cwd, ['--stop']).exited) !== 0) fail('autostart path', '--stop failed');
  pass('autostart path', `the Startup file starts the package in ${finnish}`);
}

/** Start at login, --stop and --autostart (Windows). The Startup folder is a stand-in. */
async function windowsLauncherChecks(pkg: string, work: string, cwd: string): Promise<void> {
  const dataDir = path.join(work, 'data-login');
  const startup = path.join(work, 'startup');
  const env = cleanEnv(work, { VALMU_PORT: '0', VALMU_DATA_DIR: dataDir, VALMU_STARTUP_DIR: startup });
  const realStartup = path.join(process.env['APPDATA'] ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Valmu.cmd');
  const realBefore = existsSync(realStartup);

  const login = startPackage(pkg, env, cwd, ['--login']);
  children.push(login.child);
  const loginCode = await Promise.race([login.exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
  if (loginCode !== 0) fail('login', `start.cmd --login: exit ${loginCode}; output:\n${login.output()}`);
  const url = await until('the background instance', 30_000, async () => {
    const r = await acquireInstanceLock(dataDir, 1000);
    if (r.status === 'acquired') {
      await r.lock.release();
      return undefined;
    }
    return r.url ?? undefined;
  }).catch((e: Error) => fail('login', e.message));
  await checkHealth(url, dataDir);
  pass('login', `start.cmd --login returned 0 at once; the background instance answers at ${url}`);

  const stop = startPackage(pkg, env, cwd, ['--stop']);
  const stopCode = await stop.exited;
  if (stopCode !== 0) fail('stop command', `start.cmd --stop: exit ${stopCode}; output:\n${stop.output()}`);
  await until('the lock to be released', 20_000, async () => {
    const r = await acquireInstanceLock(dataDir, 1000);
    if (r.status !== 'acquired') return undefined;
    await r.lock.release();
    return true;
  }).catch((e: Error) => fail('stop command', e.message));
  pass('stop command', 'start.cmd --stop ended the background instance; the lock is free');

  const on = await startPackage(pkg, env, cwd, ['--autostart', 'on']).exited;
  const file = path.join(startup, 'Valmu.cmd');
  const content = existsSync(file) ? readFileSync(file, 'utf8') : '';
  if (on !== 0 || !content.includes(`start "" /min cmd /c ""${path.join(pkg, 'start.cmd')}" --login"`)) fail('autostart', `--autostart on: exit ${on}; file:\n${content}`);

  // Run the file as Windows does at login. No command window of it may stay open afterwards.
  const comspec = process.env['ComSpec'] ?? 'cmd.exe';
  // No pipes: the background instance would inherit them and this call would wait for it to end.
  const ran = spawnSync(comspec, ['/c', file], { env, cwd, stdio: 'ignore', windowsHide: true, timeout: 30_000 });
  if (ran.status !== 0) fail('autostart window', `running ${file}: exit ${ran.status}`);
  await until('the instance started by the Startup file', 30_000, async () => {
    const r = await acquireInstanceLock(dataDir, 1000);
    if (r.status === 'acquired') {
      await r.lock.release();
      return undefined;
    }
    return r.url ?? undefined;
  }).catch((e: Error) => fail('autostart window', e.message));
  const powershell = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const leftOver = (): string => {
    const q = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='cmd.exe'\" | ForEach-Object { $_.CommandLine }"], { encoding: 'utf8', windowsHide: true });
    if (q.status !== 0) fail('autostart window', `could not list cmd.exe processes: ${q.stderr ?? ''}`);
    return (q.stdout ?? '').split(/\r?\n/).filter((line) => line.includes(pkg)).join('\n');
  };
  await until('the command windows of the Startup file to close', 15_000, async () => (leftOver() === '' ? true : undefined)).catch(() =>
    fail('autostart window', `a command window stays open after the Startup file ran:\n${leftOver()}`),
  );
  const stopAgain = await startPackage(pkg, env, cwd, ['--stop']).exited;
  if (stopAgain !== 0) fail('autostart window', `start.cmd --stop after the Startup file: exit ${stopAgain}`);
  await until('the lock to be released', 20_000, async () => {
    const r = await acquireInstanceLock(dataDir, 1000);
    if (r.status !== 'acquired') return undefined;
    await r.lock.release();
    return true;
  }).catch((e: Error) => fail('autostart window', e.message));
  pass('autostart window', 'the Startup file started the background instance and left no cmd.exe process of this package');

  const off = await startPackage(pkg, env, cwd, ['--autostart', 'off']).exited;
  if (off !== 0 || existsSync(file)) fail('autostart', `--autostart off: exit ${off}; file still there: ${existsSync(file)}`);
  if (existsSync(realStartup) !== realBefore) fail('autostart', `the real Startup folder changed: ${realStartup}`);
  pass('autostart', `--autostart on wrote ${file} pointing at this package's start.cmd --login; --autostart off removed it; the real Startup folder is unchanged`);
}

// --- the Docker run ---------------------------------------------------------------------------

function docker(args: string[], allowFail = false): { status: number | null; out: string } {
  const r = spawnSync('docker', args, { encoding: 'utf8' });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  if (!allowFail && r.status !== 0) fail('docker', `docker ${args.join(' ')}: exit ${r.status}: ${out}`);
  return { status: r.status, out };
}

/** The same checks against the image: Linux only (`--network host` shares the host's loopback). */
async function dockerRun(image: string, work: string): Promise<void> {
  if (process.platform !== 'linux') fail('platform', '--docker needs a Linux host (--network host)');
  const name = `valmu-pkgtest-${randomUUID().slice(0, 8)}`;
  const t2 = docker(['run', '--rm', '--entrypoint', '/bin/sh', image, '-c', 'command -v node || node --version'], true);
  if (t2.status === 0) fail('T2', `node is on the image's PATH: ${t2.out}`);
  pass('T2', `"node" is not on the image's PATH (exit ${t2.status})`);
  const t1 = docker(['run', '--rm', '-e', 'VALMU_CLOCK=2026-01-15T09:00:00Z', image], true);
  if (t1.status !== 2 || !t1.out.includes('VALMU_CLOCK is only accepted by a development build')) fail('T1', `exit ${t1.status}: ${t1.out}`);
  pass('T1', 'VALMU_CLOCK refused with exit code 2');

  const port = await freePort();
  docker(['run', '-d', '--name', name, '--network', 'host', '-e', `VALMU_PORT=${port}`, image]);
  try {
    const url = `http://127.0.0.1:${port}/`;
    await until('the container to listen', 60_000, async () => ((await portOpen('127.0.0.1', port)) ? true : undefined)).catch((e: Error) =>
      fail('start', `${e.message}; logs:\n${docker(['logs', name], true).out}`),
    );
    pass('start', `container ${name} listening at ${url}`);
    await checkHealth(url, '/data');
    const exe = docker(['exec', name, 'readlink', '/proc/1/exe']).out;
    if (exe !== '/opt/valmu/runtime/node') fail('T2', `process 1 runs ${exe}`);
    const user = docker(['exec', name, 'id', '-u']).out;
    if (user === '0') fail('user', 'the container runs as root');
    pass('T2', `process 1 runs ${exe}; user id ${user}`);
    const written = await writeAndRead(url);
    const second = docker(['exec', '-e', 'VALMU_PORT=0', name, '/opt/valmu/start.sh'], true);
    if (second.status !== 0 || !second.out.includes(`"msg":"already running","url":"${url}"`)) fail('C3', `second start: exit ${second.status}: ${second.out}`);
    pass('second start', 'exit 0, "already running" at the running URL');
    docker(['stop', '--time', '20', name]);
    const exitCode = docker(['inspect', '--format', '{{.State.ExitCode}}', name]).out;
    if (exitCode !== '0') fail('stop', `container exit code ${exitCode}`);
    pass('stop', 'docker stop: exit code 0');
    const dataCopy = path.join(work, 'data');
    docker(['cp', `${name}:/data`, dataCopy]);
    checkDatabase(dataCopy, written);
    checkLogs(dataCopy, written);
  } finally {
    docker(['rm', '-f', '-v', name], true);
  }
  await dockerPassphraseFile(image, work);
}

/**
 * One API call from inside the container, with the container's own runtime: no host network is
 * needed. The token is read from the client page, as a browser gets it.
 */
function apiInContainer(container: string, method: string, apiPath: string, body?: unknown): { status: number; body: Record<string, unknown> } {
  const script = [
    'const [m, p, b] = process.argv.slice(1);',
    "const base = 'http://127.0.0.1:' + (process.env.VALMU_PORT || 4870) + '/';",
    '(async () => {',
    '  const html = await (await fetch(base)).text();',
    '  const token = (/<meta name="valmu-token" content="([^"]+)"/.exec(html) || [])[1] || "";',
    "  const r = await fetch(new URL(p, base), { method: m, headers: { 'content-type': 'application/json', 'x-valmu-token': token }, body: b === '' ? undefined : b });",
    '  process.stdout.write(JSON.stringify({ status: r.status, body: await r.json() }));',
    '})().catch((e) => { process.stdout.write(JSON.stringify({ status: 0, body: { error: String(e) } })); });',
  ].join('\n');
  const r = docker(['exec', container, '/opt/valmu/runtime/node', '-e', script, method, apiPath, body === undefined ? '' : JSON.stringify(body)], true);
  try {
    return JSON.parse(r.out) as { status: number; body: Record<string, unknown> };
  } catch {
    return { status: 0, body: { error: r.out } };
  }
}

/** Waits until the server in the container answers `/api/health`. */
async function containerReady(container: string, step: string): Promise<void> {
  await until(`${container} to answer`, 60_000, async () => (apiInContainer(container, 'GET', 'api/health').status === 200 ? true : undefined)).catch((e: Error) =>
    fail(step, `${e.message}; logs:\n${docker(['logs', container], true).out}`),
  );
}

/**
 * T-018 O12, D-050 "Docker: the file named by VALMU_BACKUP_PASSPHRASE_FILE": the image started with
 * a passphrase file mounted read-only at the default path of a Docker secret,
 * `/run/secrets/valmu_backup_passphrase`, and nothing else set. The key is set up from the file (no
 * passphrase is generated or shown); a backup is written; after a restart the key is there again
 * without an unlock; a second container on the same data volume with another file has no key and
 * writes no backup; the passphrase is in no log and no file of the data volume.
 */
async function dockerPassphraseFile(image: string, work: string): Promise<void> {
  const step = 'passphrase file';
  const id = randomUUID().slice(0, 8);
  const volume = `valmu-pkgtest-${id}-data`;
  const names = [`valmu-pkgtest-${id}-secret`, `valmu-pkgtest-${id}-other`];
  const secrets = path.join(work, 'secrets');
  mkdirSync(secrets, { recursive: true });
  const passphrase = `pkgtest ${randomBytes(18).toString('base64url')}`;
  const file = path.join(secrets, 'valmu_backup_passphrase');
  const other = path.join(secrets, 'other_passphrase');
  // Mode 444: the container's user 10001 is not the owner of the file on a Linux host.
  writeFileSync(file, `${passphrase}\n`, { mode: 0o444 });
  writeFileSync(other, `pkgtest other ${randomBytes(18).toString('base64url')}\n`, { mode: 0o444 });
  const run = (name: string, secret: string) =>
    docker(['run', '-d', '--name', name, '-v', `${volume}:/data`, '-v', `${secret}:/run/secrets/valmu_backup_passphrase:ro`, image]);
  try {
    run(names[0] as string, file);
    await containerReady(names[0] as string, step);
    const before = apiInContainer(names[0] as string, 'GET', 'api/backup/status');
    const k0 = before.body['key'] as Record<string, unknown> | undefined;
    if (before.status !== 200 || k0?.['keystore'] !== 'secret-file' || k0['external'] !== true || k0['configured'] !== false) {
      fail(step, `status before set-up: HTTP ${before.status} ${JSON.stringify(k0 ?? before.body)}`);
    }
    const setUp = apiInContainer(names[0] as string, 'POST', 'api/backup/key');
    const k1 = setUp.body['key'] as Record<string, unknown> | undefined;
    if (setUp.status !== 201 || setUp.body['passphrase'] !== null || k1?.['confirmed'] !== true || k1['available'] !== true) {
      fail(step, `set-up: HTTP ${setUp.status} ${JSON.stringify({ passphrase: setUp.body['passphrase'] === null ? null : 'shown', key: k1 })}`);
    }
    const first = apiInContainer(names[0] as string, 'POST', 'api/backup/run', { scope: 'instance' });
    const b1 = first.body['backup'] as { name?: string; verification?: unknown } | undefined;
    if (first.status !== 201 || !b1?.verification) fail(step, `backup: HTTP ${first.status} ${JSON.stringify(first.body)}`);
    pass(step, `keystore "secret-file" from /run/secrets/valmu_backup_passphrase; key set up with no passphrase shown; verified backup ${b1?.name}`);

    docker(['restart', '--time', '20', names[0] as string]);
    await containerReady(names[0] as string, step);
    const after = apiInContainer(names[0] as string, 'GET', 'api/backup/status');
    const k2 = after.body['key'] as Record<string, unknown> | undefined;
    if (after.status !== 200 || k2?.['available'] !== true || k2['configured'] !== true) fail(step, `status after the restart: HTTP ${after.status} ${JSON.stringify(k2 ?? after.body)}`);
    const second = apiInContainer(names[0] as string, 'POST', 'api/backup/run', { scope: 'instance' });
    if (second.status !== 201) fail(step, `backup after the restart: HTTP ${second.status} ${JSON.stringify(second.body)}`);
    pass(step, 'after docker restart the key is available from the file without an unlock, and a backup is written');
    docker(['stop', '--time', '20', names[0] as string]);

    run(names[1] as string, other);
    await containerReady(names[1] as string, step);
    const wrong = apiInContainer(names[1] as string, 'GET', 'api/backup/status');
    const k3 = wrong.body['key'] as Record<string, unknown> | undefined;
    const refused = apiInContainer(names[1] as string, 'POST', 'api/backup/run', { scope: 'instance' });
    if (wrong.status !== 200 || k3?.['configured'] !== true || k3['available'] !== false || refused.body['error'] !== 'passphrase-needed') {
      fail(step, `another passphrase file: status ${JSON.stringify(k3 ?? wrong.body)}, backup HTTP ${refused.status} ${JSON.stringify(refused.body)}`);
    }
    pass(step, `another passphrase file on the same data volume: key not available, backup refused (HTTP ${refused.status} passphrase-needed)`);
    docker(['stop', '--time', '20', names[1] as string]);

    const logs = names.map((n) => docker(['logs', n], true).out).join('\n');
    const dataCopy = path.join(work, 'data-secret');
    docker(['cp', `${names[0]}:/data`, dataCopy]);
    const holding = allFilesUnder(dataCopy).filter((f) => readFileSync(f).includes(passphrase));
    if (logs.includes(passphrase) || holding.length > 0) fail(step, `the passphrase is in ${logs.includes(passphrase) ? 'the container log' : holding.join(', ')}`);
    pass(step, `the passphrase is in neither container log nor any of ${allFilesUnder(dataCopy).length} files of the data volume`);
  } finally {
    for (const n of names) docker(['rm', '-f', n], true);
    docker(['volume', 'rm', '-f', volume], true);
  }
}

// --- main ---------------------------------------------------------------------------------------

const work = mkdtempSync(path.join(os.tmpdir(), 'valmu-pkgtest-'));
try {
  console.log(`packaged-build test: valmu ${APP_VERSION}, ${dockerImage ? `Docker image ${dockerImage}` : target}, work folder ${work}`);
  if (filesOnly) {
    // A package of another platform, checked without starting it: build-info hashes and notices (C2).
    const built = path.join(PACKAGE_DIR, packageName(target));
    if (!existsSync(built)) fail('package', `missing ${built}; run npm run package -- --target ${target} first`);
    checkPackageFiles(built);
    console.log('NOTE: --files-only does not start the package');
  } else if (dockerImage && passphraseFileOnly) await dockerPassphraseFile(dockerImage, work);
  else if (dockerImage) await dockerRun(dockerImage, work);
  else await hostRun(work);
  console.log(
    filesOnly
      ? `\nPACKAGE FILES CHECK PASSED (${steps.length} checks; not started)`
      : passphraseFileOnly && dockerImage
        ? `\nDOCKER PASSPHRASE FILE CHECK PASSED (${steps.length} checks; the other image checks need --docker without --passphrase-file-only on a Linux host)`
        : `\nPACKAGED-BUILD TEST PASSED (${steps.length} checks)`,
  );
} catch (err) {
  if (!(err instanceof Failed)) console.error(`FAIL unexpected: ${err instanceof Error ? err.stack : String(err)}`);
  process.exitCode = 1;
} finally {
  for (const c of children) killTree(c);
  if (keep) console.log(`Kept ${work}`);
  else rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
