// Opening SQLite files (spec § 9: better-sqlite3 with WAL).
import { existsSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';

export type Db = Database.Database;

/** The instance database file name inside the data directory (spec § 3.1). */
export const INSTANCE_DB_FILE = 'instance.db';
/** The database file name inside a workspace directory (spec § 3.1). */
export const WORKSPACE_DB_FILE = 'data.db';

export interface OpenOptions {
  /** Open without writing: `query_only`, no journal mode change. The file must exist. */
  readOnly?: boolean;
}

/**
 * Opens a database for the app: WAL journal, foreign keys enforced. A read-only open sets
 * `query_only` instead of opening the file read-only, so SQLite can still clean up its WAL
 * files on close; the main file is not written either way.
 */
export function openDatabase(file: string, options: OpenOptions = {}): Db {
  const db = new Database(file, { fileMustExist: options.readOnly === true });
  db.pragma('busy_timeout = 5000');
  if (options.readOnly) {
    db.pragma('query_only = ON');
  } else {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
  }
  db.pragma('foreign_keys = ON');
  return db;
}

/** Removes the `-wal` and `-shm` files of a closed database. */
export function removeSidecarFiles(file: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const f = `${file}${suffix}`;
    if (existsSync(f)) rmSync(f, { force: true });
  }
}

/** Quotes an SQL identifier. */
export function ident(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Quotes an SQL string literal. */
export function literal(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}
