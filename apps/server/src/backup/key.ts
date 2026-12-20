// The backup key of the instance (task T-029, spec § 3.3): one master key per install, derived from
// a passphrase; the passphrase is shown once, when the key is set up, to be kept in a password
// manager; the key itself is kept by the keystore (keystore.ts). `backup-key.json` in the data
// directory holds what is not secret: the KDF parameters and salt, the key check, and when the user
// confirmed that the passphrase is stored. A restore asks for the passphrase when the keystore has
// no key, or when a file was written with another key.
//
// Rules of the passphrase:
// - No backup is written until the user confirmed "I have stored it" (`confirm`): a key whose
//   passphrase nobody kept would make backups that only this machine can read. Until then the key
//   may be set up again (the unconfirmed one is replaced; no backup used it).
// - Every check of a passphrase (unlock, restore) runs the KDF, also when no key is set up, and a
//   failure answers `wrong-passphrase` with one message, after the same added delay: the answer
//   tells "wrong" and nothing else. At most `PASSPHRASE_ATTEMPTS` failures per
//   `PASSPHRASE_WINDOW_MS` (by the injected clock); then `too-many-attempts` until the window ends.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ApiError } from '../api/errors.ts';
import { type BackupHeader, deriveMasterKey, generatePassphrase, type KdfParams, keyCheckOf, keyMatches, newKdfParams } from './format.ts';
import type { Keystore, KeystoreKind } from './keystore.ts';

export const KEY_META_FILE = 'backup-key.json';
/** Failed passphrase checks allowed per window. */
export const PASSPHRASE_ATTEMPTS = 5;
export const PASSPHRASE_WINDOW_MS = 15 * 60 * 1000;
/** Added to every failed passphrase check. */
export const PASSPHRASE_FAILURE_DELAY_MS = 750;
/** The one message of a wrong passphrase, whatever the reason. */
export const WRONG_PASSPHRASE = 'the passphrase does not fit';

export interface KeyMeta {
  version: 1;
  kdf: KdfParams;
  keyCheck: string;
  createdAt: string;
  /** When the user confirmed that the passphrase is stored; null until then. */
  confirmedAt?: string | null;
}

export interface KeyStatus {
  /** True when the install has a backup key (its metadata exists). */
  configured: boolean;
  /** True when the user confirmed that the passphrase is stored (or it came from a secret file). */
  confirmed: boolean;
  /** True when backups can be written now (the key is in memory or in the keystore). */
  available: boolean;
  keystore: KeystoreKind;
  /** True when the keystore keeps the key after a restart. */
  persistent: boolean;
  /** True when the passphrase comes from a secret file (Docker): it is not generated or shown. */
  external: boolean;
  createdAt: string | null;
}

export class KeyManager {
  private cached: Buffer | null = null;
  private readonly metaFile: string;
  private failures: number[] = [];

  constructor(
    dataDir: string,
    private readonly keystore: Keystore,
    private readonly now: () => Date,
    private readonly failureDelayMs = PASSPHRASE_FAILURE_DELAY_MS,
  ) {
    this.metaFile = path.join(dataDir, KEY_META_FILE);
  }

  meta(): KeyMeta | null {
    if (!existsSync(this.metaFile)) return null;
    try {
      const m = JSON.parse(readFileSync(this.metaFile, 'utf8')) as KeyMeta;
      return m.version === 1 && typeof m.keyCheck === 'string' ? m : null;
    } catch {
      return null;
    }
  }

  private writeMeta(meta: KeyMeta): void {
    const temp = `${this.metaFile}.tmp`;
    writeFileSync(temp, `${JSON.stringify(meta, null, 2)}\n`);
    renameSync(temp, this.metaFile);
  }

  private confirmedMeta(meta: KeyMeta | null): boolean {
    return meta !== null && (this.keystore.external || typeof meta.confirmedAt === 'string');
  }

  async status(): Promise<KeyStatus> {
    const meta = this.meta();
    const key = meta ? await this.key().catch(() => null) : null;
    return {
      configured: meta !== null,
      confirmed: this.confirmedMeta(meta),
      available: key !== null,
      keystore: this.keystore.kind,
      persistent: this.keystore.persistent,
      external: this.keystore.external,
      createdAt: meta?.createdAt ?? null,
    };
  }

  /**
   * Sets up the key: a new passphrase (or the secret file's), its master key into the keystore and
   * the metadata file. Returns the passphrase to show once, or null when it came from a secret file.
   * Refused while a confirmed key exists; an unconfirmed one is replaced.
   */
  async setUp(): Promise<{ passphrase: string | null }> {
    if (this.confirmedMeta(this.meta())) throw new ApiError('backup-key-exists', 'the backup key is set up already');
    const fromFile = this.keystore.external ? (this.keystore.passphrase?.() ?? null) : null;
    if (this.keystore.external && !fromFile) throw new ApiError('backup-key-missing', 'the passphrase file of the backup key is empty or cannot be read');
    const passphrase = fromFile ?? generatePassphrase();
    const kdf = newKdfParams();
    const key = await deriveMasterKey(passphrase, kdf);
    await this.keystore.save(key);
    this.writeMeta({ version: 1, kdf, keyCheck: keyCheckOf(key), createdAt: this.now().toISOString(), confirmedAt: fromFile ? this.now().toISOString() : null });
    this.cached = key;
    return { passphrase: fromFile ? null : passphrase };
  }

  /** The user says the passphrase shown once is stored: from now on backups are written. */
  confirm(): void {
    const meta = this.meta();
    if (!meta) throw new ApiError('backup-key-missing', 'the backup key is not set up');
    if (!meta.confirmedAt) this.writeMeta({ ...meta, confirmedAt: this.now().toISOString() });
  }

