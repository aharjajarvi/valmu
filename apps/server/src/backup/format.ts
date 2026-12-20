// The encrypted backup file (task T-029, spec § 3.3 "Backups are encrypted (AES-256-GCM, key
// derived from a passphrase)"). Only Node's built-in `node:crypto` is used: scrypt, HKDF-SHA256,
// HMAC-SHA256 and AES-256-GCM, composed as below; no own cipher.
//
// Layout (format version 1; every integer big-endian):
//
//   magic        8 bytes   89 56 4C 4D 42 0D 0A 1A   ("\x89VLMB\r\n\x1a", not a text marker)
//   version      1 byte    0x01
//   headerLength 4 bytes   length of the header JSON, at most 64 KiB
//   header       n bytes   UTF-8 JSON (`BackupHeader`): KDF name and parameters, the KDF salt, the
//                          key check, the file salt, the chunk size and plain metadata (IDs, times,
//                          the verification result; never user content)
//   chunk 0 … k            each: plainLength (4 bytes, ≤ chunkSize), flags (1 byte: 0 = more follow,
//                          1 = the last chunk), ciphertext (plainLength bytes), GCM tag (16 bytes)
//
// Keys and nonces:
//   master key  = scrypt(passphrase NFC, kdfSalt (16 random bytes), 32 bytes, N = 2^17, r = 8, p = 1)
//   key check   = HMAC-SHA256(master key, "valmu backup v1 key check")[0..16]  (tells a wrong
//                 passphrase from a damaged file; reveals nothing about the key)
//   file key    = HKDF-SHA256(master key, salt = fileSalt (32 random bytes per file), info
//                 "valmu backup v1 file key", 32 bytes): a new key for every file
//   nonce of chunk i = 4 zero bytes || uint64(i): unique within the file, and the file key is never
//                 used for another file, so a (key, nonce) pair never repeats
//   AAD of chunk i  = SHA-256(magic .. header) || uint64(i) || flags || uint32(plainLength): the
//                 header, the position, the last-chunk flag and the length are authenticated, so a
//                 changed header, a reordered, dropped or repeated chunk, and a cut-off file all fail
//
// Reading verifies each chunk's tag before its bytes are handed on, requires exactly one last chunk
// at the end and nothing after it. The plaintext is written to a temporary file that is removed on
// any failure; the caller renames it into place only after the whole file verified.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import { type FileHandle, open, rm } from 'node:fs/promises';

export const MAGIC = Buffer.from([0x89, 0x56, 0x4c, 0x4d, 0x42, 0x0d, 0x0a, 0x1a]);
export const FORMAT_VERSION = 1;
export const KEY_BYTES = 32;
export const TAG_BYTES = 16;
export const DEFAULT_CHUNK_SIZE = 1024 * 1024;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_CHUNK_SIZE = 16 * 1024 * 1024;

/** The KDF parameters of new keys: scrypt with N = 2^17, r = 8, p = 1 (about 128 MiB and 0.3 s). */
export const KDF_DEFAULTS = { name: 'scrypt', log2N: 17, r: 8, p: 1 } as const;
/** The range a reader accepts, so a crafted header cannot make the KDF run for ever. */
const KDF_LIMITS = { log2N: [14, 20], r: [1, 32], p: [1, 16] } as const;

export interface KdfParams {
  name: 'scrypt';
  log2N: number;
  r: number;
  p: number;
  /** Base64 of 16 random bytes. */
  salt: string;
}

/** Plain metadata of a backup file: IDs, times and counts only, never user content. */
export interface BackupMeta {
  app: 'valmu';
  /** `workspace` or `instance`: a database; `attachment`: one copied attachment file. */
  kind: 'workspace' | 'instance' | 'attachment';
  workspaceId?: string;
  createdAt?: string;
  appVersion?: string;
  schemaVersion?: number;
  /** Size of the plaintext in bytes. */
  size?: number;
  /** The checks the copy passed before it was encrypted. */
  verification?: { integrity: 'ok'; invariants: number; tables: number; rows: number };
}

export interface BackupHeader {
  kdf: KdfParams;
  /** Base64 of the 16-byte key check. */
  keyCheck: string;
  /** Base64 of the 32-byte file salt. */
  fileSalt: string;
  chunkSize: number;
  meta: BackupMeta;
}

