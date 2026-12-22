// Size of the search index (task T-028; spec § 11 "Page loads < 300 ms with 10 000 tasks and 5 000
// notes", § 12.2 "Size"): a workspace with 10 000 tasks and 5 000 notes of Finnish text. The test
// prints the time of a full rebuild of the index (the build from the tables, with the stems), the
// time of each query and the size of the index, and fails above the limits below.
//
// Measured on the development PC on 2026-11-13 (docs/tasks/T-028.md L8): rebuild 1.6 to 3.5 s, the
// slowest query about 180 ms, the index 57.5 MB of an 86.2 MB file. Measured in four `ci` runs
// (docs/tasks/T-063.md L2, L7): the rebuild took 1.9 to 3.2 s on the Ubuntu runner and 5.5 to 32.2 s
// on the Windows runner, where in the one run with the parts printed (L7) 4.3 s of 5.5 s was the
// commit waiting on the disk. The slowest query took 146 to 240 ms on both runners in the three runs
// of L2. The owner's rule for the limits (T-063 trap T1) is D-097: the targets stay as they are and
// are enforced with the slack `TIME_SLACK` until the performance work.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { TIME_SLACK } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
import { rebuildSearchIndex, search, searchIndexProblems } from '../../src/index.ts';
import { HEAD, makeWorkspaceDb, NOW } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const TASKS = 10_000;
const NOTES = 5_000;
const PROJECTS = 100;
/** A full rebuild: up to 3.5 s on the development PC, 1.9 to 32.2 s on the CI runners (see above). */
const REBUILD_TARGET_MS = 30_000; // spec § 12.2 "Size"; enforced with slack until performance work (D-097)
const REBUILD_LIMIT_MS = REBUILD_TARGET_MS * TIME_SLACK;
/** One search: at most about 180 ms on the development PC; the slowest of a run 114 to 384 ms on the CI runners. */
const QUERY_TARGET_MS = 1_500; // spec § 11, § 12.2 "Size"; enforced with slack until performance work (D-097)
const QUERY_LIMIT_MS = QUERY_TARGET_MS * TIME_SLACK;

const WORDS = (
  'tehdas tehtaan tehtaalla kompressori kompressorin mittaus energianmittaus huolto huollon vuosihuolto asennus ' +
  'putki putken laite laitteen sopimus sopimuksen katu kadulla pöytä kauppa kaupan lämmitys ilmanvaihto venttiili ' +
  'pumppu moottori sähkö keskus kaapeli tarkastus raportti tilaus toimittaja aikataulu budjetti linja hissi palaveri ' +
  'päätös SD2500 P903101 åäö ok ja on ei se että kun'
).split(' ');

/** Deterministic text of `n` words, with paragraph breaks. */
function text(seed: number, n: number): string {
  let x = (seed * 2654435761) >>> 0;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out.push(WORDS[x % WORDS.length] as string);
    if (i % 12 === 11) out.push('\n\n');
  }
  return out.join(' ');
}

/**
 * The frames of the last transactions in a WAL file (T-063): the frames after the header that carry
 * its salts, the pages they hold and how many of the frames end a transaction. A checkpoint leaves
 * the frames in the file; the next write starts the file again with new salts.
 */
function walFrames(file: string): { frames: number; pages: number; commits: number; bytes: number } {
  const wal = readFileSync(file);
  if (wal.length < 32) return { frames: 0, pages: 0, commits: 0, bytes: 0 };
  const pageSize = wal.readUInt32BE(8);
  const pages = new Set<number>();
  let frames = 0;
  let commits = 0;
  for (let at = 32; at + 24 + pageSize <= wal.length; at += 24 + pageSize) {
    if (wal.readUInt32BE(at + 8) !== wal.readUInt32BE(16) || wal.readUInt32BE(at + 12) !== wal.readUInt32BE(20)) break;
    frames++;
    pages.add(wal.readUInt32BE(at));
    if (wal.readUInt32BE(at + 4) !== 0) commits++;
  }
  return { frames, pages: pages.size, commits, bytes: 32 + frames * (24 + pageSize) };
}

function id(prefix: string, n: number): string {
  return `01KF0E44M0${prefix}${String(n).padStart(16 - prefix.length, '0')}`;
}

