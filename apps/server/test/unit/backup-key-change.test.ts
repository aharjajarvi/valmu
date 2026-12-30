// T-069: several keys in one install, the change and reset of the passphrase, where the keys are kept,
// and the passphrase file of Docker (`KeyManager`). Every keystore is a stand-in or a file in a
// temporary folder; no test reaches DPAPI or a keyring.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newPassphraseProblem } from '@valmu/schema';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/api/errors.ts';
import { KEY_META_FILE, type KeyMeta, KeyManager, type KeyManagerOptions } from '../../src/backup/key.ts';
import { createLocalKeystore, dpapiKeystore, type Keystore, LOCAL_KEY_FILE, localFileKeystore, memoryKeystore, secretFileKeystore } from '../../src/backup/keystore.ts';

const NOW = new Date('2026-01-15T09:00:00.000Z');
const OWN = 'correct horse battery';
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function temp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'valmu-key-change-'));
  dirs.push(d);
  return d;
}

const manager = (dataDir: string, store: Keystore, options: KeyManagerOptions = {}) => new KeyManager(dataDir, store, () => NOW, 0, options);
const meta = (dataDir: string): KeyMeta => JSON.parse(readFileSync(path.join(dataDir, KEY_META_FILE), 'utf8')) as KeyMeta;
const code = (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: unknown) => (e instanceof ApiError ? e.code : `other: ${(e as Error).message}`));

async function ready(dataDir: string, store: Keystore, options: KeyManagerOptions = {}): Promise<{ keys: KeyManager; passphrase: string; check: string }> {
  const keys = manager(dataDir, store, options);
  const { passphrase } = await keys.setUp();
  await keys.confirm();
  return { keys, passphrase: passphrase ?? '', check: meta(dataDir).keyCheck };
}

describe('T-069 C3: the least a new passphrase of the user needs', () => {
  it('12 characters, 6 of them different, counted after NFC and without white space around it', () => {
    expect(newPassphraseProblem('abcdefabcdef')).toBeNull();
    expect(newPassphraseProblem('abcdefabcde')).toBe('too-short');
    expect(newPassphraseProblem('   abcdefabcde   ')).toBe('too-short');
    expect(newPassphraseProblem('abcdeabcdeabcde')).toBe('too-few-different');
    // "a" with a combining ring is one character in NFC; an emoji is one character, not two.
    expect(newPassphraseProblem('a\u030abcdefabcde')).toBe('too-short');
    expect(newPassphraseProblem('😀bcdefabcde')).toBe('too-short');
  });

  it('a weak one is refused for a setup, a change and a reset; a typed one counts as confirmed', async () => {
    const dir = temp();
    const keys = manager(dir, memoryKeystore());
    expect(await code(keys.setUp('short'))).toBe('passphrase-too-weak');
    expect(existsSync(path.join(dir, KEY_META_FILE))).toBe(false);
    expect(await keys.setUp(OWN)).toEqual({ passphrase: null });
    expect(await keys.status()).toMatchObject({ configured: true, confirmed: true, available: true });
    expect(await code(keys.replace(OWN, 'short'))).toBe('passphrase-too-weak');
    expect(await code(keys.replace(null, 'aaaaaaaaaaaaaaa'))).toBe('passphrase-too-weak');
  });
});

