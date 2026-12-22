// Size of the search index (task T-028; spec § 11 "Page loads < 300 ms with 10 000 tasks and 5 000
// notes", § 12.2 "Size"): a workspace with 10 000 tasks and 5 000 notes of Finnish text. The test
// prints the time of a full rebuild of the index (the build from the tables, with the stems), the
// time of each query and the size of the index, and fails above the limits below.
//
// Measured on the development PC on 2026-11-13 (docs/tasks/T-028.md): rebuild 1.6 to 3.5 s, the
// slowest query about 180 ms, the index 57.5 MB of an 86.2 MB file. The CI runners are three to four
// times slower (rebuild about 14 s, query about 0.7 s); the limits leave about twice that again.
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
import { rebuildSearchIndex, search, searchIndexProblems } from '../../src/index.ts';
import { HEAD, makeWorkspaceDb, NOW } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const TASKS = 10_000;
const NOTES = 5_000;
const PROJECTS = 100;
/** A full rebuild: up to 3.5 s here, about 14 s on a runner. */
const REBUILD_LIMIT_MS = 30_000;
/** One search: at most about 180 ms here, about 0.7 s on a runner. */
const QUERY_LIMIT_MS = 1_500;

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

function id(prefix: string, n: number): string {
  return `01KF0E44M0${prefix}${String(n).padStart(16 - prefix.length, '0')}`;
}

describe(`search index size: a workspace with ${TASKS} tasks and ${NOTES} notes`, () => {
  it(`a full rebuild takes less than ${REBUILD_LIMIT_MS / 1000} s and each search less than ${QUERY_LIMIT_MS} ms`, () => {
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
          `index ${(indexBytes / 1e6).toFixed(1)} MB of a ${(fileBytes / 1e6).toFixed(1)} MB file; queries: ${times.join(', ')}; rebuild parts: ${parts.join(', ')}`,
      );
      expect(rebuild).toBeLessThan(REBUILD_LIMIT_MS);
      expect(slowest).toBeLessThan(QUERY_LIMIT_MS);
    } finally {
      db.close();
    }
  });
});
