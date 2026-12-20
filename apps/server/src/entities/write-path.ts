// The one write path for entity rows (task T-006; spec § 5, § 3.3 "One server, many tabs", UC23,
// UC28). Every create, update, soft delete and restore of a row of an entity table goes through
// here, so each write:
//
// 1. runs in one SQLite transaction (`BEGIN IMMEDIATE`) with its audit-log row;
// 2. checks the optimistic-lock `version` the caller read (update, delete, restore), and changes
//    nothing when it is outdated (`WriteError` code `version-conflict`, with the current row);
// 3. sets the common columns (`id`, `created_*`, `updated_*`, `version`, `deleted_at`);
// 4. writes exactly one audit-log row per version, with the old and new value of each changed
//    column; consecutive edits merge into one version by the rule of UC23 (`MERGE_WINDOW_MS`);
// 5. after the commit, hands a change event to `publishChangeEvents` (the hook for live refresh).
//
// A feature task defines its table with `commonColumns()` (packages/schema/src/columns.ts), wraps
// it with `defineEntity`, and calls the functions below. It never writes an entity table directly.
import { isUlid, toUtcTimestamp, ulid } from '@valmu/schema';
import { type AUDIT_ACTIONS, COMMON_COLUMNS, describeTable, type SQLiteTable } from '@valmu/schema/tables';
import type { Clock } from '../clock.ts';
import { type Db, ident } from '../db/sqlite.ts';

/** UC23: edits by the same user merge into one version until this long passes without an edit. */
export const MERGE_WINDOW_MS = 10 * 60 * 1000;

export const AUDIT_TABLE = 'audit_log';

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

type CommonKey = 'id' | 'createdAt' | 'createdBy' | 'updatedAt' | 'updatedBy' | 'version' | 'deletedAt';

/** The columns a caller may set: every column except the seven common ones. */
export type EntityValues<T extends SQLiteTable> = Omit<T['$inferInsert'], CommonKey>;
export type EntityRow<T extends SQLiteTable> = T['$inferSelect'];

/** A value as stored in SQLite by this path. Booleans are stored as 0 and 1. */
export type StoredValue = string | number | null;

/** `changes_json`: per changed column (SQL name), the old and the new value. Keys in name order. */
export type Changes = Record<string, { old: StoredValue; new: StoredValue }>;

export interface EntityDefinition<T extends SQLiteTable> {
  readonly table: T;
  /** SQL table name; also the `entity` value of its audit-log rows. */
  readonly name: string;
  /** Property key → SQL column name, for the columns other than the seven common ones. */
  readonly fields: Readonly<Record<string, string>>;
  /** Property key → SQL column name, for every column. */
  readonly columns: Readonly<Record<string, string>>;
  /** The container of a row, for `audit_log.container_id` (the change feed per project and area). */
  readonly containerOf: (row: EntityRow<T>) => string | null;
}

/**
 * Describes an entity table for the write path. Throws when the table lacks one of the seven
 * common columns (spec § 5).
 */
export function defineEntity<T extends SQLiteTable>(
  table: T,
  options: { containerOf?: (row: EntityRow<T>) => string | null } = {},
): EntityDefinition<T> {
  const { name, columns } = describeTable(table);
  const sqlNames = new Set(Object.values(columns));
  const missing = COMMON_COLUMNS.filter((c) => !sqlNames.has(c));
  if (missing.length > 0) throw new Error(`table ${name} lacks the common column(s) ${missing.join(', ')} (spec § 5)`);
  const common = new Set<string>(COMMON_COLUMNS);
  const fields = Object.fromEntries(Object.entries(columns).filter(([, sqlName]) => !common.has(sqlName)));
  return { table, name, fields, columns, containerOf: options.containerOf ?? (() => null) };
}

/** What a committed write tells the rest of the server (live refresh, spec § 3.3). */
export interface ChangeEvent {
  entity: string;
  entityId: string;
  containerId: string | null;
  action: AuditAction;
  /** The row's optimistic-lock version after the write. */
  version: number;
  /** The history version (audit-log `version_no`) that holds the write. */
  versionNo: number;
  at: string;
  userId: string;
}

