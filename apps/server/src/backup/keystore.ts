// Where the backup keys are kept (task T-029, spec § 3.3 "The key is kept in the OS keystore (Windows
// Credential Manager, libsecret; a secret in Docker)", § 12.8 "the keystore ... sit[s] behind
// interfaces. Tests use ... an in-memory keystore"; T-069, `D-104`).
//
// | Kind          | Platform        | What is kept, and where                                                     |
// |---------------|-----------------|------------------------------------------------------------------------------|
// | `dpapi`       | Windows         | The master keys, encrypted with DPAPI for the current Windows user (scope   |
// |               |                 | CurrentUser), in `<data dir>/backup-key.dpapi`. Windows PowerShell 5.1 and  |
// |               |                 | `ProtectedData` of .NET, both part of Windows: no compiled helper (D-034)    |
// | `secret-file` | Docker, Linux   | Nothing is written: the passphrase is read from a file the operator         |
// |               |                 | provides (a Docker secret, default `/run/secrets/valmu_backup_passphrase`)  |
// | `libsecret`   | Linux desktop   | The master keys in the user's keyring of the desktop session (GNOME Keyring,|
// |               |                 | KWallet), through `secret-tool` of libsecret-tools (T-018 O12): no npm      |
// |               |                 | dependency and no compiled helper. The keys go on standard input only       |
// | `key-file`    | Linux           | "Remember on this computer" (T-069): the master keys, not encrypted, in     |
// |               |                 | `<data dir>/backup-key.local` with mode 0600. Never the passphrase          |
// | `session`     | All             | The keys in this process's memory only, until the server stops ("Ask after  |
// |               |                 | every start"). Also where the KeyManager (key.ts) keeps them while the      |
// |               |                 | keyring cannot be used                                                       |
// | `memory`      | Tests           | The stand-in: the keys in memory; a new process starts empty                 |
//
// A store holds a list: the key in use, then the keys of earlier passphrases, which still open old
// backups. It is stored as one value, the 32-byte keys one after another, so a store written before
// T-069 is a list of one, and one write replaces the whole list. A key is told by its key check.
//
// A keyring that cannot be used throws `KeystoreError` with a reason; key.ts then keeps the keys in
// memory and tries again later. The keys never go to a log, a URL, the database or a command line.
import { spawn } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type KeystoreKind = 'dpapi' | 'secret-file' | 'libsecret' | 'key-file' | 'session' | 'memory';

/**
 * Why the keyring cannot be used: `secret-tool` is missing; there is no desktop session or no keyring
 * program in it; the keyring is locked; it did not answer (an unlock window nobody answers); or
 * anything else.
 */
export type KeystoreProblem = 'no-tool' | 'no-session' | 'locked' | 'no-answer' | 'failed';

export class KeystoreError extends Error {
  readonly problem: KeystoreProblem;
  /** `message` is for the log: what was run and its answer; never a key. (No parameter property: Node.js alone runs this file, scripts/keystore-smoke.ts.) */
  constructor(problem: KeystoreProblem, message: string) {
    super(message);
    this.problem = problem;
    this.name = 'KeystoreError';
  }
}

export interface Keystore {
  readonly kind: KeystoreKind;
  /** True when `save` keeps the keys after a restart. */
  readonly persistent: boolean;
  /** True when the key comes from outside (a secret file): the app neither creates nor saves it. */
  readonly external: boolean;
  /** The stored master keys, the one in use first; empty when there are none. */
  load(): Promise<Buffer[]>;
  /** Replaces the stored list. */
  save(keys: readonly Buffer[]): Promise<void>;
  clear(): Promise<void>;
  /** Moves stored data that cannot be read out of the way of a `save`; it is not deleted. */
  setAside?(): void;
  /** `secret-file` only: the passphrase of the file. */
  passphrase?(): string | null;
}

const KEY_LENGTH = 32;

/** The stored form of a list of keys. */
function encodeKeys(keys: readonly Buffer[]): string {
  return Buffer.concat([...keys]).toString('base64');
}

/** The keys of a stored value, or null when it is not one. */
function decodeKeys(text: string): Buffer[] | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64');
  if (bytes.length === 0 || bytes.length % KEY_LENGTH !== 0) return null;
  return Array.from({ length: bytes.length / KEY_LENGTH }, (_, i) => Buffer.from(bytes.subarray(i * KEY_LENGTH, (i + 1) * KEY_LENGTH)));
}

