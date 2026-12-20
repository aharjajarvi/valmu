// Update safeguards of spec § 12.1 (T-004 O2): snapshot, rehearsal, atomic apply, verification,
// automatic restore. Criteria C3 and C4; traps T1 and T2.
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Migration } from '@valmu/schema/migrations';
import { seedDataDirectory } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  compareContent,
  listSnapshots,
  listTables,
  openDataDirectory,
  openDatabase,
  readStoredState,
  SNAPSHOTS_KEPT,
  tableColumns,
  tableDigest,
  upgradeDatabase,
  type StatementInfo,
} from '../../src/db/index.ts';
import { dumpFile, extend, filesIn, HEAD, makeWorkspaceDb, NOW, now, PROBE_VERSION, probeTable, probeWrites, sha256File } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

/**
 * SQL condition that is false on the rehearsal copy and true on the real file. A migration using
 * it behaves differently on the copy, as a migration that depends on its environment would; that
 * is the only way a wrong migration passes the rehearsal and reaches verification on the real file.
 */
const NOT_ON_REHEARSAL_COPY = "NOT EXISTS (SELECT 1 FROM pragma_database_list WHERE name = 'main' AND file LIKE '%rehearsal-%')";

/** Per-table content hash of every column, for "exactly as before" comparisons. */
function digests(file: string): Record<string, { count: number; sha256: string }> {
  const db = openDatabase(file, { readOnly: true });
  try {
    return Object.fromEntries(listTables(db).map((t) => [t.name, tableDigest(db, t.name, tableColumns(db, t.name))]));
  } finally {
    db.close();
  }
}

describe('snapshot (spec § 12.1 step 2)', () => {
  it('VACUUM INTO a pre-update-<from>-<to>-<timestamp>.db next to the database that passes integrity_check and holds the old content', () => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    makeWorkspaceDb(file, extend('workspace', probeTable), PROBE_VERSION);
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', migrations: extend('workspace', probeTable, probeWrites), now });
    r.db.close();
    expect(r.status).toBe('migrated');
    expect(path.basename(r.snapshot ?? '')).toBe(`pre-update-${PROBE_VERSION}-${PROBE_VERSION + 1}-20260115T090000Z.db`);
    const snap = new Database(r.snapshot ?? '', { readonly: true });
    expect(snap.prepare('PRAGMA integrity_check').pluck().all()).toEqual(['ok']);
    snap.close();
    expect(dumpFile(r.snapshot ?? '')).toEqual(before);
    // The rehearsal copy is removed.
    expect(filesIn(dir).filter((f) => f.startsWith('rehearsal-'))).toEqual([]);
  });

  it(`keeps the last ${SNAPSHOTS_KEPT} snapshots`, () => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    const h = HEAD.workspace;
    makeWorkspaceDb(file, extend('workspace'), h);
    const many: Migration[] = Array.from({ length: 12 }, (_, i) => ({
      version: h + 1 + i,
      name: `test-table-${h + 1 + i}`,
      statements: [`CREATE TABLE t${h + 1 + i} (id INTEGER PRIMARY KEY NOT NULL) STRICT`],
    }));
    const set = extend('workspace', ...many);
    for (let v = h + 1; v <= h + 12; v++) {
      const r = upgradeDatabase(file, { kind: 'workspace', migrations: set, target: v, now });
      expect(r.status).toBe('migrated');
      r.db.close();
    }
    const snaps = listSnapshots(dir);
    expect(snaps).toHaveLength(SNAPSHOTS_KEPT);
    expect(snaps.map((s) => `${s.from}-${s.to}`)).toEqual(Array.from({ length: 10 }, (_, i) => `${h + 2 + i}-${h + 3 + i}`));
  });
});

describe('rehearsal on a copy (spec § 12.1 step 3)', () => {
  it('a migration that fails on the copy never touches the real file, which opens read-only', () => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    makeWorkspaceDb(file, extend('workspace', probeTable), PROBE_VERSION);
    const before = sha256File(file);
    const phases: string[] = [];
    const failing: Migration = { version: PROBE_VERSION + 1, name: 'test-fails', statements: ["INSERT INTO probe VALUES (9, 'x', 1)", 'INSERT INTO no_such_table VALUES (1)'] };
    const r = upgradeDatabase(file, {
      kind: 'workspace',
      migrations: extend('workspace', probeTable, failing),
      now,
      hooks: { beforeStatement: (info: StatementInfo) => void phases.push(info.phase) },
    });
    expect(r.status).toBe('failed');
    expect(r.failedStep).toBe('rehearsal');
    expect(r.problems.join('\n')).toContain('failed at statement 2 of 2: no such table: no_such_table');
    expect(phases).not.toContain('apply');
    expect(r.readOnly).toBe(true);
    expect(() => r.db.prepare("INSERT INTO probe VALUES (10, 'y', 1)").run()).toThrow(/readonly|query_only|attempt to write/i);
    r.db.close();
    expect(sha256File(file)).toBe(before);
    expect(filesIn(dir).filter((f) => f.startsWith('rehearsal-'))).toEqual([]);
  });
});

