// T-018 O12: the backup key on a Linux desktop, in the user's keyring through `secret-tool` of
// libsecret-tools (D-050 "Linux desktop"), with the session store (memory until the stop) as the
// fallback when `secret-tool` is missing or cannot reach a keyring. No test reaches a real keyring:
// the stand-in below answers as the real `secret-tool` 0.20.5 did in the probe of T-018 L74 (exit 1
// and no message for "no item"; exit 1 and a message when there is no D-Bus session). The missing
// program is real: `secretToolRunner` starts a path that does not exist.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KeyManager } from '../../src/backup/key.ts';
import {
  createKeystore,
  findOnPath,
  libsecretAttributes,
  libsecretKeystore,
  type SecretToolResult,
  type SecretToolRunner,
  secretToolRunner,
} from '../../src/backup/keystore.ts';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'valmu-libsecret-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const KEY = Buffer.from('0123456789abcdef0123456789abcdef');
const NO_DBUS = 'Cannot autolaunch D-Bus without X11 $DISPLAY';

interface Call {
  args: readonly string[];
  stdin: string;
}

/** A keyring as `secret-tool` shows it: items by their attributes; `store` replaces an item with the same attributes. */
function fakeSecretTool(): { run: SecretToolRunner; calls: Call[]; items: Map<string, string> } {
  const items = new Map<string, string>();
  const calls: Call[] = [];
  const run: SecretToolRunner = async (args, stdin) => {
    calls.push({ args, stdin });
    const [command, ...rest] = args;
    const attrs = rest.filter((a) => !a.startsWith('--label=')).join('\u0000');
    const answer = (code: number, stdout = ''): SecretToolResult => ({ code, stdout, stderr: '' });
    if (command === 'store') {
      items.set(attrs, stdin);
      return answer(0);
    }
    if (command === 'lookup') return items.has(attrs) ? answer(0, items.get(attrs)) : answer(1);
    if (command === 'clear') return items.delete(attrs) ? answer(0) : answer(1);
    return { code: 2, stdout: '', stderr: `unknown command ${command}` };
  };
  return { run, calls, items };
}

/** A `secret-tool` that is installed but reaches no keyring (a server without a desktop session). */
const noDbus: SecretToolRunner = async () => ({ code: 1, stdout: '', stderr: NO_DBUS });

describe('T-018 O12 which keystore a Linux machine gets', () => {
  it('the keyring when secret-tool is on the PATH; the passphrase file wins over it; the session store when secret-tool is missing', () => {
    const none = path.join(dir, 'no-passphrase-file');
    const withTool = createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: none, platform: 'linux', findSecretTool: () => '/usr/bin/secret-tool' });
    expect([withTool.kind, withTool.persistent, withTool.external]).toEqual(['libsecret', true, false]);

    const secret = path.join(dir, 'passphrase');
    writeFileSync(secret, 'from the secret file\n');
    expect(createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: secret, platform: 'linux', findSecretTool: () => '/usr/bin/secret-tool' }).kind).toBe('secret-file');

    // secret-tool missing: the key is kept in memory until the stop, as before O12.
    const missing = createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: none, platform: 'linux', findSecretTool: () => null });
    expect([missing.kind, missing.persistent]).toEqual(['session', false]);
    // Windows keeps DPAPI and never looks for secret-tool.
    expect(createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: none, platform: 'win32', findSecretTool: () => '/usr/bin/secret-tool' }).kind).toBe('dpapi');
  });

  it('findOnPath finds an executable file in a PATH folder, and nothing in an empty folder or a folder of that name', () => {
    const empty = path.join(dir, 'path-empty');
    const folder = path.join(dir, 'path-folder');
    const bin = path.join(dir, 'path-bin');
    mkdirSync(empty);
    mkdirSync(path.join(folder, 'secret-tool'), { recursive: true });
    mkdirSync(bin);
    const tool = path.join(bin, 'secret-tool');
    writeFileSync(tool, '#!/bin/sh\n');
    chmodSync(tool, 0o755);
    expect(findOnPath('secret-tool', { PATH: [empty, folder].join(path.delimiter) })).toBeNull();
    expect(findOnPath('secret-tool', { PATH: [empty, folder, bin].join(path.delimiter) })).toBe(tool);
    expect(findOnPath('secret-tool', {})).toBeNull();
    if (process.platform !== 'win32') {
      // On Linux a file without the execute bit is not a program (Windows has no such bit).
      chmodSync(tool, 0o644);
      expect(findOnPath('secret-tool', { PATH: bin })).toBeNull();
    }
  });
});

