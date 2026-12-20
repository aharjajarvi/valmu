// Version history (task T-027 C6; spec § 12.5 "Version history": replaying the history reproduces
// every stored version exactly; history survives a migration, part of the golden fixtures).
//
// For every item with a History panel: each version's `old` values equal the state replayed up to
// the version before it, and the state replayed up to the newest version equals the row as stored,
// for every column the history knows. Checked on freshly seeded data and on each golden fixture
// after its upgrade to the current schema.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedDataDirectory } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { ident } from '../../src/db/sqlite.ts';
import { auditHistory, type Db, openDataDirectory } from '../../src/index.ts';
import { HISTORY_ITEMS, stateAt } from '../../src/history/history.ts';
import { now } from './helpers/sets.ts';
import { copyToTemp } from './helpers/temp.ts';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tableExists(db: Db, table: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
}

/** The problems of replaying the history of every item of the database; also the number of versions replayed. */
function replayProblems(db: Db): { problems: string[]; versions: number } {
  const problems: string[] = [];
  let versions = 0;
  for (const { def } of Object.values(HISTORY_ITEMS)) {
    if (!tableExists(db, def.name)) continue;
    const rows = db.prepare(`SELECT * FROM ${ident(def.name)} ORDER BY id`).all() as Record<string, unknown>[];
    for (const row of rows) {
      const id = String(row['id']);
      const history = auditHistory(db, def.name, id);
      for (const v of history) {
        versions++;
        const before = stateAt(history, v.versionNo - 1);
        for (const [column, change] of Object.entries(v.changes)) {
          const known = before.has(column) ? before.get(column) : null;
          if (known !== change.old) problems.push(`${def.name} ${id} v${v.versionNo} ${column}: old ${JSON.stringify(change.old)}, replay ${JSON.stringify(known)}`);
        }
      }
      const latest = history.at(-1);
      if (!latest) continue;
      for (const [column, value] of stateAt(history, latest.versionNo)) {
        if (row[column] !== value) problems.push(`${def.name} ${id} ${column}: stored ${JSON.stringify(row[column])}, replay ${JSON.stringify(value)}`);
      }
    }
  }
  return { problems, versions };
}

describe('§ 12.5 Version history: replay and migration', () => {
  it('replaying the history of each seeded item reproduces every stored version and the row as stored', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-migration-'));
    dirs.push(dir);
    seedDataDirectory(dir, { seed: 1, clock: now().toISOString() });
    const state = openDataDirectory(dir, { now });
    try {
      for (const w of state.workspaces) {
        const db = w.result?.db;
        if (!db) throw new Error('workspace not open');
        const { problems, versions } = replayProblems(db);
        expect(problems).toEqual([]);
        expect(versions).toBeGreaterThan(20);
      }
    } finally {
      state.close();
    }
  });

  it('the history of each golden fixture survives the upgrade to the current schema', () => {
    const fixtures = readdirSync(FIXTURES).filter((name) => /^v\d+\.\d+\.\d+$/.test(name));
    expect(fixtures.length).toBeGreaterThanOrEqual(1);
    for (const name of fixtures) {
      const dir = copyToTemp(path.join(FIXTURES, name));
      const state = openDataDirectory(dir, { now });
      try {
        expect(state.workspaces.length).toBeGreaterThan(0);
        for (const w of state.workspaces) {
          const db = w.result?.db;
          if (!db) throw new Error(`${name}: workspace not open`);
          const { problems, versions } = replayProblems(db);
          expect(problems, name).toEqual([]);
          expect(versions, name).toBeGreaterThan(0);
        }
      } finally {
        state.close();
      }
    }
  });
});
