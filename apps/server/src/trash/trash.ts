// Deleting with what goes along, listing the trash, and restoring (task T-026; spec UC28). The rules
// of each entity table are in registry.ts.
//
// "What was deleted with it" is recognised from the audit log, without a schema change: a row that a
// delete took along has, as its newest audit row, a delete whose `summary_code` names the cause
// (`delete:with:<entity>:<id>`). A row deleted on its own has `delete`. Restoring an item restores
// it and then, recursively, every row in the trash whose newest audit row names it, and nothing else.
// The time of the delete is not used: two deletes can share one instant (a fixed clock, one
// millisecond), and the newest audit row changes when the row is restored or deleted again.
import type { RestoreParentChoice, TrashEntity, TrashItem, TrashQuery, TrashRef } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { AUDIT_TABLE, deletedWithCode, parseDeletedWith, type WriteContext, WriteError, writeBatch } from '../entities/index.ts';
import { enabledFeatures } from '../workspaces/settings.ts';
import { type Ref, TRASH_REGISTRY, trashEntry } from './registry.ts';

function entryOrNotFound(entity: string) {
  const entry = trashEntry(entity);
  if (!entry) throw new ApiError('not-found', `${entity} rows are not in the trash list`);
  return entry;
}

// --- delete -------------------------------------------------------------------------------

/**
 * Moves an item to the trash with what goes along (a project's tasks, a parent's subtasks), in one
 * batch: one transaction, one set of change events. Returns the item's new version.
 */
export function trashItem(ctx: WriteContext, ref: { entity: TrashEntity; id: string }, expectedVersion: number): number {
  const entry = TRASH_REGISTRY[ref.entity];
  return writeBatch(ctx, () => {
    const version = entry.remove(ctx, ref.id, expectedVersion);
    entry.cascade(ctx, ref.id);
    return version;
  });
}

// --- reading ------------------------------------------------------------------------------

interface LastAudit {
  user_id: string;
  summary_code: string;
  at: string;
}

function lastAudit(db: Db, entity: string, id: string): LastAudit | undefined {
  return db
    .prepare(`SELECT user_id, summary_code, at FROM ${AUDIT_TABLE} WHERE entity = ? AND entity_id = ? ORDER BY version_no DESC LIMIT 1`)
    .get(entity, id) as LastAudit | undefined;
}

/** The rows in the trash whose newest audit row says they were deleted with `cause`, in a fixed order. */
export function deletedWith(db: Db, cause: Ref): Ref[] {
  const rows = db
    .prepare(
      `SELECT a.entity, a.entity_id FROM ${AUDIT_TABLE} a
       WHERE a.action = 'delete' AND a.summary_code = ?
         AND a.version_no = (SELECT max(b.version_no) FROM ${AUDIT_TABLE} b WHERE b.entity = a.entity AND b.entity_id = a.entity_id)
       ORDER BY a.entity, a.entity_id`,
    )
    .all(deletedWithCode(cause)) as { entity: string; entity_id: string }[];  return rows.filter((r) => trashEntry(r.entity) !== undefined).map((r) => ({ entity: r.entity, id: r.entity_id }));
}

function refOf(db: Db, ref: Ref | null): TrashRef | null {
  if (!ref) return null;
  const entry = trashEntry(ref.entity);
  const row = entry?.read(db, ref.id);
  const type = entry?.typeOf(db, ref.id);
  if (!entry || !row || !type) return null;
  return { entity: entry.entity, id: ref.id, type, title: entry.titleOf(db, ref.id), inTrash: row.deletedAt !== null };
}

/** The items in the trash (UC28), newest delete first, filtered by type and by a part of the title. */
export function listTrash(db: Db, userName: (id: string) => string | null, query: TrashQuery = {}): TrashItem[] {
  const needle = query.q?.trim().toLocaleLowerCase() ?? '';
  const items: TrashItem[] = [];
  const features = enabledFeatures(db);
  for (const entry of Object.values(TRASH_REGISTRY)) {
    // A disabled feature disappears completely (spec § 3.1): its rows in the trash are not listed.
    if (entry.feature !== undefined && !features.includes(entry.feature)) continue;
    for (const id of entry.trashedIds(db)) {
      const row = entry.read(db, id);
      const type = entry.typeOf(db, id);
      if (!row || row.deletedAt === null || !type || type === 'inbox') continue;
      if (query.type !== undefined && type !== query.type) continue;
      const title = entry.titleOf(db, id) ?? '';
      if (needle && !title.toLocaleLowerCase().includes(needle)) continue;
      const audit = lastAudit(db, entry.entity, id);
      const place = refOf(db, entry.place(db, id));
      items.push({
        entity: entry.entity,
        id,
        type,
        title,
        version: row.version,
        deletedAt: row.deletedAt,
        deletedBy: { id: audit?.user_id ?? '', name: audit ? userName(audit.user_id) : null },
        origin: refOf(db, entry.origin(db, id)),
        deletedWith: refOf(db, audit ? parseDeletedWith(audit.summary_code) : null),
        parentInTrash: place?.inTrash ? place : null,
      });
    }
  }
  return items.sort((a, b) => (a.deletedAt === b.deletedAt ? `${a.type}\u0000${a.title}\u0000${a.id}`.localeCompare(`${b.type}\u0000${b.title}\u0000${b.id}`) : a.deletedAt < b.deletedAt ? 1 : -1));
}

