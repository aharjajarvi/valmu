// T-029 C2, C7 (spec § 3.3, § 12.5 "Backup encryption"): the encrypted backup file. Every guard of
// the format has its own test: the tag of every chunk is verified before its bytes are trusted, a
// nonce never repeats under one key, a cut-off, reordered or changed file fails, a wrong passphrase
// fails, and none of these leaves an output file behind.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  attachmentObjectName,
  BackupFormatError,
  type BackupMeta,
  decryptFile,
  deriveMasterKey,
  encryptFile,
  generatePassphrase,
  KDF_DEFAULTS,
  type KdfParams,
  keyCheckOf,
  MAGIC,
  newKdfParams,
  readBackupHeader,
  TAG_BYTES,
} from '../../src/backup/format.ts';

const META: BackupMeta = { app: 'valmu', kind: 'workspace', workspaceId: '01KF0E44M0KV7ZPC9NYXPXTX31', createdAt: '2026-01-15T09:00:00.000Z' };
const MARKER = 'T029-PLAIN-TEXT-MARKER-åäö';
const SQLITE_HEADER = Buffer.from('SQLite format 3\u0000', 'latin1');

let dir: string;
let kdf: KdfParams;
let key: Buffer;
let passphrase: string;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'valmu-backup-format-'));
  passphrase = generatePassphrase();
  kdf = newKdfParams();
  key = await deriveMasterKey(passphrase, kdf);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const file = (name: string) => path.join(dir, `${n++}-${name}`);

/** A plaintext that starts like an SQLite file and holds the marker string many times. */
function plaintext(bytes: number): Buffer {
  const body = Buffer.alloc(bytes);
  SQLITE_HEADER.copy(body, 0);
  const marker = Buffer.from(MARKER, 'utf8');
  for (let i = 64; i + marker.length < bytes; i += 997) marker.copy(body, i);
  return body;
}

async function encrypted(plain: Buffer, chunkSize = 256): Promise<{ source: string; target: string }> {
  const source = file('plain.db');
  writeFileSync(source, plain);
  const target = file('backup.vbak');
  await encryptFile(source, target, key, kdf, META, { chunkSize });
  return { source, target };
}

/** The chunks of an encrypted file: offset and length of each (header excluded). */
function chunks(bytes: Buffer): { start: number; end: number; flags: number }[] {
  const headerLength = bytes.readUInt32BE(MAGIC.length + 1);
  let pos = MAGIC.length + 5 + headerLength;
  const out: { start: number; end: number; flags: number }[] = [];
  while (pos < bytes.length) {
    const len = bytes.readUInt32BE(pos);
    const flags = bytes[pos + 4] ?? 0;
    const end = pos + 5 + len + TAG_BYTES;
    out.push({ start: pos, end, flags });
    pos = end;
  }
  return out;
}

async function decryptFails(source: string, code: BackupFormatError['code'], withKey: Buffer = key): Promise<void> {
  const out = file('restored.db');
  const err = await decryptFile(source, out, () => withKey).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BackupFormatError);
  expect((err as BackupFormatError).code).toBe(code);
  // Nothing that could pass for a restored file is left.
  expect(existsSync(out)).toBe(false);
}

