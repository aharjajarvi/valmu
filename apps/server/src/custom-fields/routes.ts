// Custom fields and links (task T-023; spec UC33, § 5 `CustomField`, `CustomFieldValue`,
// `ResourceLink`). The optional feature `custom-fields` ("Custom fields and links", spec § 3.1):
// every route is registered with `featureRoutes`, so it answers 403 `feature-disabled` while the
// feature is off, and switching it off keeps every row. Every write goes through the write path with
// the request's `writeContext` (audit row, version check, change event). The contract and the list
// of routes are in packages/schema/src/custom-field-api.ts.
//
// | UC33 rule | Where |
// |---|---|
// | Settings → Custom fields: add, rename, reorder, archive, delete, the item types | `fields` routes |
// | A value is plain text; empty clears it | `PUT values` (`writeValue`) |
// | A field shows only on the types it appears on | `PUT values` refuses another type; `GET values` leaves those values out |
// | A file or folder link stores a file root plus a relative path | `links` routes; `locateLink` reads the root's path at each use |
// | In local mode the server opens a file or folder link | `POST links/:linkId/open`: a stored link's ID only, never a path from the request |
import path from 'node:path';
import {
  CreateCustomFieldRequest,
  CreateResourceLinkRequest,
  CUSTOM_FIELD_ENTITIES,
  type CustomFieldEntity,
  type CustomFieldResponse,
  type CustomFieldsResponse,
  type CustomFieldValuesResponse,
  DeleteCustomFieldRequest,
  isUlid,
  type ResourceLinkTarget,
  MoveCustomFieldRequest,
  type OpenResourceLinkResponse,
  placeRank,
  relativeFilePath,
  ResourceLinkOwner,
  type ResourceLinkResponse,
  type ResourceLinksResponse,
  SetCustomFieldValueRequest,
  type SetCustomFieldValueResponse,
  toUtcTimestamp,
  UpdateCustomFieldRequest,
  UpdateResourceLinkRequest,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import { isRunnable, isRunnableContent, SIGNATURE_BYTES } from '../attachments/content-types.ts';
import { rootPath } from '../attachments/roots.ts';
import { readHead } from '../attachments/store.ts';
import type { FileOpener } from '../browser.ts';
import type { Db } from '../db/sqlite.ts';
import { createEntity, customFieldEntity, resourceLinkEntity, updateEntity, type WriteContext, writeBatch } from '../entities/index.ts';
import { trashItem } from '../trash/trash.ts';
import { registerFeatureRowCounter } from '../workspaces/feature-rows.ts';
import { featureRoutes } from '../workspaces/features.ts';
import { writeContext } from '../workspaces/routing.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { enabledFeatures } from '../workspaces/settings.ts';
import {
  appliesTo,
  assertFieldNameFree,
  type FieldRow,
  type LinkRow,
  liveFields,
  liveLinks,
  locateLink,
  readItem,
  requireField,
  requireLink,
  requireLiveField,
  requireLiveOwner,
  shownValues,
  toField,
  toLink,
  toValue,
  writeValue,
} from './rules.ts';

export interface CustomFieldDeps {
  workspaces: WorkspaceService;
  /** Opens a linked file or folder with the operating system, or its stand-in (`VALMU_BROWSER_OPENER=log`). */
  opener: FileOpener;
}

/**
 * The rank of a row placed after `afterId` among `siblings` (in order, the row itself left out):
 * first for null, last for undefined. When no rank fits, the siblings get new ranks first through
 * `rewrite`; call inside `writeBatch`.
 */
function placeAmong<T extends { id: string; rank: string }>(siblings: readonly T[], afterId: string | null | undefined, rewrite: (s: T, rank: string) => void): string {
  let index = siblings.length;
  if (afterId === null) index = 0;
  else if (afterId !== undefined) {
    const i = siblings.findIndex((s) => s.id === afterId);
    if (i < 0) throw new ApiError('invalid-input', 'afterId must be a live sibling');
    index = i + 1;
  }
  const placed = placeRank(
    siblings.map((s) => s.rank),
    index,
  );
  placed.rewrite?.forEach((rank, i) => {
    const s = siblings[i];
    if (s && s.rank !== rank) rewrite(s, rank);
  });
  return placed.rank;
}

const rerankField = (ctx: WriteContext) => (s: FieldRow, rank: string) => void updateEntity(ctx, customFieldEntity, s.id, { rank }, { expectedVersion: s.version, merge: false });
const rerankLink = (ctx: WriteContext) => (s: LinkRow, rank: string) => void updateEntity(ctx, resourceLinkEntity, s.id, { rank }, { expectedVersion: s.version, merge: false });

function requireLive<T extends { deletedAt: string | null }>(row: T, what: string): T {
  if (row.deletedAt !== null) throw new ApiError('deleted', `the ${what} is in the trash`);
  return row;
}

/** The columns of a link's target. */
function targetColumns(target: ResourceLinkTarget): { kind: LinkRow['kind']; url: string | null; fileRoot: string | null; path: string | null } {
  if (target.kind === 'url') return { kind: 'url', url: target.url, fileRoot: null, path: null };
  const parts = relativeFilePath(target.path);
  if (!parts) throw new ApiError('invalid-input', 'the path must be relative to the file root');
  return { kind: target.kind, url: null, fileRoot: target.root, path: parts.join('/') };
}

/** `entity:<ULID>` of the `owner` query parameter. */
function parseOwner(value: string | undefined): ResourceLinkOwner {
  const [entity, id] = (value ?? '').split(':');
  const parsed = ResourceLinkOwner.safeParse({ entity, id });
  if (!parsed.success) throw new ApiError('invalid-input', 'give the owner as owner=<container|note|meeting>:<id>');
  return parsed.data;
}

/** A meeting and its values and links exist only while the feature `meetings` is on too. */
function requireMeetingsFor(db: Db, entity: string): void {
  if (entity === 'meeting' && !enabledFeatures(db).includes('meetings')) {
    throw new ApiError('feature-disabled', 'the feature meetings is disabled in this workspace', { feature: 'meetings' });
  }
}

export function registerCustomFieldRoutes(app: Hono, deps: CustomFieldDeps): void {
  // The "switch off" question of spec § 3.1 counts the live fields, values and links (T-033).
  registerFeatureRowCounter('custom-fields', 'custom_field', (db) => db.prepare('SELECT count(*) FROM custom_field WHERE deleted_at IS NULL').pluck().get() as number);
  registerFeatureRowCounter('custom-fields', 'custom_field_value', (db) => db.prepare('SELECT count(*) FROM custom_field_value WHERE deleted_at IS NULL').pluck().get() as number);
  registerFeatureRowCounter('custom-fields', 'resource_link', (db) => db.prepare('SELECT count(*) FROM resource_link WHERE deleted_at IS NULL').pluck().get() as number);

  const fieldWritten = (c: Context, row: FieldRow, status: 200 | 201 = 200) => {
    const body: CustomFieldResponse = { field: toField(c.get('workspace').db, row) };
    return c.json(body, status);
  };
  const linkState = (c: Context, row: LinkRow) => {
    if (row.kind === 'url') return null;
    const root = row.fileRoot ? rootPath(deps.workspaces.instanceDb, c.get('workspace').id, row.fileRoot) : undefined;
    return locateLink(deps.workspaces.dataDir, root, row.path ?? '', row.kind).state;
  };
  const linkWritten = (c: Context, row: LinkRow, status: 200 | 201 = 200) => {
    const body: ResourceLinkResponse = { link: toLink(row, linkState(c, row)) };
    return c.json(body, status);
  };

  featureRoutes(app, 'custom-fields', (r) => {
    // --- fields (Settings → Custom fields) ----------------------------------------------------

    r.get('/fields', (c) => {
      const db = c.get('workspace').db;
      const body: CustomFieldsResponse = { fields: liveFields(db).map((f) => toField(db, f)) };
      return c.json(body);
    });

    r.post('/fields', async (c) => {
      const request = await parseBody(c, CreateCustomFieldRequest);
      const db = c.get('workspace').db;
      assertFieldNameFree(db, request.name);
      const ctx = writeContext(c);
      const row = writeBatch(ctx, () => {
        const rank = placeAmong(liveFields(db), undefined, rerankField(ctx));
        return createEntity(ctx, customFieldEntity, {
          name: request.name,
          appliesToJson: JSON.stringify(request.appliesTo),
          urlTemplate: request.urlTemplate ?? null,
          rank,
          archivedAt: null,
        }).row;
      });
      return fieldWritten(c, row, 201);
    });

    r.patch('/fields/:fieldId', async (c) => {
      const { expectedVersion, name, appliesTo: types, urlTemplate, archived } = await parseBody(c, UpdateCustomFieldRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireField(db, c.req.param('fieldId')), 'custom field');
      if (name !== undefined) assertFieldNameFree(db, name, row.id);
      const ctx = writeContext(c);
      const patch: Partial<Pick<FieldRow, 'name' | 'appliesToJson' | 'urlTemplate' | 'archivedAt'>> = {};
      if (name !== undefined) patch.name = name;
      // A type taken away keeps its values: they are not shown, and come back when the type is ticked again (like a feature switched off, spec § 3.1).
      if (types !== undefined) patch.appliesToJson = JSON.stringify(types);
      if (urlTemplate !== undefined) patch.urlTemplate = urlTemplate;
      if (archived !== undefined) patch.archivedAt = archived ? (row.archivedAt ?? toUtcTimestamp(ctx.clock.now())) : null;
      const updated = updateEntity(ctx, customFieldEntity, row.id, patch, { expectedVersion, merge: false }).row;
      return fieldWritten(c, updated);
    });

    r.post('/fields/:fieldId/move', async (c) => {
      const { expectedVersion, afterId } = await parseBody(c, MoveCustomFieldRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireField(db, c.req.param('fieldId')), 'custom field');
      const ctx = writeContext(c);
      const updated = writeBatch(ctx, () => {
        const rank = placeAmong(
          liveFields(db).filter((f) => f.id !== row.id),
          afterId,
          rerankField(ctx),
        );
        return updateEntity(ctx, customFieldEntity, row.id, { rank }, { expectedVersion, merge: false }).row;
      });
      return fieldWritten(c, updated);
    });

    r.delete('/fields/:fieldId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteCustomFieldRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireField(db, c.req.param('fieldId')), 'custom field');
      // Its live values go to the trash with it and come back with its restore (trash registry).
      trashItem(writeContext(c), { entity: 'custom_field', id: row.id }, expectedVersion);
      return fieldWritten(c, requireField(db, row.id));
    });

    // --- values -----------------------------------------------------------------------------

    r.get('/values', (c) => {
      const db = c.get('workspace').db;
      const entity = c.req.query('entity');
      const id = c.req.query('id');
      if (!(CUSTOM_FIELD_ENTITIES as readonly string[]).includes(entity ?? '')) throw new ApiError('invalid-input', 'give entity=<task|note|container|meeting>');
      if (id === undefined && entity !== 'task') throw new ApiError('invalid-input', 'give the id of the item; only the values of every task can be read at once');
      if (id !== undefined && !isUlid(id)) throw new ApiError('invalid-input', 'the id is not an ID');
      requireMeetingsFor(db, entity ?? '');
      const body: CustomFieldValuesResponse = { values: shownValues(db, entity as CustomFieldEntity, id ?? null).map(toValue) };
      return c.json(body);
    });

    r.put('/values', async (c) => {
      const { fieldId, entity, entityId, value, expectedVersion } = await parseBody(c, SetCustomFieldValueRequest);
      const db = c.get('workspace').db;
      requireMeetingsFor(db, entity);
      const field = requireLiveField(db, fieldId);
      const item = readItem(db, entity, entityId);
      if (!item) throw new ApiError('not-found', `no such ${entity} in this workspace`);
      if (item.deletedAt !== null) throw new ApiError('deleted', `the ${entity} is in the trash`);
      if (item.type === null || !appliesTo(field).includes(item.type)) {
        throw new ApiError('custom-field-not-applicable', `the field ${field.name} does not appear on this item type`);
      }
      // An archived field keeps its values; a new one is not given (UC33: archive). Clearing stays possible.
      if (field.archivedAt !== null && value !== '') throw new ApiError('custom-field-not-applicable', `the field ${field.name} is archived`);
      const ctx = writeContext(c);
      const row = writeBatch(ctx, () => writeValue(ctx, field, entity, entityId, value, expectedVersion));
      const body: SetCustomFieldValueResponse = { value: row ? toValue(row) : null };
      return c.json(body);
    });

    // --- links ------------------------------------------------------------------------------

    r.get('/links', (c) => {
      const db = c.get('workspace').db;
      const owner = parseOwner(c.req.query('owner'));
      requireMeetingsFor(db, owner.entity);
      const body: ResourceLinksResponse = { links: liveLinks(db, owner).map((l) => toLink(l, linkState(c, l))) };
      return c.json(body);
    });

    r.post('/links', async (c) => {
      const { owner, label, target } = await parseBody(c, CreateResourceLinkRequest);
      const db = c.get('workspace').db;
      requireMeetingsFor(db, owner.entity);
      requireLiveOwner(db, owner);
      const ctx = writeContext(c);
      const row = writeBatch(ctx, () => {
        const rank = placeAmong(liveLinks(db, owner), undefined, rerankLink(ctx));
        return createEntity(ctx, resourceLinkEntity, { ownerEntity: owner.entity, ownerId: owner.id, label, ...targetColumns(target), rank }).row;
      });
      return linkWritten(c, row, 201);
    });

    r.patch('/links/:linkId', async (c) => {
      const { expectedVersion, label, target } = await parseBody(c, UpdateResourceLinkRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireLink(db, c.req.param('linkId')), 'link');
      requireMeetingsFor(db, row.ownerEntity);
      const patch = { ...(label !== undefined ? { label } : {}), ...(target !== undefined ? targetColumns(target) : {}) };
      const updated = updateEntity(writeContext(c), resourceLinkEntity, row.id, patch, { expectedVersion, merge: false }).row;
      return linkWritten(c, updated);
    });

    r.post('/links/:linkId/move', async (c) => {
      const { expectedVersion, afterId } = await parseBody(c, MoveCustomFieldRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireLink(db, c.req.param('linkId')), 'link');
      requireMeetingsFor(db, row.ownerEntity);
      const ctx = writeContext(c);
      const updated = writeBatch(ctx, () => {
        const rank = placeAmong(
          liveLinks(db, { entity: row.ownerEntity, id: row.ownerId }).filter((l) => l.id !== row.id),
          afterId,
          rerankLink(ctx),
        );
        return updateEntity(ctx, resourceLinkEntity, row.id, { rank }, { expectedVersion, merge: false }).row;
      });
      return linkWritten(c, updated);
    });

    r.delete('/links/:linkId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteCustomFieldRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireLink(db, c.req.param('linkId')), 'link');
      requireMeetingsFor(db, row.ownerEntity);
      trashItem(writeContext(c), { entity: 'resource_link', id: row.id }, expectedVersion);
      return linkWritten(c, requireLink(db, row.id));
    });

    // C4: the request names a stored link by its ID and nothing else. A body other than `{}`, any
    // query parameter and an ID that is not a link of this workspace are refused; the path that is
    // opened is always the stored root's path on this machine plus the stored relative path.
    r.post('/links/:linkId/open', async (c) => {
      const raw = (await c.req.text()).trim();
      if (raw !== '' && raw !== '{}') throw new ApiError('invalid-input', 'the open request takes no body: the link is named by its ID');
      if (new URL(c.req.url).search !== '') throw new ApiError('invalid-input', 'the open request takes no query parameters: the link is named by its ID');
      const id = c.req.param('linkId');
      if (!isUlid(id)) throw new ApiError('invalid-input', 'the link is named by its ID');
      const db = c.get('workspace').db;
      const row = requireLive(requireLink(db, id), 'link');
      requireMeetingsFor(db, row.ownerEntity);
      if (row.kind === 'url') throw new ApiError('invalid-input', 'a URL link is opened by the browser, not by the server');
      const root = row.fileRoot ? rootPath(deps.workspaces.instanceDb, c.get('workspace').id, row.fileRoot) : undefined;
      const located = locateLink(deps.workspaces.dataDir, root, row.path ?? '', row.kind);
      if (located.state !== 'ok') throw new ApiError('file-missing', 'the file or folder of this link is not there on this machine');
      // A program or script would be run, not opened (the rule of attachments, T-016).
      if (row.kind === 'file') {
        if (isRunnable(path.basename(row.path ?? '')) || isRunnable(path.basename(located.target)) || isRunnableContent(await readHead(located.target, SIGNATURE_BYTES))) {
          throw new ApiError('file-not-openable', 'the operating system would run this file, not open it');
        }
      }
      deps.opener.open(located.target, row.id, 'link');
      const body: OpenResourceLinkResponse = { opened: true };
      return c.json(body);
    });
  });
}
