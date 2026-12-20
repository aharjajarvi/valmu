// The shape of a database migration (spec § 12.1). Migrations are data: the runner in
// `apps/server/src/db/` applies them. They are forward-only and immutable once a release contains
// them (AGENTS.md § 8); a fix is a new migration.

/** The two database kinds. Each has its own numbered migration set. */
export type DatabaseKind = 'instance' | 'workspace';

/**
 * A change a migration makes on purpose, per table. Verification (spec § 12.1 step 5) compares
 * row counts and a content hash of every column before and after; it skips only what is declared here.
 */
export interface DeclaredTableChange {
  /** The row count of the table may change. Its content is then not compared at all. */
  readonly rows?: boolean;
  /** These columns may change value or disappear. The other columns are compared. */
  readonly columns?: readonly string[];
  /** The table is dropped. */
  readonly dropped?: boolean;
}

export interface Migration {
  /** Sequence number within its set: 1, 2, 3…, no gaps. The file is `NNNN-<name>.ts`. */
  readonly version: number;
  /** Kebab-case name, the file name without the number. */
  readonly name: string;
  /**
   * SQL statements, run in order inside one transaction. Exactly one statement per entry: the
   * fault-injection test stops the process at every boundary between entries (spec § 12.2).
   * Foreign keys are off while they run (SQLite table-rebuild procedure); the runner checks
   * `PRAGMA foreign_key_check` before it commits.
   */
  readonly statements: readonly string[];
  /** Tables whose existing content this migration changes on purpose. A new table needs no entry. */
  readonly changes?: Readonly<Record<string, DeclaredTableChange>>;
}

export type MigrationSet = readonly Migration[];