/** Why a backup file could not be read. The message never holds a key or a passphrase. */
export class BackupFormatError extends Error {
  constructor(
    /**
     * `not-a-backup`: no magic or an unknown version; `bad-header`: the header cannot be read;
     * `wrong-key`: the passphrase or key does not belong to this file; `damaged`: a tag failed,
     * the file is cut off, or bytes follow its last chunk.
     */
    readonly code: 'not-a-backup' | 'bad-header' | 'wrong-key' | 'damaged',
    message: string,
  ) {
    super(message);
    this.name = 'BackupFormatError';
  }
}

// --- keys ---------------------------------------------------------------------------------

const KEY_CHECK_INFO = 'valmu backup v1 key check';
const FILE_KEY_INFO = 'valmu backup v1 file key';
const NAME_KEY_INFO = 'valmu backup v1 attachment names';

/** A new random passphrase: 6 groups of 5 characters of a 32-letter alphabet (150 bits). */
export function generatePassphrase(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const groups: string[] = [];
  for (let g = 0; g < 6; g++) {
    let s = '';
    for (let i = 0; i < 5; i++) s += alphabet[randomInt(alphabet.length)];
    groups.push(s);
  }
  return groups.join('-');
}

/** The passphrase as the KDF reads it: Unicode NFC, without leading and trailing white space. */
export function normalisePassphrase(passphrase: string): string {
  return passphrase.normalize('NFC').trim();
}

export function newKdfParams(): KdfParams {
  return { ...KDF_DEFAULTS, salt: randomBytes(16).toString('base64') };
}

function checkKdf(kdf: unknown): KdfParams {
  const k = kdf as Partial<KdfParams> | null;
  const within = (v: unknown, [lo, hi]: readonly [number, number]) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  if (
    k?.name !== 'scrypt' ||
    !within(k.log2N, KDF_LIMITS.log2N) ||
    !within(k.r, KDF_LIMITS.r) ||
    !within(k.p, KDF_LIMITS.p) ||
    typeof k.salt !== 'string' ||
    Buffer.from(k.salt, 'base64').length !== 16
  ) {
    throw new BackupFormatError('bad-header', 'the backup header has no valid key derivation parameters');
  }
  return { name: 'scrypt', log2N: k.log2N as number, r: k.r as number, p: k.p as number, salt: k.salt };
}