describe('T-069 C4, C5, C6: change and reset', () => {
  it('a change needs the current passphrase, although the key is in memory; the old key stays in the keystore beside the new one', async () => {
    const dir = temp();
    const store = memoryKeystore();
    const { keys, passphrase, check } = await ready(dir, store);
    expect(await code(keys.replace('not the passphrase', OWN))).toBe('wrong-passphrase');
    expect(meta(dir).keyCheck).toBe(check);
    expect(await keys.replace(passphrase, OWN)).toEqual({ passphrase: null, change: null });
    expect(meta(dir).keyCheck).not.toBe(check);
    expect(meta(dir).previous?.map((k) => k.keyCheck)).toEqual([check]);
    expect(await store.load()).toHaveLength(2);
    // A restart on the same keystore opens files of both keys.
    const restarted = manager(dir, store);
    expect(await restarted.status()).toMatchObject({ available: true, confirmed: true });
    expect([restarted.opens(check), restarted.opens(meta(dir).keyCheck)]).toEqual([true, true]);
  });

  it('a generated passphrase is used from its confirmation on; another or a forgotten change cannot be confirmed', async () => {
    const dir = temp();
    const store = memoryKeystore();
    const { keys, passphrase, check } = await ready(dir, store);
    const first = await keys.replace(passphrase);
    expect(first.passphrase).toMatch(/^[A-Z2-9]{5}(-[A-Z2-9]{5}){5}$/);
    expect(meta(dir).keyCheck).toBe(check);
    expect((await keys.writingKey()).kdf).toEqual(meta(dir).kdf);
    const second = await keys.replace(null);
    // The first one was shown in another window: its "I have stored it" must not start the second one.
    expect(await code(keys.confirm(first.change ?? ''))).toBe('key-change-expired');
    expect(meta(dir).keyCheck).toBe(check);
    expect(await code(manager(dir, store).confirm(second.change ?? ''))).toBe('key-change-expired');
    expect(await keys.confirm(second.change ?? '')).toBe(true);
    expect(meta(dir).keyCheck).not.toBe(check);
    await keys.unlock(second.passphrase ?? '');
    expect(await code(keys.unlock(passphrase))).toBe('wrong-passphrase');
  });

  it('a stop after the keystore and before backup-key.json: the old key is in use; after both: the new one', async () => {
    const dir = temp();
    const store = memoryKeystore();
    const { keys, passphrase, check } = await ready(dir, store);
    const before = readFileSync(path.join(dir, KEY_META_FILE));
    await keys.replace(passphrase, OWN);
    const after = readFileSync(path.join(dir, KEY_META_FILE));
    writeFileSync(path.join(dir, KEY_META_FILE), before);
    const old = manager(dir, store);
    expect(await old.status()).toMatchObject({ available: true, confirmed: true });
    expect(old.meta()?.keyCheck).toBe(check);
    writeFileSync(path.join(dir, KEY_META_FILE), after);
    expect(await manager(dir, store).status()).toMatchObject({ available: true, confirmed: true });
  });

  it('backup-key.json cannot be written: the change fails and memory, keystore and file are as before', async () => {
    const dir = temp();
    const store = memoryKeystore();
    const { keys, passphrase, check } = await ready(dir, store);
    const stored = await store.load();
    mkdirSync(path.join(dir, `${KEY_META_FILE}.tmp`));
    expect(await code(keys.replace(passphrase, OWN))).toMatch(/^other: /);
    expect(await store.load()).toEqual(stored);
    expect(meta(dir).keyCheck).toBe(check);
    expect((await keys.status()).available).toBe(true);
  });

  it('a protected key of Windows that cannot be read is moved aside, not overwritten, when the passphrase is typed', async () => {
    const dir = temp();
    let broken = false;
    const run = async (script: string, stdin: string) => {
      if (script.includes('::Protect(')) return Buffer.from(stdin).toString('base64');
      if (broken) throw new Error('powershell exited with code 1');
      return Buffer.from(stdin, 'base64').toString();
    };
    const { passphrase } = await ready(dir, dpapiKeystore(dir, run));
    const blob = readFileSync(path.join(dir, 'backup-key.dpapi'), 'utf8');
    broken = true;
    const keys = manager(dir, dpapiKeystore(dir, run));
    expect(await keys.status()).toMatchObject({ available: false, problem: 'failed', keystore: 'dpapi' });
    await keys.unlock(passphrase);
    expect(readFileSync(path.join(dir, 'backup-key.dpapi.unreadable'), 'utf8')).toBe(blob);
    broken = false;
    expect(await manager(dir, dpapiKeystore(dir, run)).status()).toMatchObject({ available: true, problem: null });
  });
});

