// The migration runner core (spec § 12.1 steps 1, 4 and 7): reads the stored state, refuses a
// changed or unknown migration, and applies pending migrations atomically. The update safeguards
// around it (snapshot, rehearsal, verification, restore) are in `update.ts`.
import { createHash } from 'node:crypto';
import type { DatabaseKind, Migration, MigrationSet } from '@valmu/schema/migrations';
import { MIGRATION_TABLE } from './content.ts';
import type { Db } from './sqlite.ts';

export type MigrationErrorCode =
  /** A migration file changed after it was applied (spec § 12.1 step 7). */
  | 'checksum-mismatch'
  /** The database has a migration this app does not know: it is newer than the app (step 1). */
  | 'newer-database'
  /** The migration list itself is malformed (gap, wrong order). A defect in the code. */
  | 'invalid-migrations'
  /** A migration statement failed; the transaction was rolled back (step 4). */
  | 'apply-failed';

/** An error that stops the use of a database. `main.ts` prints the message and exits with code 2. */
export class MigrationError extends Error {
  override name = 'MigrationError';
  constructor(
    readonly code: MigrationErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** File name of a migration, as it is in `packages/schema/src/migrations/<kind>/`. */
export function migrationFileName(m: Pick<Migration, 'version' | 'name'>): string {
  return `${String(m.version).padStart(4, '0')}-${m.name}.ts`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * SHA-256 of a migration's content: version, name, statements and declared changes, as canonical
 * JSON. Comments and formatting of the source file do not count; any change to what the migration
 * does does. Line endings inside template literals are always LF, so the checksum is the same on
 * Windows and Linux and after compiling to JavaScript.
 */
export function migrationChecksum(m: Migration): string {
  const content = canonicalJson({ version: m.version, name: m.name, statements: m.statements, changes: m.changes ?? {} });
  return createHash('sha256').update(content).digest('hex');
}

/** Checks that a migration list is numbered 1, 2, 3… with one statement or more each. */
export function validateMigrationSet(kind: DatabaseKind, set: MigrationSet): void {
  set.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new MigrationError('invalid-migrations', `${kind} migration at position ${i + 1} has version ${m.version}; versions must be 1, 2, 3… without gaps`);
    }
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(m.name)) {
      throw new MigrationError('invalid-migrations', `${kind} migration ${m.version} has the name "${m.name}"; use kebab-case`);
    }
    if (m.statements.length === 0) {
      throw new MigrationError('invalid-migrations', `${kind} migration ${migrationFileName(m)} has no statements`);
    }
  });
}

export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
  appliedAt: string;
  /** When verification passed after the migration (spec § 12.1 step 5); null until then. */
  verifiedAt: string | null;
}

export interface StoredState {
  /** Newest applied version; 0 for a database without the migration table. */
  version: number;
  applied: AppliedMigration[];
}

const CREATE_MIGRATION_TABLE = `CREATE TABLE IF NOT EXISTS ${MIGRATION_TABLE} (
  version INTEGER PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  verified_at TEXT
) STRICT`;

export function readStoredState(db: Db): StoredState {
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(MIGRATION_TABLE);
  if (!exists) return { version: 0, applied: [] };
  const applied = db
    .prepare(
      `SELECT version, name, checksum, applied_at AS appliedAt, verified_at AS verifiedAt FROM ${MIGRATION_TABLE} ORDER BY version`,
    )
    .all() as AppliedMigration[];
  return { version: applied.at(-1)?.version ?? 0, applied };
}

/**
 * Compares the stored state with the app's migrations. Throws when the database is newer than the
 * app (step 1) or when an applied migration's content changed (step 7). Writes nothing.
 */
