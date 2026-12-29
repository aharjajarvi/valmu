// The launcher of the package (`T-018` O3, spec § 3.2). `start.cmd` runs it with the bundled
// runtime; the package command bundles it into `app/launcher.mjs`.
//
// A plain start runs no server itself (`T-068`, D-103): it starts this launcher again as a detached
// process without a window (--background), prints what that process reports until the server
// listens, opens the browser and exits, so the console window closes. When the background process
// ends first, the start exits with its code and start.cmd keeps the window open. --foreground does
// everything in the one process of the window.
//
// The process that runs Valmu starts the server (`app/server.mjs`) as a child process and shows the
// tray icon when the server listens. A second start is the server's own single-instance rule
// (T-008): the new server finds the lock, opens the browser at the running instance and exits 0,
// and so do its launchers. The tray's "Quit" closes the server's stdin (VALMU_STOP_ON_STDIN_END),
// which stops it cleanly.
//
// Operating-system parts have stand-ins (spec § 12.8): VALMU_BROWSER_OPENER=log (also for the console
// window), VALMU_TRAY=log (tray commands are then read from this process's stdin) and VALMU_STARTUP_DIR.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createBrowserOpener } from '../apps/server/src/browser.ts';
import { VERSION } from '../apps/server/src/build-info.ts';
import { systemClock } from '../apps/server/src/clock.ts';
import { realDataDirectory } from '../apps/server/src/config.ts';
import { acquireInstanceLock } from '../apps/server/src/instance-lock.ts';
import { createLogFileSink, LOG_DIR_NAME, type LogFileSink } from '../apps/server/src/log-files.ts';
import { createLogger, defaultWrite, type LogLevel } from '../apps/server/src/logger.ts';
import {
  type BackgroundMessage,
  type Env,
  failedStartCode,
  lastLines,
  type LauncherMode,
  newestLogFile,
  parseArgs,
  parseServerLine,
  parseTrayCommand,
  STARTUP_FILE_NAME,
  startupDir,
  startupFileContent,
  startupFileTarget,
  type TrayCommand,
  trayKind,
  USAGE,
  UsageError,
} from './launcher-core.ts';

const env: Env = process.env;
const launcherFile = fileURLToPath(import.meta.url);
/** The server's log files, open from the moment the server listens: only then is the data directory ours. */
let logFiles: LogFileSink | undefined;
/** Set in the background process: passes a line to the start that waits for it. */
let report: ((message: BackgroundMessage) => void) | undefined;
const log = createLogger(systemClock, (level: LogLevel, line: string) => {
  if (report) report({ kind: 'line', stream: level === 'info' ? 'stdout' : 'stderr', text: line });
  else defaultWrite(level, line);
  try {
    logFiles?.write(line);
  } catch {
    // A full or removed disk must not stop the launcher.
  }
});
const appDir = path.dirname(launcherFile);
const packageDir = path.dirname(appDir);
const serverEntry = path.join(appDir, 'server.mjs');

function dataDir(): string {
  return path.resolve(env['VALMU_DATA_DIR'] || realDataDirectory(env));
}

function startTray(url: string, onCommand: (c: TrayCommand) => void): ChildProcess | undefined {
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
      '-Url', url, '-Version', VERSION, '-ParentPid', String(process.pid),
      '-StartupFile', path.join(startupDir(env), STARTUP_FILE_NAME), '-StartCmd', path.join(packageDir, 'start.cmd')],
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

const browserOpener = () => createBrowserOpener(env['VALMU_BROWSER_OPENER'] === 'log' ? 'log' : 'system', log);