describe('T-069 C9: where the key is kept', () => {
  it('"Remember on this computer" keeps every key in backup-key.local and empties the other store; another choice removes the file', async () => {
    const dir = temp();
    const system = memoryKeystore();
    const options = { localStore: localFileKeystore(dir) };
    const { keys, passphrase, check } = await ready(dir, system, options);
    await keys.replace(passphrase, OWN);
    expect((await keys.status()).storageChoices).toEqual(['system', 'file', 'ask']);
    await keys.setStorage('file');
    expect(await system.load()).toEqual([]);
    expect(await keys.status()).toMatchObject({ storage: 'file', keystore: 'key-file', persistent: true, available: true });
    const text = readFileSync(path.join(dir, LOCAL_KEY_FILE), 'utf8');
    for (const p of [passphrase, OWN]) expect(text.includes(p)).toBe(false);
    // A restart with an empty system store: both keys come from the file.
    const restarted = manager(dir, memoryKeystore(), { localStore: localFileKeystore(dir) });
    expect(await restarted.status()).toMatchObject({ available: true });
    expect(restarted.opens(check)).toBe(true);

    await restarted.setStorage('ask');
    expect(readdirSync(dir)).toEqual([KEY_META_FILE]);
    expect(await restarted.status()).toMatchObject({ storage: 'ask', keystore: 'session', persistent: false, available: true });
    const asked = manager(dir, memoryKeystore(), { localStore: localFileKeystore(dir) });
    expect(await asked.status()).toMatchObject({ available: false });
    await asked.unlock(OWN, true);
    expect(await asked.status()).toMatchObject({ storage: 'file', available: true });
    await asked.setStorage('system');
    expect(existsSync(path.join(dir, LOCAL_KEY_FILE))).toBe(false);
    expect(meta(dir).storage).toBeUndefined();
  });

  it('a keyring that cannot be used is not chosen: the key stays in the file; Windows is not offered the file', async () => {
    const dir = temp();
    const { KeystoreError } = await import('../../src/backup/keystore.ts');
    const down = async () => {
      throw new KeystoreError('locked', 'locked');
    };
    const system: Keystore = { kind: 'libsecret', persistent: true, external: false, load: down, save: down, clear: down };
    const { keys } = await ready(dir, system, { localStore: localFileKeystore(dir) });
    await keys.setStorage('file');
    expect(await code(keys.setStorage('system'))).toBe('key-storage-unavailable');
    expect(await manager(dir, system, { localStore: localFileKeystore(dir) }).status()).toMatchObject({ storage: 'file', available: true });
    expect(createLocalKeystore({ dataDir: dir, keystore: 'system', platform: 'win32' })).toBeNull();
    expect(createLocalKeystore({ dataDir: dir, keystore: 'system', platform: 'linux' })?.kind).toBe('key-file');
    const windows = temp();
    const { keys: noFile } = await ready(windows, memoryKeystore());
    expect((await noFile.status()).storageChoices).toEqual(['system', 'ask']);
    expect(await code(noFile.setStorage('file'))).toBe('key-storage-unavailable');
  });

  it('the key file has mode 0600, and a mode opened up later is closed again (Linux; Windows has no such modes and is not offered the file)', async () => {
    const dir = temp();
    const file = path.join(dir, LOCAL_KEY_FILE);
    const store = localFileKeystore(dir);
    await store.save([Buffer.alloc(32, 7)]);
    expect(await store.load()).toEqual([Buffer.alloc(32, 7)]);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      chmodSync(file, 0o644);
      expect(await store.load()).toHaveLength(1);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });
});

describe('T-069 C11: the passphrase file of Docker holds another passphrase', () => {
  it('the status says so, also while the old key is in memory; the new one is used when the user says so; change, reset and storage are refused', async () => {
    const dir = temp();
    const file = path.join(temp(), 'passphrase');
    writeFileSync(file, 'the first passphrase\n');
    const keys = manager(dir, secretFileKeystore(file));
    expect(await keys.setUp()).toEqual({ passphrase: null });
    const check = meta(dir).keyCheck;
    expect(await keys.status()).toMatchObject({ available: true, external: true, fileDiffers: false, storageChoices: [] });
    writeFileSync(file, 'the second passphrase\n');
    expect(await keys.status()).toMatchObject({ available: true, fileDiffers: true });
    const restarted = manager(dir, secretFileKeystore(file));
    expect(await restarted.status()).toMatchObject({ available: false, fileDiffers: true });
    expect(await restarted.useFile()).toBe(true);
    expect(await restarted.status()).toMatchObject({ available: true, confirmed: true, fileDiffers: false });
    expect(meta(dir).previous?.map((k) => k.keyCheck)).toEqual([check]);
    expect(await restarted.useFile()).toBe(false);
    expect(await manager(dir, secretFileKeystore(file)).status()).toMatchObject({ available: true, fileDiffers: false });
    // A storage chosen before the passphrase file was set up does not hide it.
    writeFileSync(path.join(dir, KEY_META_FILE), JSON.stringify({ ...meta(dir), storage: 'file' }));
    expect(await manager(dir, secretFileKeystore(file), { localStore: localFileKeystore(dir) }).status()).toMatchObject({ available: true, keystore: 'secret-file', storage: 'system' });
    for (const p of [restarted.replace(null, OWN), restarted.replace('the second passphrase', OWN), restarted.setStorage('ask')]) expect(await code(p)).toBe('backup-key-from-file');
    expect(readdirSync(dir)).toEqual([KEY_META_FILE]);
  });
});