// --- restore ------------------------------------------------------------------------------

/**
 * Restores one row and what was deleted with it. `choice` applies when the row's place is in the
 * trash: `restore` brings the place back first (up the chain), `detach` puts the row into the Inbox
 * or at the top level. `undefined` refuses with `parent-in-trash`. A row that is live already is
 * left alone (it came back with its place).
 */
function restoreOne(ctx: WriteContext, ref: Ref, choice: RestoreParentChoice | undefined, restored: Ref[]): void {
  const entry = trashEntry(ref.entity);
  if (!entry) return;
  const row = entry.read(ctx.db, ref.id);
  if (!row || row.deletedAt === null) return;
  const place = entry.place(ctx.db, ref.id);
  const placeRow = place ? trashEntry(place.entity)?.read(ctx.db, place.id) : undefined;
  const blocked = place !== null && placeRow !== undefined && placeRow.deletedAt !== null;
  if (blocked && choice === undefined) {
    throw new ApiError('parent-in-trash', `the ${place.entity} ${place.id} that holds it is in the trash; restore it too, or restore into the Inbox or the top level`);
  }
  if (blocked && choice === 'restore') {
    restoreOne(ctx, place, 'restore', restored);
    // It may have come back with its place.
    if (entry.read(ctx.db, ref.id)?.deletedAt === null) return;
  }
  const current = entry.read(ctx.db, ref.id);
  if (!current || current.deletedAt === null) return;
  entry.restore(ctx, ref.id, current.version);
  restored.push({ entity: entry.entity, id: ref.id });
  if (blocked && choice === 'detach') entry.detach(ctx, ref.id);
  else entry.settle(ctx, ref.id);
  restoreDeletedWith(ctx, ref, restored);
}

/** Brings back what the delete of `cause` took along: each row as it was, then where it belongs now (`settle`). */
function restoreDeletedWith(ctx: WriteContext, cause: Ref, restored: Ref[]): void {
  for (const child of deletedWith(ctx.db, cause)) {
    const entry = trashEntry(child.entity);
    const row = entry?.read(ctx.db, child.id);
    if (!entry || !row || row.deletedAt === null) continue;
    entry.restore(ctx, child.id, row.version);
    restored.push({ entity: entry.entity, id: child.id });
    entry.settle(ctx, child.id);
    restoreDeletedWith(ctx, child, restored);
  }
}

/**
 * Restores an item from the trash (UC28): back to its place, with what was deleted with it. When its
 * place is in the trash, `choice` decides (see `RestoreRequest`). One batch; returns the restored
 * rows, the item first.
 */
export function restoreItem(ctx: WriteContext, ref: Ref, expectedVersion: number, choice?: RestoreParentChoice): Ref[] {
  const entry = entryOrNotFound(ref.entity);
  if (entry.feature !== undefined && !enabledFeatures(ctx.db).includes(entry.feature)) {
    throw new ApiError('feature-disabled', `the feature ${entry.feature} is disabled in this workspace`, { feature: entry.feature });
  }
  return writeBatch(ctx, () => {
    const row = entry.read(ctx.db, ref.id);
    const type = entry.typeOf(ctx.db, ref.id);
    if (!row || type === 'inbox') throw new ApiError('not-found', `no such ${ref.entity} in this workspace`);
    if (row.version !== expectedVersion) {
      throw new WriteError('version-conflict', `${ref.entity} ${ref.id} is at version ${row.version}, the restore was based on version ${expectedVersion}`, { ...row });
    }
    if (row.deletedAt === null) throw new WriteError('not-deleted', `${ref.entity} ${ref.id} is not in the trash`, { ...row });
    const restored: Ref[] = [];
    restoreOne(ctx, ref, choice, restored);
    // The item first, then the rest in the order they came back.
    const self = restored.findIndex((r) => r.entity === ref.entity && r.id === ref.id);
    if (self > 0) restored.unshift(...restored.splice(self, 1));
    return restored;
  });
}