describe('C3: atomic migration (spec § 12.1 step 4)', () => {
  it('C3 (trap T1): a migration that wrote rows and then fails halfway leaves every table content hash exactly as before', () => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    makeWorkspaceDb(file, extend('workspace', probeTable), PROBE_VERSION);
    const hashesBefore = digests(file);
    const dumpBefore = dumpFile(file);
    const seenInsideTransaction: { probeRows: number; extraTable: boolean; settingsName: string }[] = [];
    // The fault is injected in the apply phase only, after every statement of the migration ran
    // and before the commit, so the rehearsal passes and the real file holds uncommitted writes.
    const lastIndex = probeWrites.statements.length;
    const r = upgradeDatabase(file, {
      kind: 'workspace',
      migrations: extend('workspace', probeTable, probeWrites),
      now,
      hooks: {
        beforeStatement: (info: StatementInfo, db) => {
          if (info.phase !== 'apply' || info.migration.version !== PROBE_VERSION + 1 || info.index !== lastIndex) return;
          seenInsideTransaction.push({
            probeRows: db.prepare('SELECT count(*) FROM probe').pluck().get() as number,
            extraTable: db.prepare("SELECT count(*) FROM sqlite_schema WHERE name = 'probe_extra'").pluck().get() === 1,
            settingsName: db.prepare('SELECT name FROM workspace_settings').pluck().get() as string,
          });
          throw new Error('injected fault after the last statement of migration 3');
        },
      },
    });
    // T1: the injected migration really wrote before it failed.
    expect(seenInsideTransaction).toEqual([{ probeRows: 5, extraTable: true, settingsName: 'Työ (v3)' }]);
    expect(hashesBefore['probe']?.count).toBe(3);
    expect(r.status).toBe('failed');
    expect(r.failedStep).toBe('apply');
    expect(r.problems.join('\n')).toContain('injected fault');
    expect(readStoredState(r.db).version).toBe(PROBE_VERSION);
    r.db.close();
    // T2: content hash per table, not only row counts; and the whole canonical dump.
    expect(digests(file)).toEqual(hashesBefore);
    expect(dumpFile(file)).toEqual(dumpBefore);
  });
});