/** The master key of a passphrase (scrypt, the parameters of `kdf`). */
export function deriveMasterKey(passphrase: string, kdf: KdfParams): Promise<Buffer> {
  const params = checkKdf(kdf);
  const N = 2 ** params.log2N;
  return new Promise((resolve, reject) => {
    scrypt(
      normalisePassphrase(passphrase),
      Buffer.from(params.salt, 'base64'),
      KEY_BYTES,
      { N, r: params.r, p: params.p, maxmem: 256 * N * params.r + 16 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

/** The key check of a master key (16 bytes, base64). */
export function keyCheckOf(masterKey: Buffer): string {
  return createHmac('sha256', masterKey).update(KEY_CHECK_INFO).digest().subarray(0, 16).toString('base64');
}

/** True when `masterKey` is the key whose check is `keyCheck` (compared in constant time). */
export function keyMatches(masterKey: Buffer, keyCheck: string): boolean {
  const a = Buffer.from(keyCheckOf(masterKey), 'base64');
  const b = Buffer.from(keyCheck, 'base64');
  return a.length === b.length && timingSafeEqual(a, b);
}

function fileKey(masterKey: Buffer, fileSalt: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', masterKey, fileSalt, FILE_KEY_INFO, KEY_BYTES));
}

/**
 * The name of an attachment's encrypted copy in the backup target: an HMAC of its SHA-256 under a
 * key derived from the master key, so the target does not show which known files it holds, and the
 * same file is still stored once (spec § 3 "incrementally (by sha256)").
 */
export function attachmentObjectName(masterKey: Buffer, sha256: string): string {
  const nameKey = Buffer.from(hkdfSync('sha256', masterKey, Buffer.alloc(0), NAME_KEY_INFO, KEY_BYTES));
  return createHmac('sha256', nameKey).update(sha256).digest('hex');
}

// --- writing ------------------------------------------------------------------------------

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
}

function u64(n: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
}

function nonceOf(index: number): Buffer {
  return Buffer.concat([Buffer.alloc(4), u64(index)]);
}

function aadOf(headerDigest: Buffer, index: number, flags: number, length: number): Buffer {
  return Buffer.concat([headerDigest, u64(index), Buffer.from([flags]), u32(length)]);
}

/** Options of the writer; tests pass a small `chunkSize`, and the fault hook of the backup job. */
export interface EncryptOptions {
  chunkSize?: number;
  /** Called before each write to the output; may throw to simulate a full or read-only target. */
  beforeWrite?: () => void;
}

/**
 * Encrypts the file `source` into `target` (created, must not exist). Reads and writes one chunk at
 * a time, so the size of the file does not matter. The output is flushed to disk before it returns.
 */
export async function encryptFile(source: string, target: string, masterKey: Buffer, kdf: KdfParams, meta: BackupMeta, options: EncryptOptions = {}): Promise<{ bytes: number }> {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const fileSalt = randomBytes(32);
  const key = fileKey(masterKey, fileSalt);
  const header: BackupHeader = { kdf, keyCheck: keyCheckOf(masterKey), fileSalt: fileSalt.toString('base64'), chunkSize, meta };
  const headerJson = Buffer.from(JSON.stringify(header), 'utf8');
  const prefix = Buffer.concat([MAGIC, Buffer.from([FORMAT_VERSION]), u32(headerJson.length), headerJson]);
  const headerDigest = createHash('sha256').update(prefix).digest();
  const input = await open(source, 'r');
  let output: FileHandle | undefined;
  let written = 0;
  const write = async (buf: Buffer) => {
    options.beforeWrite?.();
    await output?.write(buf);
    written += buf.length;
  };
  try {
    output = await open(target, 'wx');
    await write(prefix);
    const size = (await input.stat()).size;
    const buffer = Buffer.alloc(chunkSize);
    let position = 0;
    let index = 0;
    for (;;) {
      const { bytesRead } = await input.read(buffer, 0, chunkSize, position);
      position += bytesRead;
      const last = position >= size || bytesRead === 0;
      const flags = last ? 1 : 0;
      const plain = buffer.subarray(0, bytesRead);
      const cipher = createCipheriv('aes-256-gcm', key, nonceOf(index), { authTagLength: TAG_BYTES });
      cipher.setAAD(aadOf(headerDigest, index, flags, plain.length));
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      await write(Buffer.concat([u32(plain.length), Buffer.from([flags]), body, cipher.getAuthTag()]));
      index++;
      if (last) break;
    }
    await output.sync();
    return { bytes: written };
  } catch (err) {
    // Only a file this call created is removed.
    if (output) {
      await output.close().catch(() => undefined);
      output = undefined;
      await rm(target, { force: true }).catch(() => undefined);
    }
    throw err;
  } finally {
    await input.close();
    await output?.close();
  }
}

// --- reading ------------------------------------------------------------------------------

async function readExactly(handle: FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) break;
    done += bytesRead;
  }
  return buffer.subarray(0, done);
}

/** The header of an open backup file and where its first chunk starts. */
async function readPrefix(handle: FileHandle): Promise<{ header: BackupHeader; headerDigest: Buffer; offset: number }> {
  const start = await readExactly(handle, MAGIC.length + 5, 0);
  if (start.length < MAGIC.length + 5 || !start.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupFormatError('not-a-backup', 'the file is not a Valmu backup');
  }
  const version = start[MAGIC.length];
  if (version !== FORMAT_VERSION) throw new BackupFormatError('not-a-backup', `the backup format version ${version} is not known to this app`);
  const length = start.readUInt32BE(MAGIC.length + 1);
  if (length < 2 || length > MAX_HEADER_BYTES) throw new BackupFormatError('bad-header', 'the backup header has an impossible length');
  const json = await readExactly(handle, length, start.length);
  if (json.length !== length) throw new BackupFormatError('damaged', 'the backup file is cut off inside its header');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json.toString('utf8'));
  } catch {
    throw new BackupFormatError('bad-header', 'the backup header is not valid JSON');
  }
  const h = parsed as Partial<BackupHeader> | null;
  const kdf = checkKdf(h?.kdf);
  const keyCheck = typeof h?.keyCheck === 'string' && Buffer.from(h.keyCheck, 'base64').length === 16 ? h.keyCheck : undefined;
  const fileSalt = typeof h?.fileSalt === 'string' && Buffer.from(h.fileSalt, 'base64').length === 32 ? h.fileSalt : undefined;
  const chunkSize = h?.chunkSize;
  const meta = h?.meta;
  if (
    !keyCheck ||
    !fileSalt ||
    typeof chunkSize !== 'number' ||
    !Number.isInteger(chunkSize) ||
    chunkSize < 1 ||
    chunkSize > MAX_CHUNK_SIZE ||
    !meta ||
    meta.app !== 'valmu' ||
    !['workspace', 'instance', 'attachment'].includes(meta.kind)
  ) {
    throw new BackupFormatError('bad-header', 'the backup header is incomplete');
  }
  const prefix = Buffer.concat([start, json]);
  return {
    header: { kdf, keyCheck, fileSalt, chunkSize, meta },
    headerDigest: createHash('sha256').update(prefix).digest(),
    offset: prefix.length,
  };
}

