// Single instance (spec § 3.3): an exclusive lock on the data directory.
//
// The lock is a local socket whose name is derived from the data directory's canonical path:
// a named pipe `\\.\pipe\valmu-<hash>` on Windows, a Unix socket elsewhere. Only one process can
// listen on it, and the operating system releases it when the process ends, also after a crash,
// so no stale lock is left. A second start connects to the socket instead and reads the URL of
// the running instance. Acquiring the lock reads and writes nothing in the data directory
// (on Linux it may remove a stale socket file of a crashed process).
import { createHash } from 'node:crypto';
import { realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface HeldLock {
  /** Sets the URL that a second start is told. */
  setUrl(url: string): void;
  release(): Promise<void>;
  /** The socket path (diagnostics). */
  readonly address: string;
}

export type LockResult =
  | { status: 'acquired'; lock: HeldLock }
  | { status: 'held'; url: string | null; pid: number | null; address: string };

/** The canonical form of `dataDir`: real path, no trailing separator, lower case on Windows. */
export function canonicalDataDir(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  let resolved = path.resolve(dataDir);
  try {
    resolved = realpathSync.native(resolved);
  } catch {
    // Not created yet; the resolved path is the best name.
  }
  resolved = resolved.replace(/[\\/]+$/, '');
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** The lock socket's address for `dataDir`. */
export function lockAddress(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  const canonical = canonicalDataDir(dataDir, platform);
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 32);
  if (platform === 'win32') return `\\\\.\\pipe\\valmu-${hash}`;
  // A Unix socket path is limited to about 100 bytes; fall back to the temp folder.
  const inside = path.join(canonical, '.instance.sock');
  return Buffer.byteLength(inside) < 100 ? inside : path.join(tmpdir(), `valmu-${hash}.sock`);
}

function listen(server: net.Server, address: string): Promise<NodeJS.ErrnoException | null> {
  return new Promise((resolve) => {
    const onError = (err: NodeJS.ErrnoException): void => resolve(err);
    server.once('error', onError);
    server.listen(address, () => {
      server.off('error', onError);
      resolve(null);
    });
  });
}

/** Connects to a held lock and reads the running instance's answer. */
function ask(address: string, timeoutMs: number): Promise<{ url: string | null; pid: number | null } | 'refused'> {
  return new Promise((resolve) => {
    let text = '';
    const socket = net.connect(address);
    socket.setTimeout(timeoutMs);
    socket.on('data', (d: Buffer) => {
      text += d.toString('utf8');
    });
    const finish = (): void => {
      try {
        const parsed = JSON.parse(text) as { url?: unknown; pid?: unknown };
        resolve({
          url: typeof parsed.url === 'string' ? parsed.url : null,
          pid: typeof parsed.pid === 'number' ? parsed.pid : null,
        });
      } catch {
        resolve({ url: null, pid: null });
      }
    };
    socket.once('end', finish);
    socket.once('timeout', () => {
      socket.destroy();
      resolve({ url: null, pid: null });
    });
    socket.once('error', (err: NodeJS.ErrnoException) => {
      resolve(err.code === 'ECONNREFUSED' || err.code === 'ENOENT' ? 'refused' : { url: null, pid: null });
    });
  });
}

export async function acquireInstanceLock(dataDir: string, timeoutMs = 3_000): Promise<LockResult> {
  const address = lockAddress(dataDir);
  let url: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const server = net.createServer((socket) => {
      socket.end(`${JSON.stringify({ app: 'valmu', url, pid: process.pid })}\n`);
    });
    const err = await listen(server, address);
    if (!err) {
      // The lock must not keep the process alive on its own.
      server.unref();
      return {
        status: 'acquired',
        lock: {
          address,
          setUrl: (u) => {
            url = u;
          },
          release: () => new Promise<void>((resolve) => server.close(() => resolve())),
        },
      };
    }
    if (err.code !== 'EADDRINUSE') throw err;
    const answer = await ask(address, timeoutMs);
    if (answer !== 'refused') return { status: 'held', ...answer, address };
    // A Unix socket file left by a crashed process: nobody listens. Remove it and try again.
    if (process.platform === 'win32') return { status: 'held', url: null, pid: null, address };
    rmSync(address, { force: true });
  }
  return { status: 'held', url: null, pid: null, address };
}
