// The pure parts of the launcher (`T-018` O3): arguments, the start-at-login file, the tray kind
// and the reading of the server's log lines. The process code is in launcher.ts.
import path from 'node:path';

export type LauncherMode =
  | { kind: 'run'; openBrowser: boolean }
  | { kind: 'login' }
  | { kind: 'autostart'; action: 'on' | 'off' | 'status' }
  | { kind: 'stop' }
  | { kind: 'help' };

export class UsageError extends Error {
  override name = 'UsageError';
}

export const USAGE = `Usage: start.cmd [option]
  (no option)            Start Valmu and open it in the browser. A second start opens the running one.
  --login                Start Valmu in the background without opening the browser (used at login).
  --autostart on|off|status
                         Add, remove or show the start-at-login entry of this folder.
  --stop                 Stop the running Valmu of the data directory.
  --help                 Show this text.`;

export function parseArgs(argv: readonly string[]): LauncherMode {
  const [first, second, ...rest] = argv;
  if (first === undefined) return { kind: 'run', openBrowser: true };
  const extra = (n: number): void => {
    if (argv.length > n) throw new UsageError(`unexpected argument "${argv[n]}"`);
  };
  switch (first) {
    case '--login':
      extra(1);
      return { kind: 'login' };
    case '--background':
      // Internal: the detached process that --login starts.
      extra(1);
      return { kind: 'run', openBrowser: false };
    case '--autostart':
      if (second !== 'on' && second !== 'off' && second !== 'status') throw new UsageError('--autostart needs on, off or status');
      if (rest.length) throw new UsageError(`unexpected argument "${rest[0]}"`);
      return { kind: 'autostart', action: second };
    case '--stop':
      extra(1);
      return { kind: 'stop' };
    case '--help':
    case '-h':
    case '/?':
      return { kind: 'help' };
    default:
      throw new UsageError(`unknown option "${first}"`);
  }
}

export type Env = Readonly<Record<string, string | undefined>>;

/** The file that starts Valmu at login. */
export const STARTUP_FILE_NAME = 'Valmu.cmd';

/**
 * The folder whose files Windows runs at login: the user's Startup folder. `VALMU_STARTUP_DIR`
 * replaces it; the tests always set it, so no test writes the real folder.
 */
export function startupDir(env: Env): string {
  const override = env['VALMU_STARTUP_DIR'];
  if (override) return path.resolve(override);
  const appData = env['APPDATA'];
  if (!appData) throw new Error('APPDATA is not set; cannot find the Startup folder');
  return path.win32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

/** The content of the start-at-login file for the package at `packageDir`. Windows line endings. */
export function startupFileContent(packageDir: string, version: string): string {
  const startCmd = path.win32.join(packageDir, 'start.cmd');
  return [
    '@echo off',
    `rem Starts Valmu ${version} at login. Written by "start.cmd --autostart on" in ${packageDir}.`,
    'rem Remove it with "start.cmd --autostart off", or delete this file.',
    // "start" runs a .cmd file with "cmd /k", which leaves its window open; "cmd /c" closes it.
    `start "" /min cmd /c ""${startCmd}" --login"`,
    '',
  ].join('\r\n');
}

/** The package folder that a start-at-login file points at, or undefined. */
export function startupFileTarget(content: string): string | undefined {
  // The second form is the file written before the "cmd /c" fix; it is still recognised and replaced.
  const m =
    /^start "" \/min cmd \/c ""(.+)\\start\.cmd" --login"\r?$/m.exec(content) ??
    /^start "" \/min "(.+)\\start\.cmd" --login\r?$/m.exec(content);
  return m?.[1];
}

export type TrayKind = 'system' | 'log' | 'none';

/** `VALMU_TRAY`: `system` (the real tray icon, Windows only), `log` (the test stand-in) or `none`. */
export function trayKind(env: Env, platform: NodeJS.Platform): TrayKind {
  const value = env['VALMU_TRAY'] || (platform === 'win32' ? 'system' : 'none');
  if (value !== 'system' && value !== 'log' && value !== 'none') throw new UsageError(`VALMU_TRAY must be system, log or none, got "${value}"`);
  if (value === 'system' && platform !== 'win32') return 'none';
  return value;
}

export type ServerEvent = { kind: 'listening'; url: string } | { kind: 'already-running'; url: string } | { kind: 'other' };

/** Reads one stdout line of the server. */
export function parseServerLine(line: string): ServerEvent {
  try {
    const value = JSON.parse(line) as { msg?: unknown; url?: unknown };
    if (typeof value.url === 'string') {
      if (value.msg === 'listening') return { kind: 'listening', url: value.url };
      if (value.msg === 'already running') return { kind: 'already-running', url: value.url };
    }
  } catch {
    // Not a log line.
  }
  return { kind: 'other' };
}

/** A tray command, one per line on the tray's stdout (or, for the `log` stand-in, on the launcher's stdin). */
export function parseTrayCommand(line: string): 'open' | 'quit' | undefined {
  const word = line.trim().toLowerCase();
  return word === 'open' || word === 'quit' ? word : undefined;
}