/** Reads only the header of a backup file (no key needed). Its content is authenticated only by a full decrypt. */
export async function readBackupHeader(file: string): Promise<BackupHeader> {
  const handle = await open(file, 'r');
  try {
    return (await readPrefix(handle)).header;
  } finally {
    await handle.close();
  }
}

/** Gives the master key for a header, or throws (`wrong-key` or the caller's own error). */
export type KeyResolver = (header: BackupHeader) => Promise<Buffer> | Buffer;

/**
 * Decrypts `source` into `target` (created, must not exist). Every chunk's tag is verified before
 * its plaintext is written; any failure removes `target` and throws `BackupFormatError`, so no
 * partial output is left that could pass for a whole file.
 */
export async function decryptFile(source: string, target: string, resolveKey: KeyResolver): Promise<{ header: BackupHeader; bytes: number }> {
  const input = await open(source, 'r');
  let output: FileHandle | undefined;
  try {
    const { header, headerDigest, offset } = await readPrefix(input);
    const masterKey = await resolveKey(header);
    if (!keyMatches(masterKey, header.keyCheck)) throw new BackupFormatError('wrong-key', 'the passphrase or key does not belong to this backup');
    const key = fileKey(masterKey, Buffer.from(header.fileSalt, 'base64'));
    const size = (await input.stat()).size;
    output = await open(target, 'wx');
    let position = offset;
    let index = 0;
    let bytes = 0;
    for (;;) {
      const head = await readExactly(input, 5, position);
      if (head.length < 5) throw new BackupFormatError('damaged', `the backup file is cut off before chunk ${index}`);
      const length = head.readUInt32BE(0);
      const flags = head[4] ?? 0;
      if (length > header.chunkSize || (flags !== 0 && flags !== 1)) throw new BackupFormatError('damaged', `chunk ${index} has an impossible length or flag`);
      const body = await readExactly(input, length + TAG_BYTES, position + 5);
      if (body.length !== length + TAG_BYTES) throw new BackupFormatError('damaged', `the backup file is cut off inside chunk ${index}`);
      const decipher = createDecipheriv('aes-256-gcm', key, nonceOf(index), { authTagLength: TAG_BYTES });
      decipher.setAAD(aadOf(headerDigest, index, flags, length));
      decipher.setAuthTag(body.subarray(length));
      let plain: Buffer;
      try {
        // `final()` checks the tag; nothing of this chunk is written before it passed.
        plain = Buffer.concat([decipher.update(body.subarray(0, length)), decipher.final()]);
      } catch {
        throw new BackupFormatError('damaged', `chunk ${index} fails its authentication tag: the file is damaged or was changed`);
      }
      await output.write(plain);
      bytes += plain.length;
      position += 5 + length + TAG_BYTES;
      index++;
      if (flags === 1) break;
    }
    if (position !== size) throw new BackupFormatError('damaged', 'bytes follow the last chunk of the backup file');
    await output.sync();
    return { header, bytes };
  } catch (err) {
    // Only a file this call created is removed.
    if (output) {
      await output.close().catch(() => undefined);
      output = undefined;
      await rm(target, { force: true }).catch(() => undefined);
    }
    throw err;
  } finally {
    await input.close();
    await output?.close();
  }
}
