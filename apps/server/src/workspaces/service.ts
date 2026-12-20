// The workspaces of an instance (task T-007, spec § 3.1, § 3.2): the registry and memberships in
// the instance database, and the open workspace databases. The data directory start
// (`openDataDirectory`, T-004) opens and migrates every registered file; this service hands a
// workspace's database to a request only through `open()`, which the request routing calls after
// the membership check (apps/server/src/workspaces/routing.ts).
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  type CreateWorkspaceRequest,
  type FeatureKey,
  presetFeatures,
  ulid,
  type WorkspaceRole,
  type WorkspaceSettings,
  type WorkspaceSummary,
} from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import type { AttachmentHashStatus, BackgroundAttachmentHash } from '../attachments/background-hash.ts';
import { type Clock, writeClock } from '../clock.ts';
import type { DataDirectoryState } from '../db/data-directory.ts';
import { listTables } from '../db/content.ts';
import { checkInvariants, type InvariantResult } from '../db/invariants.ts';
import { MigrationError } from '../db/migrate.ts';
import { type Db, ident, removeSidecarFiles, WORKSPACE_DB_FILE } from '../db/sqlite.ts';
import { type UpgradeResult, upgradeDatabase } from '../db/update.ts';
import { containerEntity, createEntity, type WriteContext, writeBatch } from '../entities/index.ts';
import { ensureUserPerson, mapPersonUsers } from '../people/me.ts';
import { ensureBuiltinViews } from '../views/rules.ts';
import { insertSettings, readSettings, type SettingsPatch, updateSettings } from './settings.ts';

/** A workspace database handed to a request. */
export interface WorkspaceHandle {
  id: string;
  dir: string;
  db: Db;
  /** True when the file failed an update and was opened read-only (spec § 12.1 step 6). */
  readOnly: boolean;
}

interface Entry {
  id: string;
  dir: string;
  /** Undefined when the registered file is missing. */
  result: UpgradeResult | undefined;
  invariants: InvariantResult | undefined;
}

export interface WorkspaceServiceOptions {
  dataDir: string;
  clock: Clock;
  /** The open data directory (instance and workspace databases), from `openDataDirectory`. */
  data: DataDirectoryState;
  /** Receives database events of a created or registered workspace (the update log lines). */
  onDatabaseEvent?: (event: string, fields: Record<string, unknown>) => void;
  /** T-036: the background hash of the stored attachment files that the start began; its problems count as invariant violations. */
  attachmentHash?: BackgroundAttachmentHash;
}

