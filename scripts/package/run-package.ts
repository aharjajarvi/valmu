// Starts and stops a built package the way a user does, for tests that drive the packaged app
// (T-018 O10, T-032 F15): the package is copied to a new temporary folder (trap T3 of T-018) and
// started with its own launcher (`start.cmd` on Windows, `start.sh` on Linux) in an environment built
// from nothing (trap T2), with its own data directory and port 0 (trap T4). The browser opener and the
// tray are the launcher's log stand-ins, and the backup key is the in-memory stand-in, as in the
// packaged-build test (scripts/package-test.ts). Nothing here sets VALMU_CLOCK or VALMU_TEST_ROUTES:
// the package refuses both.
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hostTarget, PACKAGE_DIR, packageName } from './names.ts';

const win = process.platform === 'win32';
const sysRoot = process.env['SystemRoot'] || 'C:\\Windows';
const comspec = path.join(sysRoot, 'System32', 'cmd.exe');

/** One line of the package's output. */
export interface PackageLogLine {
  stream: 'stdout' | 'stderr';
  text: string;
}

export interface RunningPackage {
  /** `http://127.0.0.1:<port>/`. */
  url: string;
  dataDir: string;
  /** Every output line of this start, stdout and stderr. */
  log: PackageLogLine[];
  /** A request to the package's API with the install token of the client page, as the browser sends it. */
  api: (apiPath: string, init?: RequestInit) => Promise<Response>;
  /** Stops it as a user does: the tray's "quit" on Windows, SIGTERM on Linux; resolves with the exit code. */
  stop: () => Promise<number | null>;
}

export interface PackageCopy {
  /** The copied package folder. */
  dir: string;
  /** The temporary folder with the copy, the data directories and the home of the clean environment. */
  work: string;
  start: (dataDir: string) => Promise<RunningPackage>;
  /** Kills every process this copy started that still runs, and removes the temporary folder. */
  remove: () => void;
}

/** The environment of a start: built from nothing, never filtered from the caller's. */
function cleanEnv(work: string, dataDir: string): Record<string, string> {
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
  return {
    ...base,
    VALMU_NO_PAUSE: '1',
    VALMU_BROWSER_OPENER: 'log',
    VALMU_TRAY: 'log',
    VALMU_KEYSTORE: 'memory',
    VALMU_PORT: '0',
    VALMU_DATA_DIR: dataDir,
  };
}

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (win) spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGKILL');
}

/** Copies the built package of this machine (`npm run package`) into a new temporary folder. */
export function copyPackage(): PackageCopy {
  const built = path.join(PACKAGE_DIR, packageName(hostTarget()));
  if (!existsSync(built)) throw new Error(`missing ${built}; run npm run package first`);
  const work = mkdtempSync(path.join(os.tmpdir(), 'valmu-pkgaccept-'));
  const dir = path.join(work, 'pkg');
  const cwd = path.join(work, 'cwd');
  cpSync(built, dir, { recursive: true });
  mkdirSync(cwd);
  const children: ChildProcess[] = [];

  const start = async (dataDir: string): Promise<RunningPackage> => {
    const env = cleanEnv(work, dataDir);
    const child = win
      ? spawn(comspec, ['/d', '/s', '/c', `""${path.join(dir, 'start.cmd')}" --foreground"`], { env, cwd, windowsVerbatimArguments: true, stdio: ['pipe', 'pipe', 'pipe'] })
      : spawn(path.join(dir, 'start.sh'), [], { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    children.push(child);
    const log: PackageLogLine[] = [];
    const partial = { stdout: '', stderr: '' };
    const listeners = new Set<() => void>();
    for (const stream of ['stdout', 'stderr'] as const) {
      child[stream]?.on('data', (d: Buffer) => {
        const lines = (partial[stream] + d.toString('utf8')).split(/\r?\n/);
        partial[stream] = lines.pop() ?? '';
        for (const text of lines) if (text.trim() !== '') log.push({ stream, text });
        for (const l of listeners) l();
      });
    }
    const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
    const url = await new Promise<string>((resolve, reject) => {
      const check = () => {
        for (const line of log) {
          const m = /"msg":"listening","url":"(http:\/\/127\.0\.0\.1:\d+\/)"/.exec(line.text);
          if (m) {
            listeners.delete(check);
            clearTimeout(timer);
            resolve(m[1] as string);
            return;
          }
        }
      };
      const timer = setTimeout(() => {
        listeners.delete(check);
        reject(new Error(`the package did not listen within 60 s; output:\n${log.map((l) => l.text).join('\n')}`));
      }, 60_000);
      listeners.add(check);
      void exited.then((code) => reject(new Error(`the package exited with ${code} before it listened; output:\n${log.map((l) => l.text).join('\n')}`)));
      check();
    });
    let token: string | null = null;
    const api = async (apiPath: string, init: RequestInit = {}): Promise<Response> => {
      if (token === null) {
        token = /<meta name="valmu-token" content="([^"]+)"/.exec(await (await fetch(url)).text())?.[1] ?? '';
        if (token === '') throw new Error('the client page has no install token');
      }
      return fetch(new URL(apiPath.replace(/^\//, ''), url), { ...init, headers: { 'content-type': 'application/json', 'x-valmu-token': token, ...init.headers } });
    };
    const stop = async (): Promise<number | null> => {
      if (win) child.stdin?.write('quit\n');
      else child.kill('SIGTERM');
      const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 30_000))]);
      if (code === 'timeout') {
        killTree(child);
        throw new Error(`the package did not stop within 30 s; output:\n${log.map((l) => l.text).join('\n')}`);
      }
      return code;
    };
    return { url, dataDir, log, api, stop };
  };

  return {
    dir,
    work,
    start,
    remove: () => {
      for (const c of children) killTree(c);
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    },
  };
}

/** True for a log line of level `error`, or any text on stderr that is not a JSON log line. */
export function isPackageErrorLine(line: PackageLogLine): boolean {
  try {
    return (JSON.parse(line.text) as { level?: unknown }).level === 'error';
  } catch {
    return line.stream === 'stderr';
  }
}
