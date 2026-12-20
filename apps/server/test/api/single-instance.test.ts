// T-008 C3 (spec § 3.3 "Single instance", § 12.5 "Single instance / tabs": a second server
// process exits without touching the files). Trap T2: the second start gets its own port
// (`VALMU_PORT=0`, a free port), so it can only stop because of the lock, never because the
// first instance's port is taken.
import { createHash } from 'node:crypto';
import { openDatabase } from '../../src/db/index.ts';
import { canonicalDataDir, lockAddress } from '../../src/instance-lock.ts';
import { cleanEnv, type IsolatedInstance, spawnServer, startIsolatedInstance } from '@valmu/testkit';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

interface Exit {
  code: number | null;
  lines: { msg?: string; url?: string; opener?: string; code?: string }[];
  output: string;
}

type FileState = Record<string, { size: number; sha256: string; mtimeMs: number } | { socket: true; ino: number; mtimeMs: number }>;

/**
 * Every file of the data directory with size, SHA-256 and modification time. Read with plain
 * file reads: opening a database here (as `dumpDataDirectory` does) would itself touch the
 * `-shm` file of a database in WAL mode.
 *
 * On Linux the instance lock is the Unix socket `.instance.sock` in the data directory (D-026). A
 * socket has no content to read (opening it fails with ENXIO), so it is recorded by its inode and
 * modification time: a second start that removed and re-created it, or took it over, changes both.
 */
function fileState(dataDir: string, dir = dataDir, out: FileState = {}): FileState {
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      fileState(dataDir, full, out);
      continue;
    }
    const rel = path.relative(dataDir, full).split(path.sep).join('/');
    if (stats.isSocket()) {
      out[rel] = { socket: true, ino: stats.ino, mtimeMs: stats.mtimeMs };
      continue;
    }
    if (!stats.isFile()) throw new Error(`${rel}: neither a file, a directory nor a socket`);
    out[rel] = { size: stats.size, sha256: createHash('sha256').update(readFileSync(full)).digest('hex'), mtimeMs: stats.mtimeMs };
  }
  return out;
}

/** The database part: database files, WAL and shared-memory files, snapshots, rehearsal copies, update.log. */
function databaseFiles(state: FileState): FileState {
  return Object.fromEntries(Object.entries(state).filter(([n]) => /\.db(-wal|-shm|-journal)?$|update\.log$/.test(n)));
}

function runSecondStart(dataDir: string): Promise<Exit> {
  const child = spawnServer(cleanEnv({ VALMU_DATA_DIR: dataDir, VALMU_PORT: '0', VALMU_BIND: '127.0.0.1' }));
  let output = '';
  child.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (output += d.toString()));
  return new Promise((resolve) => {
    // A second start that does not exit (no lock) is killed and reported with code null.
    const timer = setTimeout(() => child.kill(), 15_000);
    // 'close', after the output pipes are read to the end ('exit' can come first; T-018 L27).
    child.once('close', (code) => {
      clearTimeout(timer);
      const lines = output
        .split(/\r?\n/)
        .filter((l) => l.startsWith('{'))
        .map((l) => JSON.parse(l) as Exit['lines'][number]);
      resolve({ code, lines, output });
    });
  });
}

describe('T-008 C3: a second start on the same data directory', () => {
  let first: IsolatedInstance;
  beforeAll(async () => {
    first = await startIsolatedInstance();
  });
  afterAll(async () => {
    await first.stop();
  });

  it('exits without opening or writing any database file, and the first keeps answering', async () => {
    expect((await fetch(new URL('/api/health', first.url))).status).toBe(200);
    // A start that opens a current database writes nothing, so an unchanged file would prove
    // little. Mark the instance database's migrations as committed but never verified (a run
    // that stopped between commit and verification): any start that opens it now verifies it,
    // writes `verified_at` and appends to update.log (T-004, D-024).
    const db = openDatabase(path.join(first.dataDir, 'instance.db'));
    try {
      expect(db.prepare('UPDATE schema_migration SET verified_at = NULL').run().changes).toBeGreaterThan(0);
    } finally {
      db.close();
    }
    const before = fileState(first.dataDir);
    // The data directory holds real databases (T-004): the instance database and the seeded
    // workspaces, each open in WAL mode by the first instance, with their update.log.
    const names = Object.keys(before);
    expect(names).toContain('instance.db');
    expect(names).toContain('instance.db-wal');
    expect(names).toContain('instance.db-shm');
    expect(names).toContain('update.log');
    expect(names.filter((n) => /\/data\.db$/.test(n)).length).toBeGreaterThan(0);
    // The lock: a named pipe outside the folder on Windows; elsewhere the socket file inside it
    // (outside it only when that path is too long for a Unix socket).
    const lockInside = lockAddress(first.dataDir) === path.join(canonicalDataDir(first.dataDir), '.instance.sock');
    expect(lockInside).toBe(process.platform !== 'win32' && Buffer.byteLength(path.join(first.dataDir, '.instance.sock')) < 100);
    expect(names.includes('.instance.sock'), 'the lock socket in the data directory').toBe(lockInside);

    const second = await runSecondStart(first.dataDir);
    const after = fileState(first.dataDir);

    // Soft assertions, so that a failure reports every broken part at once.
    // 1. Database files: no file created, removed or changed (name, size, SHA-256, modification time).
    expect.soft(databaseFiles(after), 'database files after the second start').toEqual(databaseFiles(before));
    expect.soft(names.concat(Object.keys(after)).filter((n) => /pre-update-|rehearsal-/.test(n)), 'snapshots or rehearsal copies').toEqual([]);
    // 2. Every other file (token, seed manifest, log files) unchanged too.
    expect.soft(after, 'every file in the data directory').toEqual(before);
    // 3. Trap T2: it stopped because of the lock, not the port. It had a free port of its own
    // (VALMU_PORT=0), it never listened, and it said the instance is already running.
    expect.soft(second.code, second.output).toBe(0);
    expect.soft(second.lines.map((l) => l.msg), 'the second start must not listen').not.toContain('listening');
    expect.soft(second.output).not.toMatch(/EADDRINUSE/);
    expect.soft(second.lines.find((l) => l.msg === 'already running')?.url).toBe(first.url);
    // The browser is opened at the running instance through the stand-in opener.
    expect.soft(second.lines.find((l) => l.msg === 'open browser')).toMatchObject({ opener: 'log', url: first.url });

    const res = await fetch(new URL('/api/health', first.url));
    expect(res.status).toBe(200);
    expect(first.process.exitCode).toBeNull();
  });

  it('a start after the first was killed takes the lock, listens and keeps the token', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'valmu-test-'));
    try {
      const killed = await startIsolatedInstance({ dataDir });
      // Kill without a graceful shutdown: the operating system must release the lock.
      killed.process.kill();
      await new Promise((resolve) => killed.process.once('exit', resolve));
      await killed.stop();

      const again = await startIsolatedInstance({ dataDir });
      try {
        const body = (await (await fetch(new URL('/api/health', again.url))).json()) as { dataDir: string };
        expect(body.dataDir).toBe(dataDir);
        expect(again.token).toBe(killed.token);
      } finally {
        await again.stop();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