/** Workspace ID order of the API: sort order, then name, then ID. */
function bySortOrder(a: WorkspaceSummary, b: WorkspaceSummary): number {
  const sa = a.settings;
  const sb = b.settings;
  if (sa && sb) {
    if (sa.sortOrder !== sb.sortOrder) return sa.sortOrder - sb.sortOrder;
    const byName = sa.name.localeCompare(sb.name, 'fi');
    if (byName !== 0) return byName;
  } else if (sa || sb) {
    return sa ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Every column that holds an instance user ID in a workspace database (spec § 3.1). */
function userColumns(db: Db): { table: string; column: string }[] {
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
    .pluck()
    .all() as string[];
  const out: { table: string; column: string }[] = [];
  for (const table of tables) {
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all(table) as string[];
    for (const column of columns) {
      // `person.user_id` is mapped on its own (`mapPersonUsers`): no two people may share a user.
      if (column === 'created_by' || column === 'updated_by' || ((table === 'audit_log' || table === 'pin') && column === 'user_id')) out.push({ table, column });
      // T-019: the owner of a saved view.
      else if (table === 'saved_view' && column === 'owner_user_id') out.push({ table, column });
    }
  }
  return out;
}

export class WorkspaceService {
  readonly dataDir: string;
  readonly instanceDb: Db;
  private readonly clock: Clock;
  private readonly entries = new Map<string, Entry>();
  private instanceInvariants: InvariantResult;
  private readonly onDatabaseEvent: ((event: string, fields: Record<string, unknown>) => void) | undefined;
  private readonly attachmentHash: BackgroundAttachmentHash | undefined;
  /** T-029 O8, O9: the instance database failed its update and is open read-only (spec § 12.1 step 6). */
  readonly instanceReadOnly: boolean;
  readonly instanceFailedStep: string | null;
  /** T-029 O10: when the invariants were last checked, and by what. */
  private invariantsCheckedAt: string;
  private invariantsSource: 'start' | 'check' = 'start';
  /** T-029: workspaces being restored (writes refused), and the writes in flight per workspace. */
  private readonly busy = new Set<string>();
  private readonly writes = new Map<string, number>();

  constructor(options: WorkspaceServiceOptions) {
    this.dataDir = options.dataDir;
    this.clock = options.clock;
    this.instanceDb = options.data.instance.db;
    this.instanceInvariants = options.data.instance.invariants;
    this.instanceReadOnly = options.data.instance.readOnly;
    this.instanceFailedStep = options.data.instance.failedStep ?? null;
    this.invariantsCheckedAt = options.clock.now().toISOString();
    this.onDatabaseEvent = options.onDatabaseEvent;
    this.attachmentHash = options.attachmentHash;
    for (const w of options.data.workspaces) {
      this.entries.set(w.id, { id: w.id, dir: w.dir, result: w.result, invariants: w.result?.invariants });
    }
  }

  /** O9: refuses a write to the instance database while it is read-only after a failed update. */
  assertInstanceWritable(): void {
    if (this.instanceReadOnly) {
      throw new ApiError(
        'instance-read-only',
        `the instance database is read-only after a failed update (step ${this.instanceFailedStep ?? 'unknown'}); see update.log in the data directory`,
      );
    }
  }

  /** O8: every database open read-only after a failed update. */
  readOnlyDatabases(): { database: 'instance' | 'workspace'; id: string; step: string | null }[] {
    return this.databaseStates()
      .filter((d) => d.state === 'read-only')
      .map((d) => ({ database: d.id === 'instance' ? 'instance' : 'workspace', id: d.id, step: d.failedStep }));
  }

  /** The state of every database, for the status screen: the instance database first, then the workspaces by ID. */
  databaseStates(): { id: string; file: string; state: 'ok' | 'read-only' | 'missing'; failedStep: string | null }[] {
    const out: { id: string; file: string; state: 'ok' | 'read-only' | 'missing'; failedStep: string | null }[] = [
      { id: 'instance', file: path.join(this.dataDir, 'instance.db'), state: this.instanceReadOnly ? 'read-only' : 'ok', failedStep: this.instanceFailedStep },
    ];
    for (const e of [...this.entries.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      out.push({
        id: e.id,
        file: path.join(this.dataDir, e.dir, WORKSPACE_DB_FILE),
        state: !e.result ? 'missing' : e.result.readOnly ? 'read-only' : 'ok',
        failedStep: e.result?.failedStep ?? null,
      });
    }
    return out;
  }

  /**
   * O10 (`T-032` F14): runs every invariant on every open database now and keeps the result for
   * `GET /api/health`. Returns the violations with the database they were found in.
   */
  recheckInvariants(): { ok: boolean; checked: number; checkedAt: string; violations: { database: string; invariant: string; problem: string }[] } {
    // T-036: this check hashes every attachment file; its result replaces what the background hash found so far.
    this.attachmentHash?.clearProblems();
    this.instanceInvariants = checkInvariants({ kind: 'instance', db: this.instanceDb, dataDir: this.dataDir });
    const violations = this.instanceInvariants.violations.map((v) => ({ database: 'instance', invariant: v.invariant, problem: v.problem }));
    for (const e of this.entries.values()) {
      if (!e.result) continue;
      e.invariants = checkInvariants({ kind: 'workspace', db: e.result.db, dataDir: this.dataDir, instanceDb: this.instanceDb, workspaceId: e.id, workspaceDir: e.dir });
      violations.push(...e.invariants.violations.map((v) => ({ database: e.id, invariant: v.invariant, problem: v.problem })));
    }
    this.invariantsCheckedAt = this.clock.now().toISOString();
    this.invariantsSource = 'check';
    const summary = this.invariants();
    return { ok: summary.ok, checked: summary.checked, checkedAt: this.invariantsCheckedAt, violations };
  }

  // --- restore support (T-029) ----------------------------------------------------------------

  /** The registered folder of a workspace, also when its file is missing; undefined when not registered. */
  registeredDir(workspaceId: string): string | undefined {
    return this.entries.get(workspaceId)?.dir;
  }

  /** The open database of a workspace, or undefined when its file is missing or it is not registered. */
  openIfPresent(workspaceId: string): WorkspaceHandle | undefined {
    const entry = this.entries.get(workspaceId);
    return entry?.result ? { id: entry.id, dir: entry.dir, db: entry.result.db, readOnly: entry.result.readOnly } : undefined;
  }

  /** Every workspace with an open database. */
  openWorkspaces(): WorkspaceHandle[] {
    return [...this.entries.values()].flatMap((e) => (e.result ? [{ id: e.id, dir: e.dir, db: e.result.db, readOnly: e.result.readOnly }] : []));
  }

  setBusy(workspaceId: string, on: boolean): void {
    if (on) this.busy.add(workspaceId);
    else this.busy.delete(workspaceId);
  }

  isBusy(workspaceId: string): boolean {
    return this.busy.has(workspaceId);
  }

  /** Counts a write request in flight (the routing calls it around every write). */
  beginWrite(workspaceId: string): void {
    this.writes.set(workspaceId, (this.writes.get(workspaceId) ?? 0) + 1);
  }

  endWrite(workspaceId: string): void {
    const n = (this.writes.get(workspaceId) ?? 1) - 1;
    if (n <= 0) this.writes.delete(workspaceId);
    else this.writes.set(workspaceId, n);
  }

  /** Waits until no write request of the workspace is in flight; refuses after `timeoutMs`. */
  async waitForWrites(workspaceId: string, timeoutMs: number): Promise<void> {
    const end = Date.now() + timeoutMs;
    while ((this.writes.get(workspaceId) ?? 0) > 0) {
      if (Date.now() > end) throw new ApiError('workspace-busy', 'writes to the workspace did not finish');
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  /**
   * The last step of a restore: moves the staged attachment files that the folder lacks into it (no
   * file there is removed), closes the workspace's database, puts the staged database file in place
   * and opens it. Synchronous, so no request runs in between. When the new file cannot be opened, the
   * pre-restore snapshot is put back.
   */
  swapInDatabase(workspaceId: string, stagedDb: string, stagedFiles: string, snapshot: string | null): void {
    const entry = this.entries.get(workspaceId);
    if (!entry) throw new ApiError('not-found', 'no such workspace');
    const folder = path.join(this.dataDir, entry.dir);
    const file = path.join(folder, WORKSPACE_DB_FILE);
    const filesDir = path.join(folder, 'files');
    mkdirSync(filesDir, { recursive: true });
    for (const name of existsSync(stagedFiles) ? readdirSync(stagedFiles) : []) {
      const target = path.join(filesDir, name);
      if (!existsSync(target)) renameSync(path.join(stagedFiles, name), target);
    }
    if (entry.result?.db.open) entry.result.db.close();
    entry.result = undefined;
    entry.invariants = undefined;
    // T-036: the opening below hashes the restored workspace's files; the background hash leaves it.
    this.attachmentHash?.forget(workspaceId);
    removeSidecarFiles(file);
    renameSync(stagedDb, file);
    const open = () =>
      upgradeDatabase(file, {
        kind: 'workspace',
        now: () => this.clock.now(),
        context: { dataDir: this.dataDir, instanceDb: this.instanceDb, workspaceId, workspaceDir: entry.dir },
        ...(this.onDatabaseEvent ? { onEvent: this.onDatabaseEvent } : {}),
      });
    let result: UpgradeResult;
    try {
      result = open();
    } catch (err) {
      if (!snapshot) throw err;
      removeSidecarFiles(file);
      copyFileSync(snapshot, file);
      result = open();
    }
    entry.result = result;
    entry.invariants = result.invariants;
  }

  // --- the instance database: registry and memberships --------------------------------------

  /** True while no workspace is registered: the first start (spec § 3.1). */
  isFirstStart(): boolean {
    return this.instanceDb.prepare(`SELECT count(*) FROM ${ident('workspace')}`).pluck().get() === 0;
  }

  /** The user's role in the workspace, from the instance database only. No workspace file is read. */
  membership(userId: string, workspaceId: string): WorkspaceRole | undefined {
    return this.instanceDb.prepare('SELECT role FROM membership WHERE user_id = ? AND workspace_id = ?').pluck().get(userId, workspaceId) as
      | WorkspaceRole
      | undefined;
  }

  private memberships(userId: string): { workspaceId: string; role: WorkspaceRole }[] {
    return this.instanceDb
      .prepare('SELECT workspace_id AS workspaceId, role FROM membership WHERE user_id = ? ORDER BY workspace_id')
      .all(userId) as { workspaceId: string; role: WorkspaceRole }[];
  }

  // --- workspace databases ------------------------------------------------------------------

  /**
   * The database of a registered workspace. Call only after the membership check: this is the
   * point where a request reaches a workspace file.
   */
  open(workspaceId: string): WorkspaceHandle {
    const entry = this.entries.get(workspaceId);
    if (!entry) throw new ApiError('not-a-member', 'no such workspace for this user');
    if (!entry.result) throw new ApiError('workspace-missing', `the database file of workspace ${workspaceId} is missing`);
    return { id: entry.id, dir: entry.dir, db: entry.result.db, readOnly: entry.result.readOnly };
  }

  private summary(workspaceId: string, role: WorkspaceRole): WorkspaceSummary {
    const entry = this.entries.get(workspaceId);
    const dir = entry?.dir ?? '';
    if (!entry?.result) return { id: workspaceId, role, state: 'missing', dir, settings: null };
    return { id: workspaceId, role, state: entry.result.readOnly ? 'read-only' : 'ok', dir, settings: readSettings(entry.result.db) };
  }

  /** The user's workspaces, archived ones included, by sort order, name and ID. */
  list(userId: string): WorkspaceSummary[] {
    return this.memberships(userId)
      .map((m) => this.summary(m.workspaceId, m.role))
      .sort(bySortOrder);
  }

  /** One workspace of the user; `not-a-member` when the user has no membership. */
  get(userId: string, workspaceId: string): WorkspaceSummary {
    const role = this.membership(userId, workspaceId);
    if (!role) throw new ApiError('not-a-member', 'no such workspace for this user');
    return this.summary(workspaceId, role);
  }

  /** Every open settings row of the instance (all users), for instance-wide rules such as unique capture prefixes. */
  private allSettings(): WorkspaceSettings[] {
    return [...this.entries.values()].flatMap((e) => (e.result ? [readSettings(e.result.db)] : []));
  }

  private assertCapturePrefixFree(prefix: string | null | undefined, except?: string): void {
    if (!prefix) return;
    const taken = this.allSettings().find((s) => s.capturePrefix === prefix && s.id !== except);
    if (taken) throw new ApiError('capture-prefix-taken', `the capture prefix ${prefix} belongs to another workspace`);
  }

  /** Invariant summary of every open database, for `GET /api/health`: the start's result, or the last check's (O10). */
  invariants(): { ok: boolean; checked: number; checkedAt: string; source: 'start' | 'check' } {
    const results = [this.instanceInvariants, ...[...this.entries.values()].flatMap((e) => (e.invariants ? [e.invariants] : []))];
    return {
      ok:
        results.every((r) => r.violations.length === 0) &&
        [...this.entries.values()].every((e) => e.result !== undefined) &&
        // T-036: a stored file whose content the background hash found wrong.
        (this.attachmentHash?.status().problems ?? 0) === 0,
      checked: results.reduce((n, r) => n + r.checked, 0),
      checkedAt: this.invariantsCheckedAt,
      source: this.invariantsSource,
    };
  }

  /** The name of an instance user; the ID when the user is unknown. */
  private userName(userId: string): string {
    return (this.instanceDb.prepare('SELECT name FROM user WHERE id = ?').pluck().get(userId) as string | undefined) ?? userId;
  }

  /**
   * Gives `user` its person ("me", spec § 5) in every workspace where it is an owner or editor and
   * has none, through the write path (T-014). Called once at start. A read-only or missing file is
   * left as it is; a viewer cannot write. Returns the IDs of the workspaces that got one.
   */
  ensureUserPeople(user: { id: string; name: string }): string[] {
    const changed: string[] = [];
    for (const m of this.memberships(user.id)) {
      if (m.role === 'viewer') continue;
      const entry = this.entries.get(m.workspaceId);
      if (!entry?.result || entry.result.readOnly) continue;
      const db = entry.result.db;
      const ctx: WriteContext = { db, clock: this.clock, userId: user.id };
      if (writeBatch(ctx, () => ensureUserPerson(ctx, user)).created) changed.push(m.workspaceId);
    }
    return changed;
  }

  /**
   * Gives every workspace of `user` where it is an owner or editor the built-in saved views it lacks
   * (T-019, spec UC26), through the write path. Called once at start, like `ensureUserPeople`. A
   * read-only or missing file is left as it is. Returns the IDs of the workspaces that got views.
   */
  ensureBuiltinViews(user: { id: string }): string[] {
    const changed: string[] = [];
    for (const m of this.memberships(user.id)) {
      if (m.role === 'viewer') continue;
      const entry = this.entries.get(m.workspaceId);
      if (!entry?.result || entry.result.readOnly) continue;
      const ctx: WriteContext = { db: entry.result.db, clock: this.clock, userId: user.id };
      if (writeBatch(ctx, () => ensureBuiltinViews(ctx)) > 0) changed.push(m.workspaceId);
    }
    return changed;
  }

  // --- create, register, change -------------------------------------------------------------

  private features(userId: string, request: CreateWorkspaceRequest): FeatureKey[] {
    if (request.features) return [...request.features];
    if (request.copyFeaturesFrom) {
      if (!this.membership(userId, request.copyFeaturesFrom)) throw new ApiError('not-a-member', 'no such workspace to copy from');
      return readSettings(this.open(request.copyFeaturesFrom).db).features;
    }
    return presetFeatures(request.preset ?? 'everything');
  }

  private nextSortOrder(): number {
    return Math.max(0, ...this.allSettings().map((s) => s.sortOrder)) + 1;
  }

  /**
   * Creates a workspace (spec § 3.1): `<data dir>/<workspace id>/data.db` with the full schema and
   * its settings, then the registry row and the user's `owner` membership. The file comes first,
   * so the registry never names a missing file; a failure removes the new folder.
   */
  create(userId: string, request: CreateWorkspaceRequest): WorkspaceSummary {
    // T-029 O9 (D-028): the registry row could not be written; refuse before the folder is made.
    this.assertInstanceWritable();
    const features = this.features(userId, request);
    this.assertCapturePrefixFree(request.capturePrefix);
    // T-054: the settings row, the Inbox, "me" and the views of the new workspace share one clock reading.
    const clock = writeClock(this.clock);
    const now = clock.now();
    const id = ulid(now);
    const dir = id;
    const folder = path.join(this.dataDir, dir);
    if (existsSync(folder)) throw new Error(`workspace folder ${dir} exists already`);
    mkdirSync(folder);
    let result: UpgradeResult | undefined;
    try {
      result = upgradeDatabase(path.join(folder, WORKSPACE_DB_FILE), {
        kind: 'workspace',
        now: () => this.clock.now(),
        context: { dataDir: this.dataDir },
        ...(this.onDatabaseEvent ? { onEvent: this.onDatabaseEvent } : {}),
      });
      const db = result.db;
      // The settings row and the workspace's Inbox (T-010) in one transaction.
      const ctx: WriteContext = { db, clock, userId };
      writeBatch(ctx, () => {
        insertSettings(
          db,
          {
            workspaceId: id,
            name: request.name,
            createdBy: userId,
            accentColour: request.accentColour,
            sortOrder: this.nextSortOrder(),
            capturePrefix: request.capturePrefix,
            features,
            timeZone: request.timeZone,
            currency: request.currency,
            vatBasisPoints: request.vatBasisPoints,
          },
          now,
        );
        createEntity(ctx, containerEntity, { kind: 'inbox' });
        // "Me" (T-014): the person of the user who creates the workspace.
        ensureUserPerson(ctx, { id: userId, name: this.userName(userId) });
        // T-019: the built-in saved views (spec UC26).
        ensureBuiltinViews(ctx);
      });
      this.instanceDb
        .transaction(() => {
          this.instanceDb.prepare('INSERT INTO workspace (id, dir, registered_at) VALUES (?, ?, ?)').run(id, dir, now.toISOString());
          this.instanceDb.prepare("INSERT INTO membership (user_id, workspace_id, role) VALUES (?, ?, 'owner')").run(userId, id);
        })
        .immediate();
    } catch (err) {
      result?.db.close();
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      throw err;
    }
    const invariants = checkInvariants({ kind: 'workspace', db: result.db, dataDir: this.dataDir, instanceDb: this.instanceDb, workspaceId: id, workspaceDir: dir });
    this.entries.set(id, { id, dir, result, invariants });
    return this.summary(id, 'owner');
  }

  /**
   * Registers a workspace folder copied into the data directory (spec § 3.1, § 3.2): migrates its
   * database with the update safeguards, maps user IDs unknown to this instance to the local user,
   * checks the invariants, then adds the registry row and the user's `owner` membership. The
   * settings stay as they are in the file.
   */
  register(user: { id: string; name: string }, dir: string): WorkspaceSummary {
    this.assertInstanceWritable();
    const folder = path.join(this.dataDir, dir);
    const file = path.join(folder, WORKSPACE_DB_FILE);
    if (path.basename(folder) !== dir || path.dirname(folder) !== path.resolve(this.dataDir)) {
      throw new ApiError('invalid-input', 'the folder must be directly inside the data directory');
    }
    if ([...this.entries.values()].some((e) => e.dir === dir)) throw new ApiError('already-registered', `the folder ${dir} is registered already`);
    if (!existsSync(file)) throw new ApiError('not-found', `the folder ${dir} has no ${WORKSPACE_DB_FILE}`);

    let result: UpgradeResult;
    try {
      // Without the workspace ID and the instance database: the identity and user-reference
      // invariants are checked below, after the ID is read and the users are mapped.
      result = upgradeDatabase(file, {
        kind: 'workspace',
        now: () => this.clock.now(),
        context: { dataDir: this.dataDir },
        ...(this.onDatabaseEvent ? { onEvent: this.onDatabaseEvent } : {}),
      });
    } catch (err) {
      if (err instanceof MigrationError) throw new ApiError('invalid-input', `the workspace database cannot be opened: ${err.message}`);
      throw err;
    }
    const db = result.db;
    const refuse = (message: string): never => {
      db.close();
      throw new ApiError('invalid-input', message);
    };
    if (result.readOnly) refuse(`the workspace database failed its update (${result.failedStep ?? 'unknown step'}) and was restored`);
    let settings: WorkspaceSettings;
    try {
      settings = readSettings(db);
    } catch {
      return refuse('the workspace database has no settings row');
    }
    const id = settings.id;
    if (this.entries.has(id)) {
      db.close();
      throw new ApiError('already-registered', `workspace ${id} is registered already`);
    }
    const before = checkInvariants({ kind: 'workspace', db, dataDir: this.dataDir, workspaceId: id, workspaceDir: dir });
    if (before.violations.length > 0) refuse(`the workspace database breaks its invariants: ${before.violations.map((v) => v.problem).join('; ')}`);

    // Spec § 3.1: user IDs unknown to this instance are mapped to local users at registration.
    const known = new Set(this.instanceDb.prepare('SELECT id FROM user').pluck().all() as string[]);
    db.transaction(() => {
      for (const { table, column } of userColumns(db)) {
        const values = db.prepare(`SELECT DISTINCT ${ident(column)} FROM ${ident(table)} WHERE ${ident(column)} IS NOT NULL`).pluck().all() as string[];
        for (const v of values) {
          if (!known.has(v)) db.prepare(`UPDATE ${ident(table)} SET ${ident(column)} = ? WHERE ${ident(column)} = ?`).run(user.id, v);
        }
      }
      if (listTables(db).some((t) => t.name === 'person')) mapPersonUsers(db, known, user.id);
    }).immediate();
    const invariants = checkInvariants({ kind: 'workspace', db, dataDir: this.dataDir, instanceDb: this.instanceDb, workspaceId: id, workspaceDir: dir });
    if (invariants.violations.length > 0) refuse(`the workspace database breaks its invariants: ${invariants.violations.map((v) => v.problem).join('; ')}`);
    // "Me" (T-014): the registering user's person, when the file has none for that user.
    const ctx: WriteContext = { db, clock: this.clock, userId: user.id };
    writeBatch(ctx, () => {
      ensureUserPerson(ctx, user);
      ensureBuiltinViews(ctx);
    });

    const stamp = this.clock.now().toISOString();
    this.instanceDb
      .transaction(() => {
        this.instanceDb.prepare('INSERT INTO workspace (id, dir, registered_at) VALUES (?, ?, ?)').run(id, dir, stamp);
        this.instanceDb.prepare("INSERT INTO membership (user_id, workspace_id, role) VALUES (?, ?, 'owner')").run(user.id, id);
      })
      .immediate();
    this.entries.set(id, { id, dir, result, invariants });
    return this.summary(id, 'owner');
  }

  /** Changes one workspace's settings (owner only; checked by the caller). */
  update(
    userId: string,
    workspace: { id: string; role: WorkspaceRole; db: Db },
    patch: SettingsPatch,
    expectedVersion: number,
  ): { workspace: WorkspaceSummary; changed: boolean } {
    if (patch.capturePrefix !== undefined) this.assertCapturePrefixFree(patch.capturePrefix, workspace.id);
    const { changed } = updateSettings(workspace.db, patch, { userId, now: this.clock.now(), expectedVersion });
    return { workspace: this.summary(workspace.id, workspace.role), changed };
  }

  /**
   * Sets the sort order of the user's workspaces to the order of `ids` (1, 2, 3…). `ids` must be
   * exactly the user's workspaces that have a database, and the user must own each of them.
   * Each file is written in its own transaction; a workspace whose position is unchanged is not written.
   */
  reorder(userId: string, ids: readonly string[]): { workspaces: WorkspaceSummary[]; changed: string[] } {
    const mine = this.list(userId).filter((w) => w.state !== 'missing');
    const expected = new Set(mine.map((w) => w.id));
    if (ids.length !== expected.size || ids.some((id) => !expected.has(id))) {
      throw new ApiError('invalid-input', 'ids must list every workspace of the user that has a database, each once');
    }
    const notOwner = mine.find((w) => w.role !== 'owner');
    if (notOwner) throw new ApiError('forbidden-role', `reordering needs the owner role in every workspace; not in ${notOwner.id}`);
    const readOnly = mine.find((w) => w.state === 'read-only');
    if (readOnly) throw new ApiError('workspace-read-only', `workspace ${readOnly.id} is read-only`);
    const changed: string[] = [];
    ids.forEach((id, i) => {
      const r = updateSettings(this.open(id).db, { sortOrder: i + 1 }, { userId, now: this.clock.now() });
      if (r.changed) changed.push(id);
    });
    return { workspaces: this.list(userId), changed };
  }

  /** T-036: the state of the background hash of the attachment files, for `GET /api/health`. */
  attachmentHashStatus(): AttachmentHashStatus {
    return (
      this.attachmentHash?.status() ?? { state: 'done', files: 0, bytes: 0, hashedFiles: 0, hashedBytes: 0, startedAt: null, finishedAt: null, problems: 0 }
    );
  }

  close(): void {
    for (const e of this.entries.values()) {
      if (e.result?.db.open) e.result.db.close();
    }
  }
}