describe('verification (spec § 12.1 step 5)', () => {
  it('trap T2: equal row counts with changed content fail verification', () => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    makeWorkspaceDb(file, extend('workspace', probeTable), PROBE_VERSION);
    const before = sha256File(file);
    const sameCountOtherContent: Migration = {
      version: PROBE_VERSION + 1,
      name: 'test-undeclared-update',
      statements: ["UPDATE probe SET label = label || '!' WHERE id = 2"],
    };
    const r = upgradeDatabase(file, { kind: 'workspace', migrations: extend('workspace', probeTable, sameCountOtherContent), now });
    r.db.close();
    expect(r.status).toBe('failed');
    expect(r.problems.join('\n')).toMatch(/table probe: content of column\(s\) amount_cents, id, label changed .* and no migration declares it/);
    expect(sha256File(file)).toBe(before);
  });

  it('compareContent compares every column not declared as changed, ignores row order and row IDs, and keeps value types', () => {
    const a = new Database(':memory:');
    const b = new Database(':memory:');
    for (const db of [a, b]) db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, x TEXT, y TEXT)');
    a.exec("INSERT INTO t VALUES (1, 'a', 'p'), (2, 'b', 'q')");
    b.exec("INSERT INTO t VALUES (1, 'a', 'CHANGED'), (2, 'b', 'q')");
    expect(compareContent(a, b, new Map()).problems).toHaveLength(1);
    expect(compareContent(a, b, new Map([['t', { columns: ['y'] }]])).problems).toEqual([]);
    // Row order and row IDs do not matter; values and their types do.
    const c = new Database(':memory:');
    c.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, x TEXT, y TEXT)');
    c.exec("INSERT INTO t VALUES (2, 'b', 'q'), (1, 'a', 'p')");
    expect(compareContent(a, c, new Map()).problems).toEqual([]);
    const d = new Database(':memory:');
    d.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, x, y TEXT)');
    d.exec("INSERT INTO t VALUES (1, X'61', 'p'), (2, 'b', 'q')");
    expect(compareContent(a, d, new Map()).problems).toHaveLength(1);
    for (const db of [a, b, c, d]) db.close();
  });

  it('C4: a migration that passes but breaks an invariant is stopped at the rehearsal; the file is byte-identical', () => {
    const dir = tempDir();
    seedDataDirectory(dir, { seed: 1, clock: NOW });
    const wrong: Migration = {
      version: HEAD.workspace + 1,
      name: 'test-breaks-invariant',
      statements: ["UPDATE workspace_settings SET created_by = 'nobody'"],
      changes: { workspace_settings: { columns: ['created_by'] } },
    };
    const first = openDataDirectory(dir, { now });
    const files = first.workspaces.map((w) => w.result?.file ?? '');
    first.close();
    const before = files.map(sha256File);
    const state = openDataDirectory(dir, { now, migrations: { workspace: extend('workspace', wrong) } });
    const results = state.workspaces.map((w) => w.result);
    for (const r of results) {
      expect(r?.status).toBe('failed');
      expect(r?.failedStep).toBe('rehearsal');
      expect(r?.problems.join('\n')).toContain('invariant "no foreign key points to a missing row: created_by, updated_by and audit_log.user_id hold a user ID');
      expect(r?.readOnly).toBe(true);
    }
    state.close();
    expect(files.map(sha256File)).toEqual(before);
  });

  it('C4: a migration that breaks an invariant only on the real file is rolled back to the snapshot (automatic restore, byte-identical)', () => {
    const dir = tempDir();
    seedDataDirectory(dir, { seed: 1, clock: NOW });
    const wrong: Migration = {
      version: HEAD.workspace + 1,
      name: 'test-breaks-invariant-on-real-file',
      statements: [`UPDATE workspace_settings SET created_by = 'nobody' WHERE ${NOT_ON_REHEARSAL_COPY}`],
      changes: { workspace_settings: { columns: ['created_by'] } },
    };
    const state = openDataDirectory(dir, { now, migrations: { workspace: extend('workspace', wrong) } });
    const r = state.workspaces[0]?.result;
    expect(r?.status).toBe('failed');
    expect(r?.failedStep).toBe('verification');
    expect(r?.restored).toBe(true);
    expect(r?.problems.join('\n')).toContain('created_by = nobody is not a user of the instance');
    expect(r?.readOnly).toBe(true);
    expect(r && readStoredState(r.db).version).toBe(HEAD.workspace);
    expect(r?.db.prepare('SELECT created_by FROM workspace_settings').pluck().get()).not.toBe('nobody');
    expect(r?.logFile && existsSync(r.logFile)).toBe(true);
    state.close();
    expect(sha256File(r?.file ?? '')).toBe(sha256File(r?.snapshot ?? ''));
  });

  it('failed verification path: a migration that drops rows triggers the automatic restore and leaves the data byte-identical to the snapshot', () => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    makeWorkspaceDb(file, extend('workspace', probeTable), PROBE_VERSION);
    const dumpBefore = dumpFile(file);
    const dropsRows: Migration = {
      version: PROBE_VERSION + 1,
      name: 'test-drops-rows',
      statements: [`DELETE FROM probe WHERE id > 1 AND ${NOT_ON_REHEARSAL_COPY}`],
    };
    const r = upgradeDatabase(file, { kind: 'workspace', migrations: extend('workspace', probeTable, dropsRows), now });
    expect(r.status).toBe('failed');
    expect(r.failedStep).toBe('verification');
    expect(r.restored).toBe(true);
    expect(r.problems.join('\n')).toContain('table probe: 3 rows before, 1 after');
    r.db.close();
    expect(sha256File(file)).toBe(sha256File(r.snapshot ?? ''));
    expect(dumpFile(file)).toEqual(dumpBefore);
  });
});

describe('multiple workspaces (spec § 12.2)', () => {
  it('three workspace files where one fails to migrate: the other two upgrade, the failed one is restored and read-only', () => {
    const dir = tempDir();
    const seeded = seedDataDirectory(dir, { seed: 3, clock: NOW, workspaces: 3 });
    const poisoned = seeded.workspaces[1];
    if (!poisoned) throw new Error('seed has no second workspace');
    const p = openDatabase(path.join(dir, poisoned.dir, 'data.db'));
    p.prepare("UPDATE workspace_settings SET name = 'poison'").run();
    p.close();
    const poisonedFile = path.join(dir, poisoned.dir, 'data.db');
    const before = dumpFile(poisonedFile);
    const wrong: Migration = {
      version: HEAD.workspace + 1,
      name: 'test-drops-poison',
      statements: [`DELETE FROM workspace_settings WHERE name = 'poison' AND ${NOT_ON_REHEARSAL_COPY}`, 'CREATE TABLE t2 (id INTEGER PRIMARY KEY NOT NULL) STRICT'],
    };
    const state = openDataDirectory(dir, { now, migrations: { workspace: extend('workspace', wrong) } });
    const byId = new Map(state.workspaces.map((w) => [w.id, w.result]));
    for (const w of seeded.workspaces) {
      const r = byId.get(w.id);
      if (w.id === poisoned.id) {
        expect([r?.status, r?.failedStep, r?.restored, r?.readOnly, r?.to]).toEqual(['failed', 'verification', true, true, HEAD.workspace]);
      } else {
        expect([r?.status, r?.readOnly, r?.to]).toEqual(['migrated', false, HEAD.workspace + 1]);
      }
    }
    expect(state.instance.status).toBe('current');
    state.close();
    expect(dumpFile(poisonedFile)).toEqual(before);
  });
});
