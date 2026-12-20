// The update safeguards of spec § 12.1, for one database file:
//   1. version check (no downgrade) and checksum check of applied migrations   -> migrate.ts
//   2. snapshot with VACUUM INTO, verified with integrity_check; keep the last 10
//   3. rehearsal: the pending migrations run first on a copy of the snapshot, then verification
//   4. atomic apply on the real file                                         -> migrate.ts
//   5. verification against the snapshot, before the app accepts writes      -> verify.ts
//   6. automatic restore of the snapshot when verification fails; the file opens read-only
// A crash between the commit of step 4 and the end of step 5 leaves migrations marked unverified;
// the next start verifies them against their snapshot before it opens the file for writing.
import { appendFileSync, copyFileSync, existsSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseKind, Migration, MigrationSet } from '@valmu/schema/migrations';
import { MIGRATIONS } from '@valmu/schema/migrations';
import type { InvariantContext, InvariantResult } from './invariants.ts';
import { checkInvariants } from './invariants.ts';
import {
  applyMigrations,
  checkStoredState,
  markVerified,
  MigrationError,
  type MigrationHooks,
  readStoredState,
  validateMigrationSet,
} from './migrate.ts';
import Database from 'better-sqlite3';
import { type Db, literal, openDatabase, removeSidecarFiles } from './sqlite.ts';
import { verifyMigration } from './verify.ts';

/** Snapshots kept per database (spec § 12.1 step 2). */
export const SNAPSHOTS_KEPT = 10;
/** Update log, one JSON object per line, in the directory of each database. */
export const UPDATE_LOG_FILE = 'update.log';

const SNAPSHOT_NAME = /^pre-update-(\d+)-(\d+)-(\d{8}T\d{6}Z)(?:-(\d+))?\.db$/;
const REHEARSAL_NAME = /^rehearsal-\d+-\d+\.db(-wal|-shm|-journal)?$/;

export type FailedStep = 'snapshot' | 'rehearsal' | 'apply' | 'verification' | 'unverified';

export interface UpgradeOptions {
  kind: DatabaseKind;
  /** The migration set. Default: the app's set for `kind`. Tests pass their own. */
  migrations?: MigrationSet;
  /** Migrate only up to this version (tests: release by release). Default: the newest. */
  target?: number;
  /** The injected clock. */
  now: () => Date;
  /** Context for the invariants: data directory, instance database, workspace ID. */
  context?: Omit<InvariantContext, 'db' | 'kind' | 'attachmentCheck'>;
  /**
   * T-036: how `attachment-files` checks the stored files when no migration is verified (the
   * result `current`, and the read-only file of `failed`). Default `hash`. The server's start passes
   * `size` and hashes the files in the background. The verification of a migration (steps 3 and 5,
   * and after a restart) always hashes every file.
   */
  attachmentCheck?: 'hash' | 'size';
  hooks?: MigrationHooks;
  /** Receives every update event as well as the update log file. */
  onEvent?: (event: string, fields: Record<string, unknown>) => void;
}

export interface UpgradeResult {
  file: string;
  kind: DatabaseKind;
  /**
   * `created`: a new file with the full schema. `current`: nothing to do. `migrated`: migrations
   * applied and verified. `failed`: the file holds its old data and is open read-only.
   */
  status: 'created' | 'current' | 'migrated' | 'failed';
  /** Version before and after. */
  from: number;
  to: number;
  /** The open database. Read-only (`query_only`) when `status` is `failed`. */
  db: Db;
  readOnly: boolean;
  failedStep?: FailedStep;
  /** True when the snapshot was copied back over the file (spec § 12.1 step 6). */
  restored?: boolean;
  snapshot?: string;
  problems: string[];
  invariants: InvariantResult;
  logFile: string;
}

