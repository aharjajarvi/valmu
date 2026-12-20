// T-039 O5: the backup key set up from the passphrase of a restored backup set (`KeyManager.adopt`).
// The key is the set's own: `backup-key.json` gets the backup's KDF parameters, salt and key check,
// so a backup written afterwards shares the master key of the restored ones. Every keystore here is
// the in-memory stand-in or a secret file in a temporary folder; no test reaches DPAPI.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/errors.ts';
import { deriveMasterKey, type KdfParams, keyCheckOf, newKdfParams } from '../../src/backup/format.ts';
import { KEY_META_FILE, type KeyMeta, KeyManager, PASSPHRASE_ATTEMPTS, WRONG_PASSPHRASE } from '../../src/backup/key.ts';
import { type Keystore, memoryKeystore, secretFileKeystore } from '../../src/backup/keystore.ts';

const NOW = new Date('2026-01-15T09:00:00.000Z');
const PASSPHRASE = 'ABCDE-FGHJK-LMNPQ-RSTUV-WXYZ2-34567';
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function temp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'valmu-key-adopt-'));
  dirs.push(d);
  return d;
}

/** The KDF of a backup set (the cheapest parameters a reader accepts, to keep the test fast). */
function setKdf(): KdfParams {
  return { ...newKdfParams(), log2N: 14 };
}

async function backupSetKey(passphrase = PASSPHRASE): Promise<{ kdf: KdfParams; keyCheck: string; key: Buffer }> {
  const kdf = setKdf();
  const key = await deriveMasterKey(passphrase, kdf);
  return { kdf, keyCheck: keyCheckOf(key), key };
}

function meta(dataDir: string): KeyMeta {
  return JSON.parse(readFileSync(path.join(dataDir, KEY_META_FILE), 'utf8')) as KeyMeta;
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ApiError) return `${err.code}: ${err.message}`;
    return `other: ${(err as Error).message}`;
  }
  return 'ok';
}

describe('T-039 O5: the backup key from the restore passphrase', () => {
  it('takes the KDF parameters, salt and key check of the backups; counts as confirmed; the key is in the keystore', async () => {
    const dataDir = temp();
    const store = memoryKeystore();
    const keys = new KeyManager(dataDir, store, () => NOW, 0);
    const set = await backupSetKey();
    expect((await keys.status()).configured).toBe(false);
    await keys.adopt(PASSPHRASE, set.kdf, set.keyCheck);
    expect(meta(dataDir)).toEqual({ version: 1, kdf: set.kdf, keyCheck: set.keyCheck, createdAt: NOW.toISOString(), confirmedAt: NOW.toISOString() });
    expect(await keys.status()).toMatchObject({ configured: true, confirmed: true, available: true, keystore: 'memory' });
    // One master key: the writing key is the backups' key, with their parameters.
    const writing = await keys.writingKey();
    expect(writing.key.equals(set.key)).toBe(true);
    expect(writing.kdf).toEqual(set.kdf);
    expect((await store.load())?.equals(set.key)).toBe(true);
    // A new KeyManager (a restart) on a keystore that kept the key finds the same key.
    expect((await new KeyManager(dataDir, store, () => NOW, 0).key())?.equals(set.key)).toBe(true);
    // No secret in the metadata file.
    const text = readFileSync(path.join(dataDir, KEY_META_FILE), 'utf8');
    for (const needle of [PASSPHRASE, set.key.toString('base64'), set.key.toString('hex')]) expect(text.includes(needle)).toBe(false);
  });

  it('a wrong passphrase: the one answer, nothing written; the attempt limit applies', async () => {
    const dataDir = temp();
    const store = memoryKeystore();
    const keys = new KeyManager(dataDir, store, () => NOW, 0);
    const set = await backupSetKey();
    for (let n = 0; n < PASSPHRASE_ATTEMPTS; n++) expect(await code(keys.adopt(`WRONG-${n}`, set.kdf, set.keyCheck))).toBe(`wrong-passphrase: ${WRONG_PASSPHRASE}`);
    expect(existsSync(path.join(dataDir, KEY_META_FILE))).toBe(false);
    expect(await store.load()).toBeNull();
    expect(await code(keys.adopt(PASSPHRASE, set.kdf, set.keyCheck))).toMatch(/^too-many-attempts/);
    expect(existsSync(path.join(dataDir, KEY_META_FILE))).toBe(false);
  });

  it('a confirmed key of another master key is kept (backup-key-exists); an unconfirmed one is replaced; the same key is only confirmed', async () => {
    const dataDir = temp();
    const keys = new KeyManager(dataDir, memoryKeystore(), () => NOW, 0);
    const set = await backupSetKey();
    await keys.setUp();
    const unconfirmed = meta(dataDir);
    await keys.adopt(PASSPHRASE, set.kdf, set.keyCheck);
    expect(meta(dataDir).keyCheck).toBe(set.keyCheck);
    expect(meta(dataDir).keyCheck).not.toBe(unconfirmed.keyCheck);

    const other = temp();
    const otherKeys = new KeyManager(other, memoryKeystore(), () => NOW, 0);
    await otherKeys.setUp();
    otherKeys.confirm();
    const before = meta(other);
    expect(await code(otherKeys.adopt(PASSPHRASE, set.kdf, set.keyCheck))).toMatch(/^backup-key-exists/);
    expect(meta(other)).toEqual(before);

    // The same key set up and confirmed already: adopting it again changes nothing in the file.
    const same = meta(dataDir);
    await keys.adopt(PASSPHRASE, set.kdf, set.keyCheck);
    expect(meta(dataDir)).toEqual(same);
  });

  it('the metadata file cannot be written: the keystore is cleared again and no key is set up', async () => {
    const dataDir = temp();
    const store = memoryKeystore();
    const keys = new KeyManager(dataDir, store, () => NOW, 0);
    const set = await backupSetKey();
    mkdirSync(path.join(dataDir, `${KEY_META_FILE}.tmp`));
    expect(await code(keys.adopt(PASSPHRASE, set.kdf, set.keyCheck))).toMatch(/^other: /);
    expect(await store.load()).toBeNull();
    expect(await keys.status()).toMatchObject({ configured: false, available: false });
  });

  it('a passphrase file (Docker secret): adopted when it holds the backups passphrase, refused when it holds another', async () => {
    const set = await backupSetKey();
    const file = path.join(temp(), 'passphrase');
    const external = (): Keystore => secretFileKeystore(file);

    writeFileSync(file, `${PASSPHRASE}\n`);
    const dataDir = temp();
    const keys = new KeyManager(dataDir, external(), () => NOW, 0);
    await keys.adopt(PASSPHRASE, set.kdf, set.keyCheck);
    expect(meta(dataDir)).toMatchObject({ kdf: set.kdf, keyCheck: set.keyCheck });
    expect((await new KeyManager(dataDir, external(), () => NOW, 0).key())?.equals(set.key)).toBe(true);

    writeFileSync(file, 'ANOTHER-PASSPHRASE\n');
    const differs = temp();
    expect(await code(new KeyManager(differs, external(), () => NOW, 0).adopt(PASSPHRASE, set.kdf, set.keyCheck))).toMatch(/^backup-key-file-differs/);
    expect(existsSync(path.join(differs, KEY_META_FILE))).toBe(false);
  });
});
