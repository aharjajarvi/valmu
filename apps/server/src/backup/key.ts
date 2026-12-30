// The backup keys of the instance (task T-029, spec § 3.3; T-069, `D-104`): one master key in use per
// install, derived from a passphrase, and the keys of its earlier passphrases, which still open old
// backups. The keys are kept by a keystore (keystore.ts). `backup-key.json` in the data directory
// holds what is not secret: the KDF parameters and salt, the key check, when the user confirmed that
// the passphrase is stored, where the user chose to keep the keys, and the parameters of the earlier keys.
//
// Rules of the passphrase:
// - No backup is written until the user confirmed "I have stored it" (`confirm`): a key whose
//   passphrase nobody kept would make backups that only this machine can read. Until then the key
//   may be set up again (the unconfirmed one is replaced; no backup used it). A passphrase the user
//   typed as their own counts as confirmed.
// - A new passphrase of the user's own has a minimum (`newPassphraseProblem`). An existing one, one of
//   a restored backup and one of a passphrase file are not refused.
// - A generated passphrase of a change or a reset is used from its confirmation on; until then the
//   key in use stays, and so do the nightly backups. A stop forgets a change that was not confirmed.
// - Every check of a passphrase (unlock, check, change, restore) runs the KDF, also when no key is set
//   up, and a failure answers `wrong-passphrase` with one message, after the same added delay: the
//   answer tells "wrong" and nothing else. At most `PASSPHRASE_ATTEMPTS` failures per
//   `PASSPHRASE_WINDOW_MS` (by the injected clock); then `too-many-attempts` until the window ends.
//
// Rules of the keystore:
// - The order of a change is: the new key into the keystore beside the old ones, then `backup-key.json`
//   by a rename. The key in use is the one `backup-key.json` names, so a stop at any step leaves the
//   old key or the new one in use.
// - A keyring that cannot be used (`KeystoreError`) loses nothing: the keys stay in memory, and they go
//   into the keyring at the next attempt that works. An attempt is made when the key is first needed, before a
//   backup (`writingKey`), with a typed passphrase and on "Try again" (`retry`). Reading the status
//   again makes no attempt, so a locked keyring does not open its unlock window again and again.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type KeyStatus, type KeyStorage, newPassphraseProblem } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import { type BackupHeader, deriveMasterKey, generatePassphrase, type KdfParams, keyCheckOf, keyMatches, newKdfParams } from './format.ts';
import { type Keystore, KeystoreError, type KeystoreProblem, memoryKeystore } from './keystore.ts';

export const KEY_META_FILE = 'backup-key.json';
/** Failed passphrase checks allowed per window. */
export const PASSPHRASE_ATTEMPTS = 5;
export const PASSPHRASE_WINDOW_MS = 15 * 60 * 1000;
/** Added to every failed passphrase check. */
export const PASSPHRASE_FAILURE_DELAY_MS = 750;
/** The one message of a wrong passphrase, whatever the reason. */
export const WRONG_PASSPHRASE = 'the passphrase does not fit';
/** The least time between two attempts at the keyring that nobody asked for (one night backs up several databases). */
export const KEYRING_RETRY_MS = 10 * 60 * 1000;
/** How long the status waits for the first attempt; an unlock window may be open for longer. */
const STATUS_WAIT_MS = 2000;

/** What a passphrase is checked against: the parameters that derive its key, and the key's check. */
export interface KeyParams {
  kdf: KdfParams;
  keyCheck: string;
}

export interface KeyMeta extends KeyParams {
  version: 1;
  createdAt: string;
  /** When the user confirmed that the passphrase is stored; null until then. */
  confirmedAt?: string | null;
  /** Where the user chose to keep the keys; absent: the system's store. */
  storage?: Exclude<KeyStorage, 'system'>;
  /** The keys used before, newest first. Not secret; the keys themselves are in the keystore. */
  previous?: (KeyParams & { replacedAt: string })[];
}

