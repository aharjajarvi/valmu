// T-018 O12: the backup key on a Linux desktop, in the user's keyring through `secret-tool` of
// libsecret-tools (D-050 "Linux desktop"). T-069: while `secret-tool` is missing or cannot reach a
// keyring, the key is in memory, the reason is told, and a later attempt works without a restart. No
// test reaches a real keyring: the stand-in below answers as the real `secret-tool` 0.20.5 did in the
// probes of T-018 L74 and T-069 L3 (exit 1 and no message for "no item", and the same for an item of
// a locked keyring, which `search` lists; exit 1 and a message when there is no D-Bus session). The missing
// program is real: `secretToolRunner` starts a path that does not exist.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KEYRING_RETRY_MS, KeyManager } from '../../src/backup/key.ts';
import {
  createKeystore,
  findOnPath,
  KeystoreError,
  libsecretAttributes,
  libsecretKeystore,
  type SecretToolResult,
  type SecretToolRunner,
  secretToolProblem,
  secretToolRunner,
} from '../../src/backup/keystore.ts';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'valmu-libsecret-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const KEY = Buffer.from('0123456789abcdef0123456789abcdef');
const OTHER = Buffer.from('fedcba9876543210fedcba9876543210');
const NO_DBUS = 'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY';
const LOCKED = 'secret-tool: Cannot create an item in a locked collection';

interface Call {
  args: readonly string[];
  stdin: string;
}

/** A keyring as `secret-tool` shows it: items by their attributes; `store` replaces an item with the same attributes. */
function fakeSecretTool(): { run: SecretToolRunner; find: () => SecretToolRunner; calls: Call[]; items: Map<string, string>; keyring: { locked: boolean } } {
  const items = new Map<string, string>();
  const calls: Call[] = [];
  const keyring = { locked: false };
  const run: SecretToolRunner = async (args, stdin) => {
    calls.push({ args, stdin });
    const [command, ...rest] = args;
    const attrs = rest.filter((a) => !a.startsWith('--label=')).join('\u0000');
    const answer = (code: number, stdout = ''): SecretToolResult => ({ code, stdout, stderr: '' });
    if (command === 'search') {
      const found = items.has(rest.filter((a) => a !== '--all').join('\u0000'));
      return found && keyring.locked ? { code: 0, stdout: '[/1]\nlabel = \n', stderr: 'secret-tool: Cannot get secret of a locked object' } : answer(0, found ? '[/1]\nsecret = x\n' : '');
    }
    if (keyring.locked) return command === 'store' ? { code: 1, stdout: '', stderr: LOCKED } : answer(1);
    if (command === 'store') {
      items.set(attrs, stdin);
      return answer(0);
    }
    if (command === 'lookup') return items.has(attrs) ? answer(0, items.get(attrs)) : answer(1);
    if (command === 'clear') return items.delete(attrs) ? answer(0) : answer(1);
    return { code: 2, stdout: '', stderr: `unknown command ${command}` };
  };
  return { run, find: () => run, calls, items, keyring };
}