describe('T-029 backup file format (spec § 3.3: AES-256-GCM, key derived from a passphrase)', () => {
  it('round-trips a file of many chunks byte for byte, and an empty file', async () => {
    for (const size of [0, 1, 255, 256, 257, 10_000]) {
      const plain = plaintext(size);
      const { target } = await encrypted(plain);
      const out = file('restored.db');
      const { header, bytes } = await decryptFile(target, out, () => key);
      expect(bytes).toBe(size);
      expect(readFileSync(out).equals(plain)).toBe(true);
      expect(header.meta).toEqual(META);
    }
  });

  it('T1: the backup file has no SQLite header and no plain-text marker, though its plaintext has both', async () => {
    const plain = plaintext(20_000);
    expect(plain.includes(SQLITE_HEADER)).toBe(true);
    expect(plain.includes(Buffer.from(MARKER, 'utf8'))).toBe(true);
    const { target } = await encrypted(plain);
    const bytes = readFileSync(target);
    expect(bytes.includes(SQLITE_HEADER)).toBe(false);
    expect(bytes.includes(Buffer.from(MARKER, 'utf8'))).toBe(false);
    expect(bytes.includes(Buffer.from('T029-PLAIN', 'utf8'))).toBe(false);
    expect(bytes.subarray(0, MAGIC.length).equals(MAGIC)).toBe(true);
  });

  it('the header names the KDF and its parameters (scrypt, N = 2^17, r = 8, p = 1, a 16-byte random salt) and holds no key', async () => {
    const { target } = await encrypted(plaintext(10));
    const header = await readBackupHeader(target);
    expect(header.kdf).toEqual({ ...KDF_DEFAULTS, salt: kdf.salt });
    expect(Buffer.from(header.kdf.salt, 'base64')).toHaveLength(16);
    expect(header.keyCheck).toBe(keyCheckOf(key));
    const text = readFileSync(target).toString('latin1');
    expect(text.includes(key.toString('base64'))).toBe(false);
    expect(text.includes(key.toString('hex'))).toBe(false);
    expect(text.includes(passphrase)).toBe(false);
    expect(newKdfParams().salt).not.toBe(newKdfParams().salt);
  });

  it('a nonce never repeats under one key: the same plaintext twice gives other ciphertext, and equal chunks of one file differ', async () => {
    const plain = Buffer.alloc(256 * 4, 7);
    const a = readFileSync((await encrypted(plain)).target);
    const b = readFileSync((await encrypted(plain)).target);
    const [ca, cb] = [chunks(a), chunks(b)];
    expect(ca).toHaveLength(4);
    // Two files: a new file salt, so a new file key (HKDF), so the same nonce 0 never meets the same key.
    expect(a.subarray(ca[0]?.start, ca[0]?.end).equals(b.subarray(cb[0]?.start, cb[0]?.end))).toBe(false);
    // One file: four equal plaintext chunks, four different ciphertexts (nonce = chunk number).
    // The ciphertext only, without the tag: the tag differs anyway (the chunk number is in the AAD).
    const bodies = ca.map((c) => a.subarray(c.start + 5, c.end - TAG_BYTES).toString('hex'));
    expect(new Set(bodies).size).toBe(4);
  });

  it('a wrong passphrase fails clearly (wrong-key) and writes nothing', async () => {
    const { target } = await encrypted(plaintext(1000));
    const wrong = await deriveMasterKey(`${passphrase}x`, kdf);
    await decryptFails(target, 'wrong-key', wrong);
  });

  it('the tag is verified before any byte is trusted: one changed byte in any chunk, its tag or its length fails and leaves no output', async () => {
    const { target } = await encrypted(plaintext(2000));
    const bytes = readFileSync(target);
    const list = chunks(bytes);
    for (const [i, c] of list.entries()) {
      for (const at of [c.start + 2, c.start + 5, c.end - TAG_BYTES - 1, c.end - 1]) {
        const changed = Buffer.from(bytes);
        changed[at] = (changed[at] ?? 0) ^ 0x01;
        const damaged = file(`chunk${i}-byte${at}.vbak`);
        writeFileSync(damaged, changed);
        await decryptFails(damaged, 'damaged');
      }
    }
  });

  it('a changed header fails: its digest is part of every chunk', async () => {
    const { target } = await encrypted(plaintext(600));
    const bytes = readFileSync(target);
    const text = bytes.toString('latin1');
    // Change the workspace ID in the plain metadata, keeping the length.
    const at = text.indexOf(META.workspaceId ?? '');
    const changed = Buffer.from(bytes);
    changed[at + 25] = changed[at + 25] === 0x31 ? 0x32 : 0x31;
    const damaged = file('header.vbak');
    writeFileSync(damaged, changed);
    await decryptFails(damaged, 'damaged');
  });

  it('truncation is detected: a file cut at any point, also exactly after a whole chunk, fails', async () => {
    const { target } = await encrypted(plaintext(1500));
    const bytes = readFileSync(target);
    const list = chunks(bytes);
    const cuts = [...list.map((c) => c.end).slice(0, -1), ...list.map((c) => c.start + 3), bytes.length - 1, MAGIC.length + 7];
    for (const cut of cuts) {
      const short = file(`cut${cut}.vbak`);
      writeFileSync(short, bytes.subarray(0, cut));
      const err = await decryptFile(short, file('restored.db'), () => key).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err, `cut at ${cut}`).toBeInstanceOf(BackupFormatError);
      expect(['damaged', 'bad-header']).toContain((err as BackupFormatError).code);
    }
    expect(list.at(-1)?.flags).toBe(1);
    expect(list.slice(0, -1).every((c) => c.flags === 0)).toBe(true);
  });

  it('reordering, dropping or repeating a chunk fails, and so do bytes after the last chunk', async () => {
    const { target } = await encrypted(plaintext(256 * 4));
    const bytes = readFileSync(target);
    const list = chunks(bytes);
    const part = (i: number) => bytes.subarray(list[i]?.start, list[i]?.end);
    const head = bytes.subarray(0, list[0]?.start);
    const variants = {
      swapped: Buffer.concat([head, part(1), part(0), part(2), part(3)]),
      dropped: Buffer.concat([head, part(0), part(2), part(3)]),
      repeated: Buffer.concat([head, part(0), part(0), part(1), part(2), part(3)]),
      trailing: Buffer.concat([bytes, Buffer.from([0])]),
      trailingChunk: Buffer.concat([bytes, part(3)]),
    };
    expect(list).toHaveLength(4);
    for (const [name, content] of Object.entries(variants)) {
      const f = file(`${name}.vbak`);
      writeFileSync(f, content);
      await decryptFails(f, 'damaged');
    }
  });

  it('a file that is not a backup, and a header with a KDF outside the accepted range, are refused before any key is derived', async () => {
    const plain = file('plain.db');
    writeFileSync(plain, plaintext(100));
    await decryptFails(plain, 'not-a-backup');
    const { target } = await encrypted(plaintext(10));
    const text = readFileSync(target).toString('latin1').replace('"log2N":17', '"log2N":30');
    const hostile = file('hostile.vbak');
    writeFileSync(hostile, Buffer.from(text, 'latin1'));
    let resolved = false;
    const err = await decryptFile(hostile, file('restored.db'), () => {
      resolved = true;
      return key;
    }).catch((e: unknown) => e);
    expect((err as BackupFormatError).code).toBe('bad-header');
    expect(resolved).toBe(false);
  });

  it('an attachment object is named by a keyed hash of its SHA-256, not by the SHA-256', () => {
    const sha = createHash('sha256').update('x').digest('hex');
    const name = attachmentObjectName(key, sha);
    expect(name).toMatch(/^[0-9a-f]{64}$/);
    expect(name).not.toBe(sha);
    expect(attachmentObjectName(key, sha)).toBe(name);
  });

  it('a generated passphrase has 6 groups of 5 characters (150 bits) and differs every time', () => {
    const a = generatePassphrase();
    expect(a).toMatch(/^[A-HJ-NP-Z2-9]{5}(?:-[A-HJ-NP-Z2-9]{5}){5}$/);
    expect(generatePassphrase()).not.toBe(a);
  });
});
