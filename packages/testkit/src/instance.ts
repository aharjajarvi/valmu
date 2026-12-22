// Isolated instance (spec § 12.8): a temporary data directory, a free port, seed data and an
// injected clock. Used by the API tests, the end-to-end fixtures and the dev command.
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, type WriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { TOKEN_FILE, TOKEN_HEADER } from '@valmu/schema';
import { seedDataDirectory } from './seed.ts';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const SERVER_ENTRY = path.join(REPO_ROOT, 'apps', 'server', 'src', 'main.ts');
export const WEB_DIST = path.join(REPO_ROOT, 'apps', 'web', 'dist');

/** The fixed time every isolated instance starts with unless a test sets another. */
export const DEFAULT_TEST_CLOCK = '2026-01-15T09:00:00.000Z';
export const DEFAULT_SEED = 1;

/**
 * The environment variable of the test process that names a server bundle built for the current
 * test run (`buildServerBundle`, T-038). Set by the API suite's global setup; when it is unset,
 * `spawnServer` starts the server sources with `tsx`. `cleanEnv` removes it from a server's
 * environment, as every `VALMU_` variable.
 */
export const SERVER_BUNDLE_ENV = 'VALMU_TEST_SERVER_BUNDLE';

/**
 * Milliseconds to wait for a server's "listening" line when a test sets no `startTimeoutMs`.
 * Measured on 2026-11-14 (T-038): a start takes about 1.4 s on the development PC from the sources
 * and about 0.4 s from a bundle, seed included; the limit is for a loaded CI runner. D-097: 3 times
 * the earlier 20 s.
 */
export const DEFAULT_START_TIMEOUT_MS = 60_000;

export interface InstanceOptions {
  /** Fixed clock time (ISO 8601), or null for the system clock. Default {@link DEFAULT_TEST_CLOCK}. */
  clock?: string | null;
  /** Name prefix of the temporary data directory in the system temp folder. Default `valmu-test-`. */
  prefix?: string;
  /** Called with every server output line as it arrives. */
  onLine?: (line: LogLine) => void;
  /** Seed for the seed generator. Default {@link DEFAULT_SEED}. */
  seed?: number;
  /** Number of seeded workspaces, 1 to 5 (`seedDataDirectory`). Default 2. */
  workspaces?: number;
  /** Start on an empty data directory, without seed data: the first start of a new install. */
  empty?: boolean;
  /** Serve the built client from this directory. Default: no client. */
  webDir?: string;
  /** Write every server output line to this file as well. */
  logFile?: string;
  /** Extra environment variables for the server process. */
  env?: Record<string, string>;
  /** Milliseconds to wait for the "listening" line. Default {@link DEFAULT_START_TIMEOUT_MS}. */
  startTimeoutMs?: number;
  /** Called with the seeded data directory before the server starts; tests use it to damage data. */
  beforeStart?: (dataDir: string) => void;
  /**
   * Start on this existing data directory (a restart) instead of a new one: it is not seeded, and
   * neither `stop()` nor a failed start removes it. The caller removes it.
   */
  dataDir?: string;
}

export interface LogLine {
  stream: 'stdout' | 'stderr';
  text: string;
}

export interface IsolatedInstance {
  url: string;
  port: number;
  dataDir: string;
  /** The per-install token the server created in the data directory (`T-008`). */
  token: string;
  /**
   * `fetch` against the instance with the token header set: `api('/api/events')`. A token
   * header in `init` replaces it; plain `fetch` sends none.
   */
  api(urlPath: string, init?: RequestInit): Promise<Response>;
  /** Every line the server wrote, in order. */
  log: LogLine[];
  process: ChildProcess;
  stop(): Promise<void>;
}

/**
 * Environment for a child server process: the parent's environment without any VALMU_ variable,
 * so a variable set in the agent's shell (for example VALMU_ALLOW_REAL_DATA) never leaks into a test.
 * FORCE_COLOR and NO_COLOR are dropped too: test runners set them, and Node then prints a
 * warning to stderr, which the fixtures count as a server error.
 */
export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (upper.startsWith('VALMU_') || upper === 'FORCE_COLOR' || upper === 'NO_COLOR') continue;
    env[key] = value;
  }
  // A test never opens a real browser: a second start only logs the URL (spec § 12.8 stand-ins).
  // T-029: never the real keystore (the in-memory stand-in), and no nightly job on its own: a test
  // runs the scheduler through `POST /api/test/schedule/tick`, from the injected clock.
  return { ...env, VALMU_BROWSER_OPENER: 'log', VALMU_KEYSTORE: 'memory', VALMU_SCHEDULE: 'off', ...extra };
}

/**
 * The arguments of `node` that start the server: the bundle of the current test run when
 * {@link SERVER_BUNDLE_ENV} names one, else the server source with `--import tsx` (no build step).
 */
export function serverArgs(): string[] {
  const bundle = process.env[SERVER_BUNDLE_ENV];
  if (!bundle) return ['--import', 'tsx', SERVER_ENTRY];
  if (!existsSync(bundle)) throw new Error(`${SERVER_BUNDLE_ENV} names a missing server bundle: ${bundle}`);
  return [bundle];
}

