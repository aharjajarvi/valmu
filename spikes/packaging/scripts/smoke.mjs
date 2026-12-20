// T-003 spike: packaged-build smoke test (spec § 12.8) for criterion C1.
// Usage: node scripts/smoke.mjs [--keep]   (from spikes/packaging, after the build)
//
// 1. Copies the built folder to a fresh temporary directory (as the owner copies it).
// 2. Builds a clean environment: PATH has only Windows system folders, no NODE_* variables.
//    Trap T1 guard: asserts that "node --version" FAILS in that environment.
// 3. Starts the package through its own start.cmd in that environment, port 0, loopback.
// 4. Requests the page with a random value and checks that the page shows it read back.
// 5. Stops the package and checks that the port is closed.
// 6. Trap T2 guard: opens the database file independently and checks the value is in it.
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const built = path.join(root, 'dist', 'valmu-spike-win-x64');
const keep = process.argv.includes('--keep');
const steps = [];

function pass(step, detail) { steps.push(step); console.log(`PASS ${step}: ${detail}`); }
function fail(step, detail) { console.error(`FAIL ${step}: ${detail}`); process.exitCode = 1; throw new Error(step); }
const inside = (child, parent) => !path.relative(parent, child).startsWith('..') && !path.isAbsolute(path.relative(parent, child));

if (process.platform !== 'win32') fail('platform', 'this smoke test is for Windows');
if (!fs.existsSync(path.join(built, 'start.cmd'))) fail('package', `missing ${built}; run the build first`);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'valmu-smoke-'));
const pkg = path.join(work, 'pkg');
const dataDir = path.join(work, 'data');
const cwd = path.join(work, 'cwd');
const tmp = path.join(work, 'tmp');
let child;

try {
  // 1. Copy the package out of the repository, so no development node_modules is above it.
  fs.cpSync(built, pkg, { recursive: true });
  for (const d of [dataDir, cwd, tmp]) fs.mkdirSync(d);
  pass('copy', `package copied to ${pkg}`);

  // 2. Clean environment, built from nothing rather than filtered from ours.
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const comspec = path.join(sysRoot, 'System32', 'cmd.exe');
  const env = {
    SystemRoot: sysRoot, windir: sysRoot, ComSpec: comspec,
    PATH: [path.join(sysRoot, 'System32'), sysRoot, path.join(sysRoot, 'System32', 'Wbem')].join(';'),
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    TEMP: tmp, TMP: tmp,
    USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA,
    VALMU_PORT: '0', VALMU_DATA_DIR: dataDir, VALMU_NO_BROWSER: '1',
  };
  const nodeOnPath = env.PATH.split(';').filter((d) => fs.existsSync(path.join(d, 'node.exe')));
  if (nodeOnPath.length) fail('T1', `node.exe found in clean PATH folder(s): ${nodeOnPath.join(', ')}`);
  const probe = spawnSync(comspec, ['/d', '/c', 'node --version'], { env, cwd, encoding: 'utf8' });
  const probeOut = `${probe.stdout}${probe.stderr}`.trim().replace(/\s+/g, ' ');
  if (probe.status === 0 || /^v\d+\./m.test(probe.stdout)) fail('T1', `"node --version" succeeded in the clean environment: ${probeOut}`);
  pass('T1', `"node --version" fails in the clean environment (exit ${probe.status}: ${probeOut})`);

  // 3. Start the package through its launcher.
  const startCmd = path.join(pkg, 'start.cmd');
  child = spawn(comspec, ['/d', '/s', '/c', `""${startCmd}""`], { env, cwd, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (b) => { output += b; });
  child.stderr.on('data', (b) => { output += b; });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no LISTENING line within 20 s; output:\n${output}`)), 20000);
    const look = () => {
      const m = output.match(/LISTENING (http:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    };
    child.stdout.on('data', look);
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`package exited with ${code} before listening; output:\n${output}`)); });
  }).catch((e) => fail('start', e.message));
  const { hostname, port } = new URL(url);
  if (hostname !== '127.0.0.1') fail('loopback', `server bound to ${hostname}, not 127.0.0.1`);
  pass('start', `package listening at ${url} (loopback only)`);

  // 4. Request the page with a value only this run knows.
  const value = `smoke-${crypto.randomUUID()}`;
  const res = await fetch(`${url}?value=${value}`);
  const html = await res.text();
  const attr = (name) => (html.match(new RegExp(`data-${name}="([^"]*)"`)) || [])[1];
  const shown = (html.match(/<code id="value">([^<]*)<\/code>/) || [])[1];
  if (res.status !== 200 || attr('status') !== 'ok') fail('page', `HTTP ${res.status}, status ${attr('status')}`);
  if (shown !== value) fail('page', `page shows "${shown}", expected "${value}"`);
  pass('page', `HTTP 200, value read back over HTTP equals the value written (${value})`);
  if (!inside(attr('runtime'), pkg)) fail('runtime', `page was served by ${attr('runtime')}, not the bundled runtime`);
  if (!inside(attr('native'), pkg)) fail('native', `native module loaded from ${attr('native')}, not the package`);
  pass('runtime', `served by ${attr('runtime')}; native module ${attr('native')}`);

  // Loopback only: the same port must not answer on a non-loopback address of this machine.
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  if (lan) {
    const reached = await new Promise((resolve) => {
      const s = net.connect({ host: lan.address, port: Number(port), timeout: 2000 });
      s.on('connect', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
      s.on('timeout', () => { s.destroy(); resolve(false); });
    });
    if (reached) fail('loopback', `port ${port} answers on ${lan.address}`);
    pass('loopback', `port ${port} does not answer on ${lan.address}`);
  }

  // 5. Stop the package (cmd.exe and its node.exe child) and check the port is closed.
  spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8' });
  await new Promise((resolve) => (child.exitCode !== null ? resolve() : child.on('exit', resolve)));
  const stillOpen = await new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: Number(port) });
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
  });
  if (stillOpen) fail('stop', `port ${port} still accepts connections`);
  child = undefined;
  pass('stop', `package stopped; port ${port} closed`);

  // 6. T2: read the database file directly, outside the package and its server.
  const dbFile = attr('db');
  if (!inside(dbFile, dataDir)) fail('T2', `database file ${dbFile} is not in the test data directory`);
  const Database = createRequire(path.join(root, 'package.json'))('better-sqlite3');
  const db = new Database(dbFile, { readonly: true, fileMustExist: true });
  const row = db.prepare('SELECT id, value FROM probe WHERE value = ?').get(value);
  db.close();
  if (!row) fail('T2', `value ${value} is not in ${dbFile}`);
  pass('T2', `value found in the database file ${dbFile} (row ${row.id}, ${fs.statSync(dbFile).size} bytes)`);

  console.log(`\nSMOKE TEST PASSED (${steps.length} checks)`);
} catch (err) {
  if (!process.exitCode) { console.error(`FAIL unexpected: ${err.stack}`); process.exitCode = 1; }
} finally {
  if (child && child.exitCode === null) spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F']);
  if (keep) console.log(`Kept ${work}`);
  else fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
