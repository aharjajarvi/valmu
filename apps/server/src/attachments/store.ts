// Where attachment files are (task T-016; spec § 3 "Attachments: a configurable folder (default
// `files` inside the workspace's data directory)", § 3.2, § 11 "Identical files are stored once (by
// `sha256`)").
//
// A copy is the file `<data dir>/<workspace dir>/files/<sha256>`: the name the user gave is never
// part of a path. An upload is written to a temporary name in that folder, hashed while it is
// written, and renamed to its hash; a file that is there already is kept and the upload removed.
//
// Every read and write first resolves the real path (junctions, symbolic links and 8.3 short names,
// like the real-data guard of D-041) and refuses anything that is not inside the folder where it
// belongs: the attachment folder for a copy, the folder of its file root for a reference.
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { relativeFilePath } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import { canonical } from '../config.ts';

/** The attachment folder's name inside a workspace folder. */
export const ATTACHMENT_DIR = 'files';
/** The prefix of an upload's temporary file; a start removes leftovers. */
export const UPLOAD_PREFIX = '.upload-';

const SHA256 = /^[0-9a-f]{64}$/;

/** True when `real` (a real path) is inside `folder` (a real path), compared case-insensitively on Windows. */
export function isInside(real: string, folder: string, platform: NodeJS.Platform = process.platform): boolean {
  const norm = (p: string) => {
    const trimmed = p.replace(/[\\/]+$/, '');
    return platform === 'win32' ? trimmed.toLowerCase() : trimmed;
  };
  const r = norm(real);
  const f = norm(folder);
  return r.startsWith(`${f}${path.sep}`) || r.startsWith(`${f}/`);
}

/**
 * The attachment folder of a workspace as it must be: the real path of the data directory, then the
 * workspace folder and `files` as they are named. A junction or link at either of those two places
 * makes the real path of a file differ from this, and the file is refused.
 */
export function expectedAttachmentDir(dataDir: string, workspaceDir: string): string {
  return path.join(canonical(dataDir), workspaceDir, ATTACHMENT_DIR);
}

function realOrUndefined(p: string): string | undefined {
  try {
    return realpathSync.native(p);
  } catch {
    return undefined;
  }
}

function sameRealPath(a: string, b: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? p.replace(/[\\/]+$/, '').toLowerCase() : p.replace(/[\\/]+$/, ''));
  return norm(a) === norm(b);
}

/**
 * The attachment folder, created when missing, after the check that it is a real folder at its
 * place (no junction or link): uploads are written only there.
 */
export function attachmentDirForWrite(dataDir: string, workspaceDir: string): string {
  const folder = path.join(dataDir, workspaceDir, ATTACHMENT_DIR);
  mkdirSync(folder, { recursive: true });
  const real = realOrUndefined(folder);
  if (!real || !sameRealPath(real, expectedAttachmentDir(dataDir, workspaceDir)) || !lstatSync(folder).isDirectory()) {
    throw new ApiError('file-missing', 'the attachment folder is not a folder inside the workspace folder');
  }
  return real;
}

/** The real path of a stored copy, or undefined when it is missing or resolves outside the attachment folder. */
export function storedFilePath(dataDir: string, workspaceDir: string, sha256: string): string | undefined {
  if (!SHA256.test(sha256)) return undefined;
  const real = realOrUndefined(path.join(dataDir, workspaceDir, ATTACHMENT_DIR, sha256));
  if (!real || !isInside(real, expectedAttachmentDir(dataDir, workspaceDir))) return undefined;
  try {
    return statSync(real).isFile() ? real : undefined;
  } catch {
    return undefined;
  }
}

/** What an upload stored. */
export interface StoredUpload {
  sha256: string;
  size: number;
  /** The first bytes, for the type check. */
  head: Uint8Array;
  /** False when the same file was stored already (spec § 11: stored once). */
  created: boolean;
}

/**
 * Writes a request body into the attachment folder: a temporary name first, hashed and counted while
 * it is written, then renamed to its SHA-256. Refuses (413 `file-too-large`) as soon as the body
 * passes `maxBytes`; the temporary file is removed on every failure.
 */
