// Where the backup key is kept (task T-029, spec § 3.3 "The key is kept in the OS keystore (Windows
// Credential Manager, libsecret; a secret in Docker)", § 12.8 "the keystore ... sit[s] behind
// interfaces. Tests use ... an in-memory keystore").
//
// | Kind          | Platform        | What is kept, and where                                                     |
// |---------------|-----------------|------------------------------------------------------------------------------|
// | `dpapi`       | Windows         | The master key, encrypted with DPAPI for the current Windows user (scope    |
// |               |                 | CurrentUser), in `<data dir>/backup-key.dpapi`. Windows PowerShell 5.1 and  |
// |               |                 | `ProtectedData` of .NET, both part of Windows: no compiled helper (D-034)    |
// | `secret-file` | Docker, Linux   | Nothing is written: the passphrase is read from a file the operator         |
// |               |                 | provides (a Docker secret, default `/run/secrets/valmu_backup_passphrase`)  |
// | `libsecret`   | Linux desktop   | The master key in the user's keyring of the desktop session (GNOME Keyring, |
// |               |                 | KWallet), through `secret-tool` of libsecret-tools (T-018 O12): no npm      |
// |               |                 | dependency and no compiled helper. The key goes on standard input only      |
// | `session`     | Linux without   | The key in this process's memory only, until the server stops. Also what   |
// |               | `secret-tool`   | `libsecret` falls back to when `secret-tool` is missing or cannot reach a   |
// |               |                 | keyring (no D-Bus session, a locked keyring, no answer)                     |
// | `memory`      | Tests           | The stand-in: the key in memory; a new process starts empty                  |
//
// The key never goes to a log, a URL, the database or a command line.
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type KeystoreKind = 'dpapi' | 'secret-file' | 'libsecret' | 'session' | 'memory';

export interface Keystore {
  readonly kind: KeystoreKind;
  /** True when `save` keeps the key after a restart. */
  readonly persistent: boolean;
  /** True when the key comes from outside (a secret file): the app neither creates nor saves it. */
  readonly external: boolean;
  /** The stored master key, or null when there is none. */
  load(): Promise<Buffer | null>;
  save(key: Buffer): Promise<void>;
  clear(): Promise<void>;
  /** `secret-file` only: the passphrase of the file. */
  passphrase?(): string | null;
}

/** The test stand-in, and the `session` store of a platform without a keystore. */
export function memoryKeystore(kind: 'memory' | 'session' = 'memory'): Keystore {
  let key: Buffer | null = null;
  return {
    kind,
    persistent: false,
    external: false,
    load: async () => (key ? Buffer.from(key) : null),
    save: async (k) => {
      key = Buffer.from(k);
    },
    clear: async () => {
      key?.fill(0);
      key = null;
    },
  };
}

