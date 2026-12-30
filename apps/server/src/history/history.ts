// The version history of an item, restoring a version, and the undo of the last action (task
// T-027; spec UC23, § 5 `AuditLog`, § 6.1 `Ctrl+Z` / `Ctrl+Shift+Z`). The versions are the rows of
// the audit log that the write path (T-006) writes; nothing here has its own table.
//
// - The state of an item at version N is replayed from its history: each column has the `new`
//   value of the newest version up to N that changed it (`stateAt`). A column no version up to N
//   changed (one a later migration added) is unknown there and is left alone.
// - A restore sets the content columns of the item (`RESTORABLE`, not its place: container,
//   folder, parent, order) to their values at version N, as one new version `revert:<N>`.
// - An undo sets the columns the given versions changed back to their values before them, as new
//   versions; a create is undone by a soft delete, a delete by a restore from the trash. It needs
//   the given versions to be the newest of each item (nothing changed since) and the user's own.
//
// Both run in one batch and check the data rules of spec § 12.3 that read the tables they touched;
// a broken rule rolls the batch back (`history-refused`).
import type { HistoryEntity, HistoryResponse, HistoryVersion, WriteRef } from '@valmu/schema';
import type { SQLiteTable } from '@valmu/schema/tables';
import { ApiError } from '../api/errors.ts';
import { checkInvariants, INVARIANTS } from '../db/invariants.ts';
import { type Db, ident } from '../db/sqlite.ts';
import {
  type AuditEntry,
  auditHistory,
  containerEntity,
  deleteEntity,
  ENTITY_DEFINITIONS,
  type EntityDefinition,
  meetingEntity,
  noteEntity,
  parseDeletedWith,
  restoreEntity,
  type StoredValue,
  taskEntity,
  updateEntity,
  type WriteContext,
  WriteError,
  writeBatch,
} from '../entities/index.ts';
import { syncLinks } from '../notes/links.ts';

type AnyDef = EntityDefinition<SQLiteTable>;

interface HistoryItem {
  def: AnyDef;
  /** The content columns a restore sets back (SQL names). */
  restorable: readonly string[];
  /** The kind of `link.from_entity` of its Markdown text, when it has one. */
  links?: 'task' | 'note' | 'meeting';
}

/** The items with a History panel and what a restore of each sets back (UC23; the place of an item stays). */
export const HISTORY_ITEMS: Readonly<Record<HistoryEntity, HistoryItem>> = {
  task: {
    def: taskEntity as unknown as AnyDef,
    restorable: [
      'title',
      'body_md',
      'status',
      'priority',
      'due_date',
      'start_date',
      'done_at',
      'owner_person_id',
      'waiting_person_id',
      'waiting_organization_id',
      'waiting_since',
      'site_id',
      'needs_presence',
    ],
    links: 'task',
  },
  note: { def: noteEntity as unknown as AnyDef, restorable: ['title', 'body_md', 'date'], links: 'note' },
  meeting: { def: meetingEntity as unknown as AnyDef, restorable: ['title', 'body_md', 'date', 'attendee_ids_json', 'guest_names_json', 'location'], links: 'meeting' },
  container: { def: containerEntity as unknown as AnyDef, restorable: ['name', 'status', 'status_line', 'review_date', 'site_id'] },
};

/** Columns whose value is the ID of another row, and that row's table. */
const REFERENCES: Readonly<Record<string, string>> = {
  owner_person_id: 'person',
  waiting_person_id: 'person',
  waiting_organization_id: 'organization',
  site_id: 'site',
  location_id: 'location',
  container_id: 'container',
  parent_task_id: 'task',
  folder_id: 'folder',
  series_id: 'meeting_series',
};

/** The display name of a row of each referenced table. */
const NAME_COLUMNS: Readonly<Record<string, string>> = {
  person: 'name',
  organization: 'name',
  site: 'name',
  location: 'name',
  container: 'name',
  task: 'title',
  folder: 'name',
  meeting_series: 'name',
};

const ATTENDEES = 'attendee_ids_json';

