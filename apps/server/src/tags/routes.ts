// Tags (task T-019; spec UC24, § 5 `Tag`, `TagLink`, § 6 Settings "tags (rename, merge)"). Tags are
// core (spec § 3.1 "Always on"): no feature toggle. Every write goes through the write path with the
// request's `writeContext`, so it has its audit-log row, its version check and its change event
// (entities `tag` and `tag_link`). A merge and a delete with its links are one `writeBatch`. The
// contract is packages/schema/src/tag-api.ts.
//
// | UC24 action | What happens |
// |---|---|
// | Create | a new tag; a name a live tag has (ignoring case) is refused, so a typo cannot make a near-duplicate |
// | Rename, recolour | the tag row; every item shows the new name at once (links point to the ID) |
// | Merge | every live link moves to the other tag, each item keeps one link; the tag goes to the trash |
// | Delete | the tag and its live links go to the trash ("removes the label, not the items"); a restore brings both back |
// | Tag, untag an item | one link row per tag and item; untagging puts it in the trash, tagging again restores it |
import {
  CreateTagRequest,
  DEFAULT_TAG_COLOUR,
  DeleteTagRequest,
  type ItemTagsResponse,
  MergeTagRequest,
  TagLinkRequest,
  type TagResponse,
  type TagsResponse,
  UpdateTagRequest,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import { createEntity, tagEntity, updateEntity, writeBatch } from '../entities/index.ts';
import { trashItem } from '../trash/trash.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import { addTag, assertTagNameFree, itemTagIds, liveTags, mergeTags, removeTag, requireLiveTag, requireTag, requireTaggable, type TagRow, toTag } from './rules.ts';

const P = WORKSPACE_ROUTE_PREFIX;

function written(c: Context, row: TagRow, status: 200 | 201 = 200) {
  const body: TagResponse = { tag: toTag(c.get('workspace').db, row) };
  return c.json(body, status);
}

function versionConflict(row: TagRow, expectedVersion: number): void {
  if (row.version !== expectedVersion) {
    throw new ApiError('version-conflict', `tag ${row.id} is at version ${row.version}, the request was based on version ${expectedVersion}`, { current: row });
  }
}

export function registerTagRoutes(app: Hono): void {
  app.get(`${P}/tags`, (c) => {
    const db = c.get('workspace').db;
    // Links of live tags to items that are not in the trash: what the lists, filters and chips show.
    const links = db
      .prepare(
        `SELECT l.tag_id AS tagId, l.entity, l.entity_id AS entityId FROM tag_link l JOIN tag t ON t.id = l.tag_id
         WHERE l.deleted_at IS NULL AND t.deleted_at IS NULL AND (
              (l.entity = 'task' AND EXISTS (SELECT 1 FROM task x WHERE x.id = l.entity_id AND x.deleted_at IS NULL))
           OR (l.entity = 'note' AND EXISTS (SELECT 1 FROM note x WHERE x.id = l.entity_id AND x.deleted_at IS NULL AND x.switched_away_at IS NULL))
           OR (l.entity = 'container' AND EXISTS (SELECT 1 FROM container x WHERE x.id = l.entity_id AND x.deleted_at IS NULL)))
         ORDER BY l.entity_id, t.name COLLATE NOCASE, t.id`,
      )
      .all() as TagsResponse['links'];
    const body: TagsResponse = { tags: liveTags(db).map((t) => toTag(db, t)), links };
    return c.json(body);
  });

  app.post(`${P}/tags`, async (c) => {
    const request = await parseBody(c, CreateTagRequest);
    const db = c.get('workspace').db;
    assertTagNameFree(db, request.name);
    const row = createEntity(writeContext(c), tagEntity, { name: request.name, colour: request.colour ?? DEFAULT_TAG_COLOUR }).row;
    return written(c, row, 201);
  });

  app.patch(`${P}/tags/:tagId`, async (c) => {
    const { expectedVersion, name, colour } = await parseBody(c, UpdateTagRequest);
    const db = c.get('workspace').db;
    const row = requireLiveTag(db, c.req.param('tagId'));
    if (name !== undefined) assertTagNameFree(db, name, row.id);
    const patch: { name?: string; colour?: string } = {};
    if (name !== undefined) patch.name = name;
    if (colour !== undefined) patch.colour = colour;
    const updated = updateEntity(writeContext(c), tagEntity, row.id, patch, { expectedVersion, merge: false }).row;
    return written(c, updated);
  });

  app.post(`${P}/tags/:tagId/merge`, async (c) => {
    const { expectedVersion, intoId } = await parseBody(c, MergeTagRequest);
    const db = c.get('workspace').db;
    const from = requireLiveTag(db, c.req.param('tagId'));
    if (intoId === from.id) throw new ApiError('invalid-input', 'a tag cannot be merged into itself');
    const into = requireLiveTag(db, intoId);
    versionConflict(from, expectedVersion);
    const ctx = writeContext(c);
    writeBatch(ctx, () => mergeTags(ctx, from, into));
    return written(c, requireLiveTag(db, into.id));
  });

  app.delete(`${P}/tags/:tagId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeleteTagRequest);
    const db = c.get('workspace').db;
    const row = requireLiveTag(db, c.req.param('tagId'));
    // Spec UC24: "delete (removes the label, not the items)": its live links go to the trash with it.
    trashItem(writeContext(c), { entity: 'tag', id: row.id }, expectedVersion);
    return written(c, requireTag(db, row.id));
  });

  app.post(`${P}/tag-links`, async (c) => {
    const { tagId, entity, entityId } = await parseBody(c, TagLinkRequest);
    const db = c.get('workspace').db;
    requireLiveTag(db, tagId);
    requireTaggable(db, entity, entityId);
    const ctx = writeContext(c);
    writeBatch(ctx, () => addTag(ctx, tagId, entity, entityId));
    const body: ItemTagsResponse = { tagIds: itemTagIds(db, entityId) };
    return c.json(body);
  });

  app.delete(`${P}/tag-links`, async (c) => {
    const { tagId, entity, entityId } = await parseBody(c, TagLinkRequest);
    const db = c.get('workspace').db;
    requireLiveTag(db, tagId);
    requireTaggable(db, entity, entityId);
    const ctx = writeContext(c);
    writeBatch(ctx, () => removeTag(ctx, tagId, entityId));
    const body: ItemTagsResponse = { tagIds: itemTagIds(db, entityId) };
    return c.json(body);
  });
}
