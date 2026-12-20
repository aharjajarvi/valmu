// Task T-036 (spec § 12.3, `D-045`): the normal start checks each stored attachment file's existence
// and size only; the background hash reads every file afterwards; the verification of an update
// still hashes every file (C3).
//
// Trap T1 of T-036: a stored file whose content changed while its size and modification date did not.
// Every damaged file here is made that way (`changeOneByte`): one byte changed, the date put back.
import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Migration } from '@valmu/schema/migrations';
import { SEED_ATTACHMENTS, SEED_PNG, seedDataDirectory } from '@valmu/testkit';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BackgroundAttachmentHash, type FileHasher, hashFileInBackground } from '../../src/attachments/background-hash.ts';
import { openDatabase, openDataDirectory, readStoredState, type DataDirectoryState } from '../../src/db/index.ts';
import { extend, HEAD, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const SHA = createHash('sha256').update(SEED_PNG).digest('hex');

function seeded() {
  const dir = tempDir();
  const seed = seedDataDirectory(dir, { seed: 1, clock: NOW });
  const w = seed.workspaces[0];
  if (!w) throw new Error('no workspace');
  return { dir, w, files: path.join(dir, w.dir, 'files'), file: path.join(dir, w.dir, 'data.db') };
}

/** Changes the last byte of `file` and puts its modification and access dates back (trap T1). */
function changeOneByte(file: string): void {
  const before = statSync(file);
  const bytes = readFileSync(file);
  bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
  writeFileSync(file, bytes);
  utimesSync(file, before.atimeMs / 1000, before.mtimeMs / 1000);
  const after = statSync(file);
  // The date to the millisecond: what a check by date would compare (`utimes` keeps no finer part on every platform).
  expect([after.size, Math.floor(after.mtimeMs)]).toEqual([before.size, Math.floor(before.mtimeMs)]);
}

/** The rows of the seeded PNG file (a log entry, a task and a copy in the trash) in workspace `file`. */
function pngRows(file: string): string[] {
  const db = openDatabase(file, { readOnly: true });
  try {
    return db.prepare('SELECT id FROM attachment WHERE sha256 = ? ORDER BY id').pluck().all(SHA) as string[];
  } finally {
    db.close();
  }
}

function attachmentViolations(state: DataDirectoryState): string[] {
  return state.workspaces
    .flatMap((w) => w.result?.invariants.violations ?? [])
    .filter((v) => v.invariant === 'attachment-files')
    .map((v) => v.problem)
    .sort();
}

/** The workspaces of an open data directory, as the server hands them to the background hash. */
const open = (state: DataDirectoryState) => state.workspaces.flatMap((w) => (w.result ? [{ id: w.id, dir: w.dir, db: w.result.db }] : []));

describe('T-036: the start checks attachment files by existence and size; the content is hashed in the background', () => {
  it('a start with attachmentCheck "size" reads no file content: a changed byte with the same size and date is not found at the start, a hash start finds it', () => {
    const { dir, files, file } = seeded();
    changeOneByte(path.join(files, SHA));
    const fast = openDataDirectory(dir, { now, attachmentCheck: 'size' });
    try {
      expect(attachmentViolations(fast)).toEqual([]);
    } finally {
      fast.close();
    }
    const changed = createHash('sha256').update(readFileSync(path.join(files, SHA))).digest('hex');
    const full = openDataDirectory(dir, { now });
    try {
      expect(attachmentViolations(full)).toEqual(pngRows(file).map((id) => `attachment ${id}: the file ${SHA} has the sha256 ${changed}`).sort());
    } finally {
      full.close();
    }
  });

  it('a start with attachmentCheck "size" still finds a missing file and a file of another size', () => {
    const { dir, files, file } = seeded();
    const db = openDatabase(file);
    const csv = db.prepare('SELECT id, sha256 FROM attachment WHERE filename = ?').get(SEED_ATTACHMENTS.csv) as { id: string; sha256: string };
    db.close();
    rmSync(path.join(files, csv.sha256));
    writeFileSync(path.join(files, SHA), Buffer.concat([SEED_PNG, Buffer.from([0])]));
    const state = openDataDirectory(dir, { now, attachmentCheck: 'size' });
    try {
      expect(attachmentViolations(state)).toEqual(
        [
          `attachment ${csv.id}: no file ${csv.sha256} in the attachment folder`,
          ...pngRows(file).map((id) => `attachment ${id}: size ${SEED_PNG.length}, but the file has ${SEED_PNG.length + 1} bytes`),
        ].sort(),
      );
    } finally {
      state.close();
    }
  });

  it('C2: the background hash reads every stored file, whatever its size and date, and reports a changed one with the lines of the invariant', async () => {
    const { dir, w, files, file } = seeded();
    changeOneByte(path.join(files, SHA));
    const changed = createHash('sha256').update(readFileSync(path.join(files, SHA))).digest('hex');
    const state = openDataDirectory(dir, { now, attachmentCheck: 'size' });
    const read: string[] = [];
    const counting: FileHasher = (f, onBytes) => {
      read.push(path.basename(f));
      return hashFileInBackground(f, onBytes);
    };
    try {
      const hash = new BackgroundAttachmentHash({ dataDir: dir, clock: { now }, hasher: counting });
      const run = hash.start(open(state));
      const distinct = state.workspaces.length * 2; // the PNG and the CSV file of each workspace
      expect(hash.status()).toMatchObject({ state: 'running', files: distinct, hashedFiles: 0, problems: 0, startedAt: NOW, finishedAt: null });
      await run;
      expect(read).toHaveLength(distinct);
      const status = hash.status();
      expect(status).toMatchObject({ state: 'done', files: distinct, hashedFiles: distinct, finishedAt: NOW, problems: 3 });
      // Every byte of every file was read.
      expect(status.hashedBytes).toBe(status.bytes);
      expect(hash.problems()).toEqual(pngRows(file).map((id) => ({ database: w.id, invariant: 'attachment-files', problem: `attachment ${id}: the file ${SHA} has the sha256 ${changed}` })));
    } finally {
      state.close();
    }
  });

  it('the background hash reports nothing on the seeded data; forget drops a restored workspace; stop ends after the file being read', async () => {
    const { dir, w, files } = seeded();
    changeOneByte(path.join(files, SHA));
    const state = openDataDirectory(dir, { now, attachmentCheck: 'size' });
    try {
      // A hasher that waits for the test before each file.
      const gates: (() => void)[] = [];
      const gated: FileHasher = async (f, onBytes) => {
        await new Promise<void>((resolve) => gates.push(resolve));
        return hashFileInBackground(f, onBytes);
      };
      const hash = new BackgroundAttachmentHash({ dataDir: dir, clock: { now }, hasher: gated });
      const run = hash.start(open(state));
      // The workspace with the changed file is restored before its files are hashed: nothing of it is reported.
      hash.forget(w.id);
      while (gates.length === 0) await new Promise((r) => setTimeout(r, 5));
      gates.shift()?.();
      while (hash.status().hashedFiles < 1) await new Promise((r) => setTimeout(r, 5));
      const stopped = hash.stop();
      while (gates.length === 0) await new Promise((r) => setTimeout(r, 5));
      gates.shift()?.();
      await stopped;
      await run;
      expect(hash.status()).toMatchObject({ state: 'running', hashedFiles: 2, problems: 0 });
      expect(hash.problems()).toEqual([]);
    } finally {
      state.close();
    }
    const clean = seeded();
    const again = openDataDirectory(clean.dir, { now, attachmentCheck: 'size' });
    try {
      const hash = new BackgroundAttachmentHash({ dataDir: clean.dir, clock: { now } });
      await hash.start(open(again));
      expect(hash.status()).toMatchObject({ state: 'done', problems: 0 });
      expect(hash.problems()).toEqual([]);
    } finally {
      again.close();
    }
  });
});

describe('T-036 C3: the verification of an update hashes every attachment file, also when the start checks by size', () => {
  const later: Migration = { version: HEAD.workspace + 1, name: 'test-t036-later', statements: ['CREATE TABLE t036 (id INTEGER PRIMARY KEY NOT NULL) STRICT'] };

  it('a stored file with the wrong content (same size and date) stops the update at its rehearsal: the file stays at its version, read-only', () => {
    const { dir, w, files, file } = seeded();
    changeOneByte(path.join(files, SHA));
    const state = openDataDirectory(dir, { now, attachmentCheck: 'size', migrations: { workspace: extend('workspace', later) } });
    try {
      const r = state.workspaces.find((x) => x.id === w.id)?.result;
      expect([r?.status, r?.failedStep, r?.readOnly, r?.to]).toEqual(['failed', 'rehearsal', true, HEAD.workspace]);
      expect(r?.problems.join('\n')).toContain(`the file ${SHA} has the sha256`);
      expect(r && readStoredState(r.db).version).toBe(HEAD.workspace);
      for (const id of pngRows(file)) expect(r?.problems.join('\n')).toContain(`attachment ${id}:`);
      // The other workspace is unaffected.
      expect(state.workspaces.filter((x) => x.id !== w.id).map((x) => x.result?.status)).toEqual(['migrated']);
    } finally {
      state.close();
    }
  });

  it('a file changed after the rehearsal is found by the verification of step 5: the snapshot is put back', () => {
    const { dir, w, files } = seeded();
    let damaged = false;
    const state = openDataDirectory(dir, {
      now,
      attachmentCheck: 'size',
      migrations: { workspace: extend('workspace', later) },
      hooks: {
        afterCommit: (phase, db) => {
          if (phase === 'apply' && !damaged && db.name.includes(w.dir)) {
            damaged = true;
            changeOneByte(path.join(files, SHA));
          }
        },
      },
    });
    try {
      const r = state.workspaces.find((x) => x.id === w.id)?.result;
      expect([r?.status, r?.failedStep, r?.restored, r?.readOnly]).toEqual(['failed', 'verification', true, true]);
      expect(r?.problems.join('\n')).toContain(`the file ${SHA} has the sha256`);
      expect(r && readStoredState(r.db).version).toBe(HEAD.workspace);
    } finally {
      state.close();
    }
  });
});
