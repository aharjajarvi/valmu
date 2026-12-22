// Migration tests of task T-028 (C4, C6; spec § 12.1 step 5, § 12.2, § 12.3): workspace migration
// 0013-search-index builds the full-text index of an existing database without changing its
// content; the verification of every update rebuilds the index and checks it (row O5); the invariant
// `search-index` fails when the index drifts from the tables in any of the ways a test can break it;
// a rebuild repairs the data of the index but not a missing trigger; and the canonical dump leaves
// the index out. T-063: a rebuild reports the cost of each of its parts, holds its transaction in a
// page cache large enough for it, and gives the connection its own cache size back.
import { statSync } from 'node:fs';
import path from 'node:path';
import { MIGRATIONS, type Migration } from '@valmu/schema/migrations';
import { searchTriggerStatements } from '@valmu/schema';
import { SEED_TASKS, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { checkInvariants, dumpDatabase, INVARIANTS, openDatabase, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { rebuildSearchIndex, refreshSearchStems, search, searchIndexProblems } from '../../src/index.ts';
import { REBUILD_CACHE_MAX_BYTES, REBUILD_PARTS, rebuildCachePages } from '../../src/search/maintenance.ts';
import { dumpFile, HEAD, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'search-index');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PROJECT = '01KF0E44M0C0000000000000A1';
const TASK = '01KF0E44M0T0000000000000A1';
const TRASHED = '01KF0E44M0T0000000000000A2';
const NOTE = '01KF0E44M0N0000000000000A1';
const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;
const ids = (db: ReturnType<typeof openDatabase>, q: string, includeTrash = false) => search(db, { q, features: [], includeTrash }).results.map((r) => r.id);

/** A schema-12 database with a project, a task, a task in the trash and a log entry. */
function schema12(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 12, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status, status_line) VALUES (${COMMON(PROJECT)}, 'project', 'Covec åäö', 'i', 'active', 'Kompressori tilattu')`).run();
  db.prepare(`INSERT INTO task (${COMMON_COLUMNS}, container_id, rank, title, body_md, status) VALUES (${COMMON(TASK)}, ?, 'i', 'Tehtaan katselmointi', 'Osa SD2500', 'todo')`).run(PROJECT);
  db.prepare(`INSERT INTO task (${COMMON_COLUMNS}, container_id, rank, title, status) VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 2, '${NOW}', ?, 'j', 'Poistettu pumppu', 'todo')`).run(TRASHED, PROJECT);
  db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, type, date, title, body_md) VALUES (${COMMON(NOTE)}, ?, 'log', '2026-01-15', 'Loki', 'energianmittaus aloitettu')`).run(PROJECT);
  const audit = db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, ?, ?, 'U1', NULL, '${NOW}', '${NOW}', ?, '{}', ?)`,
  );
  audit.run('01KF0E44M0Q0000000000000A1', 'container', PROJECT, PROJECT, 1, 'create', 'create');
  audit.run('01KF0E44M0Q0000000000000A2', 'task', TASK, PROJECT, 1, 'create', 'create');
  audit.run('01KF0E44M0Q0000000000000A3', 'task', TRASHED, PROJECT, 1, 'create', 'create');
  audit.run('01KF0E44M0Q0000000000000A4', 'task', TRASHED, PROJECT, 2, 'delete', 'delete');
  audit.run('01KF0E44M0Q0000000000000A5', 'note', NOTE, PROJECT, 1, 'create', 'create');
  db.close();
  return file;
}

/** A workspace file of the seed (current schema) and its database, open for writing. */
function seeded() {
  const dir = tempDir();
  const seed = seedDataDirectory(dir, { seed: 1, clock: NOW });
  const w = seed.workspaces[0];
  if (!w) throw new Error('no workspace');
  return { dir, file: path.join(dir, w.dir, 'data.db') };
}

/** Workspace head + 1: a migration that changes nothing the index reads. */
const noop: Migration = { version: HEAD.workspace + 1, name: 'test-noop', statements: ['CREATE TABLE test_noop (id INTEGER PRIMARY KEY NOT NULL) STRICT'] };

describe('workspace migration 0013-search-index (T-028)', () => {
  it('is workspace migration 13 and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(13);
    expect(MIGRATION?.changes).toBeUndefined();
    expect(MIGRATIONS.workspace[12]).toBe(MIGRATION);
  });

  it('upgrades a schema-12 database: every value is unchanged, and the index finds its rows (the one in the trash only when asked)', () => {
    const file = schema12();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 13 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 12, 13, []]);
      expect(r.invariants.violations).toEqual([]);
      expect(searchIndexProblems(r.db)).toEqual([]);
      expect(r.db.prepare('SELECT count(*) FROM search_doc').pluck().get()).toBe(4);
      // The verification computed the stems of every row.
      expect(r.db.prepare('SELECT count(*) FROM search_doc_stem').pluck().get()).toBe(4);
      expect(ids(r.db, 'tehdas')).toEqual([TASK]);
      expect(ids(r.db, 'SD25')).toEqual([TASK]);
      expect(ids(r.db, 'mittaus')).toEqual([NOTE]);
      expect(ids(r.db, 'kompressori')).toEqual([PROJECT]);
      expect(ids(r.db, 'pumppu')).toEqual([]);
      expect(ids(r.db, 'pumppu', true)).toEqual([TRASHED]);
    } finally {
      r.db.close();
    }
    // The content is unchanged: the dump differs only in the migration table and the schema.
    const after = dumpFile(file);
    const { schema_migration: _b, ...beforeTables } = before.tables;
    const { schema_migration: _a, ...afterTables } = after.tables;
    expect(afterTables).toEqual(beforeTables);
  });

  it('the canonical dump leaves the index out, so a search, a rebuild and the index state do not change it', () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      const first = dumpDatabase(db);
      expect(Object.keys(first.tables).filter((t) => t.startsWith('search_'))).toEqual([]);
      expect(ids(db, SEED_TASKS.install).length).toBeGreaterThan(0);
      rebuildSearchIndex(db);
      db.exec('DELETE FROM search_doc_stem');
      expect(dumpDatabase(db)).toEqual(first);
    } finally {
      db.close();
    }
  });
});

describe('§ 12.1 step 5: the verification of an update rebuilds the full-text index and checks it (T-028 O5)', () => {
  it('an update of a database whose FTS5 tables were emptied rebuilds them: the update passes and the index finds the rows again', () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      refreshSearchStems(db);
      for (const fts of ['search_trigram', 'search_word', 'search_stem']) db.prepare(`INSERT INTO ${fts} (${fts}) VALUES ('delete-all')`).run();
      expect(searchIndexProblems(db)).toEqual(expect.arrayContaining([expect.stringMatching(/^search_trigram indexes 0 documents; search_doc has \d+ rows$/)]));
      expect(ids(db, SEED_TASKS.install)).toEqual([]);
    } finally {
      db.close();
    }
    const r = upgradeDatabase(file, { kind: 'workspace', now, migrations: [...MIGRATIONS.workspace, noop] });
    try {
      expect([r.status, r.problems]).toEqual(['migrated', []]);
      expect(searchIndexProblems(r.db)).toEqual([]);
      expect(ids(r.db, SEED_TASKS.install).length).toBeGreaterThan(0);
    } finally {
      r.db.close();
    }
  });

  it('a migration that rebuilds an indexed table without writing its triggers again fails the verification of the rehearsal, and the file stays as it was', () => {
    const { file } = seeded();
    const tag = MIGRATIONS.workspace.find((m) => m.statements.some((s) => s.startsWith('CREATE TABLE tag (')))?.statements.find((s) => s.startsWith('CREATE TABLE tag ('));
    if (!tag) throw new Error('no tag table');
    const rebuildTag = (withTriggers: boolean): Migration => ({
      version: HEAD.workspace + 1,
      name: 'test-rebuild-tag',
      statements: [
        tag.replace('CREATE TABLE tag (', 'CREATE TABLE tag_new ('),
        'INSERT INTO tag_new SELECT * FROM tag',
        'DROP TABLE tag',
        'ALTER TABLE tag_new RENAME TO tag',
        ...(withTriggers ? searchTriggerStatements('tag') : []),
      ],
    });
    const before = dumpFile(file);
    const broken = upgradeDatabase(file, { kind: 'workspace', now, migrations: [...MIGRATIONS.workspace, rebuildTag(false)] });
    try {
      expect([broken.status, broken.failedStep]).toEqual(['failed', 'rehearsal']);
      expect(broken.problems).toEqual(
        expect.arrayContaining([expect.stringContaining('trigger search_tag_ai is missing'), expect.stringContaining('trigger search_tag_ad is missing')]),
      );
    } finally {
      broken.db.close();
    }
    expect(dumpFile(file)).toEqual(before);
    const fixed = upgradeDatabase(file, { kind: 'workspace', now, migrations: [...MIGRATIONS.workspace, rebuildTag(true)] });
    try {
      expect([fixed.status, fixed.problems]).toEqual(['migrated', []]);
      expect(readStoredState(fixed.db).version).toBe(HEAD.workspace + 1);
    } finally {
      fixed.db.close();
    }
  });
});

describe(`invariant: ${text('search-index')}`, () => {
  const violations = (db: ReturnType<typeof openDatabase>) =>
    checkInvariants({ kind: 'workspace', db })
      .violations.filter((v) => v.invariant === 'search-index')
      .map((v) => v.problem);

  it('holds on the seed, after searches, and after a rebuild', () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      expect(violations(db)).toEqual([]);
      ids(db, 'asennus');
      expect(violations(db)).toEqual([]);
      rebuildSearchIndex(db);
      expect(violations(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('fails when a trigger is missing and its table is written; a rebuild repairs the rows but not the trigger', () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      const task = db.prepare('SELECT id FROM task WHERE deleted_at IS NULL ORDER BY id LIMIT 1').pluck().get() as string;
      db.exec('DROP TRIGGER search_task_au');
      db.prepare("UPDATE task SET title = 'Uusi otsikko' WHERE id = ?").run(task);
      expect(violations(db)).toEqual([
        'trigger search_task_au is missing: writes to its table do not reach the index',
        `task ${task}: not in the index as the table has it`,
        `task ${task}: in the index but not, or not so, in the table`,
      ]);
      expect(ids(db, 'otsikko')).toEqual([]);
      rebuildSearchIndex(db);
      expect(ids(db, 'otsikko')).toEqual([task]);
      expect(violations(db)).toEqual(['trigger search_task_au is missing: writes to its table do not reach the index']);
    } finally {
      db.close();
    }
  });

  it('fails when a row of the index is removed or changed behind the triggers, and a rebuild repairs it', () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      const [a, b] = db.prepare("SELECT entity_id FROM search_doc WHERE entity = 'task' ORDER BY entity_id LIMIT 2").pluck().all() as string[];
      db.prepare("DELETE FROM search_doc WHERE entity = 'task' AND entity_id = ?").run(a);
      db.prepare("UPDATE search_doc SET title = 'väärä' WHERE entity = 'task' AND entity_id = ?").run(b);
      expect(violations(db)).toEqual([
        `task ${a}: not in the index as the table has it`,
        `task ${b}: not in the index as the table has it`,
        `task ${b}: in the index but not, or not so, in the table`,
        expect.stringMatching(/^search_doc has \d+ rows; the indexed tables have \d+$/),
      ]);
      rebuildSearchIndex(db);
      expect(violations(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('fails when an FTS5 table indexes a document that is not a row, or stems are wrong or left without a row; a rebuild repairs it', () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      refreshSearchStems(db);
      db.prepare("INSERT INTO search_word (rowid, title, body) VALUES (999999, 'haamu', NULL)").run();
      const doc = db.prepare('SELECT doc_id FROM search_doc_stem ORDER BY doc_id LIMIT 1').pluck().get() as number;
      db.prepare("UPDATE search_doc_stem SET stems = 'väärä' WHERE doc_id = ?").run(doc);
      db.prepare("INSERT INTO search_doc_stem (doc_id, stems) VALUES (888888, 'orpo')").run();
      const problems = violations(db);
      expect(problems).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^search_word indexes \d+ documents; search_doc has \d+ rows$/),
          '1 stem list(s) of no index row',
          expect.stringMatching(/its stems differ from the stems of its text$/),
        ]),
      );
      rebuildSearchIndex(db);
      expect(violations(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('a rebuild reports the cost of each of its parts (T-063)', () => {
  it("every part once and in order, in its own transaction and in a caller's", () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      const own = rebuildSearchIndex(db);
      expect(own.parts.map((p) => p.part)).toEqual([...REBUILD_PARTS]);
      for (const p of own.parts) for (const n of [p.ms, p.cpuMs, p.reads, p.writes]) expect(n).toBeGreaterThanOrEqual(0);
      expect(own.parts.reduce((sum, p) => sum + p.ms, 0)).toBeLessThanOrEqual(own.ms);
      const inner = db.transaction(() => rebuildSearchIndex(db))();
      expect(inner.parts.map((p) => p.part)).toEqual([...REBUILD_PARTS]);
      expect(inner.documents).toBe(own.documents);
      expect(searchIndexProblems(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('a rebuild holds its transaction in a larger page cache and gives the connection its own back (T-063)', () => {
  const cacheSize = (db: ReturnType<typeof openDatabase>) => db.pragma('cache_size', { simple: true });

  it("writes nothing to the WAL before the commit, though the connection's cache is 10 pages", () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      db.pragma('cache_size = 10');
      db.pragma('wal_checkpoint(TRUNCATE)');
      const wal = `${file}-wal`;
      expect(statSync(wal).size).toBe(0);
      let before = -1;
      db.transaction(() => {
        rebuildSearchIndex(db);
        before = statSync(wal).size;
      })();
      expect(before).toBe(0);
      expect(statSync(wal).size).toBeGreaterThan(0);
      expect(cacheSize(db)).toBe(10);
      expect(searchIndexProblems(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('gives the cache back after a rebuild in its own transaction, in a caller’s, and after a failed one', () => {
    const { file } = seeded();
    const db = openDatabase(file);
    try {
      db.pragma('cache_size = -3000');
      rebuildSearchIndex(db);
      expect(cacheSize(db)).toBe(-3000);
      db.pragma('cache_size = 123');
      db.transaction(() => rebuildSearchIndex(db))();
      expect(cacheSize(db)).toBe(123);
    } finally {
      db.close();
    }
    const readOnly = openDatabase(file, { readOnly: true });
    try {
      readOnly.pragma('cache_size = -2500');
      expect(() => rebuildSearchIndex(readOnly)).toThrow(/readonly/);
      expect(cacheSize(readOnly)).toBe(-2500);
    } finally {
      readOnly.close();
    }
  });

  it('makes the cache twice the pages of the file, at most 256 MiB, and never smaller than it was', () => {
    expect(REBUILD_CACHE_MAX_BYTES).toBe(256 * 1024 * 1024);
    // A negative cache size is in KiB (-16000 is the default of the connection), a positive one in pages.
    expect(rebuildCachePages({ pageSize: 4096, pageCount: 21_045, cacheSize: -16_000 })).toBe(42_090);
    expect(rebuildCachePages({ pageSize: 4096, pageCount: 1_000_000, cacheSize: -16_000 })).toBe(65_536);
    expect(rebuildCachePages({ pageSize: 4096, pageCount: 100, cacheSize: -16_000 })).toBe(4_000);
    expect(rebuildCachePages({ pageSize: 4096, pageCount: 100, cacheSize: 5_000 })).toBe(5_000);
    expect(rebuildCachePages({ pageSize: 4096, pageCount: 1_000_000, cacheSize: -400_000 })).toBe(100_000);
  });
});
