// The Drizzle table definitions (packages/schema/src/tables.ts) describe exactly the tables that
// the migrations create (spec § 12.2 "schema equivalence": drift between migrations and table
// definitions fails here).
import path from 'node:path';
import { instanceTables, workspaceTables } from '@valmu/schema/tables';
import { getTableConfig, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { listTables, MIGRATION_TABLE, upgradeDatabase, type Db } from '../../src/db/index.ts';
import { now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

interface ColumnShape {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
}

function fromDatabase(db: Db, table: string): ColumnShape[] {
  const rows = db.prepare('SELECT name, type, "notnull" AS not_null, pk FROM pragma_table_info(?) ORDER BY cid').all(table) as {
    name: string;
    type: string;
    not_null: number;
    pk: number;
  }[];
  return rows.map((r) => ({ name: r.name, type: r.type.toLowerCase(), notNull: r.not_null === 1, primaryKey: r.pk > 0 }));
}

function fromDrizzle(table: SQLiteTable): ColumnShape[] {
  const config = getTableConfig(table);
  const compositeKey = new Set(config.primaryKeys.flatMap((pk) => pk.columns.map((c) => c.name)));
  return config.columns.map((c) => ({
    name: c.name,
    type: c.getSQLType().toLowerCase(),
    notNull: c.notNull,
    primaryKey: c.primary || compositeKey.has(c.name),
  }));
}

describe('schema equivalence: Drizzle tables and migrations agree', () => {
  for (const [kind, tables] of [
    ['instance', instanceTables],
    ['workspace', workspaceTables],
  ] as const) {
    it(`${kind} database: the same tables, columns, types, NOT NULL and primary keys`, () => {
      const r = upgradeDatabase(path.join(tempDir(), 'x.db'), { kind, now });
      try {
        const dbTables = listTables(r.db)
          .map((t) => t.name)
          .filter((n) => n !== MIGRATION_TABLE);
        const drizzle = Object.values(tables) as SQLiteTable[];
        expect(drizzle.map((t) => getTableConfig(t).name).sort()).toEqual(dbTables);
        for (const t of drizzle) {
          const name = getTableConfig(t).name;
          expect(fromDrizzle(t), name).toEqual(fromDatabase(r.db, name));
        }
      } finally {
        r.db.close();
      }
    });
  }
});