/** Starts the server: from the test run's bundle, or the source with `node --import tsx` (`serverArgs`). */
export function spawnServer(env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(process.execPath, serverArgs(), {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

/** True when a server log line is an error: an `error` level JSON line or any non-JSON stderr text. */
export function isErrorLine(line: LogLine): boolean {
  try {
    const parsed = JSON.parse(line.text) as { level?: unknown };
    return parsed.level === 'error';
  } catch {
    return line.stream === 'stderr' && line.text.trim() !== '';
  }
}

/**
 * Seeded data directories of this process, one per seed, clock and workspace count (T-038). The seed
 * is deterministic for a fixed clock, so a copy of a seeded directory is the same as a new seed
 * (packages/testkit/test/template.test.ts); copying takes about 10 ms, seeding about 250 ms. Each
 * template is removed when the process exits.
 */
const templates = new Map<string, string>();
let templateCleanup = false;

/**
 * Copies a seeded template into `dataDir`, file by file (not `fs.cpSync`, which mangles `åäö` names on
 * Windows; T-007). The update logs (`update.log`, spec § 12.1) name each database by its absolute
 * path; in the copy they name the copy's own files, as a new seed in `dataDir` would.
 */
function copyTemplate(template: string, dataDir: string): void {
  // The paths as they appear inside a JSON string (`\` on Windows).
  const from = JSON.stringify(template).slice(1, -1);
  const to = JSON.stringify(dataDir).slice(1, -1);
  const copy = (source: string, target: string): void => {
    mkdirSync(target, { recursive: true });
    for (const e of readdirSync(source, { withFileTypes: true })) {
      const s = path.join(source, e.name);
      const t = path.join(target, e.name);
      if (e.isDirectory()) copy(s, t);
      else if (e.name === 'update.log') writeFileSync(t, readFileSync(s, 'utf8').split(from).join(to));
      else copyFileSync(s, t);
    }
  };
  copy(template, dataDir);
}

/**
 * Writes the seed data into `dataDir`, an empty directory: a copy of this process's template for
 * the same options, made on first use. With the system clock the seed is not repeatable, so it is
 * seeded directly.
 */
export function seedFromTemplate(dataDir: string, options: { seed: number; clock: string; workspaces?: number }): void {
  if (options.clock === 'system') {
    seedDataDirectory(dataDir, options);
    return;
  }
  const key = JSON.stringify([options.seed, options.clock, options.workspaces ?? 2]);
  let template = templates.get(key);
  if (!template) {
    const made = mkdtempSync(path.join(tmpdir(), 'valmu-template-'));
    try {
      seedDataDirectory(made, options);
    } catch (err) {
      rmSync(made, { recursive: true, force: true });
      throw err;
    }
    template = made;
    templates.set(key, template);
    if (!templateCleanup) {
      templateCleanup = true;
      process.once('exit', () => {
        for (const dir of templates.values()) rmSync(dir, { recursive: true, force: true });
      });
    }
  }
  copyTemplate(template, dataDir);
}

export async function startIsolatedInstance(options: InstanceOptions = {}): Promise<IsolatedInstance> {
  const ownsDataDir = options.dataDir === undefined;
  const dataDir = options.dataDir ?? mkdtempSync(path.join(tmpdir(), options.prefix ?? 'valmu-test-'));
  const seed = options.seed ?? DEFAULT_SEED;
  const clock = options.clock === undefined ? DEFAULT_TEST_CLOCK : options.clock;
  if (ownsDataDir && !options.empty) {
    seedFromTemplate(dataDir, { seed, clock: clock ?? 'system', ...(options.workspaces ? { workspaces: options.workspaces } : {}) });
  }
  options.beforeStart?.(dataDir);

  const env = cleanEnv({
    VALMU_DATA_DIR: dataDir,
    VALMU_PORT: '0',
    VALMU_BIND: '127.0.0.1',
    ...(clock ? { VALMU_CLOCK: clock } : {}),
    ...(options.webDir ? { VALMU_WEB_DIR: options.webDir } : {}),
    ...options.env,
  });
  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const child = spawnServer(env);
  const log: LogLine[] = [];
  const file: WriteStream | undefined = options.logFile ? createWriteStream(options.logFile) : undefined;
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));

  const listening = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`server did not report "listening" within ${startTimeoutMs} ms`)),
      startTimeoutMs,
    );
    const onLine = (stream: LogLine['stream']) => (text: string) => {
      log.push({ stream, text });
      file?.write(`[${stream}] ${text}\n`);
      options.onLine?.({ stream, text });
      try {
        const parsed = JSON.parse(text) as { msg?: unknown; url?: unknown };
        if (parsed.msg === 'listening' && typeof parsed.url === 'string') {
          clearTimeout(timer);
          resolve(parsed.url);
        }
      } catch {
        // Not JSON; kept in the log.
      }
    };
    if (child.stdout) createInterface({ input: child.stdout }).on('line', onLine('stdout'));
    if (child.stderr) createInterface({ input: child.stderr }).on('line', onLine('stderr'));
    void exited.then((code) => {
      clearTimeout(timer);
      reject(new Error(`server exited with code ${code} before listening:\n${log.map((l) => l.text).join('\n')}`));
    });
  });
  let url: string;
  try {
    url = await listening;
  } catch (err) {
    if (child.exitCode === null) {
      child.kill();
      await exited;
    }
    await new Promise<void>((resolve) => (file ? file.end(resolve) : resolve()));
    if (ownsDataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    throw err;
  }

  const token = readFileSync(path.join(dataDir, TOKEN_FILE), 'utf8').trim();
  let stopped = false;
  return {
    url,
    port: Number(new URL(url).port),
    dataDir,
    token,
    api: (urlPath, init = {}) => {
      const headers = new Headers(init.headers);
      if (!headers.has(TOKEN_HEADER)) headers.set(TOKEN_HEADER, token);
      return fetch(new URL(urlPath, url), { ...init, headers });
    },
    log,
    process: child,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      if (child.exitCode === null) {
        child.kill();
        await exited;
      }
      await new Promise<void>((resolve) => (file ? file.end(resolve) : resolve()));
      if (ownsDataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