export function checkStoredState(kind: DatabaseKind, file: string, state: StoredState, set: MigrationSet): void {
  const head = set.at(-1)?.version ?? 0;
  if (state.version > head) {
    throw new MigrationError(
      'newer-database',
      `The ${kind} database ${file} has schema version ${state.version}, but this app knows only versions up to ${head}. ` +
        'It was written by a newer version of the app. This app does not downgrade a database; the database file was not changed. ' +
        'Start the newer app version, or restore a pre-update snapshot.',
    );
  }
  for (const a of state.applied) {
    const m = set[a.version - 1];
    if (!m) {
      throw new MigrationError('newer-database', `The ${kind} database ${file} records migration ${a.version} "${a.name}", which this app does not have.`);
    }
    const current = migrationChecksum(m);
    if (current !== a.checksum || m.name !== a.name) {
      throw new MigrationError(
        'checksum-mismatch',
        `Migration ${kind}/${migrationFileName(m)} changed after it was applied to ${file}: ` +
          `stored checksum ${a.checksum} (name "${a.name}"), current checksum ${current} (name "${m.name}"). ` +
          'A migration is never edited once applied (AGENTS.md § 8, spec § 12.1 step 7). ' +
          'Restore the original file and put the change in a new migration. The database file was not changed.',
      );
    }
  }
}

export type MigrationPhase = 'rehearsal' | 'apply' | 'create';

export interface StatementInfo {
  phase: MigrationPhase;
  migration: Migration;
  /** Index of the statement about to run; `statements.length` means "all ran, before the commit". */
  index: number;
}

/** Test hooks for fault injection (spec § 12.2 "interrupted migration"). The app passes none. */
export interface MigrationHooks {
  beforeStatement?(info: StatementInfo, db: Db): void;
  afterCommit?(phase: MigrationPhase, db: Db): void;
}

/**
 * Applies the pending migrations in one transaction (spec § 12.1 step 4), with foreign keys
 * handled per SQLite's table-rebuild procedure: `foreign_keys` off outside the transaction,
 * `PRAGMA foreign_key_check` before the commit, `foreign_keys` on again afterwards. Any failure
 * rolls the whole transaction back and throws a `MigrationError` with code `apply-failed`.
 */
export function applyMigrations(
  db: Db,
  kind: DatabaseKind,
  pending: readonly Migration[],
  appliedAt: string,
  phase: MigrationPhase,
  hooks: MigrationHooks = {},
): void {
  if (pending.length === 0) return;
  db.pragma('foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(CREATE_MIGRATION_TABLE);
      const record = db.prepare(
        `INSERT INTO ${MIGRATION_TABLE} (version, name, checksum, applied_at, verified_at) VALUES (?, ?, ?, ?, NULL)`,
      );
      for (const m of pending) {
        m.statements.forEach((sql, index) => {
          hooks.beforeStatement?.({ phase, migration: m, index }, db);
          try {
            // prepare() accepts exactly one statement, so each entry is one statement boundary.
            db.prepare(sql).run();
          } catch (err) {
            throw new MigrationError(
              'apply-failed',
              `${kind} migration ${migrationFileName(m)} failed at statement ${index + 1} of ${m.statements.length}: ${(err as Error).message}`,
              { cause: err },
            );
          }
        });
        hooks.beforeStatement?.({ phase, migration: m, index: m.statements.length }, db);
        record.run(m.version, m.name, migrationChecksum(m), appliedAt);
      }
      const broken = db.prepare('PRAGMA foreign_key_check').all();
      if (broken.length > 0) {
        throw new MigrationError(
          'apply-failed',
          `${kind} migrations ${pending.map(migrationFileName).join(', ')} leave ${broken.length} foreign key violation(s): ${JSON.stringify(broken.slice(0, 5))}`,
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      if (db.inTransaction) db.exec('ROLLBACK');
      if (err instanceof MigrationError) throw err;
      throw new MigrationError('apply-failed', `${kind} migration failed: ${(err as Error).message}`, { cause: err });
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }
  hooks.afterCommit?.(phase, db);
}

/** Marks every applied migration as verified (spec § 12.1 step 5 passed). */
export function markVerified(db: Db, verifiedAt: string): void {
  db.prepare(`UPDATE ${MIGRATION_TABLE} SET verified_at = ? WHERE verified_at IS NULL`).run(verifiedAt);
}
