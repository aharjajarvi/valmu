// The seven common columns of every entity table (spec § 5: "All tables have: `id` (ULID),
// `created_at`, `created_by`, `updated_at`, `updated_by`, `version`, `deleted_at`").
//
// | Column | SQL | Meaning |
// |---|---|---|
// | `id` | `TEXT PRIMARY KEY NOT NULL` | ULID (`core/ulid.ts`) |
// | `created_at` | `TEXT NOT NULL` | UTC timestamp of the create |
// | `created_by` | `TEXT NOT NULL` | user ID of the instance database (spec § 3.1) |
// | `updated_at` | `TEXT NOT NULL` | UTC timestamp of the last write (create, update, delete, restore) |
// | `updated_by` | `TEXT NOT NULL` | user ID of the last write |
// | `version` | `INTEGER NOT NULL CHECK (version >= 1)` | optimistic-lock counter: 1 at create, +1 on every write |
// | `deleted_at` | `TEXT` | UTC timestamp of the soft delete; NULL when live (spec UC28) |
//
// A migration writes these columns as literal SQL, never by interpolating a constant from this
// file: a released migration must not change when this file changes (AGENTS.md § 8). Copy this
// block as the first lines of a new entity table:
//
//   id TEXT PRIMARY KEY NOT NULL,
//   created_at TEXT NOT NULL,
//   created_by TEXT NOT NULL,
//   updated_at TEXT NOT NULL,
//   updated_by TEXT NOT NULL,
//   version INTEGER NOT NULL CHECK (version >= 1),
//   deleted_at TEXT,
import { getTableColumns, getTableName } from 'drizzle-orm';
import { integer, type SQLiteTable, text } from 'drizzle-orm/sqlite-core';

/** The SQL name of a Drizzle table and the SQL name of each of its columns, by property key. */
export function describeTable(table: SQLiteTable): { name: string; columns: Record<string, string> } {
  const columns: Record<string, string> = {};
  for (const [key, column] of Object.entries(getTableColumns(table))) columns[key] = column.name;
  return { name: getTableName(table), columns };
}

/** The SQL names of the seven common columns, in table order. */
export const COMMON_COLUMNS = ['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'version', 'deleted_at'] as const;
export type CommonColumn = (typeof COMMON_COLUMNS)[number];

/**
 * Drizzle builders for the seven common columns. Spread them first into a table definition:
 * `sqliteTable('note', { ...commonColumns(), title: text('title').notNull() })`.
 */
export function commonColumns() {
  return {
    id: text('id').primaryKey().notNull(),
    createdAt: text('created_at').notNull(),
    createdBy: text('created_by').notNull(),
    updatedAt: text('updated_at').notNull(),
    updatedBy: text('updated_by').notNull(),
    version: integer('version').notNull(),
    deletedAt: text('deleted_at'),
  };
}