/** Renames `file` to the first free `<file>.unreadable[-n]`. */
function setFileAside(file: string): void {
  if (!existsSync(file)) return;
  let aside = `${file}.unreadable`;
  for (let n = 2; existsSync(aside); n++) aside = `${file}.unreadable-${n}`;
  renameSync(file, aside);
}

/** The test stand-in, and the `session` store ("Ask after every start"). */
export function memoryKeystore(kind: 'memory' | 'session' = 'memory'): Keystore {
  let stored: Buffer[] = [];
  return {
    kind,
    persistent: false,
    external: false,
    load: async () => stored.map((k) => Buffer.from(k)),
    save: async (keys) => {
      stored = keys.map((k) => Buffer.from(k));
    },
    clear: async () => {
      for (const k of stored) k.fill(0);
      stored = [];
    },
  };
}

/** The key file of "Remember on this computer", in the data directory. */
export const LOCAL_KEY_FILE = 'backup-key.local';

/**
 * "Remember on this computer" (T-069, `D-104`): the derived keys in a file that only the user can read.
 * It is not encrypted; neither is the live database beside it. The file is made with mode 0600 before
 * a key is in it, and a mode that was opened up later is closed again at the next read.
 */
export function localFileKeystore(dataDir: string): Keystore {
  const file = path.join(dataDir, LOCAL_KEY_FILE);
  return {
    kind: 'key-file',
    persistent: true,
    external: false,
    load: async () => {
      if (!existsSync(file)) return [];
      if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
      const keys = decodeKeys(readFileSync(file, 'utf8').trim());
      if (!keys) throw new Error('the key file cannot be read');
      return keys;
    },
    save: async (keys) => {
      const temp = `${file}.tmp`;
      rmSync(temp, { force: true });
      writeFileSync(temp, `${encodeKeys(keys)}\n`, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temp, file);
    },
    clear: async () => {
      rmSync(`${file}.tmp`, { force: true });
      rmSync(file, { force: true });
    },
    setAside: () => setFileAside(file),
  };
}

/** A Docker secret or another file that holds the passphrase. Read-only. */
export function secretFileKeystore(file: string): Keystore {
  return {
    kind: 'secret-file',
    persistent: true,
    external: true,
    load: async () => [],
    save: async () => undefined,
    clear: async () => undefined,
    passphrase: () => {
      try {
        const text = readFileSync(file, 'utf8').trim();
        return text === '' ? null : text;
      } catch {
        return null;
      }
    },
  };
}

/** Runs Windows PowerShell with a script and standard input; replaceable in unit tests. */
export type PowerShellRunner = (script: string, stdin: string) => Promise<string>;

/** `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, by its full path (the package's PATH may not have it). */
export function windowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env['SystemRoot'] || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export const runPowerShell: PowerShellRunner = (script, stdin) =>
  new Promise((resolve, reject) => {
    // The script is fixed text with no secret; the secret travels on standard input only.
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn(windowsPowerShell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      err += d.toString('utf8');
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      // stderr can name the .NET exception; it never holds the input.
      if (code === 0) resolve(out.trim());
      else reject(new Error(`powershell exited with code ${code}: ${err.split(/\r?\n/)[0] ?? ''}`));
    });
    child.stdin.end(stdin);
  });

const DPAPI_ENTROPY = 'valmu-backup-key-v1';