describe('T-018 O12 which keystore a Linux machine gets', () => {
  it('the keyring; the passphrase file wins over it; Windows keeps DPAPI', () => {
    const none = path.join(dir, 'no-passphrase-file');
    const withTool = createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: none, platform: 'linux', findSecretTool: () => '/usr/bin/secret-tool' });
    expect([withTool.kind, withTool.persistent, withTool.external]).toEqual(['libsecret', true, false]);

    const secret = path.join(dir, 'passphrase');
    writeFileSync(secret, 'from the secret file\n');
    expect(createKeystore({ keystore: 'system', dataDir: dir, passphraseFile: secret, platform: 'linux', findSecretTool: () => '/usr/bin/secret-tool' }).kind).toBe('secret-file');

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
  it('stores the keys on standard input only, under the attributes of the data directory, and reads them back', async () => {
    const tool = fakeSecretTool();
    const store = libsecretKeystore(path.join(dir, 'data-a'), tool.find);
    expect(await store.load()).toEqual([]);
    await store.save([KEY]);
    expect(await store.load()).toEqual([KEY]);
    const stored = tool.calls.find((c) => c.args[0] === 'store');
    // One key is stored in the form of the versions before T-069, so an item of theirs is a list of one.
    expect(stored?.stdin).toBe(KEY.toString('base64'));
    for (const c of tool.calls) {
      expect(c.args.join(' ')).not.toContain(KEY.toString('base64'));
      expect(c.args.join(' ')).not.toContain(KEY.toString());
      expect(c.args.slice(-6)).toEqual(libsecretAttributes(path.join(dir, 'data-a')));
    }
    expect(stored?.args[1]).toBe(`--label=Valmu backup key (${path.resolve(dir, 'data-a')})`);
    await store.save([OTHER, KEY]);
    expect(await store.load()).toEqual([OTHER, KEY]);
    // Another data directory has its own item.
    expect(await libsecretKeystore(path.join(dir, 'data-b'), tool.find).load()).toEqual([]);
    // A new process (a new store over the same keyring) finds the keys: they survive a restart.
    expect(await libsecretKeystore(path.join(dir, 'data-a'), tool.find).load()).toEqual([OTHER, KEY]);
    await store.clear();
    expect(await store.load()).toEqual([]);
    await store.clear();
  });

  it('an item that is not a list of 32-byte keys is no key', async () => {
    const tool = fakeSecretTool();
    const data = path.join(dir, 'data-c');
    for (const text of ['not a key', Buffer.alloc(33).toString('base64'), '']) {
      tool.items.set(libsecretAttributes(data).join('\u0000'), text);
      expect(await libsecretKeystore(data, tool.find).load().catch((e: KeystoreError) => e.problem)).toEqual([]);
    }
  });

  it('T-069 C8: each failure throws its reason; an item in a locked keyring is "locked", not "no key"', async () => {
    const problem = async (p: Promise<unknown>) => p.then(() => 'none', (e: unknown) => (e instanceof KeystoreError ? e.problem : 'other'));
    // The missing program is real: a start of a path that does not exist.
    const missing = libsecretKeystore(dir, () => secretToolRunner(path.join(dir, 'no-such-dir', 'secret-tool')));
    expect(await problem(missing.load())).toBe('no-tool');
    expect(await problem(libsecretKeystore(dir, () => null).save([KEY]))).toBe('no-tool');
    const answers = (r: SecretToolResult) => libsecretKeystore(dir, () => async () => r);
    const failed = (stderr: string): SecretToolResult => ({ code: 1, stdout: '', stderr });
    expect(await problem(answers(failed(NO_DBUS)).load())).toBe('no-session');
    expect(await problem(answers(failed('secret-tool: Could not connect: No such file or directory')).load())).toBe('no-session');
    expect(await problem(answers(failed('secret-tool: The name org.freedesktop.secrets was not provided by any .service files')).load())).toBe('no-session');
    expect(await problem(answers({ code: null, stdout: '', stderr: '', error: 'no answer within 30000 ms' }).load())).toBe('no-answer');
    expect(secretToolProblem(failed('secret-tool: something new'))).toBe('failed');

    const tool = fakeSecretTool();
    const store = libsecretKeystore(path.join(dir, 'data-l'), tool.find);
    await store.save([KEY]);
    tool.keyring.locked = true;
    expect(await problem(store.load())).toBe('locked');
    expect(await problem(store.save([KEY]))).toBe('locked');
    expect(await problem(store.clear())).toBe('locked');
    tool.keyring.locked = false;
    expect(await store.load()).toEqual([KEY]);
  });
});

