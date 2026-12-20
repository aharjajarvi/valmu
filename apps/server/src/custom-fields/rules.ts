// The rules of custom fields and links that the routes, the trash and the search share (task T-023;
// spec UC33, § 5 `CustomField`, `CustomFieldValue`, `ResourceLink`). Every write goes through the
// write path, so each field, value and link has its own history.
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  CUSTOM_FIELD_TYPES,
  type CustomField,
  type CustomFieldEntity,
  type CustomFieldType,
  type CustomFieldValue,
  relativeFilePath,
  type ResourceLink,
  type ResourceLinkOwner,
  tagNameKey,
} from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import { isInside, rootFolder } from '../attachments/store.ts';
import type { Db } from '../db/sqlite.ts';
import {
  containerEntity,
  createEntity,
  customFieldEntity,
  customFieldValueEntity,
  deleteEntity,
  type EntityRow,
  getEntity,
  meetingEntity,
  noteEntity,
  resourceLinkEntity,
  restoreEntity,
  taskEntity,
  updateEntity,
  type WriteContext,
} from '../entities/index.ts';

export type FieldRow = EntityRow<typeof customFieldEntity.table>;
export type ValueRow = EntityRow<typeof customFieldValueEntity.table>;
export type LinkRow = EntityRow<typeof resourceLinkEntity.table>;

export const FIELD_ORDER = 'ORDER BY rank, name COLLATE NOCASE, id';
export const LINK_ORDER = 'ORDER BY rank, id';

// --- fields -----------------------------------------------------------------------------------

/** The item types of a field as stored; an unreadable value gives none (the invariant `custom-field-types` reports it). */
export function appliesTo(row: Pick<FieldRow, 'appliesToJson'>): CustomFieldType[] {
  try {
    const list: unknown = JSON.parse(row.appliesToJson);
    return Array.isArray(list) ? CUSTOM_FIELD_TYPES.filter((t) => list.includes(t)) : [];
  } catch {
    return [];
  }
}

/** A field of this workspace, live or in the trash; `not-found` otherwise. */
export function requireField(db: Db, id: string): FieldRow {
  const row = getEntity(db, customFieldEntity, id);
  if (!row) throw new ApiError('not-found', 'no such custom field in this workspace');
  return row;
}

export function requireLiveField(db: Db, id: string): FieldRow {
  const row = requireField(db, id);
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the custom field is in the trash');
  return row;
}

/** Refuses (409 `custom-field-name-taken`) a name that another live field has, ignoring case. */
export function assertFieldNameFree(db: Db, name: string, except?: string): void {
  const key = tagNameKey(name);
  const rows = db.prepare('SELECT id, name FROM custom_field WHERE deleted_at IS NULL').all() as { id: string; name: string }[];
  if (rows.some((r) => r.id !== except && tagNameKey(r.name) === key)) throw new ApiError('custom-field-name-taken', `a custom field named ${name} exists already`);
}

/** The live fields in manual order, archived ones included. */
export function liveFields(db: Db): FieldRow[] {
  const ids = db.prepare(`SELECT id FROM custom_field WHERE deleted_at IS NULL ${FIELD_ORDER}`).pluck().all() as string[];
  return ids.flatMap((id) => getEntity(db, customFieldEntity, id) ?? []);
}

/** The SQL condition "the value's item is live and its type is one the field appears on" (`v` the value, `f` the field). */
const SHOWN = `(
     (v.entity = 'task' AND EXISTS (SELECT 1 FROM task x WHERE x.id = v.entity_id AND x.deleted_at IS NULL) AND EXISTS (SELECT 1 FROM json_each(f.applies_to_json) WHERE value = 'task'))
  OR (v.entity = 'note' AND EXISTS (SELECT 1 FROM note x WHERE x.id = v.entity_id AND x.deleted_at IS NULL AND x.switched_away_at IS NULL) AND EXISTS (SELECT 1 FROM json_each(f.applies_to_json) WHERE value = 'note'))
  OR (v.entity = 'meeting' AND EXISTS (SELECT 1 FROM meeting x WHERE x.id = v.entity_id AND x.deleted_at IS NULL AND x.switched_away_at IS NULL) AND EXISTS (SELECT 1 FROM json_each(f.applies_to_json) WHERE value = 'meeting'))
  OR (v.entity = 'container' AND EXISTS (SELECT 1 FROM container x, json_each(f.applies_to_json) j WHERE x.id = v.entity_id AND x.deleted_at IS NULL AND j.value = x.kind)))`;

