// Server entry point. Reads its configuration from VALMU_* environment variables
// (see docs/ENVIRONMENT.md). Prints one JSON line `{"msg":"listening","url":...}` when ready.
//
// Start order (spec § 3.3): take the exclusive lock on the data directory before anything in it
// is opened or written. A second start on the same data directory opens nothing: it prints
// `{"msg":"already running","url":...}`, opens the browser at that URL and exits with code 0.
// Database code (`T-004`) opens the databases only after the lock is held.
//
// T-039: the restart that applies a restore of the instance database (staged by the first-start
// screen) happens inside this process, the same way in every run mode (`npm run dev` and the tests,
// the package's launcher, Docker): the server closes with its databases, then starts again on the
// same port, so the page, the launcher and the URL that a second start is told stay valid. The
// instance lock is held the whole time: no other process can start on the data directory in
// between, and there is never a second server. When the new start fails, the process exits with
// code 2 and the operating system releases the lock; the next start applies the restore, and the
// first-start screen goes on from the step it reached.
import { mkdirSync } from 'node:fs';
import { createBrowserOpener } from './browser.ts';
import { BUILD_KIND } from './build-info.ts';
import { fixedClock, systemClock } from './clock.ts';
import { ConfigError, resolveConfig, type ServerConfig } from './config.ts';
import { MigrationError } from './db/index.ts';
import { acquireInstanceLock } from './instance-lock.ts';
import { createLogFileSink } from './log-files.ts';
import { createLogger, defaultWrite, teeWrite } from './logger.ts';
import { type RunningServer, startServer } from './server.ts';

/** Exit code when another process holds the lock but did not say its URL. */
const EXIT_HELD_NO_URL = 3;

const bootLogger = createLogger(systemClock);
let config: ServerConfig;
try {
  config = resolveConfig(process.env, BUILD_KIND);
} catch (err) {
  if (err instanceof ConfigError) {
    bootLogger.error('refusing to start', { reason: err.message });
    process.exit(2);
  }
  throw err;
}

const clock = config.fixedClock ? fixedClock(config.fixedClock) : systemClock;
mkdirSync(config.dataDir, { recursive: true });
const lockResult = await acquireInstanceLock(config.dataDir);
if (lockResult.status === 'held') {
  // Nothing of the data directory is opened here, and nothing is written to it.
  if (lockResult.url === null) {
    bootLogger.error('another process holds the data directory but did not report its URL', {
      dataDir: config.dataDir,
      pid: lockResult.pid,
    });
    process.exit(EXIT_HELD_NO_URL);
  }
  bootLogger.info('already running', { url: lockResult.url, pid: lockResult.pid, dataDir: config.dataDir });
  createBrowserOpener(config.browserOpener ?? 'system', bootLogger).open(lockResult.url);
  process.exit(0);
}
const lock = lockResult.lock;

const logFiles = createLogFileSink(config.dataDir, clock);
const logger = createLogger(clock, teeWrite(defaultWrite, (_level, line) => logFiles.write(line)));

/** Ends the process after a start that must not go on; the operating system releases the lock with it. */
function refuse(err: unknown): never {
  if (err instanceof MigrationError || err instanceof ConfigError) {
    logger.error('refusing to start', { reason: err.message, code: err instanceof MigrationError ? err.code : 'config' });
    logFiles.close();
    process.exit(2);
  }
  throw err;
}

const hooks = { restart: (): void => void restart() };
let server: RunningServer;
try {
  // Opens and migrates the databases (T-004); only now, with the lock held.
  server = await startServer(config, logger, hooks);
} catch (err) {
  refuse(err);
}
lock.setUrl(server.url);
logger.info('listening', { url: server.url, port: server.port, dataDir: config.dataDir, build: BUILD_KIND });

/** Starts again on `port`, which the closed server may keep for a moment. */
async function startOnPort(port: number): Promise<RunningServer> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await startServer({ ...config, port }, logger, hooks);
    } catch (err) {
      const inUse = typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'EADDRINUSE';
      if (!inUse || attempt >= 50) throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

let restarting: Promise<void> | undefined;
let stopping = false;

/** T-039: closes the server and starts it again on the same port, with the lock held (see the header). */
function restart(): Promise<void> {
  if (stopping) return Promise.resolve();
  restarting ??= (async () => {
    const port = server.port;
    logger.info('restarting', { reason: 'restore of the instance database', port, pid: process.pid });
    await server.close();
    try {
      server = await startOnPort(port);
    } catch (err) {
      const fatal = err instanceof MigrationError || err instanceof ConfigError ? err : new ConfigError(`the restart failed: ${(err as Error).message}`);
      refuse(fatal);
    }
    lock.setUrl(server.url);
    logger.info('listening', { url: server.url, port: server.port, dataDir: config.dataDir, build: BUILD_KIND });
  })().finally(() => {
    restarting = undefined;
  });
  return restarting;
}

const shutdown = (): void => {
  if (stopping) return;
  stopping = true;
  // A restart under way finishes first, so the server that is closed is the one that runs.
  void (restarting ?? Promise.resolve())
    .then(() => server.close())
    .then(() => lock.release())
    .finally(() => {
      logFiles.close();
      process.exit(0);
    });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// The launcher of the package (`T-018`) runs the server as a child process and stops it by closing
// its stdin, because Windows cannot send SIGTERM to another process. The server also stops when the
// launcher ends, so no server is left without its launcher.
if (process.env['VALMU_STOP_ON_STDIN_END'] === '1') {
  process.stdin.on('end', shutdown);
  process.stdin.on('error', shutdown);
  process.stdin.resume();
}