  /** Refuses while too many passphrases failed within the window. */
  private checkAttempts(): void {
    const now = this.now().getTime();
    this.failures = this.failures.filter((t) => now - t < PASSPHRASE_WINDOW_MS);
    if (this.failures.length >= PASSPHRASE_ATTEMPTS) throw new ApiError('too-many-attempts', 'too many wrong passphrases; try again later');
  }

  /** A failed check: counted, delayed, and answered with the one message. */
  private async failed(): Promise<never> {
    this.failures.push(this.now().getTime());
    await new Promise((r) => setTimeout(r, this.failureDelayMs));
    throw new ApiError('wrong-passphrase', WRONG_PASSPHRASE);
  }

  /**
   * Puts the key of `passphrase` into the keystore after a restart without one (spec § 3.3 "Restore
   * asks for it"). With no key set up the KDF still runs (with fresh parameters), so the answer and
   * its time do not tell a missing key from a wrong passphrase.
   */
  async unlock(passphrase: string): Promise<void> {
    this.checkAttempts();
    const meta = this.meta();
    const key = await deriveMasterKey(passphrase, meta?.kdf ?? newKdfParams());
    if (!meta || !keyMatches(key, meta.keyCheck)) return this.failed();
    this.failures = [];
    await this.keystore.save(key);
    this.cached = key;
  }

  /**
   * Sets up the key from the passphrase that restored a backup set (task T-039 O5): the master key of
   * that set, with its KDF parameters and salt (`kdf`) and its key check, as read from the backup's
   * unencrypted header. `backup-key.json` then holds the same `kdf` and key check as the backups, so
   * new backups are written with the same master key and one passphrase opens old and new files.
   * The passphrase counts as confirmed: the user has just typed it.
   *
   * A wrong passphrase has the attempt limit, the delay and the one answer of `unlock`. Refused with
   * `backup-key-exists` while a confirmed key of another master key is set up (an unconfirmed one is
   * replaced, as by `setUp`), and with `backup-key-file-differs` when the install's passphrase file
   * (an external keystore) gives another key. The key goes to the keystore first and the metadata
   * file second; when the metadata cannot be written, the keystore is cleared again.
   */
  async adopt(passphrase: string, kdf: KdfParams, keyCheck: string): Promise<void> {
    this.checkAttempts();
    const key = await deriveMasterKey(passphrase, kdf);
    if (!keyMatches(key, keyCheck)) return this.failed();
    this.failures = [];
    const before = this.meta();
    if (before && this.confirmedMeta(before) && before.keyCheck !== keyCheck) throw new ApiError('backup-key-exists', 'another backup key is set up already');
    if (this.keystore.external) {
      const fromFile = this.keystore.passphrase?.() ?? null;
      if (!fromFile || !keyMatches(await deriveMasterKey(fromFile, kdf), keyCheck)) {
        throw new ApiError('backup-key-file-differs', 'the passphrase file of the install holds another passphrase than the backups');
      }
    } else {
      await this.keystore.save(key);
    }
    const now = this.now().toISOString();
    try {
      this.writeMeta(
        before?.keyCheck === keyCheck
          ? { ...before, confirmedAt: before.confirmedAt ?? now }
          : { version: 1, kdf: { name: kdf.name, log2N: kdf.log2N, r: kdf.r, p: kdf.p, salt: kdf.salt }, keyCheck, createdAt: now, confirmedAt: now },
      );
    } catch (err) {
      if (!this.keystore.external && before?.keyCheck !== keyCheck) await this.keystore.clear().catch(() => undefined);
      throw err;
    }
    this.cached = key;
  }

  /** The master key, from memory or the keystore; null when neither has it. */
  async key(): Promise<Buffer | null> {
    if (this.cached) return this.cached;
    const meta = this.meta();
    if (!meta) return null;
    let key: Buffer | null = null;
    if (this.keystore.external) {
      const passphrase = this.keystore.passphrase?.() ?? null;
      key = passphrase ? await deriveMasterKey(passphrase, meta.kdf) : null;
    } else {
      key = await this.keystore.load();
    }
    if (!key || !keyMatches(key, meta.keyCheck)) return null;
    this.cached = key;
    return key;
  }

  /** The key for writing a backup, with its KDF parameters; refused when the key is not set up, not confirmed or not available. */
  async writingKey(): Promise<{ key: Buffer; kdf: KdfParams }> {
    const meta = this.meta();
    if (!meta) throw new ApiError('backup-key-missing', 'backup encryption is not set up: set up the backup key first');
    if (!this.confirmedMeta(meta)) throw new ApiError('backup-key-unconfirmed', 'confirm that the passphrase is stored before the first backup');
    const key = await this.key();
    if (!key) throw new ApiError('passphrase-needed', 'the backup key is not in the keystore: enter the passphrase');
    return { key, kdf: meta.kdf };
  }

  /**
   * The key for reading a file: the install's key when the file was written with it; else the
   * passphrase, checked against the file's own key check (with the attempt limit). Without either,
   * `passphrase-needed`.
   */
  async readingKey(header: BackupHeader, passphrase: string | undefined): Promise<Buffer> {
    if (passphrase !== undefined && passphrase !== '') {
      this.checkAttempts();
      const key = await deriveMasterKey(passphrase, header.kdf);
      if (!keyMatches(key, header.keyCheck)) return this.failed();
      this.failures = [];
      return key;
    }
    const own = await this.key();
    if (own && keyMatches(own, header.keyCheck)) return own;
    throw new ApiError('passphrase-needed', 'this backup needs its passphrase');
  }
}
