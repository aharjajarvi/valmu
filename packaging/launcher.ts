// The launcher of the package (`T-018` O3, spec § 3.2). `start.cmd` runs it with the bundled
// runtime; the package command bundles it into `app/launcher.mjs`.
//
// It starts the server (`app/server.mjs`) as a child process and passes its output through. When
// the server listens, it opens the browser and shows the tray icon. A second start is the
// server's own single-instance rule (T-008): the new server finds the lock, opens the browser at
// the running instance and exits 0, and so does this launcher. The tray's "Quit" closes the
// server's stdin (VALMU_STOP_ON_STDIN_END), which stops it cleanly.
//
// Operating-system parts have stand-ins (spec § 12.8): VALMU_BROWSER_OPENER=log, VALMU_TRAY=log
// (tray commands are then read from this process's stdin) and VALMU_STARTUP_DIR.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createBrowserOpener } from '../apps/server/src/browser.ts';
import { VERSION } from '../apps/server/src/build-info.ts';
import { systemClock } from '../apps/server/src/clock.ts';
import { realDataDirectory } from '../apps/server/src/config.ts';
import { acquireInstanceLock } from '../apps/server/src/instance-lock.ts';
import { createLogger } from '../apps/server/src/logger.ts';
import {
  type Env,
  type LauncherMode,
  parseArgs,
  parseServerLine,
  parseTrayCommand,
  STARTUP_FILE_NAME,
  startupDir,
  startupFileContent,
  startupFileTarget,
  trayKind,
  USAGE,
  UsageError,
} from './launcher-core.ts';

const log = createLogger(systemClock);
const env: Env = process.env;
const appDir = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.dirname(appDir);
const serverEntry = path.join(appDir, 'server.mjs');

function dataDir(): string {
  return path.resolve(env['VALMU_DATA_DIR'] || realDataDirectory(env));
}

function startTray(url: string, onCommand: (c: 'open' | 'quit') => void): ChildProcess | undefined {
  const kind = trayKind(env, process.platform);
  if (kind === 'none') return undefined;
  if (kind === 'log') {
    log.info('tray', { tray: 'log', url });
    if (process.stdin.readable) {
      createInterface({ input: process.stdin }).on('line', (line) => {
        const command = parseTrayCommand(line);
        if (command) onCommand(command);
      });
    }
    return undefined;
  }
  const systemRoot = env['SystemRoot'] || 'C:\\Windows';
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = path.join(appDir, 'tray.ps1');
  const tray = spawn(
    powershell,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script,
      '-Url', url, '-Version', VERSION, '-ParentPid', String(process.pid)],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  log.info('tray', { tray: 'system', pid: tray.pid });
  createInterface({ input: tray.stdout }).on('line', (line) => {
    const command = parseTrayCommand(line);
    if (command) onCommand(command);
  });
  let errors = '';
  tray.stderr?.on('data', (d: Buffer) => {
    errors += d.toString('utf8');
  });
  tray.once('error', (err) => log.warn('tray icon could not start; Valmu keeps running without it', { error: err.message }));
  tray.once('exit', (code) => {
    // The tray exits by itself only on "Quit" (after printing it) or when it failed. The server keeps running.
    if (code !== 0) log.warn('tray icon stopped; Valmu keeps running without it', { code, stderr: errors.trim().slice(0, 500) });
  });
  return tray;
}

function run(openBrowser: boolean): void {
  const opener = createBrowserOpener(env['VALMU_BROWSER_OPENER'] === 'log' ? 'log' : 'system', log);
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    VALMU_WEB_DIR: env['VALMU_WEB_DIR'] || path.join(appDir, 'web'),
    VALMU_STOP_ON_STDIN_END: '1',
  };
  const server = spawn(process.execPath, [serverEntry], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let tray: ChildProcess | undefined;
  let url: string | undefined;
  const stop = (): void => {
    server.stdin?.end();
  };
  createInterface({ input: server.stdout }).on('line', (line) => {
    process.stdout.write(`${line}\n`);
    const event = parseServerLine(line);
    if (event.kind === 'listening' && url === undefined) {
      url = event.url;
      if (openBrowser) opener.open(event.url);
      tray = startTray(event.url, (command) => {
        if (command === 'open' && url) opener.open(url);
        if (command === 'quit') {
          log.info('quit from the tray');
          stop();
        }
      });
    }
  });
  server.stderr?.on('data', (d: Buffer) => process.stderr.write(d));
  server.once('error', (err) => {
    log.error('could not start the server', { error: err.message });
    process.exit(1);
  });
  server.once('exit', (code, signal) => {
    if (tray && tray.exitCode === null) tray.kill();
    log.info('server stopped', { code, signal });
    process.exit(code ?? 1);
  });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, stop);
}

function login(): void {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--background'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  log.info('started in the background', { pid: child.pid });
}

function autostart(action: 'on' | 'off' | 'status'): number {
  if (process.platform !== 'win32') {
    log.error('--autostart is for Windows; on Linux use the systemd user service of the package');
    return 2;
  }
  const dir = startupDir(env);
  const file = path.join(dir, STARTUP_FILE_NAME);
  const current = existsSync(file) ? startupFileTarget(readFileSync(file, 'utf8')) : undefined;
  if (action === 'status') {
    log.info('autostart', { on: existsSync(file), file, packageDir: current ?? null });
    return 0;
  }
  if (action === 'on') {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, startupFileContent(packageDir, VERSION));
    log.info('autostart on', { file, packageDir, replaced: current ?? null });
    return 0;
  }
  const existed = existsSync(file);
  rmSync(file, { force: true });
  log.info('autostart off', { file, removed: existed });
  return 0;
}

async function stopRunning(): Promise<number> {
  const dir = dataDir();
  const result = await acquireInstanceLock(dir);
  if (result.status === 'acquired') {
    await result.lock.release();
    log.info('not running', { dataDir: dir });
    return 1;
  }
  if (result.pid === null) {
    log.error('Valmu is running but did not report its process ID', { dataDir: dir });
    return 3;
  }
  // The server process ends at once; SQLite keeps every committed change (WAL), and the lock goes with the process.
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(result.pid), '/F'], { windowsHide: true });
  else process.kill(result.pid, 'SIGTERM');
  log.info('stopped', { pid: result.pid, dataDir: dir });
  return 0;
}

let mode: LauncherMode;
try {
  mode = parseArgs(process.argv.slice(2));
  trayKind(env, process.platform);
} catch (err) {
  if (err instanceof UsageError) {
    process.stderr.write(`${err.message}\n\n${USAGE}\n`);
    process.exit(2);
  }
  throw err;
}
switch (mode.kind) {
  case 'help':
    process.stdout.write(`${USAGE}\n`);
    break;
  case 'run':
    run(mode.openBrowser);
    break;
  case 'login':
    login();
    break;
  case 'autostart':
    process.exitCode = autostart(mode.action);
    break;
  case 'stop':
    process.exitCode = await stopRunning();
    break;
}