export async function storeUpload(folder: string, body: ReadableStream<Uint8Array> | null, maxBytes: number, signatureBytes: number): Promise<StoredUpload> {
  const temporary = path.join(folder, `${UPLOAD_PREFIX}${randomBytes(12).toString('hex')}.tmp`);
  const hash = createHash('sha256');
  const head: number[] = [];
  let size = 0;
  const out = createWriteStream(temporary, { flags: 'wx' });
  const write = (chunk: Uint8Array) =>
    new Promise<void>((resolve, reject) => {
      out.write(chunk, (err) => (err ? reject(err) : resolve()));
    });
  const close = () => new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
  try {
    // The temporary file exists before the first byte of the body is read (T-055). Without this wait
    // a body that fails early is answered before the open has made the file, and the file the open
    // makes afterwards is left behind.
    await once(out, 'ready');
    if (body) {
      const reader = body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new ApiError('file-too-large', `the file is larger than the limit of ${maxBytes} bytes`);
        }
        if (head.length < signatureBytes) head.push(...value.subarray(0, signatureBytes - head.length));
        hash.update(value);
        await write(value);
      }
    }
    await close();
    const sha256 = hash.digest('hex');
    const final = path.join(folder, sha256);
    if (existsSync(final)) {
      rmSync(temporary, { force: true });
      return { sha256, size, head: Uint8Array.from(head), created: false };
    }
    renameSync(temporary, final);
    return { sha256, size, head: Uint8Array.from(head), created: true };
  } catch (err) {
    out.destroy();
    rmSync(temporary, { force: true, maxRetries: 3, retryDelay: 50 });
    throw err;
  }
}

/** Removes temporary upload files that a stopped server left behind. */
export function removeUploadLeftovers(dataDir: string, workspaceDir: string): void {
  const folder = path.join(dataDir, workspaceDir, ATTACHMENT_DIR);
  if (!existsSync(folder)) return;
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(UPLOAD_PREFIX)) rmSync(path.join(folder, name), { force: true });
  }
}

/** The first bytes of a file, for the type check. */
export async function readHead(file: string, bytes: number): Promise<Uint8Array> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return new Uint8Array(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

/** How many bytes `fileStream` reads at a time. */
const STREAM_CHUNK = 64 * 1024;

/**
 * The bytes `0 … size - 1` of a file as a web stream, for a download. The file is opened at the first
 * read, not before, so an answer whose body is never read (a `HEAD` request, which Hono answers from
 * the `GET` route and then drops the body) opens nothing. The file is closed before the last bytes are
 * handed on, and when the reader cancels (the client went away), so no handle is left open once the
 * client has the whole file. On Windows an open handle stops the file's folder from being renamed or
 * deleted (T-018 W1: a relocated file root, `EPERM` on `rename`).
 */
export function fileStream(file: string, size: number): ReadableStream<Uint8Array> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let closed = false;
  let position = 0;
  const close = async () => {
    if (closed) return;
    closed = true;
    await handle?.close();
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (closed) return;
        handle ??= await open(file, 'r');
        const want = Math.min(STREAM_CHUNK, size - position);
        const buffer = Buffer.alloc(Math.max(want, 0));
        const { bytesRead } = want > 0 ? await handle.read(buffer, 0, want, position) : { bytesRead: 0 };
        position += bytesRead;
        // The end: the size the answer announced, or the file got shorter meanwhile.
        const last = bytesRead === 0 || position >= size;
        if (last) await close();
        if (bytesRead > 0) controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
        if (last) controller.close();
      } catch (err) {
        await close().catch(() => undefined);
        controller.error(err);
      }
    },
    async cancel() {
      await close();
    },
    // No read ahead: `pull` runs only when the reader asks, so an unread body opens nothing.
  }, { highWaterMark: 0 });
}

/** SHA-256 of a whole file (the invariant). */
export function hashFile(file: string): string {
  const hash = createHash('sha256');
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      hash.update(buffer.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

// --- file roots and references ---------------------------------------------------------------

/** The folder of a file root's path: absolute as it is, relative from the data directory. */
export function rootFolder(dataDir: string, rootPath: string): string {
  return path.resolve(dataDir, rootPath);
}

export type ResolvedReference = { state: 'ok'; file: string } | { state: 'missing' } | { state: 'outside' };

/**
 * The real path of a referenced file: the root's folder (its real path), then the parts of the
 * relative path. `missing` when the root is not set, its folder or the file is not there, or the path
 * is refused; `outside` when the real path of the file is not inside the root's real path (a link
 * inside the root that points elsewhere).
 */
export function resolveReference(dataDir: string, rootPath: string | undefined, relative: string): ResolvedReference {
  if (rootPath === undefined) return { state: 'missing' };
  const parts = relativeFilePath(relative);
  if (!parts) return { state: 'missing' };
  const root = realOrUndefined(rootFolder(dataDir, rootPath));
  if (!root) return { state: 'missing' };
  const real = realOrUndefined(path.join(root, ...parts));
  if (!real) return { state: 'missing' };
  if (!isInside(real, root)) return { state: 'outside' };
  try {
    return statSync(real).isFile() ? { state: 'ok', file: real } : { state: 'missing' };
  } catch {
    return { state: 'missing' };
  }
}