function personIds(value: StoredValue): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function readRow(db: Db, table: string, id: string): Record<string, unknown> | undefined {
  return db.prepare(`SELECT * FROM ${ident(table)} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
}

/** The values of the columns at version `versionNo`, replayed from the history (oldest first). */
export function stateAt(history: readonly AuditEntry[], versionNo: number): Map<string, StoredValue> {
  const state = new Map<string, StoredValue>();
  for (const v of history) {
    if (v.versionNo > versionNo) break;
    for (const [column, change] of Object.entries(v.changes)) state.set(column, change.new);
  }
  return state;
}

/** The names of the rows that the changed values of the history name. */
function referencedNames(db: Db, versions: readonly AuditEntry[]): Record<string, string> {
  const wanted = new Map<string, Set<string>>();
  const want = (table: string, id: StoredValue) => {
    if (typeof id !== 'string' || id === '') return;
    const set = wanted.get(table) ?? new Set<string>();
    set.add(id);
    wanted.set(table, set);
  };
  for (const v of versions) {
    for (const [column, change] of Object.entries(v.changes)) {
      const table = REFERENCES[column];
      if (table) {
        want(table, change.old);
        want(table, change.new);
      } else if (column === ATTENDEES) {
        for (const id of [...personIds(change.old), ...personIds(change.new)]) want('person', id);
      }
    }
  }
  const names: Record<string, string> = {};
  for (const [table, ids] of wanted) {
    const column = NAME_COLUMNS[table];
    if (!column) continue;
    const read = db.prepare(`SELECT ${ident(column)} FROM ${ident(table)} WHERE id = ?`).pluck();
    for (const id of ids) {
      const name = read.get(id);
      if (typeof name === 'string' && name !== '') names[id] = name;
    }
  }
  return names;
}

function requireItem(db: Db, entity: HistoryEntity, id: string): Record<string, unknown> {
  const row = readRow(db, HISTORY_ITEMS[entity].def.name, id);
  if (!row) throw new ApiError('not-found', `no such ${entity} in this workspace`);
  return row;
}

/** The versions of one item, newest first, with the user names (`userName`) of the instance. */
export function readHistory(db: Db, entity: HistoryEntity, id: string, userName: (userId: string) => string | null): HistoryResponse {
  const item = HISTORY_ITEMS[entity];
  const row = requireItem(db, entity, id);
  const history = auditHistory(db, item.def.name, id);
  const versions: HistoryVersion[] = history
    .slice()
    .reverse()
    .map((v) => ({
      versionNo: v.versionNo,
      action: v.action,
      startedAt: v.startedAt,
      at: v.at,
      userId: v.userId,
      userName: userName(v.userId),
      summaryCode: v.summaryCode,
      changes: v.changes,
    }));
  return {
    entity,
    id,
    version: Number(row['version']),
    deleted: row['deleted_at'] !== null,
    versions,
    names: referencedNames(db, history),
    restorable: [...item.restorable],
  };
}

/** Property key of each SQL column of an entity. */
function propertyKeys(def: AnyDef): Map<string, string> {
  return new Map(Object.entries(def.fields).map(([key, sqlName]) => [sqlName, key]));
}

/** Whether a referenced row exists, is not in the trash, and (a site or location) is not archived unless the item has it now. */
function liveReference(db: Db, table: string, id: string, current: unknown): boolean {
  const row = readRow(db, table, id);
  if (!row || row['deleted_at'] !== null) return false;
  if ('archived_at' in row && row['archived_at'] !== null && current !== id) return false;
  return true;
}

/** The data rules of spec § 12.3 that read one of `tables`; a broken one refuses the batch. */
function requireRules(db: Db, tables: ReadonlySet<string>): void {
  const touched = INVARIANTS.filter((inv) => inv.appliesTo.includes('workspace') && inv.tables.some((t) => tables.has(t)));
  const { violations } = checkInvariants({ kind: 'workspace', db }, touched);
  if (violations.length > 0) {
    throw new ApiError('history-refused', `the change would break a data rule: ${violations.map((v) => `${v.invariant}: ${v.problem}`).join('; ')}`);
  }
}

export interface RestoreResult {
  versionNo: number | null;
  version: number;
  skipped: string[];
}

/**
 * Restores version `versionNo` of an item as a new version (UC23): its content columns get their
 * values at that version; nothing older changes. Refused for an item in the trash and for an
 * outdated `expectedVersion`.
 */
export function restoreVersion(ctx: WriteContext, entity: HistoryEntity, id: string, versionNo: number, expectedVersion: number): RestoreResult {
  const item = HISTORY_ITEMS[entity];
  const { def } = item;
  return writeBatch(ctx, () => {
    const row = requireItem(ctx.db, entity, id);
    if (row['deleted_at'] !== null) throw new WriteError('deleted', `${def.name} ${id} is in the trash; restore it first`);
    // T-020: the history of the type an item was before a switch is read, not restored (the item is of the other type now).
    if (row['switched_away_at']) throw new ApiError('history-refused', `${def.name} ${id} has been switched to the other type; restore a version of the item as it is now`);
    if (row['version'] !== expectedVersion) {
      throw new WriteError('version-conflict', `${def.name} ${id} is at version ${String(row['version'])}, the restore was based on version ${expectedVersion}`);
    }
    const history = auditHistory(ctx.db, def.name, id);
    if (!history.some((v) => v.versionNo === versionNo)) throw new ApiError('not-found', `${def.name} ${id} has no version ${versionNo}`);
    const target = stateAt(history, versionNo);
    const keys = propertyKeys(def);
    const patch: Record<string, StoredValue> = {};
    const skipped: string[] = [];
    for (const column of item.restorable) {
      if (!target.has(column)) continue;
      const value = target.get(column) ?? null;
      if (value === row[column]) continue;
      const table = REFERENCES[column];
      const live =
        table && typeof value === 'string'
          ? liveReference(ctx.db, table, value, row[column])
          : column === ATTENDEES
            ? personIds(value).every((p) => liveReference(ctx.db, 'person', p, null))
            : true;
      if (!live) {
        skipped.push(column);
        continue;
      }
      const key = keys.get(column);
      if (key) patch[key] = value;
    }
    if (Object.keys(patch).length === 0) return { versionNo: null, version: expectedVersion, skipped };
    const result = updateEntity(ctx, def, id, patch, { expectedVersion, merge: false, revertOf: versionNo });
    const touched = new Set([def.name]);
    const bodyKey = keys.get('body_md');
    if (item.links && bodyKey && bodyKey in patch) {
      // The link rows follow the restored text (T-015).
      syncLinks(ctx, item.links, id, String(patch[bodyKey] ?? ''));
      touched.add('link');
    }
    requireRules(ctx.db, touched);
    return { versionNo: result.versionNo, version: result.row.version as number, skipped };
  });
}

/**
 * Sets back what the versions `writes` wrote (the undo of one action; a redo is the undo of the
 * undo). Each item's newest version must be the newest of its given versions, written by this
 * user; otherwise nothing changes (`history-changed`). Returns the number of items set back.
 */
export function undoWrites(ctx: WriteContext, writes: readonly WriteRef[]): number {
  const groups = new Map<string, { def: AnyDef; id: string; versions: number[] }>();
  for (const w of writes) {
    const def = ENTITY_DEFINITIONS.get(w.entity);
    if (!def) throw new ApiError('history-refused', `${w.entity} has no history that can be undone`);
    const key = `${w.entity}\u0000${w.id}`;
    const group = groups.get(key) ?? { def, id: w.id, versions: [] };
    group.versions.push(w.versionNo);
    groups.set(key, group);
  }
  return writeBatch(ctx, () => {
    const plans = [...groups.values()].map((g) => {
      const history = auditHistory(ctx.db, g.def.name, g.id);
      const from = Math.min(...g.versions);
      const to = Math.max(...g.versions);
      const latest = history.at(-1);
      const range = history.filter((v) => v.versionNo >= from && v.versionNo <= to);
      if (!latest || latest.versionNo !== to || range.length !== to - from + 1 || range.some((v) => v.userId !== ctx.userId)) {
        throw new ApiError('history-changed', `${g.def.name} ${g.id} changed after version ${to}`);
      }
      const row = readRow(ctx.db, g.def.name, g.id);
      if (!row) throw new ApiError('not-found', `${g.def.name} ${g.id} does not exist`);
      return { ...g, history, from, range, row };
    });
    const touched = new Set<string>();
    for (const p of plans.reverse()) {
      const { def, id, from, range } = p;
      touched.add(def.name);
      let version = Number(p.row['version']);
      const deleted = p.row['deleted_at'] !== null;
      if (from === 1) {
        // The action created the item: it goes to the trash.
        if (!deleted) deleteEntity(ctx, def, id, { expectedVersion: version });
        continue;
      }
      const before = new Map<string, StoredValue>();
      for (const v of range) for (const [column, change] of Object.entries(v.changes)) if (!before.has(column)) before.set(column, change.old);
      const wantDeleted = before.has('deleted_at') ? before.get('deleted_at') !== null : deleted;
      const keys = propertyKeys(def);
      const patch: Record<string, StoredValue> = {};
      for (const [column, value] of before) {
        if (column === 'deleted_at' || value === p.row[column]) continue;
        const key = keys.get(column);
        if (key) patch[key] = value;
      }
      const hasPatch = Object.keys(patch).length > 0;
      if (deleted && (!wantDeleted || hasPatch)) version = Number(restoreEntity(ctx, def, id, { expectedVersion: version }).row.version);
      if (hasPatch) version = Number(updateEntity(ctx, def, id, patch, { expectedVersion: version, merge: false, revertOf: from - 1 }).row.version);
      if (wantDeleted && (hasPatch || !deleted)) {
        // Back to the trash; a delete that came with another item's delete names that item again (T-026).
        const earlier = p.history.find((v) => v.versionNo === from - 1);
        const cause = earlier?.action === 'delete' ? parseDeletedWith(earlier.summaryCode) : null;
        deleteEntity(ctx, def, id, cause ? { expectedVersion: version, deletedWith: cause } : { expectedVersion: version });
      }
    }
    requireRules(ctx.db, touched);
    return plans.length;
  });
}