function timestamp(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

interface SnapshotFile {
  name: string;
  from: number;
  to: number;
  stamp: string;
  n: number;
}

export function listSnapshots(dir: string): SnapshotFile[] {
  if (!existsSync(dir)) return [];
  const out: SnapshotFile[] = [];
  for (const name of readdirSync(dir)) {
    const m = SNAPSHOT_NAME.exec(name);
    if (m) out.push({ name, from: Number(m[1]), to: Number(m[2]), stamp: m[3] ?? '', n: Number(m[4] ?? '1') });
  }
  // Oldest first: by timestamp, then (equal timestamps happen with a fixed test clock) by target
  // version, start version and the collision counter.
  return out.sort((a, b) =>
    a.stamp !== b.stamp ? (a.stamp < b.stamp ? -1 : 1) : a.to - b.to || a.from - b.from || a.n - b.n,
  );
}

/** Step 2: `VACUUM INTO` a snapshot next to the database, checked with `integrity_check`. */
function takeSnapshot(db: Db, file: string, from: number, to: number, now: Date): string {
  const dir = path.dirname(file);
  const base = `pre-update-${from}-${to}-${timestamp(now)}`;
  let target = path.join(dir, `${base}.db`);
  for (let n = 2; existsSync(target); n++) target = path.join(dir, `${base}-${n}.db`);
  db.exec(`VACUUM INTO ${literal(target)}`);
  const check = new Database(target, { readonly: true, fileMustExist: true });
  try {
    const result = check.prepare('PRAGMA integrity_check').pluck().all() as string[];
    if (!(result.length === 1 && result[0] === 'ok')) {
      throw new Error(`snapshot ${target} fails integrity_check: ${result.slice(0, 3).join('; ')}`);
    }
  } finally {
    check.close();
  }
  return target;
}

/** Keeps the newest {@link SNAPSHOTS_KEPT} snapshots in the directory. */
function pruneSnapshots(dir: string): string[] {
  const all = listSnapshots(dir);
  const remove = all.slice(0, Math.max(0, all.length - SNAPSHOTS_KEPT));
  for (const s of remove) rmSync(path.join(dir, s.name), { force: true });
  return remove.map((s) => s.name);
}

/** Removes rehearsal copies left by an interrupted run. */
function removeStaleRehearsals(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) if (REHEARSAL_NAME.test(name)) rmSync(path.join(dir, name), { force: true });
}

/** Step 6: copies the snapshot back over the database file and opens it read-only. */
function restoreSnapshot(db: Db, file: string, snapshot: string): Db {
  db.close();
  removeSidecarFiles(file);
  const temp = `${file}.restore`;
  copyFileSync(snapshot, temp);
  renameSync(temp, file);
  return openDatabase(file, { readOnly: true });
}

