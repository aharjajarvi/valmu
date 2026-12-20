// The rules of tags that other routes share (task T-019; spec UC24): reading tags and links, putting
// a tag on an item and taking it off, merging two tags, and the tags that capture resolves `%`
// against. Every write goes through the write path, so each link has its own history.
import { type CaptureTag, type Tag, type TagLinkEntity, tagNameKey } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import {
  containerEntity,
  createEntity,
  deleteEntity,
  type EntityRow,
  getEntity,
  noteEntity,
  restoreEntity,
  tagEntity,
  tagLinkEntity,
  taskEntity,
  updateEntity,
  type WriteContext,
} from '../entities/index.ts';

export type TagRow = EntityRow<typeof tagEntity.table>;
export type TagLinkRow = EntityRow<typeof tagLinkEntity.table>;

/** A tag of this workspace, live or in the trash; `not-found` otherwise. */
export function requireTag(db: Db, id: string): TagRow {
  const row = getEntity(db, tagEntity, id);
  if (!row) throw new ApiError('not-found', 'no such tag in this workspace');
  return row;
}

/** A live tag; `deleted` when it is in the trash. */
export function requireLiveTag(db: Db, id: string): TagRow {
  const row = requireTag(db, id);
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the tag is in the trash');
  return row;
}

/** Refuses (409 `tag-name-taken`) a name that another live tag has, ignoring case (spec UC24: no near-duplicates). */
export function assertTagNameFree(db: Db, name: string, except?: string): void {
  const key = tagNameKey(name);
  const rows = db.prepare('SELECT id, name FROM tag WHERE deleted_at IS NULL').all() as { id: string; name: string }[];
  if (rows.some((r) => r.id !== except && tagNameKey(r.name) === key)) throw new ApiError('tag-name-taken', `a tag named ${name} exists already`);
}

/** How many live items carry the tag: tasks, notes, projects and areas that are not in the trash. */
export function tagUses(db: Db, tagId: string): number {
  return db
    .prepare(
      `SELECT count(*) FROM tag_link l WHERE l.tag_id = ? AND l.deleted_at IS NULL AND (
         (l.entity = 'task' AND EXISTS (SELECT 1 FROM task x WHERE x.id = l.entity_id AND x.deleted_at IS NULL))
      OR (l.entity = 'note' AND EXISTS (SELECT 1 FROM note x WHERE x.id = l.entity_id AND x.deleted_at IS NULL AND x.switched_away_at IS NULL))
      OR (l.entity = 'container' AND EXISTS (SELECT 1 FROM container x WHERE x.id = l.entity_id AND x.deleted_at IS NULL)))`,
    )
    .pluck()
    .get(tagId) as number;
}

export function toTag(db: Db, row: TagRow): Tag {
  return { id: row.id, name: row.name, colour: row.colour, uses: tagUses(db, row.id), version: row.version };
}

/** The live tags by name (case and accents as the Finnish collation of the client does not matter here: the client sorts too). */
export function liveTags(db: Db): TagRow[] {
  const ids = db.prepare('SELECT id FROM tag WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id').pluck().all() as string[];
  return ids.flatMap((id) => getEntity(db, tagEntity, id) ?? []);
}

/** The tags `%` resolves against (T-019): every live tag. */
export function captureTags(db: Db): CaptureTag[] {
  return liveTags(db).map((t) => ({ id: t.id, name: t.name }));
}

/** An item a tag can be on: it exists and is not in the trash; the Inbox cannot be tagged. */
export function requireTaggable(db: Db, entity: TagLinkEntity, id: string): void {
  if (entity === 'task') {
    const row = getEntity(db, taskEntity, id);
    if (!row) throw new ApiError('not-found', 'no such task in this workspace');
    if (row.deletedAt !== null) throw new ApiError('deleted', 'the task is in the trash');
    return;
  }
  if (entity === 'note') {
    const row = getEntity(db, noteEntity, id);
    if (!row) throw new ApiError('not-found', 'no such note in this workspace');
    if (row.deletedAt !== null) throw new ApiError('deleted', 'the note is in the trash');
    return;
  }
  const row = getEntity(db, containerEntity, id);
  if (!row) throw new ApiError('not-found', 'no such project or area in this workspace');
  if (row.kind === 'inbox') throw new ApiError('invalid-input', 'the Inbox cannot be tagged');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the project or area is in the trash');
}

function linkRow(db: Db, tagId: string, entityId: string): TagLinkRow | undefined {
  const id = db.prepare('SELECT id FROM tag_link WHERE tag_id = ? AND entity_id = ?').pluck().get(tagId, entityId) as string | undefined;
  return id === undefined ? undefined : getEntity(db, tagLinkEntity, id);
}

/**
 * Puts a live tag on an item (call in a batch): a new link, or the link in the trash restored (one
 * row per tag and item). Nothing happens when the item has the tag. Returns whether it changed.
 */
export function addTag(ctx: WriteContext, tagId: string, entity: TagLinkEntity, entityId: string): boolean {
  const row = linkRow(ctx.db, tagId, entityId);
  if (row?.deletedAt === null) return false;
  if (row) restoreEntity(ctx, tagLinkEntity, row.id, { expectedVersion: row.version });
  else createEntity(ctx, tagLinkEntity, { tagId, entity, entityId });
  return true;
}

/** Takes a tag off an item: its link goes to the trash. Nothing happens when the item does not have it. Returns whether it changed. */
export function removeTag(ctx: WriteContext, tagId: string, entityId: string): boolean {
  const row = linkRow(ctx.db, tagId, entityId);
  if (!row || row.deletedAt !== null) return false;
  deleteEntity(ctx, tagLinkEntity, row.id, { expectedVersion: row.version });
  return true;
}

/** The live tag IDs of an item, by tag name. */
export function itemTagIds(db: Db, entityId: string): string[] {
  return db
    .prepare(
      `SELECT l.tag_id FROM tag_link l JOIN tag t ON t.id = l.tag_id
       WHERE l.entity_id = ? AND l.deleted_at IS NULL AND t.deleted_at IS NULL ORDER BY t.name COLLATE NOCASE, t.id`,
    )
    .pluck()
    .all(entityId) as string[];
}

/**
 * Merges tag `from` into `into` (spec UC24 "merge two tags", C5 "keeps every link once and leaves one
 * tag"), inside a batch: each live link of `from` whose item has no link to `into` gets `into` (one
 * history row); an item that has `into` already (live or in the trash) keeps that one link, restored
 * when needed, and the link of `from` goes to the trash on its own. Then `from` goes to the trash.
 */
export function mergeTags(ctx: WriteContext, from: TagRow, into: TagRow): void {
  const db = ctx.db;
  const ids = db.prepare('SELECT id FROM tag_link WHERE tag_id = ? AND deleted_at IS NULL ORDER BY id').pluck().all(from.id) as string[];
  for (const id of ids) {
    const link = getEntity(db, tagLinkEntity, id);
    if (!link) continue;
    const other = linkRow(db, into.id, link.entityId);
    if (!other) {
      updateEntity(ctx, tagLinkEntity, link.id, { tagId: into.id }, { expectedVersion: link.version, merge: false });
      continue;
    }
    if (other.deletedAt !== null) restoreEntity(ctx, tagLinkEntity, other.id, { expectedVersion: other.version });
    deleteEntity(ctx, tagLinkEntity, link.id, { expectedVersion: link.version });
  }
  const current = getEntity(db, tagEntity, from.id) as TagRow;
  deleteEntity(ctx, tagEntity, from.id, { expectedVersion: current.version });
}