describe(`search index size: a workspace with ${TASKS} tasks and ${NOTES} notes`, () => {
  it(`a full rebuild takes less than ${REBUILD_TARGET_MS / 1000} s and each search less than ${QUERY_TARGET_MS} ms, with ${TIME_SLACK} times slack (D-097)`, () => {
    const file = path.join(tempDir(), 'data.db');
    makeWorkspaceDb(file, MIGRATIONS.workspace, HEAD.workspace, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Iso tila', createdBy: 'U1' });
    const db = openDatabase(file);
    try {
      const common = `'${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
      const project = db.prepare(`INSERT INTO container (id, created_at, created_by, updated_at, updated_by, version, deleted_at, kind, name, rank, status) VALUES (?, ${common}, 'project', ?, ?, 'active')`);
      const task = db.prepare(
        `INSERT INTO task (id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, rank, title, body_md, status) VALUES (?, ${common}, ?, ?, ?, ?, 'todo')`,
      );
      const note = db.prepare(
        `INSERT INTO note (id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, type, title, body_md) VALUES (?, ${common}, ?, 'note', ?, ?)`,
      );
      // Written through the triggers: the incremental build of the index.
      let started = performance.now();
      db.transaction(() => {
        for (let p = 0; p < PROJECTS; p++) project.run(id('P', p), `Projekti ${p} ${text(p, 2)}`, `r${p}`);
        for (let t = 0; t < TASKS; t++) task.run(id('T', t), id('P', t % PROJECTS), `r${t}`, text(t, 6), t % 3 === 0 ? text(t + 7, 40) : null);
        for (let n = 0; n < NOTES; n++) note.run(id('N', n), id('P', n % PROJECTS), text(n + 3, 4), text(n + 11, 300));
      })();
      const written = performance.now() - started;

      started = performance.now();
      const rebuilt = rebuildSearchIndex(db);
      const rebuild = performance.now() - started;
      // T-063: what the rebuild's transaction wrote to the WAL (the checkpoint then copies its pages to the file).
      const wal = walFrames(`${file}-wal`);
      expect(rebuilt.documents).toBe(PROJECTS + TASKS + NOTES);
      expect(searchIndexProblems(db)).toEqual([]);

      const sizes = db.prepare("SELECT name, sum(pgsize) AS bytes FROM dbstat WHERE name LIKE 'search\\_%' ESCAPE '\\' GROUP BY name").all() as { name: string; bytes: number }[];
      const indexBytes = sizes.reduce((sum, s) => sum + s.bytes, 0);
      const fileBytes = (db.prepare('SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()').pluck().get() as number) ?? 0;

      const times: string[] = [];
      let slowest = 0;
      for (const q of ['tehdas', 'kompressori', 'mittaus', 'SD25', 'te', 'putki laite', 'sopimus', 'P9031', 'åäö', 'xyzzy', 'tehdas kompressori huolto sopimus']) {
        const t0 = performance.now();
        const r = search(db, { q, features: [] });
        const ms = performance.now() - t0;
        slowest = Math.max(slowest, ms);
        times.push(`"${q}" ${Math.round(ms)} ms (${r.results.length}${r.truncated ? '+' : ''})`);
      }
      // T-063: the parts of the rebuild, so that a slow run shows where its time went: wall time,
      // CPU time and file operations of each part.
      const parts = rebuilt.parts.map((p) => `${p.part} ${Math.round(p.ms)} ms (cpu ${Math.round(p.cpuMs)} ms, r${p.reads} w${p.writes})`);
      console.log(
        `search size: ${TASKS} tasks, ${NOTES} notes: written with the triggers in ${Math.round(written)} ms; full rebuild ${Math.round(rebuild)} ms; ` +
          `index ${(indexBytes / 1e6).toFixed(1)} MB of a ${(fileBytes / 1e6).toFixed(1)} MB file; queries: ${times.join(', ')}; rebuild parts: ${parts.join(', ')}; ` +
          `rebuild WAL: ${wal.frames} frames of ${wal.pages} pages, ${wal.commits} commit(s), ${(wal.bytes / 1e6).toFixed(1)} MB; ` +
          // D-096: the folder of the database file, to show which disk the runner used.
          `folder ${path.dirname(path.dirname(file))}`,
      );
      expect(rebuild).toBeLessThan(REBUILD_LIMIT_MS);
      expect(slowest).toBeLessThan(QUERY_LIMIT_MS);
    } finally {
      db.close();
    }
  });
});