/** Opens a console window with `--console`. The window is a process of its own; closing it stops nothing. */
function openConsole(): void {
  if (env['VALMU_BROWSER_OPENER'] === 'log') {
    log.info('open console', { opener: 'log' });
    return;
  }
  log.info('open console', { opener: 'system' });
  // This process has no console. "start" gives the new process one.
  const child = spawn(path.join(env['SystemRoot'] || 'C:\\Windows', 'System32', 'cmd.exe'),
    ['/d', '/s', '/c', `"start "Valmu console" "${process.execPath}" "${launcherFile}" --console"`],
    { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
  child.once('error', (err) => log.warn('could not open the console', { error: err.message }));
}

/** Prints the end of the newest log file, then every new line, also across the change of file at midnight. */
function followLog(): void {
  const dir = path.join(dataDir(), LOG_DIR_NAME);
  process.stdout.write(`Valmu log: ${dir}\nClosing this window does not stop Valmu.\n\n`);
  let file: string | undefined;
  let offset = 0;
  const readNew = (): void => {
    if (file === undefined) return;
    const fd = openSync(path.join(dir, file), 'r');
    try {
      const buffer = Buffer.alloc(64 * 1024);
      for (let n = readSync(fd, buffer, 0, buffer.length, offset); n > 0; n = readSync(fd, buffer, 0, buffer.length, offset)) {
        process.stdout.write(Buffer.from(buffer.subarray(0, n)));
        offset += n;
      }
    } finally {
      closeSync(fd);
    }
  };
  const poll = (): void => {
    try {
      const newest = existsSync(dir) ? newestLogFile(readdirSync(dir)) : undefined;
      if (file === undefined && newest !== undefined) {
        file = newest;
        const size = statSync(path.join(dir, file)).size;
        const start = Math.max(0, size - 256 * 1024);
        const bytes = readFileSync(path.join(dir, file)).subarray(start, size);
        process.stdout.write(lastLines(bytes.toString('utf8'), 200));
        offset = size;
      }
      readNew();
      if (newest !== undefined && newest !== file) {
        file = newest;
        offset = 0;
        readNew();
      }
    } catch (err) {
      // The file can be removed by the 14-day rule or be busy for a moment; the next poll tries again.
      if (!['ENOENT', 'EBUSY', 'EPERM'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      if (file !== undefined && !existsSync(path.join(dir, file))) file = undefined;
    }
  };
  poll();
  setInterval(poll, 500);
}

/** A plain start: starts the background process and waits until it runs or has failed. */
function start(): void {
  process.stdout.write('Starting Valmu. This window closes when it runs.\n');
  const child = spawn(process.execPath, [launcherFile, '--background'], {
    detached: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
    env: process.env,
  });
  let ready = false;
  child.on('message', (message: BackgroundMessage) => {
    if (message.kind === 'line') {
      process[message.stream].write(`${message.text}\n`);
      return;
    }
    if (message.kind === 'end') return;
    ready = true;
    browserOpener().open(message.url);
    child.disconnect();
    child.unref();
  });
  child.once('error', (err) => {
    log.error('could not start the background process', { error: err.message });
    process.exitCode = failedStartCode(null);
  });
  child.once('exit', (code) => {
    if (!ready) process.exitCode = code === 0 ? 0 : failedStartCode(code);
  });
}

function run(background: boolean): void {
  const opener = browserOpener();
  if (background) {
    // Nobody waits after --login, or when the window of the start was closed: then the lines go only to the log files.
    report = (message) => {
      if (process.connected) process.send?.(message, undefined, undefined, () => undefined);
    };
  }
  const pass = (stream: 'stdout' | 'stderr', text: string): void => {
    if (report) report({ kind: 'line', stream, text });
    else process[stream].write(`${text}\n`);
  };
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
    pass('stdout', line);
    const event = parseServerLine(line);
    if (event.kind === 'listening' && url === undefined) {
      url = event.url;
      try {
        logFiles = createLogFileSink(dataDir(), systemClock);
      } catch (err) {
        log.warn('the launcher cannot write to the log files', { code: (err as NodeJS.ErrnoException).code ?? null });
      }
      if (!background) opener.open(event.url);
      tray = startTray(event.url, (command) => {
        if (command === 'open' && url) opener.open(url);
        if (command === 'console') openConsole();
        if (command === 'autostart on' || command === 'autostart off') {
          try {
            autostart(command === 'autostart on' ? 'on' : 'off');
          } catch (err) {
            log.warn('could not change start at login', { code: (err as NodeJS.ErrnoException).code ?? null });
          }
        }
        if (command === 'quit') {
          log.info('quit from the tray');
          stop();
        }
      });
      report?.({ kind: 'ready', url: event.url });
    }
  });
  createInterface({ input: server.stderr }).on('line', (line) => {
    pass('stderr', line);
    // The server writes its own log lines to the files. A crash report comes only here; its message can
    // quote user content, so only the stack frames are kept (spec § 11, as errorFields does).
    if (/^\s+at /.test(line)) log.error('server crash', { frame: line.trim() });
  });
  server.once('error', (err) => {
    log.error('could not start the server', { error: err.message });
    process.exit(1);
  });
  let ended = false;
  const end = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (ended) return;
    ended = true;
    if (tray && tray.exitCode === null) tray.kill();
    log.info('server stopped', { code, signal });
    logFiles?.close();
    if (background && process.connected) {
      // The callback of the last message comes after every earlier one was sent.
      process.send?.({ kind: 'end' } satisfies BackgroundMessage, undefined, undefined, () => process.exit(code ?? 1));
    } else {
      process.exit(code ?? 1);
    }
  };
  // "close" comes after the last output line. A process that inherited the pipes can hold it back.
  server.once('close', end);
  server.once('exit', (code, signal) => setTimeout(() => end(code, signal), 2000));
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, stop);
}

function login(): void {
  const child = spawn(process.execPath, [launcherFile, '--background'], {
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
  case 'start':
    start();
    break;
  case 'foreground':
    run(false);
    break;
  case 'background':
    run(true);
    break;
  case 'console':
    followLog();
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
