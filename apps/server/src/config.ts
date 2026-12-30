// Server configuration from environment variables (spec § 3, § 3.2, § 12.8).
import { homedir } from 'node:os';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { DEFAULT_ATTACHMENT_MAX_BYTES } from '@valmu/schema';

export type Env = Readonly<Record<string, string | undefined>>;

export interface ServerConfig {
  /** Directory that holds the instance and workspace databases. */
  dataDir: string;
  /** TCP port; 0 picks a free port. */
  port: number;
  /** Bind address. Always a loopback address in this build. */
  bind: string;
  /** Fixed time for the injected clock (ISO 8601), or undefined for the system clock. */
  fixedClock: string | undefined;
  /** Directory with the built client (`apps/web/dist`), or undefined to serve no client. */
  webDir: string | undefined;
  /** Register the development-only routes under `/api/test` (`VALMU_TEST_ROUTES=1`). */
  testRoutes?: boolean;
  /** How a second start opens the browser, and how a referenced file is opened (T-016): `system`, or the stand-in `log` (`VALMU_BROWSER_OPENER`). */
  browserOpener?: 'system' | 'log';
  /** The largest upload in bytes (`VALMU_ATTACHMENT_MAX_BYTES`, spec § 11: 100 MB by default). */
  attachmentMaxBytes?: number;
  /** T-029: where the backup key is kept: `system` (the platform's keystore) or a test stand-in: `memory`, or `file`, which survives a restart (T-069; development build only) (`VALMU_KEYSTORE`). */
  keystore?: 'system' | 'memory' | 'file';
  /** T-029: the default parent of every backup target (`VALMU_BACKUP_DIR`, default `<data dir>/backups`). */
  backupDir?: string;
  /** T-029: the passphrase file of the `secret-file` keystore (Docker secret, `VALMU_BACKUP_PASSPHRASE_FILE`). */
  backupPassphraseFile?: string;
  /** T-029: the nightly backup and export (`VALMU_SCHEDULE`, `on` by default; the tests set `off`). */
  schedule?: 'on' | 'off';
  /** T-029: test fault of every write to a backup or export target (`VALMU_TEST_BACKUP_FAULT`, development build only). */
  backupFault?: 'enospc' | 'eacces';
  /**
   * T-036: `manual` holds the background hash of the attachment files until a test starts it with
   * `POST /api/test/attachment-hash/start` (`VALMU_TEST_ATTACHMENT_HASH`, development build with
   * `VALMU_TEST_ROUTES=1` only). Default: it starts with the server.
   */
  attachmentHash?: 'auto' | 'manual';
}

/** A configuration the server refuses to start with. `main.ts` prints it and exits with code 2. */
export class ConfigError extends Error {
  override name = 'ConfigError';
}

export const DEFAULT_PORT = 4870;
export const LOOPBACK_ADDRESSES: readonly string[] = ['127.0.0.1', '::1'];

/**
 * The platform's real data directory (spec § 3.2): `%LOCALAPPDATA%\Valmu` on Windows,
 * `$XDG_DATA_HOME/valmu` (default `~/.local/share/valmu`) elsewhere.
 */
export function realDataDirectory(env: Env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  if (platform === 'win32') {
    const base = env['LOCALAPPDATA'] || path.win32.join(home, 'AppData', 'Local');
    return path.win32.join(base, 'Valmu');
  }
  const base = env['XDG_DATA_HOME'] || path.posix.join(home, '.local', 'share');
  return path.posix.join(base, 'valmu');
}

/**
 * The real path of `p`. A path that does not exist yet keeps its missing tail on the real path of its
 * nearest existing ancestor, so that an alias of an ancestor (an 8.3 short name such as `RUNNER~1`, a
 * junction or a symbolic link) is resolved for a new folder too (T-018 L28).
 */