describe('T-018 O12 the keyring through secret-tool', () => {
  it('stores the key on standard input only, under the attributes of the data directory, and reads it back', async () => {
    const tool = fakeSecretTool();
    const store = libsecretKeystore(path.join(dir, 'data-a'), tool.run);
    expect(await store.load()).toBeNull();
    await store.save(KEY);
    expect((await store.load())?.equals(KEY)).toBe(true);
    const stored = tool.calls.find((c) => c.args[0] === 'store');
    expect(stored?.stdin).toBe(KEY.toString('base64'));
    for (const c of tool.calls) {
      expect(c.args.join(' ')).not.toContain(KEY.toString('base64'));
      expect(c.args.join(' ')).not.toContain(KEY.toString());
      expect(c.args.slice(-6)).toEqual(libsecretAttributes(path.join(dir, 'data-a')));
    }
    expect(stored?.args[1]).toBe(`--label=Valmu backup key (${path.resolve(dir, 'data-a')})`);
    // Another data directory has its own item.
    expect(await libsecretKeystore(path.join(dir, 'data-b'), tool.run).load()).toBeNull();
    // A new process (a new store over the same keyring) finds the key: it survives a restart.
    expect((await libsecretKeystore(path.join(dir, 'data-a'), tool.run).load())?.equals(KEY)).toBe(true);
    await store.clear();
    expect(await store.load()).toBeNull();
    await store.clear();
    expect([store.kind, store.persistent]).toEqual(['libsecret', true]);
  });

  it('an item that is not the base64 text of a 32-byte key is no key', async () => {
    const tool = fakeSecretTool();
    const data = path.join(dir, 'data-c');
    tool.items.set(libsecretAttributes(data).join('\u0000'), 'not a key');
    expect(await libsecretKeystore(data, tool.run).load()).toBeNull();
  });

  it('secret-tool missing at run time (ENOENT, a real start): the session store, a warning with the reason, and the key kept in memory', async () => {
    const reasons: string[] = [];
    const store = libsecretKeystore(path.join(dir, 'data-d'), secretToolRunner(path.join(dir, 'no-such-dir', 'secret-tool')), (r) => reasons.push(r));
    expect(await store.load()).toBeNull();
    expect([store.kind, store.persistent]).toEqual(['session', false]);
    expect(reasons).toEqual(['secret-tool lookup: ENOENT']);
    await store.save(KEY);
    expect((await store.load())?.equals(KEY)).toBe(true);
    expect(reasons).toHaveLength(1);
  });

  it('no D-Bus session at the first store: the key being saved is kept in memory, the store is the session store from then on', async () => {
    const reasons: string[] = [];
    const store = libsecretKeystore(path.join(dir, 'data-e'), noDbus, (r) => reasons.push(r));
    await store.save(KEY);
    expect([store.kind, store.persistent]).toEqual(['session', false]);
    expect((await store.load())?.equals(KEY)).toBe(true);
    expect(reasons).toEqual([`secret-tool store: exit 1: ${NO_DBUS}`]);
    expect(reasons.join()).not.toContain(KEY.toString('base64'));
  });

  it('a secret-tool that does not answer counts as no keyring', async () => {
    const reasons: string[] = [];
    const silent: SecretToolRunner = async () => ({ code: null, stdout: '', stderr: '', error: 'no answer within 30000 ms' });
    const store = libsecretKeystore(path.join(dir, 'data-f'), silent, (r) => reasons.push(r));
    await store.save(KEY);
    expect(store.kind).toBe('session');
    expect(reasons).toEqual(['secret-tool store: no answer within 30000 ms']);
  });
});

describe('T-018 O12 what the status screen shows (KeyManager)', () => {
  const now = () => new Date('2026-01-15T09:00:00.000Z');

  it('with a keyring, the key set up before a restart is available after it without the passphrase', async () => {
    const tool = fakeSecretTool();
    const data = mkdtempSync(path.join(dir, 'km-keyring-'));
    const first = new KeyManager(data, libsecretKeystore(data, tool.run), now, 0);
    await first.setUp();
    first.confirm();
    expect(await first.status()).toMatchObject({ configured: true, available: true, keystore: 'libsecret', persistent: true, external: false });
    const restarted = new KeyManager(data, libsecretKeystore(data, tool.run), now, 0);
    expect(await restarted.status()).toMatchObject({ available: true, keystore: 'libsecret', persistent: true });
    expect((await restarted.writingKey()).key.length).toBe(32);
  });

  it('with secret-tool missing, the key is in memory until the stop and a restart needs the passphrase', async () => {
    const data = mkdtempSync(path.join(dir, 'km-missing-'));
    const missing = () => createKeystore({ keystore: 'system', dataDir: data, passphraseFile: path.join(data, 'none'), platform: 'linux', findSecretTool: () => null });
    const first = new KeyManager(data, missing(), now, 0);
    const { passphrase } = await first.setUp();
    first.confirm();
    expect(await first.status()).toMatchObject({ available: true, keystore: 'session', persistent: false });
    const restarted = new KeyManager(data, missing(), now, 0);
    expect(await restarted.status()).toMatchObject({ configured: true, available: false, keystore: 'session', persistent: false });
    await restarted.unlock(passphrase ?? '');
    expect(await restarted.status()).toMatchObject({ available: true });
  });
});