export interface KeyManagerOptions {
  /** The store of "Remember on this computer"; null or absent where it is not offered. */
  localStore?: Keystore | null;
  /** Told when an attempt at the keystore fails for a new reason. The message never holds a key. */
  onProblem?: (problem: KeystoreProblem, message: string) => void;
  /** Told when an attempt changed what the status shows. */
  onChange?: () => void;
}

const without = (keys: readonly Buffer[], checks: readonly string[]): Buffer[] => keys.filter((k) => !checks.includes(keyCheckOf(k)));
/** `a`, then the keys of `b` that `a` lacks. */
const merge = (a: readonly Buffer[], b: readonly Buffer[]): Buffer[] => [...a, ...without(b, a.map(keyCheckOf))];
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class KeyManager {
  /** The keys in memory: the one in use and the earlier ones. */
  private held: Buffer[] = [];
  /** Why the last attempt at the keystore failed; null after one that worked and before the first. */
  private problem: KeystoreProblem | null = null;
  /** True when that was a keyring that may work later. */
  private keyringDown = false;
  private lastAttempt: number | null = null;
  /** A generated passphrase of a change or reset that waits for its confirmation. */
  private pending: { id: string; key: Buffer; kdf: KdfParams } | null = null;
  /** The passphrase file as last read: a digest of its text, and whether it gives the key in use. */
  private file: { digest: string; keyCheck: string; fits: boolean } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly metaFile: string;
  private readonly sessionStore = memoryKeystore('session');
  private failures: number[] = [];

  constructor(
    dataDir: string,
    private readonly system: Keystore,
    private readonly now: () => Date,
    private readonly failureDelayMs = PASSPHRASE_FAILURE_DELAY_MS,
    private readonly options: KeyManagerOptions = {},
  ) {
    this.metaFile = path.join(dataDir, KEY_META_FILE);
  }

  // --- backup-key.json ---------------------------------------------------------------------------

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
    writeFileSync(temp, `${JSON.stringify(meta, null, 2)}\n`, { flush: true });
    renameSync(temp, this.metaFile);
  }

  private confirmedMeta(meta: KeyMeta | null): boolean {
    return meta !== null && (this.system.external || typeof meta.confirmedAt === 'string');
  }

  /** The metadata of a new key that is confirmed now; the key of `before` joins the earlier ones. */
  private nextMeta(before: KeyMeta, kdf: KdfParams, key: Buffer): KeyMeta {
    const now = this.now().toISOString();
    return {
      version: 1,
      kdf,
      keyCheck: keyCheckOf(key),
      createdAt: now,
      confirmedAt: now,
      ...(before.storage ? { storage: before.storage } : {}),
      previous: [{ kdf: before.kdf, keyCheck: before.keyCheck, replacedAt: now }, ...(before.previous ?? [])],
    };
  }

  // --- the keystore ------------------------------------------------------------------------------

  /** One change or attempt at a time. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private storeOf(storage: KeyStorage): Keystore | null {
    return storage === 'system' ? this.system : storage === 'file' ? (this.options.localStore ?? null) : this.sessionStore;
  }

  private store(): Keystore {
    // A passphrase file wins over a storage that was chosen before it.
    if (this.system.external) return this.system;
    return this.storeOf(this.meta()?.storage ?? 'system') ?? this.system;
  }

  private heldKey(keyCheck: string): Buffer | null {
    return this.held.find((k) => keyMatches(k, keyCheck)) ?? null;
  }

  private current(): Buffer | null {
    const meta = this.meta();
    return meta ? this.heldKey(meta.keyCheck) : null;
  }

  private report(problem: KeystoreProblem | null, down: boolean, err?: unknown): void {
    const changed = this.problem !== problem;
    this.problem = problem;
    this.keyringDown = down;
    if (changed && problem) this.options.onProblem?.(problem, errorText(err));
  }

  /**
   * One attempt: reads the keystore's keys into memory, and stores the keys it lacks. The keys whose
   * checks are in `drop` are removed from it. A keyring that cannot be used is reported, not thrown;
   * another store that cannot be written throws. Stored data that cannot be read is moved aside, not
   * overwritten, when there is a key to store.
   */
  private async sync(drop: readonly string[] = []): Promise<void> {
    if (this.system.external) return;
    const before = [this.problem, this.current() !== null].join();
    this.lastAttempt = this.now().getTime();
    const store = this.store();
    try {
      let stored: Buffer[] = [];
      try {
        stored = await store.load();
      } catch (err) {
        if (err instanceof KeystoreError) throw err;
        if (this.held.length === 0) return this.report('failed', false, err);
        this.report('failed', false, err);
        store.setAside?.();
      }
      this.held = merge(this.held, without(stored, drop));
      if (this.held.length !== stored.length || without(this.held, stored.map(keyCheckOf)).length > 0) await store.save(this.held);
      this.report(null, false);
    } catch (err) {
      if (!(err instanceof KeystoreError)) throw err;
      this.report(err.problem, true, err);
    } finally {
      if (before !== [this.problem, this.current() !== null].join()) this.options.onChange?.();
    }
  }

  /**
   * Puts `key` into the keystore beside the others, then writes `meta` (when given). A failure leaves
   * memory, keystore and `backup-key.json` as they were.
   */
  private async install(key: Buffer, meta: KeyMeta | null, drop: readonly string[] = []): Promise<void> {
    await this.sync();
    const before = this.held;
    const down = this.keyringDown;
    this.held = [key, ...without(before, [keyCheckOf(key), ...drop])];
    try {
      // A keyring that has just refused is not asked again: each attempt can open its unlock window.
      if (!down) await this.sync(drop);
      if (meta) this.writeMeta(meta);
    } catch (err) {
      this.held = before;
      if (!this.system.external && !down) {
        const store = this.store();
        await (before.length > 0 ? store.save(before) : store.clear()).catch(() => undefined);
      }
      throw err;
    }
  }

  /** "Try again": one attempt at the keystore now. */
  async retry(): Promise<void> {
    await this.exclusive(() => this.sync());
  }

  /** The key of the passphrase file, when it gives the key in use; remembers whether it does. */
  private async readFileKey(meta: KeyMeta): Promise<void> {
    const text = this.system.passphrase?.() ?? null;
    if (text === null) return;
    const digest = createHash('sha256').update(text).digest('hex');
    if (this.file?.digest === digest && this.file.keyCheck === meta.keyCheck) return;
    const key = await deriveMasterKey(text, meta.kdf);
    const fits = keyMatches(key, meta.keyCheck);
    if (fits) this.held = merge([key], this.held);
    this.file = { digest, keyCheck: meta.keyCheck, fits };
  }

  /** The master key in use, from memory or the keystore; null when neither has it. The keystore is asked once. */
  async key(): Promise<Buffer | null> {
    const meta = this.meta();
    if (!meta) return null;
    if (this.system.external) await this.readFileKey(meta);
    else if (!this.current()) {
      await this.exclusive(async () => {
        if (!this.current() && this.lastAttempt === null) await this.sync();
      });
    }
    return this.current();
  }

  /** Waits for the first attempt at the keystore, but not for an unlock window that nobody answers. */
  async ready(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.key().catch(() => null),
      new Promise((r) => {
        timer = setTimeout(r, STATUS_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  async status(): Promise<KeyStatus> {
    await this.ready();
    const meta = this.meta();
    const store = this.store();
    const external = this.system.external;
    return {
      configured: meta !== null,
      confirmed: this.confirmedMeta(meta),
      available: this.current() !== null,
      keystore: this.keyringDown ? 'session' : store.kind,
      persistent: store.persistent && !this.keyringDown,
      external,
      createdAt: meta?.createdAt ?? null,
      storage: external ? 'system' : (meta?.storage ?? 'system'),
      storageChoices: external ? [] : this.options.localStore ? ['system', 'file', 'ask'] : ['system', 'ask'],
      problem: this.problem,
      fileDiffers: external && meta !== null && this.file?.keyCheck === meta.keyCheck && !this.file.fits,
    };
  }

  /** Moves the keys to another store (`D-104`): written and read back there first, then removed from the old one. */
  async setStorage(storage: KeyStorage): Promise<void> {
    await this.exclusive(() => this.moveTo(storage));
  }

  private async moveTo(storage: KeyStorage): Promise<void> {
    if (this.system.external) throw new ApiError('backup-key-from-file', 'the passphrase of this install comes from a file');
    const target = this.storeOf(storage);
    if (!target) throw new ApiError('key-storage-unavailable', 'this key storage is not offered on this computer');
    const from = this.store();
    await this.sync();
    const meta = this.meta();
    if (!meta) throw new ApiError('backup-key-missing', 'the backup key is not set up');
    if (from === target) return;
    if (!this.current()) throw new ApiError('passphrase-needed', 'the backup key is not in the keystore: enter the passphrase');
    // Keys of a keyring that could not be read now are not removed from it.
    const complete = this.problem === null;
    let keys: Buffer[];
    try {
      let there: Buffer[] = [];
      try {
        there = await target.load();
      } catch (err) {
        if (err instanceof KeystoreError) throw err;
        target.setAside?.();
      }
      keys = merge(this.held, there);
      await target.save(keys);
      if (without(keys, (await target.load()).map(keyCheckOf)).length > 0) throw new Error('the key store did not give the keys back');
    } catch (err) {
      if (!(err instanceof KeystoreError)) throw err;
      this.options.onProblem?.(err.problem, err.message);
      throw new ApiError('key-storage-unavailable', 'the keyring cannot be used; the key stays where it was');
    }
    this.held = keys;
    const { storage: _, ...rest } = meta;
    this.writeMeta(storage === 'system' ? rest : { ...rest, storage });
    this.report(null, false);
    if (!complete) return;
    try {
      await from.clear();
    } catch (err) {
      if (!(err instanceof KeystoreError)) throw err;
      this.options.onProblem?.(err.problem, err.message);
    }
  }

  // --- setting up, changing and resetting ----------------------------------------------------------

  private assertStrong(passphrase: string): void {
    if (newPassphraseProblem(passphrase) !== null) throw new ApiError('passphrase-too-weak', 'a passphrase of your own needs at least 12 characters, 6 of them different');
  }

  /**
   * Sets up the key: a new passphrase, the user's own (`own`), or the secret file's; its master key
   * goes into the keystore, then the metadata file is written. Returns the passphrase to show once, or
   * null when the user typed it or it came from a secret file. Refused while a confirmed key exists;
   * an unconfirmed one is replaced.
   */
  async setUp(own?: string): Promise<{ passphrase: string | null }> {
    if (own !== undefined && !this.system.external) this.assertStrong(own);
    return this.exclusive(async () => {
      const before = this.meta();
      if (this.confirmedMeta(before)) throw new ApiError('backup-key-exists', 'the backup key is set up already');
      const fromFile = this.system.external ? (this.system.passphrase?.() ?? null) : null;
      if (this.system.external && !fromFile) throw new ApiError('backup-key-missing', 'the passphrase file of the backup key is empty or cannot be read');
      const given = fromFile ?? own;
      const passphrase = given ?? generatePassphrase();
      const kdf = newKdfParams();
      const key = await deriveMasterKey(passphrase, kdf);
      const now = this.now().toISOString();
      await this.install(key, { version: 1, kdf, keyCheck: keyCheckOf(key), createdAt: now, confirmedAt: given === undefined ? null : now }, before ? [before.keyCheck] : []);
      return { passphrase: given === undefined ? passphrase : null };
    });
  }

  /**
   * The user says the passphrase shown once is stored: from now on backups are written with it.
   * `change` names the change or reset whose passphrase was shown; true when its key is now in use.
   */
  async confirm(change?: string): Promise<boolean> {
    return this.exclusive(async () => {
      const meta = this.meta();
      if (!meta) throw new ApiError('backup-key-missing', 'the backup key is not set up');
      if (change !== undefined) {
        const pending = this.pending;
        if (pending?.id !== change) throw new ApiError('key-change-expired', 'this change of the passphrase is not waiting any more; the passphrase in use was not changed');
        await this.install(pending.key, this.nextMeta(meta, pending.kdf, pending.key));
        this.pending = null;
        return true;
      }
      if (!meta.confirmedAt) this.writeMeta({ ...meta, confirmedAt: this.now().toISOString() });
      return false;
    });
  }

  /**
   * A new passphrase for a confirmed key. A change (`current`) needs the passphrase in use; a reset
   * (`current` null) does not. With `own` the new key is in use at once; else a generated passphrase
   * is returned with the ID that `confirm` takes, and the key in use stays until then.
   */
  async replace(current: string | null, own?: string): Promise<{ passphrase: string | null; change: string | null }> {
    if (this.system.external) throw new ApiError('backup-key-from-file', 'the passphrase of this install comes from a file');
    if (own !== undefined) this.assertStrong(own);
    return this.exclusive(async () => {
      const meta = this.meta();
      if (!meta) throw new ApiError('backup-key-missing', 'the backup key is not set up');
      if (!this.confirmedMeta(meta)) throw new ApiError('backup-key-unconfirmed', 'confirm that the passphrase is stored first');
      if (current !== null) {
        const [found] = await this.match(current, [meta]);
        // A typed current passphrase is also the key to keep for the old backups.
        if (found) this.held = merge(this.held, [found.key]);
      }
      const passphrase = own ?? generatePassphrase();
      const kdf = newKdfParams();
      const key = await deriveMasterKey(passphrase, kdf);
      if (own === undefined) {
        const id = createHash('sha256').update(kdf.salt).digest('hex').slice(0, 32);
        this.pending = { id, key, kdf };
        return { passphrase, change: id };
      }
      await this.install(key, this.nextMeta(meta, kdf, key));
      this.pending = null;
      return { passphrase: null, change: null };
    });
  }

  /** Starts to use the passphrase that the passphrase file holds now (Docker); false when it is in use already. */
  async useFile(): Promise<boolean> {
    if (!this.system.external) throw new ApiError('key-storage-unavailable', 'this install has no passphrase file');
    return this.exclusive(async () => {
      const text = this.system.passphrase?.() ?? null;
      const meta = this.meta();
      if (!text || !meta) throw new ApiError('backup-key-missing', 'the backup key is not set up, or its passphrase file is empty or cannot be read');
      await this.readFileKey(meta);
      if (this.file?.fits) return false;
      const kdf = newKdfParams();
      const key = await deriveMasterKey(text, kdf);
      await this.install(key, this.nextMeta(meta, kdf, key));
      return true;
    });
  }

  // --- checking a passphrase -----------------------------------------------------------------------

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
   * The keys that `passphrase` gives, of `candidates` that it fits: derived from what was typed only,
   * never taken from memory. Fits none: `wrong-passphrase`, with the limit and the delay. With no
   * candidate the KDF still runs (with fresh parameters), so the answer and its time do not tell a
   * missing key from a wrong passphrase.
   */
  async match(passphrase: string, candidates: readonly KeyParams[]): Promise<{ keyCheck: string; key: Buffer }[]> {
    this.checkAttempts();
    const found: { keyCheck: string; key: Buffer }[] = [];
    if (candidates.length === 0) await deriveMasterKey(passphrase, newKdfParams());
    for (const c of candidates) {
      const key = await deriveMasterKey(passphrase, c.kdf);
      if (keyMatches(key, c.keyCheck)) found.push({ keyCheck: c.keyCheck, key });
    }
    if (found.length === 0) return this.failed();
    this.failures = [];
    return found;
  }

  /**
   * Puts the key of `passphrase` into the keystore after a restart without one (spec § 3.3 "Restore
   * asks for it"). `remember`: and keeps it with "Remember on this computer" from now on.
   */
  async unlock(passphrase: string, remember = false): Promise<void> {
    const meta = this.meta();
    const [found] = await this.match(passphrase, meta ? [meta] : []);
    if (!found) return;
    await this.exclusive(async () => {
      await this.install(found.key, null);
      if (remember) await this.moveTo('file');
    });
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
   * file second; when the metadata cannot be written, the keystore is put back.
   */
  async adopt(passphrase: string, kdf: KdfParams, keyCheck: string): Promise<void> {
    const [found] = await this.match(passphrase, [{ kdf, keyCheck }]);
    if (!found) return;
    await this.exclusive(async () => {
      const before = this.meta();
      if (before && this.confirmedMeta(before) && before.keyCheck !== keyCheck) throw new ApiError('backup-key-exists', 'another backup key is set up already');
      if (this.system.external) {
        const fromFile = this.system.passphrase?.() ?? null;
        if (!fromFile || !keyMatches(await deriveMasterKey(fromFile, kdf), keyCheck)) {
          throw new ApiError('backup-key-file-differs', 'the passphrase file of the install holds another passphrase than the backups');
        }
      }
      const now = this.now().toISOString();
      const same = before?.keyCheck === keyCheck;
      await this.install(
        found.key,
        same
          ? { ...before, confirmedAt: before.confirmedAt ?? now }
          : { version: 1, kdf: { name: kdf.name, log2N: kdf.log2N, r: kdf.r, p: kdf.p, salt: kdf.salt }, keyCheck, createdAt: now, confirmedAt: now },
        before && !same ? [before.keyCheck] : [],
      );
    });
  }

  // --- using the keys ------------------------------------------------------------------------------

  /** True when a file with this key check opens without a passphrase: the key in use, or an earlier one that is kept (known after `ready`). */
  opens(keyCheck: string): boolean {
    return this.meta()?.keyCheck === keyCheck || this.heldKey(keyCheck) !== null;
  }

  /**
   * The key for writing a backup, with its KDF parameters; refused when the key is not set up, not
   * confirmed or not available. A key that is missing, or that the keyring did not take yet, is an
   * occasion for another attempt: always when the user asks for a backup and the key is missing,
   * else at most every `KEYRING_RETRY_MS`.
   */
  async writingKey(trigger: 'manual' | 'scheduled' = 'manual'): Promise<{ key: Buffer; kdf: KdfParams }> {
    const meta = this.meta();
    if (!meta) throw new ApiError('backup-key-missing', 'backup encryption is not set up: set up the backup key first');
    if (!this.confirmedMeta(meta)) throw new ApiError('backup-key-unconfirmed', 'confirm that the passphrase is stored before the first backup');
    if (this.system.external) await this.readFileKey(meta);
    else if (!this.current() || this.keyringDown) {
      await this.exclusive(async () => {
        const wanted = trigger === 'manual' && !this.current();
        const rested = this.lastAttempt === null || this.now().getTime() - this.lastAttempt >= KEYRING_RETRY_MS;
        if (wanted || rested) await this.sync();
      });
    }
    const key = this.heldKey(meta.keyCheck);
    if (!key) throw new ApiError('passphrase-needed', 'the backup key is not in the keystore: enter the passphrase');
    return { key, kdf: meta.kdf };
  }

  /**
   * The key for reading a file: the passphrase when one is given, checked against the file's own key
   * check (with the attempt limit); else the install's key in use or an earlier one that fits.
   * Without either, `passphrase-needed`.
   */
  async readingKey(header: BackupHeader, passphrase: string | undefined): Promise<Buffer> {
    if (passphrase !== undefined && passphrase !== '') {
      const [found] = await this.match(passphrase, [header]);
      if (found) return found.key;
    }
    await this.key();
    const own = this.heldKey(header.keyCheck);
    if (own) return own;
    throw new ApiError('passphrase-needed', 'this backup needs its passphrase');
  }
}