describe('T-069 C7: the keyring is tried again (KeyManager)', () => {
  let time = new Date('2026-01-15T09:00:00.000Z');
  const now = () => time;
  const attempts = (tool: { calls: Call[] }) => tool.calls.filter((c) => c.args[0] === 'lookup').length;

  it('with a keyring, the key set up before a restart is available after it without the passphrase', async () => {
    const tool = fakeSecretTool();
    const data = mkdtempSync(path.join(dir, 'km-keyring-'));
    const first = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0);
    await first.setUp();
    await first.confirm();
    expect(await first.status()).toMatchObject({ configured: true, available: true, keystore: 'libsecret', persistent: true, external: false, problem: null });
    const restarted = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0);
    expect(await restarted.status()).toMatchObject({ available: true, keystore: 'libsecret', persistent: true });
    expect((await restarted.writingKey()).key.length).toBe(32);
  });

  it('locked at the start: the reason, and one attempt however often the status is read; unlocked later, "Try again" uses it without the passphrase', async () => {
    const tool = fakeSecretTool();
    const data = mkdtempSync(path.join(dir, 'km-locked-'));
    const first = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0);
    await first.setUp();
    await first.confirm();
    tool.keyring.locked = true;
    const problems: string[] = [];
    let changes = 0;
    const second = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0, { onProblem: (p) => problems.push(p), onChange: () => changes++ });
    const before = attempts(tool);
    for (let n = 0; n < 3; n++) expect(await second.status()).toMatchObject({ available: false, keystore: 'session', persistent: false, problem: 'locked' });
    expect(attempts(tool)).toBe(before + 1);
    expect(problems).toEqual(['locked']);
    expect(changes).toBe(1);
    tool.keyring.locked = false;
    await second.retry();
    expect(await second.status()).toMatchObject({ available: true, keystore: 'libsecret', persistent: true, problem: null });
    expect(changes).toBe(2);
  });

  it('a passphrase typed while the keyring is locked is kept in memory, stored at the next backup, and the next start needs none', async () => {
    const tool = fakeSecretTool();
    const data = mkdtempSync(path.join(dir, 'km-typed-'));
    const first = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0);
    const { passphrase } = await first.setUp();
    await first.confirm();
    tool.items.clear();
    let installed = false;
    const second = new KeyManager(data, libsecretKeystore(data, () => (installed ? tool.run : null)), now, 0);
    expect(await second.status()).toMatchObject({ available: false, problem: 'no-tool' });
    await second.unlock(passphrase ?? '');
    expect(await second.status()).toMatchObject({ available: true, keystore: 'session', persistent: false, problem: 'no-tool' });
    // secret-tool is installed meanwhile: a nightly backup tries again, but not more often than the limit.
    installed = true;
    await second.writingKey('scheduled');
    expect(tool.items.size).toBe(0);
    time = new Date(time.getTime() + KEYRING_RETRY_MS);
    await second.writingKey('scheduled');
    expect(tool.items.size).toBe(1);
    expect(await second.status()).toMatchObject({ keystore: 'libsecret', persistent: true, problem: null });
    const third = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0);
    expect(await third.status()).toMatchObject({ available: true });
  });

  it('old keys in a keyring that was locked during a reset are not overwritten: both keys are there after it is unlocked', async () => {
    const tool = fakeSecretTool();
    const data = mkdtempSync(path.join(dir, 'km-merge-'));
    const first = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0);
    await first.setUp();
    await first.confirm();
    const old = first.meta()?.keyCheck ?? '';
    tool.keyring.locked = true;
    const second = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0);
    await second.replace(null, 'my own passphrase');
    expect(await second.status()).toMatchObject({ available: true, persistent: false });
    expect(second.opens(old)).toBe(false);
    tool.keyring.locked = false;
    await second.retry();
    expect(second.opens(old)).toBe(true);
    const third = new KeyManager(data, libsecretKeystore(data, tool.find), now, 0);
    expect(await third.status()).toMatchObject({ available: true });
    expect(third.opens(old)).toBe(true);
  });
});