export interface WriteContext {
  db: Db;
  clock: Clock;
  /** The acting user: a user ID of the instance database (spec § 3.1). */
  userId: string;
  /** The access token of the request, when it came through one (spec § 8.1). */
  tokenId?: string | null;
  /** ID generator for new rows; default a ULID with the time of `clock`. The seed injects its own. */
  newId?: () => string;
  /** Receives the events of each committed write. See `publishChangeEvents`. */
  onCommitted?: (events: readonly ChangeEvent[]) => void;
}

export type WriteErrorCode = 'not-found' | 'version-conflict' | 'deleted' | 'not-deleted' | 'invalid-input' | 'nested-transaction';

/** A refused write. Nothing was changed. `current` is the row as stored, when there is one. */
export class WriteError extends Error {
  constructor(
    readonly code: WriteErrorCode,
    message: string,
    readonly current?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'WriteError';
  }
}

export interface WriteResult<T extends SQLiteTable> {
  /** The row after the write. */
  row: EntityRow<T>;
  /** The history version that holds this write. */
  versionNo: number;
  /** True when the write merged into the previous version instead of starting one. */
  merged: boolean;
  /** False when an update changed no value: nothing was written, no audit row, no event. */
  changed: boolean;
}

export interface AuditEntry {
  id: string;
  entity: string;
  entityId: string;
  containerId: string | null;
  versionNo: number;
  userId: string;
  tokenId: string | null;
  startedAt: string;
  at: string;
  action: AuditAction;
  changes: Changes;
  summaryCode: string;
  /** How many writes this version holds (the audit row's own `version`). */
  writes: number;
}

// --- the hook for live refresh ------------------------------------------------------------

/**
 * The one place where change events leave the write path, always after the commit and never for
 * a refused or rolled-back write. It does nothing beyond calling `ctx.onCommitted`; the change-event
 * bus of task T-008 (server-sent events, spec § 3.3) is to be connected here.
 */
function publishChangeEvents(ctx: WriteContext, events: readonly ChangeEvent[]): void {
  if (events.length === 0) return;
  ctx.onCommitted?.(events);
}

// --- transactions -------------------------------------------------------------------------

const openBatches = new WeakMap<Db, ChangeEvent[]>();

function runWrite<R>(ctx: WriteContext, body: () => { result: R; event: ChangeEvent | null }): R {
  const batch = openBatches.get(ctx.db);
  if (batch) {
    const r = ctx.db.transaction(body)(); // a savepoint inside the batch
    if (r.event) batch.push(r.event);
    return r.result;
  }
  if (ctx.db.inTransaction) {
    throw new WriteError('nested-transaction', 'an entity write inside a foreign transaction: group writes with writeBatch()');
  }
  const r = ctx.db.transaction(body).immediate();
  publishChangeEvents(ctx, r.event ? [r.event] : []);
  return r.result;
}

/**
 * Runs several writes as one transaction (for example: delete a project and its tasks). The
 * change events are published once, after the commit; an exception rolls every write back.
 */
export function writeBatch<R>(ctx: WriteContext, body: () => R): R {
  if (openBatches.has(ctx.db)) return ctx.db.transaction(body)();
  if (ctx.db.inTransaction) {
    throw new WriteError('nested-transaction', 'writeBatch() inside a foreign transaction');
  }
  const events: ChangeEvent[] = [];
  openBatches.set(ctx.db, events);
  let result: R;
  try {
    result = ctx.db.transaction(body).immediate();
  } finally {
    openBatches.delete(ctx.db);
  }
  publishChangeEvents(ctx, events);
  return result;
}

// --- reading ------------------------------------------------------------------------------

function toRow<T extends SQLiteTable>(def: EntityDefinition<T>, raw: Record<string, unknown>): EntityRow<T> {
  const out: Record<string, unknown> = {};
  for (const [key, sqlName] of Object.entries(def.columns)) out[key] = raw[sqlName];
  return out as EntityRow<T>;
}