export function canonical(p: string, platform: NodeJS.Platform = process.platform): string {
  let head = path.resolve(p);
  const tail: string[] = [];
  let resolved = head;
  for (;;) {
    try {
      resolved = path.join(realpathSync.native(head), ...tail);
      break;
    } catch {
      const parent = path.dirname(head);
      // No ancestor exists (or none can be read): compare the resolved path.
      if (parent === head) break;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
  resolved = resolved.replace(/[\\/]+$/, '');
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True when `candidate` is `dir` itself or a path inside it. */
export function isSameOrInside(candidate: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
  const c = canonical(candidate, platform);
  const d = canonical(dir, platform);
  return c === d || c.startsWith(d + path.sep) || c.startsWith(`${d}/`);
}

export function resolveConfig(
  env: Env,
  buildKind: 'development' | 'production',
  platform: NodeJS.Platform = process.platform,
): ServerConfig {
  const realDir = realDataDirectory(env, platform);
  const dataDir = path.resolve(env['VALMU_DATA_DIR'] || realDir);

  if (buildKind === 'development' && isSameOrInside(dataDir, realDir, platform) && env['VALMU_ALLOW_REAL_DATA'] !== '1') {
    throw new ConfigError(
      `refusing to start a development build on the real data directory ${realDir} ` +
        `(data directory: ${dataDir}). Set VALMU_DATA_DIR to a temporary directory; ` +
        'see docs/ENVIRONMENT.md.',
    );
  }

  const portText = env['VALMU_PORT'] ?? String(DEFAULT_PORT);
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`VALMU_PORT must be an integer 0-65535, got "${portText}"`);
  }

  const bind = env['VALMU_BIND'] ?? '127.0.0.1';
  if (!LOOPBACK_ADDRESSES.includes(bind)) {
    throw new ConfigError(
      `VALMU_BIND=${bind} is not a loopback address. Binding beyond loopback needs ` +
        'VALMU_AUTH=password (spec § 3), which this build does not have yet.',
    );
  }

  const fixedClock = env['VALMU_CLOCK'] || undefined;
  if (fixedClock !== undefined) {
    if (buildKind === 'production') throw new ConfigError('VALMU_CLOCK is only accepted by a development build');
    if (Number.isNaN(Date.parse(fixedClock))) throw new ConfigError(`VALMU_CLOCK is not an ISO 8601 time: "${fixedClock}"`);
  }

  const webDir = env['VALMU_WEB_DIR'] ? path.resolve(env['VALMU_WEB_DIR']) : undefined;

  const testRoutes = env['VALMU_TEST_ROUTES'] === '1';
  if (testRoutes && buildKind === 'production') throw new ConfigError('VALMU_TEST_ROUTES is only accepted by a development build');

  // Spec § 3: `none` is the single local user. `password` is the login of v0.2 (D-018), not in this build.
  const auth = env['VALMU_AUTH'] || 'none';
  if (auth !== 'none') {
    throw new ConfigError(`VALMU_AUTH must be "none" in this build (the password login comes with v0.2), got "${auth}"`);
  }

  const opener = env['VALMU_BROWSER_OPENER'] || 'system';
  if (opener !== 'system' && opener !== 'log') {
    throw new ConfigError(`VALMU_BROWSER_OPENER must be "system" or "log", got "${opener}"`);
  }
  // Spec § 11: 100 MB per file by default, configurable.
  const maxText = env['VALMU_ATTACHMENT_MAX_BYTES'] || String(DEFAULT_ATTACHMENT_MAX_BYTES);
  const attachmentMaxBytes = Number(maxText);
  if (!/^[0-9]+$/.test(maxText) || !Number.isSafeInteger(attachmentMaxBytes) || attachmentMaxBytes < 1) {
    throw new ConfigError(`VALMU_ATTACHMENT_MAX_BYTES must be a whole number of bytes, at least 1, got "${maxText}"`);
  }
  // T-029: backups. The keystore stand-in `memory` is accepted by a production build too (like the
  // browser opener `log`): the packaged-build test uses it, and it only means "not kept after a restart".
  const keystore = env['VALMU_KEYSTORE'] || 'system';
  if (keystore !== 'system' && keystore !== 'memory' && keystore !== 'file') throw new ConfigError(`VALMU_KEYSTORE must be "system" or "memory", got "${keystore}"`);
  if (keystore === 'file' && buildKind === 'production') throw new ConfigError('VALMU_KEYSTORE=file is only accepted by a development build');
  const backupDir = path.resolve(env['VALMU_BACKUP_DIR'] || path.join(dataDir, 'backups'));
  const backupPassphraseFile = env['VALMU_BACKUP_PASSPHRASE_FILE'] || '/run/secrets/valmu_backup_passphrase';
  const schedule = env['VALMU_SCHEDULE'] || 'on';
  if (schedule !== 'on' && schedule !== 'off') throw new ConfigError(`VALMU_SCHEDULE must be "on" or "off", got "${schedule}"`);
  const fault = env['VALMU_TEST_BACKUP_FAULT'] || undefined;
  if (fault !== undefined) {
    if (buildKind === 'production') throw new ConfigError('VALMU_TEST_BACKUP_FAULT is only accepted by a development build');
    if (fault !== 'enospc' && fault !== 'eacces') throw new ConfigError(`VALMU_TEST_BACKUP_FAULT must be "enospc" or "eacces", got "${fault}"`);
  }
  // T-036: a test may hold the background hash, to see what the start alone found.
  const attachmentHash = env['VALMU_TEST_ATTACHMENT_HASH'] || undefined;
  if (attachmentHash !== undefined) {
    if (attachmentHash !== 'manual') throw new ConfigError(`VALMU_TEST_ATTACHMENT_HASH must be "manual", got "${attachmentHash}"`);
    if (!testRoutes) throw new ConfigError('VALMU_TEST_ATTACHMENT_HASH needs VALMU_TEST_ROUTES=1 (development build only)');
  }
  return {
    dataDir,
    port,
    bind,
    fixedClock,
    webDir,
    testRoutes,
    browserOpener: opener,
    attachmentMaxBytes,
    keystore,
    backupDir,
    backupPassphraseFile,
    schedule,
    ...(fault ? { backupFault: fault } : {}),
    ...(attachmentHash ? { attachmentHash } : {}),
  };
}