/** How many live items show a value of the field. */
export function fieldUses(db: Db, fieldId: string): number {
  return db.prepare(`SELECT count(*) FROM custom_field_value v JOIN custom_field f ON f.id = v.field_id WHERE v.field_id = ? AND v.deleted_at IS NULL AND ${SHOWN}`).pluck().get(fieldId) as number;
}

export function toField(db: Db, row: FieldRow): CustomField {
  return {
    id: row.id,
    name: row.name,
    appliesTo: appliesTo(row),
    urlTemplate: row.urlTemplate ?? null,
    rank: row.rank,
    archivedAt: row.archivedAt ?? null,
    uses: fieldUses(db, row.id),
    version: row.version,
  };
}

// --- items and values -------------------------------------------------------------------------

/** An item a value can be on, as the rules see it: its type for `applies_to` (null for the Inbox) and whether it is in the trash. */
export interface ValueItem {
  type: CustomFieldType | null;
  deletedAt: string | null;
}

export function readItem(db: Db, entity: CustomFieldEntity, id: string): ValueItem | undefined {
  switch (entity) {
    case 'task': {
      const r = getEntity(db, taskEntity, id);
      return r ? { type: 'task', deletedAt: r.deletedAt ?? null } : undefined;
    }
    case 'note': {
      const r = getEntity(db, noteEntity, id);
      return r ? { type: 'note', deletedAt: r.deletedAt ?? null } : undefined;
    }
    case 'meeting': {
      const r = getEntity(db, meetingEntity, id);
      return r ? { type: 'meeting', deletedAt: r.deletedAt ?? null } : undefined;
    }
    case 'container': {
      const r = getEntity(db, containerEntity, id);
      return r ? { type: r.kind === 'inbox' ? null : r.kind, deletedAt: r.deletedAt ?? null } : undefined;
    }
  }
}

export function toValue(row: ValueRow): CustomFieldValue {
  return { id: row.id, fieldId: row.fieldId, entity: row.entity, entityId: row.entityId, value: row.value, version: row.version };
}

/** The live values of live fields that the item shows (`entityId` given), or that every live task shows (`entity` task, no ID). */
export function shownValues(db: Db, entity: CustomFieldEntity, entityId: string | null): ValueRow[] {
  const ids = db
    .prepare(
      `SELECT v.id FROM custom_field_value v JOIN custom_field f ON f.id = v.field_id
       WHERE v.deleted_at IS NULL AND f.deleted_at IS NULL AND v.entity = ? AND (? IS NULL OR v.entity_id = ?) AND ${SHOWN}
       ORDER BY v.entity_id, f.rank, f.id`,
    )
    .pluck()
    .all(entity, entityId, entityId) as string[];
  return ids.flatMap((id) => getEntity(db, customFieldValueEntity, id) ?? []);
}

/** The value row of a field on an item, live or in the trash. */
export function valueRow(db: Db, fieldId: string, entityId: string): ValueRow | undefined {
  const id = db.prepare('SELECT id FROM custom_field_value WHERE field_id = ? AND entity_id = ?').pluck().get(fieldId, entityId) as string | undefined;
  return id ? getEntity(db, customFieldValueEntity, id) : undefined;
}

/**
 * Sets (or with empty text clears) the value of a field on an item; call inside `writeBatch`. A
 * cleared value goes to the trash; a value given again restores its row and then updates it, so one
 * item has one row per field. Returns the live row, or null when it was cleared.
 */