function readRaw(db: Db, table: string, id: string): Record<string, unknown> | undefined {
  return db.prepare(`SELECT * FROM ${ident(table)} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
}

/** The row with this ID, live or soft-deleted; undefined when there is none. */
export function getEntity<T extends SQLiteTable>(db: Db, def: EntityDefinition<T>, id: string): EntityRow<T> | undefined {
  const raw = readRaw(db, def.name, id);
  return raw ? toRow(def, raw) : undefined;
}

interface AuditRaw {
  id: string;
  entity: string;
  entity_id: string;
  container_id: string | null;
  version_no: number;
  user_id: string;
  token_id: string | null;
  started_at: string;
  at: string;
  action: AuditAction;
  changes_json: string;
  summary_code: string;
  version: number;
}

function toAuditEntry(r: AuditRaw): AuditEntry {
  return {
    id: r.id,
    entity: r.entity,
    entityId: r.entity_id,
    containerId: r.container_id,
    versionNo: r.version_no,
    userId: r.user_id,
    tokenId: r.token_id,
    startedAt: r.started_at,
    at: r.at,
    action: r.action,
    changes: JSON.parse(r.changes_json) as Changes,
    summaryCode: r.summary_code,
    writes: r.version,
  };
}

/** The audit-log rows of one item, oldest version first. */
export function auditHistory(db: Db, entity: string, entityId: string): AuditEntry[] {
  return (
    db
      .prepare(`SELECT * FROM ${AUDIT_TABLE} WHERE entity = ? AND entity_id = ? ORDER BY version_no`)
      .all(entity, entityId) as AuditRaw[]
  ).map(toAuditEntry);
}

function latestAudit(db: Db, entity: string, entityId: string): AuditRaw | undefined {
  return db
    .prepare(`SELECT * FROM ${AUDIT_TABLE} WHERE entity = ? AND entity_id = ? ORDER BY version_no DESC LIMIT 1`)
    .get(entity, entityId) as AuditRaw | undefined;
}

// --- writing ------------------------------------------------------------------------------

function storedValue(key: string, value: unknown): StoredValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new WriteError('invalid-input', `${key}: not a finite number`);
    return value;
  }
  throw new WriteError('invalid-input', `${key}: unsupported value type ${typeof value}`);
}

/** Maps caller values (by property key) to SQL column names; rejects common and unknown columns. */
function toColumns<T extends SQLiteTable>(def: EntityDefinition<T>, values: object): Map<string, StoredValue> {
  const out = new Map<string, StoredValue>();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const sqlName = def.fields[key];
    if (sqlName === undefined) {
      const reason = key in def.columns ? 'is a common column set by the write path' : 'is not a column';
      throw new WriteError('invalid-input', `${def.name}.${key} ${reason}`);
    }
    out.set(sqlName, storedValue(key, value));
  }
  return out;
}

function sortedChanges(changes: Changes): Changes {
  return Object.fromEntries(Object.entries(changes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function summaryCode(action: AuditAction, changes: Changes): string {
  return action === 'update' ? `update:${Object.keys(changes).join(',')}` : action;
}

/** The item whose delete took another one to the trash in the same batch (UC28 "what was deleted with it"). */
export interface DeletedWith {
  /** SQL table name, as in `audit_log.entity`. */
  entity: string;
  id: string;
}

const DELETED_WITH_PREFIX = 'delete:with:';

const REVERT_PREFIX = 'revert:';

/**
 * The `summary_code` of an update that sets an item's fields back to those of an earlier version
 * (UC23 "Restore a version", and the undo of the last action, T-027): `revert:<version_no>`. Such a
 * version never merges with later edits, so the restore stays visible in the history.
 */
export function revertCode(versionNo: number): string {
  return `${REVERT_PREFIX}${versionNo}`;
}

/** The version a `revert:<n>` summary code names, or null for any other code. */
export function parseRevert(code: string): number | null {
  if (!code.startsWith(REVERT_PREFIX)) return null;
  const n = Number(code.slice(REVERT_PREFIX.length));
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** The `summary_code` of a delete caused by the delete of `cause`: `delete:with:<entity>:<id>` (T-026). */
export function deletedWithCode(cause: DeletedWith): string {
  return `${DELETED_WITH_PREFIX}${cause.entity}:${cause.id}`;
}

/** The cause named by a delete's `summary_code`, or null for a delete on its own (`delete`) and any other code. */
export function parseDeletedWith(code: string): DeletedWith | null {
  if (!code.startsWith(DELETED_WITH_PREFIX)) return null;
  const rest = code.slice(DELETED_WITH_PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon <= 0 || colon === rest.length - 1) return null;
  return { entity: rest.slice(0, colon), id: rest.slice(colon + 1) };
}

interface AuditWrite {
  ctx: WriteContext;
  entity: string;
  entityId: string;
  containerId: string | null;
  action: AuditAction;
  changes: Changes;
  at: string;
  /** Merge into the previous version when the rule of UC23 allows it (updates only). */
  merge: boolean;
  /** A delete caused by the delete of another item: its `summary_code` names that item. */
  deletedWith?: DeletedWith | undefined;
  /** An update that restores an earlier version (T-027): its `summary_code` is `revert:<n>` and it never merges. */
  revertOf?: number | undefined;
}

/** Inserts the audit-log row of a write, or merges into the previous one. Returns its version and whether it merged. */
function writeAudit(w: AuditWrite): { versionNo: number; merged: boolean } {
  const { ctx } = w;
  const tokenId = ctx.tokenId ?? null;
  const previous = latestAudit(ctx.db, w.entity, w.entityId);
  if (w.merge && w.revertOf === undefined && previous && canMerge(previous, ctx.userId, tokenId, w.at)) {
    const combined = JSON.parse(previous.changes_json) as Changes;
    for (const [column, change] of Object.entries(w.changes)) {
      const earlier = combined[column];
      if (!earlier) combined[column] = change;
      else if (earlier.old === change.new) delete combined[column];
      else combined[column] = { old: earlier.old, new: change.new };
    }
    const changes = sortedChanges(combined);
    ctx.db
      .prepare(
        `UPDATE ${AUDIT_TABLE} SET changes_json = ?, summary_code = ?, container_id = ?, at = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?`,
      )
      .run(JSON.stringify(changes), summaryCode('update', changes), w.containerId, w.at, w.at, ctx.userId, previous.id);
    return { versionNo: previous.version_no, merged: true };
  }
  const versionNo = (previous?.version_no ?? 0) + 1;
  const changes = sortedChanges(w.changes);
  ctx.db
    .prepare(
      `INSERT INTO ${AUDIT_TABLE} (id, created_at, created_by, updated_at, updated_by, version, deleted_at, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
       VALUES (?, ?, ?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId(ctx),
      w.at,
      ctx.userId,
      w.at,
      ctx.userId,
      w.entity,
      w.entityId,
      w.containerId,
      versionNo,
      ctx.userId,
      tokenId,
      w.at,
      w.at,
      w.action,
      JSON.stringify(changes),
      w.action === 'delete' && w.deletedWith
        ? deletedWithCode(w.deletedWith)
        : w.action === 'update' && w.revertOf !== undefined
          ? revertCode(w.revertOf)
          : summaryCode(w.action, changes),
    );
  return { versionNo, merged: false };
}

/**
 * UC23 "What counts as a version": the previous version is an update by the same user (and the
 * same access token), and less than `MERGE_WINDOW_MS` passed since its last edit. A create, delete
 * or restore always stands alone, and another user's edit in between ends the merge because it is
 * then the previous version.
 */
function canMerge(previous: AuditRaw, userId: string, tokenId: string | null, at: string): boolean {
  if (previous.action !== 'update' || previous.user_id !== userId || previous.token_id !== tokenId) return false;
  // A restored version (T-027) stands alone, so the restore stays in the history.
  if (parseRevert(previous.summary_code) !== null) return false;
  const elapsed = Date.parse(at) - Date.parse(previous.at);
  return elapsed >= 0 && elapsed < MERGE_WINDOW_MS;
}

function newId(ctx: WriteContext): string {
  return ctx.newId ? ctx.newId() : ulid(ctx.clock.now());
}

function requireUser(ctx: WriteContext): void {
  if (typeof ctx.userId !== 'string' || ctx.userId === '') throw new WriteError('invalid-input', 'a write needs the acting user ID');
}

/** Reads the row and checks that it exists and that the caller's version is current. */
function current<T extends SQLiteTable>(ctx: WriteContext, def: EntityDefinition<T>, id: string, expectedVersion: number) {
  const raw = readRaw(ctx.db, def.name, id);
  if (!raw) throw new WriteError('not-found', `${def.name} ${id} does not exist`);
  if (raw['version'] !== expectedVersion) {
    throw new WriteError(
      'version-conflict',
      `${def.name} ${id} is at version ${String(raw['version'])}, the write was based on version ${expectedVersion}`,
      toRow(def, raw),
    );
  }
  return raw;
}

function event<T extends SQLiteTable>(def: EntityDefinition<T>, raw: Record<string, unknown>, action: AuditAction, versionNo: number, userId: string): ChangeEvent {
  return {
    entity: def.name,
    entityId: String(raw['id']),
    containerId: def.containerOf(toRow(def, raw)),
    action,
    version: Number(raw['version']),
    versionNo,
    at: String(raw['updated_at']),
    userId,
  };
}

/**
 * Creates a row with version 1 and its first audit-log row (`create`, every column with old
 * value null). `id` may be given (a client-generated ULID, spec § 3.3 offline queue).
 */
export function createEntity<T extends SQLiteTable>(
  ctx: WriteContext,
  def: EntityDefinition<T>,
  values: EntityValues<T>,
  options: { id?: string } = {},
): WriteResult<T> {
  requireUser(ctx);
  return runWrite(ctx, () => {
    const at = toUtcTimestamp(ctx.clock.now());
    const id = options.id ?? newId(ctx);
    if (!isUlid(id)) throw new WriteError('invalid-input', `${def.name}: id ${id} is not a ULID`);
    if (readRaw(ctx.db, def.name, id)) throw new WriteError('invalid-input', `${def.name} ${id} exists already`);
    const columns = toColumns(def, values);
    const names = ['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'version', 'deleted_at', ...columns.keys()];
    const params = [id, at, ctx.userId, at, ctx.userId, 1, null, ...columns.values()];
    ctx.db
      .prepare(`INSERT INTO ${ident(def.name)} (${names.map(ident).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...params);
    const raw = readRaw(ctx.db, def.name, id) as Record<string, unknown>;
    const changes: Changes = {};
    for (const sqlName of Object.values(def.fields)) changes[sqlName] = { old: null, new: raw[sqlName] as StoredValue };
    const row = toRow(def, raw);
    const audit = writeAudit({ ctx, entity: def.name, entityId: id, containerId: def.containerOf(row), action: 'create', changes, at, merge: false });
    return { result: { row, versionNo: audit.versionNo, merged: false, changed: true }, event: event(def, raw, 'create', audit.versionNo, ctx.userId) };
  });
}

export interface UpdateOptions {
  /** The `version` the caller's edit is based on. An outdated version is refused (`version-conflict`). */
  expectedVersion: number;
  /**
   * UC23: true for an autosave edit, which merges into the previous version by the same user
   * within `MERGE_WINDOW_MS`; false for a grid or bulk action and for the first save after the
   * item was opened, which always start a new version.
   */
  merge: boolean;
  /**
   * T-027: the update sets fields back to those of this earlier version (UC23 "Restore a version",
   * undo). It starts a new version whose `summary_code` is `revert:<n>`, whatever `merge` says.
   */
  revertOf?: number;
}

/**
 * Updates a live row. Only the given columns change; columns whose value is equal are not
 * changes. When nothing changes, nothing is written (`changed: false`).
 */
export function updateEntity<T extends SQLiteTable>(
  ctx: WriteContext,
  def: EntityDefinition<T>,
  id: string,
  patch: Partial<EntityValues<T>>,
  options: UpdateOptions,
): WriteResult<T> {
  requireUser(ctx);
  return runWrite<WriteResult<T>>(ctx, () => {
    const before = current(ctx, def, id, options.expectedVersion);
    if (before['deleted_at'] !== null) throw new WriteError('deleted', `${def.name} ${id} is in the trash; restore it first`, toRow(def, before));
    const changes: Changes = {};
    for (const [sqlName, value] of toColumns(def, patch)) {
      const old = before[sqlName] as StoredValue;
      if (old !== value) changes[sqlName] = { old, new: value };
    }
    const latest = latestAudit(ctx.db, def.name, id);
    if (Object.keys(changes).length === 0) {
      return { result: { row: toRow(def, before), versionNo: latest?.version_no ?? 0, merged: false, changed: false }, event: null };
    }
    const at = toUtcTimestamp(ctx.clock.now());
    const assignments = Object.keys(changes).map((c) => `${ident(c)} = ?`);
    const info = ctx.db
      .prepare(
        `UPDATE ${ident(def.name)} SET ${assignments.join(', ')}, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?`,
      )
      .run(...Object.values(changes).map((c) => c.new), at, ctx.userId, id, options.expectedVersion);
    if (info.changes !== 1) throw new WriteError('version-conflict', `${def.name} ${id} changed during the write`);
    const raw = readRaw(ctx.db, def.name, id) as Record<string, unknown>;
    const row = toRow(def, raw);
    const audit = writeAudit({
      ctx,
      entity: def.name,
      entityId: id,
      containerId: def.containerOf(row),
      action: 'update',
      changes,
      at,
      merge: options.merge,
      revertOf: options.revertOf,
    });
    return {
      result: { row, versionNo: audit.versionNo, merged: audit.merged, changed: true },
      event: event(def, raw, 'update', audit.versionNo, ctx.userId),
    };
  });
}

function setDeleted<T extends SQLiteTable>(
  ctx: WriteContext,
  def: EntityDefinition<T>,
  id: string,
  expectedVersion: number,
  action: 'delete' | 'restore',
  deletedWith?: DeletedWith,
): WriteResult<T> {
  requireUser(ctx);
  return runWrite(ctx, () => {
    const before = current(ctx, def, id, expectedVersion);
    const deletedAt = before['deleted_at'] as string | null;
    if (action === 'delete' && deletedAt !== null) throw new WriteError('deleted', `${def.name} ${id} is already in the trash`, toRow(def, before));
    if (action === 'restore' && deletedAt === null) throw new WriteError('not-deleted', `${def.name} ${id} is not in the trash`, toRow(def, before));
    const at = toUtcTimestamp(ctx.clock.now());
    const next = action === 'delete' ? at : null;
    ctx.db
      .prepare(`UPDATE ${ident(def.name)} SET deleted_at = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = ?`)
      .run(next, at, ctx.userId, id, expectedVersion);
    const raw = readRaw(ctx.db, def.name, id) as Record<string, unknown>;
    const row = toRow(def, raw);
    const changes: Changes = { deleted_at: { old: deletedAt, new: next } };
    const audit = writeAudit({ ctx, entity: def.name, entityId: id, containerId: def.containerOf(row), action, changes, at, merge: false, deletedWith });
    return { result: { row, versionNo: audit.versionNo, merged: false, changed: true }, event: event(def, raw, action, audit.versionNo, ctx.userId) };
  });
}

/**
 * Moves a live row to the trash (soft delete, UC28): sets `deleted_at`. The row and its history stay.
 * `deletedWith` names the item whose delete in the same batch caused this one (a project for its
 * tasks); the audit row's `summary_code` is then `delete:with:<entity>:<id>`, so that restoring that
 * item brings this one back too (T-026).
 */
export function deleteEntity<T extends SQLiteTable>(
  ctx: WriteContext,
  def: EntityDefinition<T>,
  id: string,
  options: { expectedVersion: number; deletedWith?: DeletedWith },
): WriteResult<T> {
  return setDeleted(ctx, def, id, options.expectedVersion, 'delete', options.deletedWith);
}

/** Takes a row out of the trash (UC28): clears `deleted_at`. The values are those it had when deleted. */
export function restoreEntity<T extends SQLiteTable>(
  ctx: WriteContext,
  def: EntityDefinition<T>,
  id: string,
  options: { expectedVersion: number },
): WriteResult<T> {
  return setDeleted(ctx, def, id, options.expectedVersion, 'restore');
}