/** A Docker secret or another file that holds the passphrase. Read-only. */
export function secretFileKeystore(file: string): Keystore {
  return {
    kind: 'secret-file',
    persistent: true,
    external: true,
    load: async () => null,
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
      if (!existsSync(file)) return null;
      const blob = readFileSync(file, 'utf8').trim();
      return Buffer.from(await run(dpapiScript('Unprotect'), blob), 'base64');
    },
    save: async (key) => {
      const blob = await run(dpapiScript('Protect'), key.toString('base64'));
      if (!/^[A-Za-z0-9+/=]{40,}$/.test(blob)) throw new Error('DPAPI returned no protected key');
      const temp = `${file}.tmp`;
      writeFileSync(temp, `${blob}\n`, { flag: 'w' });
      renameSync(temp, file);
    },
    clear: async () => {
      rmSync(file, { force: true });
    },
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

/** Runs the `secret-tool` at `file`. Never rejects: a start failure (`ENOENT`) or a timeout is in `error`. */
export function secretToolRunner(file: string, timeoutMs = SECRET_TOOL_TIMEOUT_MS): SecretToolRunner {
  return (args, stdin) =>
    new Promise((resolve) => {
      let out = '';
      let err = '';
      let settled = false;
      const child = spawn(file, [...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        done({ code: null, stdout: '', stderr: '', error: `no answer within ${timeoutMs} ms` });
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

/** Told why the libsecret store fell back to the session store; the reason never holds the key. */
export type FallbackReporter = (reason: string) => void;

/**
 * The user's keyring through `secret-tool` (`store`, `lookup`, `clear`), with the session store as
 * the fallback. The first run that shows the keyring cannot be used (the program cannot be started,
 * it fails with a message: no D-Bus session, a locked keyring; or it does not answer) switches this
 * store to `session` for the life of the process: the key is then kept in memory until the stop,
 * as on a Linux machine without `secret-tool`, and the status screen says so. A key being saved at
 * the switch is kept in memory, so it is not lost.
 *
 * `secret-tool lookup` exits 1 with no message when there is no item, and `clear` the same when
 * there was nothing to remove (probe in T-018 L74); those are not failures.
 */
export function libsecretKeystore(dataDir: string, run: SecretToolRunner, onFallback: FallbackReporter = () => undefined): Keystore {
  const attributes = libsecretAttributes(dataDir);
  const label = `Valmu backup key (${path.resolve(dataDir)})`;
  let fallback: Keystore | null = null;
  const fallBack = (what: string, r: SecretToolResult): Keystore => {
    if (!fallback) {
      fallback = memoryKeystore('session');
      onFallback(`secret-tool ${what}: ${r.error ?? `exit ${r.code}${r.stderr ? `: ${r.stderr}` : ''}`}`);
    }
    return fallback;
  };
  const unusable = (r: SecretToolResult, noItemIsOk: boolean): boolean =>
    r.error !== undefined || (r.code !== 0 && !(noItemIsOk && r.code === 1 && r.stderr === ''));
  return {
    get kind(): KeystoreKind {
      return fallback ? fallback.kind : 'libsecret';
    },
    get persistent(): boolean {
      return fallback === null;
    },
    external: false,
    load: async () => {
      if (fallback) return fallback.load();
      const r = await run(['lookup', ...attributes], '');
      if (unusable(r, true)) return fallBack('lookup', r).load();
      if (r.code !== 0) return null;
      // Anything but the base64 text of a 32-byte key is not this app's item: no key.
      const text = r.stdout.trim();
      return /^[A-Za-z0-9+/]{43}=$/.test(text) ? Buffer.from(text, 'base64') : null;
    },
    save: async (key) => {
      if (fallback) return fallback.save(key);
      const r = await run(['store', `--label=${label}`, ...attributes], key.toString('base64'));
      if (unusable(r, false)) await fallBack('store', r).save(key);
    },
    clear: async () => {
      if (fallback) return fallback.clear();
      const r = await run(['clear', ...attributes], '');
      if (unusable(r, true)) await fallBack('clear', r).clear();
    },
  };
}

export interface KeystoreConfig {
  /** `system` (the platform's store) or `memory` (the test stand-in). */
  keystore: 'system' | 'memory';
  dataDir: string;
  /** The passphrase file of `secret-file` (Docker secret). */
  passphraseFile: string;
  platform?: NodeJS.Platform;
  /** Finds `secret-tool` (default: the folders of `PATH`); replaceable in unit tests. */
  findSecretTool?: () => string | null;
  /** Makes the runner of the `secret-tool` found; replaceable in unit tests. */
  secretTool?: (file: string) => SecretToolRunner;
  /** Told once when the libsecret store falls back to the session store (the server logs a warning). */
  onFallback?: FallbackReporter;
}

/**
 * The keystore of this platform (the table above). Not Windows: the passphrase file when it exists
 * (Docker), else the keyring through `secret-tool` when it is on the `PATH`, else the session store.
 */
export function createKeystore(config: KeystoreConfig): Keystore {
  if (config.keystore === 'memory') return memoryKeystore('memory');
  const platform = config.platform ?? process.platform;
  if (platform === 'win32') return dpapiKeystore(config.dataDir);
  if (existsSync(config.passphraseFile)) return secretFileKeystore(config.passphraseFile);
  const tool = (config.findSecretTool ?? (() => findOnPath('secret-tool')))();
  if (tool) return libsecretKeystore(config.dataDir, (config.secretTool ?? secretToolRunner)(tool), config.onFallback);
  return memoryKeystore('session');
}