/** The PowerShell script that protects (`Protect`) or unprotects (`Unprotect`) base64 from standard input. */
export function dpapiScript(direction: 'Protect' | 'Unprotect'): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$in = [Console]::In.ReadToEnd().Trim()',
    '$bytes = [Convert]::FromBase64String($in)',
    `$entropy = [Text.Encoding]::UTF8.GetBytes('${DPAPI_ENTROPY}')`,
    `$out = [Security.Cryptography.ProtectedData]::${direction}($bytes, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ');
}

/** The file of the DPAPI-protected key in the data directory. */
export const DPAPI_KEY_FILE = 'backup-key.dpapi';

/** Windows: the key protected by DPAPI for the current user, in a file of the data directory. */
export function dpapiKeystore(dataDir: string, run: PowerShellRunner = runPowerShell): Keystore {
  const file = path.join(dataDir, DPAPI_KEY_FILE);
  return {
    kind: 'dpapi',
    persistent: true,
    external: false,
    load: async () => {
      if (!existsSync(file)) return [];
      const blob = readFileSync(file, 'utf8').trim();
      const keys = decodeKeys(await run(dpapiScript('Unprotect'), blob));
      if (!keys) throw new Error('DPAPI returned no key');
      return keys;
    },
    save: async (keys) => {
      const blob = await run(dpapiScript('Protect'), encodeKeys(keys));
      if (!/^[A-Za-z0-9+/=]{40,}$/.test(blob)) throw new Error('DPAPI returned no protected key');
      const temp = `${file}.tmp`;
      writeFileSync(temp, `${blob}\n`, { flag: 'w' });
      renameSync(temp, file);
    },
    clear: async () => {
      rmSync(file, { force: true });
    },
    setAside: () => setFileAside(file),
  };
}

// --- libsecret (Linux desktop, T-018 O12) ------------------------------------------------------

/** The answer of one `secret-tool` run. `error` is set when the program could not be started or did not answer. */
export interface SecretToolResult {
  code: number | null;
  stdout: string;
  /** The first non-empty line of standard error; `secret-tool` never echoes its standard input there. */
  stderr: string;
  error?: string;
}

/** Runs `secret-tool` with arguments and standard input; replaceable in unit tests. */
export type SecretToolRunner = (args: readonly string[], stdin: string) => Promise<SecretToolResult>;

/** A `secret-tool` run that has not answered after this long counts as "no keyring" (an unlock prompt nobody answers). */
export const SECRET_TOOL_TIMEOUT_MS = 30_000;

const NO_ANSWER = 'no answer';

/** Runs the `secret-tool` at `file`. Never rejects: a start failure (`ENOENT`) or a timeout is in `error`. */
export function secretToolRunner(file: string, timeoutMs = SECRET_TOOL_TIMEOUT_MS): SecretToolRunner {
  return (args, stdin) =>
    new Promise((resolve) => {
      let out = '';
      let err = '';
      let settled = false;
      // `LC_ALL=C`: the messages that tell the reason (`secretToolProblem`) are the untranslated ones.
      const child = spawn(file, [...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, LC_ALL: 'C' } });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        done({ code: null, stdout: '', stderr: '', error: `${NO_ANSWER} within ${timeoutMs} ms` });
      }, timeoutMs);
      function done(r: SecretToolResult): void {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(r);
      }
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      child.stderr.on('data', (d: Buffer) => {
        err += d.toString('utf8');
      });
      child.once('error', (e: NodeJS.ErrnoException) => done({ code: null, stdout: '', stderr: '', error: e.code ?? e.message }));
      // `close`, not `exit`: the pipes are read to the end (T-018 L27).
      child.once('close', (code) => done({ code, stdout: out, stderr: err.split(/\r?\n/).find((l) => l.trim() !== '') ?? '' }));
      child.stdin.on('error', () => undefined);
      child.stdin.end(stdin);
    });
}

/** The full path of `name` in the folders of `PATH`, or null. Only an executable file counts. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  for (const dir of (env['PATH'] ?? '').split(path.delimiter)) {
    if (dir === '') continue;
    const file = path.join(dir, name);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

/** The attributes of the backup key's item in the keyring: one item per data directory. Not secret. */
export function libsecretAttributes(dataDir: string): string[] {
  return ['application', 'valmu', 'kind', 'backup-master-key', 'data-dir', path.resolve(dataDir)];
}

/** The reason of a failed `secret-tool` run. The messages are those of the real program (T-018 L74, T-069 L3). */
export function secretToolProblem(r: SecretToolResult): KeystoreProblem {
  if (r.error !== undefined) return r.error === 'ENOENT' || r.error === 'EACCES' ? 'no-tool' : r.error.startsWith(NO_ANSWER) ? 'no-answer' : 'failed';
  if (/autolaunch D-Bus|Could not connect|not provided by any \.service files/i.test(r.stderr)) return 'no-session';
  if (/\blocked\b/i.test(r.stderr)) return 'locked';
  return 'failed';
}

/**
 * The user's keyring through `secret-tool` (`store`, `lookup`, `clear`). Every failure to reach the
 * keyring throws `KeystoreError`; nothing is remembered between calls, so the next call tries again.
 * `find` gives the program, or null while it is not installed; it is asked at each call.
 *
 * `secret-tool lookup` exits 1 with no message when there is no item, and also when the item is in a
 * locked keyring whose unlock window was not answered (T-069 L3). `search` tells the two apart: it
 * lists an item of a locked keyring, and opens no window. An item that is not a list of keys is not
 * this app's: no key.
 */
export function libsecretKeystore(dataDir: string, find: () => SecretToolRunner | null): Keystore {
  const attributes = libsecretAttributes(dataDir);
  const label = `Valmu backup key (${path.resolve(dataDir)})`;
  const run: SecretToolRunner = async (args, stdin) => {
    const tool = find();
    return tool ? tool(args, stdin) : { code: null, stdout: '', stderr: '', error: 'ENOENT' };
  };
  const fail = (what: string, r: SecretToolResult): never => {
    throw new KeystoreError(secretToolProblem(r), `secret-tool ${what}: ${r.error ?? `exit ${r.code}${r.stderr ? `: ${r.stderr}` : ''}`}`);
  };
  /** True when the run says "no such item"; throws for any other failure. */
  const noItem = (what: string, r: SecretToolResult): boolean => {
    if (r.error === undefined && r.code === 0) return false;
    if (r.error === undefined && r.code === 1 && r.stderr === '') return true;
    return fail(what, r);
  };
  const assertNotLocked = async (): Promise<void> => {
    const r = await run(['search', '--all', ...attributes], '');
    if (r.error !== undefined) fail('search', r);
    if (r.stdout.trim() !== '') throw new KeystoreError('locked', 'secret-tool lookup: the item is in a locked keyring');
  };
  return {
    kind: 'libsecret',
    persistent: true,
    external: false,
    load: async () => {
      const r = await run(['lookup', ...attributes], '');
      if (noItem('lookup', r)) {
        await assertNotLocked();
        return [];
      }
      return decodeKeys(r.stdout.trim()) ?? [];
    },
    save: async (keys) => {
      const r = await run(['store', `--label=${label}`, ...attributes], encodeKeys(keys));
      if (r.error !== undefined || r.code !== 0) fail('store', r);
    },
    clear: async () => {
      if (noItem('clear', await run(['clear', ...attributes], ''))) await assertNotLocked();
    },
  };
}

export interface KeystoreConfig {
  /** `system` (the platform's store), `memory` (the test stand-in) or `file` (tests: `backup-key.local` as the system's store, so a restart keeps the keys). */
  keystore: 'system' | 'memory' | 'file';
  dataDir: string;
  /** The passphrase file of `secret-file` (Docker secret). */
  passphraseFile: string;
  platform?: NodeJS.Platform;
  /** Finds `secret-tool` (default: the folders of `PATH`); replaceable in unit tests. */
  findSecretTool?: () => string | null;
  /** Makes the runner of the `secret-tool` found; replaceable in unit tests. */
  secretTool?: (file: string) => SecretToolRunner;
}

/**
 * The keystore of this platform (the table above). Not Windows: the passphrase file when it exists
 * (Docker), else the keyring through `secret-tool`, which may be installed later.
 */
export function createKeystore(config: KeystoreConfig): Keystore {
  if (config.keystore === 'memory') return memoryKeystore('memory');
  if (config.keystore === 'file') return localFileKeystore(config.dataDir);
  const platform = config.platform ?? process.platform;
  if (platform === 'win32') return dpapiKeystore(config.dataDir);
  if (existsSync(config.passphraseFile)) return secretFileKeystore(config.passphraseFile);
  const find = config.findSecretTool ?? (() => findOnPath('secret-tool'));
  const makeRunner = config.secretTool ?? secretToolRunner;
  return libsecretKeystore(config.dataDir, () => {
    const tool = find();
    return tool ? makeRunner(tool) : null;
  });
}

/** The store of "Remember on this computer", where it is offered: not on Windows, which has DPAPI. */
export function createLocalKeystore(config: Pick<KeystoreConfig, 'dataDir' | 'keystore' | 'platform'>): Keystore | null {
  return (config.platform ?? process.platform) === 'win32' || config.keystore === 'file' ? null : localFileKeystore(config.dataDir);
}
