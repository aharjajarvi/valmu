// Verification after migrating (spec § 12.1 step 5), before the app accepts any writes.
import type { DeclaredTableChange, Migration } from '@valmu/schema/migrations';
import { listTables, MIGRATION_TABLE, tableDigest } from './content.ts';
import { checkInvariants, type InvariantContext, type InvariantResult } from './invariants.ts';
import { hasSearchIndex, rebuildSearchIndex } from '../search/maintenance.ts';
import type { Db } from './sqlite.ts';

/** The union of the changes that a list of migrations declares, per table. */
export function declaredChanges(migrations: readonly Migration[]): Map<string, DeclaredTableChange> {
  const out = new Map<string, { rows: boolean; columns: Set<string>; dropped: boolean }>();
  for (const m of migrations) {
    for (const [table, change] of Object.entries(m.changes ?? {})) {
      const entry = out.get(table) ?? { rows: false, columns: new Set<string>(), dropped: false };
      entry.rows ||= change.rows === true;
      entry.dropped ||= change.dropped === true;
      for (const c of change.columns ?? []) entry.columns.add(c);
      out.set(table, entry);
    }
  }
  return new Map([...out].map(([t, e]) => [t, { rows: e.rows, dropped: e.dropped, columns: [...e.columns] }]));
}

export interface ContentComparison {
  /** Tables compared by content hash. */
  compared: string[];
  problems: string[];
}

/**
 * Compares the content of two databases table by table: the row count, and a SHA-256 over every
 * column that exists before and after and is not declared as changed (spec § 12.1 step 5;
 * task `T-004` trap T2: equal counts are not enough). The migration table is not compared.
 */
export function compareContent(before: Db, after: Db, changes: Map<string, DeclaredTableChange>): ContentComparison {
  const result: ContentComparison = { compared: [], problems: [] };
  const afterTables = new Map(listTables(after).map((t) => [t.name, t.columns]));
  for (const table of listTables(before)) {
    if (table.name === MIGRATION_TABLE) continue;
    const change = changes.get(table.name);
    const afterColumns = afterTables.get(table.name);
    if (!afterColumns) {
      if (!change?.dropped) result.problems.push(`table ${table.name} is missing after the migration and no migration declares it dropped`);
      continue;
    }
    if (change?.rows) continue;
    const declared = new Set(change?.columns ?? []);
    const missing = table.columns.filter((c) => !afterColumns.includes(c) && !declared.has(c));
    if (missing.length > 0) {
      result.problems.push(`table ${table.name}: column(s) ${missing.join(', ')} missing after the migration and not declared as changed`);
    }
    const columns = table.columns.filter((c) => afterColumns.includes(c) && !declared.has(c)).sort();
    const b = tableDigest(before, table.name, columns);
    const a = tableDigest(after, table.name, columns);
    result.compared.push(table.name);
    if (b.count !== a.count) {
      result.problems.push(`table ${table.name}: ${b.count} rows before, ${a.count} after, and no migration declares a row change`);
    } else if (b.sha256 !== a.sha256) {
      result.problems.push(
        `table ${table.name}: content of column(s) ${columns.join(', ')} changed (sha256 ${b.sha256.slice(0, 12)}… before, ${a.sha256.slice(0, 12)}… after) and no migration declares it`,
      );
    }
  }
  return result;
}

/** `PRAGMA integrity_check` and `PRAGMA foreign_key_check`; empty when both are clean. */
export function integrityProblems(db: Db): string[] {
  const problems: string[] = [];
  const integrity = db.prepare('PRAGMA integrity_check').pluck().all() as string[];
  if (!(integrity.length === 1 && integrity[0] === 'ok')) problems.push(`integrity_check: ${integrity.slice(0, 5).join('; ')}`);
  const fk = db.prepare('PRAGMA foreign_key_check').all();
  if (fk.length > 0) problems.push(`foreign_key_check: ${fk.length} violation(s): ${JSON.stringify(fk.slice(0, 5))}`);
  return problems;
}

export interface VerificationResult {
  ok: boolean;
  problems: string[];
  invariants: InvariantResult;
  compared: string[];
}

/**
 * Spec § 12.1 step 5: integrity and foreign keys clean, row counts and content hashes equal except
 * where declared, the full-text index rebuilt from the tables (T-028; its row counts, triggers and
 * stems are then checked by the invariant `search-index`), and the invariants hold.
 */
export function verifyMigration(
  before: Db,
  after: Db,
  migrations: readonly Migration[],
  ctx: Omit<InvariantContext, 'db'>,
): VerificationResult {
  const problems = integrityProblems(after);
  const content = compareContent(before, after, declaredChanges(migrations));
  problems.push(...content.problems);
  if (hasSearchIndex(after)) {
    try {
      rebuildSearchIndex(after);
    } catch (err) {
      problems.push(`the full-text index could not be rebuilt: ${(err as Error).message}`);
    }
  }
  const invariants = checkInvariants({ ...ctx, db: after });
  problems.push(...invariants.violations.map((v) => `invariant "${v.text}" fails: ${v.problem}`));
  return { ok: problems.length === 0, problems, invariants, compared: content.compared };
}
