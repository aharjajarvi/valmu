// Content of a database as data: the table list, a content hash per table, and the canonical
// dump (spec § 12.2 "content comparison", § 12.8 failure artefacts).
//
// Every value is read through SQLite's `quote()`, which gives an exact SQL literal: `42`, `1.0`,
// `'text'`, `X'0A'`, `NULL`. So an integer and a real, or a text and a blob, never compare equal,
// and the dump is plain JSON. Rows are ordered by all their columns with the BINARY collation,
// so two databases with the same rows give the same order whatever their row IDs are.
import { createHash } from 'node:crypto';
import { isSearchIndexTable } from '@valmu/schema';
import type { Db } from './sqlite.ts';
import { ident } from './sqlite.ts';

/** The runner's own bookkeeping table. It is not part of the content comparison. */
export const MIGRATION_TABLE = 'schema_migration';

export interface TableInfo {
  name: string;
  columns: string[];
}

/**
 * User tables in name order, without SQLite's internal tables and without the tables of the search
 * index (T-028): those are derived from the others, so the content comparison of an update, the
 * canonical dump and the backup row counts leave them out.
 */
export function listTables(db: Db): TableInfo[] {
  const names = db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )
    .pluck()
    .all() as string[];
  return names.filter((name) => !isSearchIndexTable(name)).map((name) => ({ name, columns: tableColumns(db, name) }));
}

export function tableColumns(db: Db, table: string): string[] {
  return (db.prepare(`SELECT name FROM pragma_table_info(?) ORDER BY cid`).pluck().all(table) as string[]).slice();
}

/** The schema as SQL text: every table, index, view and trigger, in type and name order. */
export function schemaSql(db: Db): string[] {
  return (
    db
      .prepare(
        "SELECT type || ' ' || name || ': ' || sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name",
      )
      .pluck()
      .all() as string[]
  ).map((s) => s.replace(/\r\n/g, '\n'));
}

function selectQuoted(table: string, columns: readonly string[]): string {
  if (columns.length === 0) return `SELECT 1 FROM ${ident(table)}`;
  const select = columns.map((c) => `quote(${ident(c)})`).join(', ');
  const order = columns.map((c) => `${ident(c)} COLLATE BINARY`).join(', ');
  return `SELECT ${select} FROM ${ident(table)} ORDER BY ${order}`;
}

/** Rows of a table as SQL literals, in canonical order. */
export function* tableRows(db: Db, table: string, columns: readonly string[]): Generator<string[]> {
  const stmt = db.prepare(selectQuoted(table, columns)).raw(true);
  for (const row of stmt.iterate()) yield (row as unknown[]).map((v) => String(v));
}

export interface TableDigest {
  count: number;
  /** SHA-256 over the canonical rows of the given columns. */
  sha256: string;
}

/** Row count and content hash of the given columns of a table (spec § 12.1 step 5). */
export function tableDigest(db: Db, table: string, columns: readonly string[]): TableDigest {
  const hash = createHash('sha256');
  hash.update(`${JSON.stringify([...columns])}\n`);
  let count = 0;
  for (const row of tableRows(db, table, columns)) {
    hash.update(`${JSON.stringify(row)}\n`);
    count++;
  }
  return { count, sha256: hash.digest('hex') };
}

export interface TableDump {
  columns: string[];
  rows: string[][];
}

export interface DatabaseDump {
  /** Schema version from the migration table; 0 when it has none. */
  schemaVersion: number;
  schema: string[];
  tables: Record<string, TableDump>;
}

/** Canonical JSON dump of a database: schema text and every row of every table. */
export function dumpDatabase(db: Db): DatabaseDump {
  const tables: Record<string, TableDump> = {};
  for (const t of listTables(db)) {
    tables[t.name] = { columns: t.columns, rows: [...tableRows(db, t.name, t.columns)] };
  }
  const hasMigrations = listTables(db).some((t) => t.name === MIGRATION_TABLE);
  const schemaVersion = hasMigrations
    ? ((db.prepare(`SELECT coalesce(max(version), 0) FROM ${MIGRATION_TABLE}`).pluck().get() as number) ?? 0)
    : 0;
  return { schemaVersion, schema: schemaSql(db), tables };
}