/** Migrates one database file with every safeguard of spec § 12.1. */
export function upgradeDatabase(file: string, options: UpgradeOptions): UpgradeResult {
  const { kind } = options;
  const set = options.migrations ?? MIGRATIONS[kind];
  validateMigrationSet(kind, set);
  const head = set.at(-1)?.version ?? 0;
  const target = options.target ?? head;
  const dir = path.dirname(file);
  const logFile = path.join(dir, UPDATE_LOG_FILE);
  const event = (name: string, fields: Record<string, unknown> = {}): void => {
    const entry = { time: options.now().toISOString(), event: name, kind, file, ...fields };
    appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
    options.onEvent?.(name, entry);
  };
  // The verification of a migration reads every attachment file (T-036, C3); a start without one may only stat them.
  const ctx: Omit<InvariantContext, 'db'> = { ...options.context, kind, attachmentCheck: 'hash' };
  const startCtx: Omit<InvariantContext, 'db'> = { ...ctx, attachmentCheck: options.attachmentCheck ?? 'hash' };
  const pendingFrom = (version: number): Migration[] => set.filter((m) => m.version > version && m.version <= target);

  // A new file: there is no data to protect, so no snapshot and no rehearsal.
  if (!existsSync(file)) {
    const db = openDatabase(file);
    try {
      applyMigrations(db, kind, pendingFrom(0), options.now().toISOString(), 'create', options.hooks);
    } catch (err) {
      db.close();
      rmSync(file, { force: true });
      removeSidecarFiles(file);
      throw err;
    }
    const empty = new Database(':memory:');
    const verification = verifyMigration(empty, db, pendingFrom(0), ctx);
    empty.close();
    if (!verification.ok) {
      db.close();
      throw new MigrationError('apply-failed', `new ${kind} database ${file} fails verification: ${verification.problems.join('; ')}`);
    }
    markVerified(db, options.now().toISOString());
    event('created', { to: target });
    return { file, kind, status: 'created', from: 0, to: target, db, readOnly: false, problems: [], invariants: verification.invariants, logFile };
  }

  let db = openDatabase(file);
  const failed = (
    step: FailedStep,
    from: number,
    problems: string[],
    extra: { restored?: boolean; snapshot?: string } = {},
  ): UpgradeResult => {
    if (!extra.restored) {
      db.close();
      db = openDatabase(file, { readOnly: true });
    }
    event('failed', { step, from, problems, ...extra });
    const invariants = checkInvariants({ ...startCtx, db });
    return { file, kind, status: 'failed', from, to: from, db, readOnly: true, failedStep: step, problems, invariants, logFile, ...extra };
  };

  try {
    removeStaleRehearsals(dir);
    let state = readStoredState(db);
    // Step 1 and step 7: refuse a newer database or a changed migration. Nothing is written.
    checkStoredState(kind, file, state, set);

    // Migrations committed by a run that stopped before its verification finished.
    const unverified = state.applied.filter((a) => a.verifiedAt === null);
    if (unverified.length > 0) {
      const from = (unverified[0]?.version ?? 1) - 1;
      const snap = listSnapshots(dir).filter((s) => s.from === from && s.to === state.version).at(-1);
      const migrations = set.filter((m) => m.version > from && m.version <= state.version);
      let before: Db;
      if (snap) before = new Database(path.join(dir, snap.name), { readonly: true, fileMustExist: true });
      else if (from === 0) before = new Database(':memory:');
      else return failed('unverified', state.version, [`migrations ${from + 1}-${state.version} were applied but never verified, and their snapshot is missing`]);
      const verification = verifyMigration(before, db, migrations, ctx);
      before.close();
      if (!verification.ok) {
        if (!snap) return failed('verification', state.version, verification.problems);
        db = restoreSnapshot(db, file, path.join(dir, snap.name));
        return failed('verification', from, verification.problems, { restored: true, snapshot: path.join(dir, snap.name) });
      }
      markVerified(db, options.now().toISOString());
      event('verified-after-restart', { from, to: state.version });
      state = readStoredState(db);
    }

    const pending = pendingFrom(state.version);
    const from = state.version;
    if (pending.length === 0) {
      const invariants = checkInvariants({ ...startCtx, db });
      return { file, kind, status: 'current', from, to: from, db, readOnly: false, problems: [], invariants, logFile };
    }
    const to = pending.at(-1)?.version ?? from;
    event('start', { from, to });

    // Step 2: snapshot. No snapshot, no migration.
    let snapshot: string;
    try {
      snapshot = takeSnapshot(db, file, from, to, options.now());
    } catch (err) {
      return failed('snapshot', from, [String((err as Error).message)]);
    }
    const pruned = pruneSnapshots(dir);
    event('snapshot', { snapshot: path.basename(snapshot), pruned });
    const snapshotDb = new Database(snapshot, { readonly: true, fileMustExist: true });
    try {
      // Step 3: rehearsal on a copy.
      const rehearsalFile = path.join(dir, `rehearsal-${from}-${to}.db`);
      copyFileSync(snapshot, rehearsalFile);
      const rehearsal = openDatabase(rehearsalFile);
      let rehearsalProblems: string[] = [];
      try {
        applyMigrations(rehearsal, kind, pending, options.now().toISOString(), 'rehearsal', options.hooks);
        rehearsalProblems = verifyMigration(snapshotDb, rehearsal, pending, ctx).problems;
      } catch (err) {
        rehearsalProblems = [(err as Error).message];
      } finally {
        rehearsal.close();
        rmSync(rehearsalFile, { force: true });
        removeSidecarFiles(rehearsalFile);
      }
      if (rehearsalProblems.length > 0) return failed('rehearsal', from, rehearsalProblems, { snapshot });
      event('rehearsal-passed', { from, to });

      // Step 4: atomic apply on the real file.
      try {
        applyMigrations(db, kind, pending, options.now().toISOString(), 'apply', options.hooks);
      } catch (err) {
        return failed('apply', from, [(err as Error).message], { snapshot });
      }

      // Step 5: verification; step 6: restore on failure.
      const verification = verifyMigration(snapshotDb, db, pending, ctx);
      if (!verification.ok) {
        db = restoreSnapshot(db, file, snapshot);
        return failed('verification', from, verification.problems, { restored: true, snapshot });
      }
      markVerified(db, options.now().toISOString());
      event('migrated', { from, to, compared: verification.compared, invariantsChecked: verification.invariants.checked });
      return {
        file,
        kind,
        status: 'migrated',
        from,
        to,
        db,
        readOnly: false,
        snapshot,
        problems: [],
        invariants: verification.invariants,
        logFile,
      };
    } finally {
      snapshotDb.close();
    }
  } catch (err) {
    db.close();
    if (err instanceof MigrationError) event('refused', { code: err.code, message: err.message });
    throw err;
  }
}