export function writeValue(ctx: WriteContext, field: FieldRow, entity: CustomFieldEntity, entityId: string, value: string, expectedVersion: number | null): ValueRow | null {
  const existing = valueRow(ctx.db, field.id, entityId);
  const live = existing && existing.deletedAt === null ? existing : undefined;
  if ((live?.version ?? null) !== expectedVersion) {
    throw new ApiError(
      'version-conflict',
      live ? `the value is at version ${live.version}, the request was based on ${expectedVersion ?? 'no value'}` : 'the value was cleared since it was read',
      { current: live ? toValue(live) : null },
    );
  }
  if (value === '') {
    if (live) deleteEntity(ctx, customFieldValueEntity, live.id, { expectedVersion: live.version });
    return null;
  }
  if (live) {
    return live.value === value ? live : updateEntity(ctx, customFieldValueEntity, live.id, { value }, { expectedVersion: live.version, merge: false }).row;
  }
  if (existing) {
    const restored = restoreEntity(ctx, customFieldValueEntity, existing.id, { expectedVersion: existing.version }).row;
    return restored.value === value ? restored : updateEntity(ctx, customFieldValueEntity, existing.id, { value }, { expectedVersion: restored.version, merge: false }).row;
  }
  return createEntity(ctx, customFieldValueEntity, { fieldId: field.id, entity, entityId, value }).row;
}

// --- links ------------------------------------------------------------------------------------

export function requireLink(db: Db, id: string): LinkRow {
  const row = getEntity(db, resourceLinkEntity, id);
  if (!row) throw new ApiError('not-found', 'no such link in this workspace');
  return row;
}

/** The live links of one item, in order. */
export function liveLinks(db: Db, owner: ResourceLinkOwner): LinkRow[] {
  const ids = db.prepare(`SELECT id FROM resource_link WHERE owner_entity = ? AND owner_id = ? AND deleted_at IS NULL ${LINK_ORDER}`).pluck().all(owner.entity, owner.id) as string[];
  return ids.flatMap((id) => getEntity(db, resourceLinkEntity, id) ?? []);
}

/** The owner of a link must be a live project, area, note or meeting of the workspace (the Inbox has no links). */
export function requireLiveOwner(db: Db, owner: ResourceLinkOwner): void {
  const row = owner.entity === 'container' ? getEntity(db, containerEntity, owner.id) : owner.entity === 'note' ? getEntity(db, noteEntity, owner.id) : getEntity(db, meetingEntity, owner.id);
  if (!row || (owner.entity === 'container' && 'kind' in row && row.kind === 'inbox')) throw new ApiError('not-found', `no such ${owner.entity === 'container' ? 'project or area' : owner.entity} in this workspace`);
  if (row.deletedAt !== null) throw new ApiError('deleted', `the ${owner.entity} is in the trash`);
}

export type LinkLocation = { state: 'ok'; target: string } | { state: 'missing' | 'outside' };

function real(p: string): string | undefined {
  try {
    return realpathSync.native(p);
  } catch {
    return undefined;
  }
}

/**
 * Where a file or folder link points on this machine: the real path of the root's folder, then the
 * parts of the relative path. `missing` when the root is not set here, its folder or the target is
 * not there, or the target is not of the link's kind; `outside` when the real path of the target is
 * not inside the root's real path (a link inside the root that points elsewhere). The path of the
 * root is read now, so a root moved on this machine is followed at once (spec UC33).
 */
export function locateLink(dataDir: string, rootPath: string | undefined, relative: string, kind: 'file' | 'folder'): LinkLocation {
  if (rootPath === undefined) return { state: 'missing' };
  const parts = relativeFilePath(relative);
  if (!parts) return { state: 'missing' };
  const root = real(rootFolder(dataDir, rootPath));
  if (!root) return { state: 'missing' };
  const target = real(path.join(root, ...parts));
  if (!target) return { state: 'missing' };
  if (!isInside(target, root)) return { state: 'outside' };
  try {
    const s = statSync(target);
    return (kind === 'file' ? s.isFile() : s.isDirectory()) ? { state: 'ok', target } : { state: 'missing' };
  } catch {
    return { state: 'missing' };
  }
}

export function toLink(row: LinkRow, state: ResourceLink['state']): ResourceLink {
  return {
    id: row.id,
    owner: { entity: row.ownerEntity, id: row.ownerId },
    label: row.label,
    kind: row.kind,
    url: row.url ?? null,
    fileRoot: row.fileRoot ?? null,
    path: row.path ?? null,
    state,
    rank: row.rank,
    version: row.version,
    deletedAt: row.deletedAt ?? null,
  };
}
