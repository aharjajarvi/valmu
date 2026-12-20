// T-006 C1: every workspace table has the seven common columns of spec § 5; a table without them
// fails here. The only exceptions are listed, with their reason, in TABLES_WITHOUT_COMMON_COLUMNS.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COMMON_COLUMNS, TABLES_WITHOUT_COMMON_COLUMNS, workspaceTables } from '@valmu/schema/tables';
import { getTableConfig, integer, type SQLiteTable, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { afterAll, describe, expect, it } from 'vitest';
import { defineEntity, type Db, listTables, openDatabase, upgradeDatabase } from '../../src/index.ts';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-unit-'));
  dirs.push(dir);
  return path.join(dir, 'data.db');
}

/** The exact shape of each common column: SQL type, NOT NULL, primary key. */
const SHAPE: Record<(typeof COMMON_COLUMNS)[number], string> = {
  id: 'TEXT not null pk',
  created_at: 'TEXT not null',
  created_by: 'TEXT not null',
  updated_at: 'TEXT not null',
  updated_by: 'TEXT not null',
  version: 'INTEGER not null',
  deleted_at: 'TEXT null',
};

/** One line per table and common column that is missing or has another shape. Exempt tables are skipped. */
function commonColumnProblems(db: Db): string[] {
  const problems: string[] = [];
  for (const t of listTables(db)) {
    if (t.name in TABLES_WITHOUT_COMMON_COLUMNS) continue;
    const info = db.prepare('SELECT name, type, "notnull" AS nn, pk FROM pragma_table_info(?)').all(t.name) as {
      name: string;
      type: string;
      nn: number;
      pk: number;
    }[];
    for (const column of COMMON_COLUMNS) {
      const c = info.find((i) => i.name === column);
      if (!c) {
        problems.push(`${t.name}: no column ${column}`);
        continue;
      }
      const shape = `${c.type.toUpperCase()} ${c.nn ? 'not null' : 'null'}${c.pk ? ' pk' : ''}`;
      if (shape !== SHAPE[column]) problems.push(`${t.name}.${column}: ${shape}, expected ${SHAPE[column]}`);
    }
    const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").pluck().get(t.name) as string;
    if (!/version INTEGER NOT NULL CHECK \(version >= 1\)/.test(sql)) problems.push(`${t.name}: version has no CHECK (version >= 1)`);
  }
  return problems;
}

describe('common columns (spec § 5; T-006 C1)', () => {
  it('every workspace table of the migrations has the seven common columns with their exact shape', () => {
    const r = upgradeDatabase(tempDb(), { kind: 'workspace', now: () => new Date('2026-01-15T09:00:00.000Z') });
    try {
      const names = listTables(r.db).map((t) => t.name);
      // The check is not empty: the entity tables exist, and the exemption list names only real tables.
      expect(names).toEqual(expect.arrayContaining(['container', 'audit_log']));
      for (const exempt of Object.keys(TABLES_WITHOUT_COMMON_COLUMNS)) expect(names).toContain(exempt);
      expect(commonColumnProblems(r.db)).toEqual([]);
    } finally {
      r.db.close();
    }
  });

  it('every workspace table of the Drizzle definitions, except the listed ones, has the seven common columns', () => {
    for (const table of Object.values(workspaceTables) as SQLiteTable[]) {
      const config = getTableConfig(table);
      if (config.name in TABLES_WITHOUT_COMMON_COLUMNS) continue;
      expect(config.columns.map((c) => c.name).slice(0, 7), config.name).toEqual([...COMMON_COLUMNS]);
    }
  });

  it('a table without them fails: the check reports each missing column, and the write path refuses the table', () => {
    const db = openDatabase(tempDb());
    try {
      db.exec('CREATE TABLE note (id TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL, title TEXT NOT NULL) STRICT');
      expect(commonColumnProblems(db)).toEqual([
        'note: no column created_by',
        'note: no column updated_at',
        'note: no column updated_by',
        'note: no column version',
        'note: no column deleted_at',
        'note: version has no CHECK (version >= 1)',
      ]);
    } finally {
      db.close();
    }
    const bare = sqliteTable('note', { id: text('id').primaryKey(), rank: integer('rank') });
    expect(() => defineEntity(bare)).toThrow(
      'table note lacks the common column(s) created_at, created_by, updated_at, updated_by, version, deleted_at (spec § 5)',
    );
  });
});
