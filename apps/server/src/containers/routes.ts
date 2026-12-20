// Projects, areas, the Inbox, folders and pins (task T-010; spec UC30, UC11, UC15, § 5). Every
// route is workspace-scoped (`/api/w/:workspaceId/…`, T-007): the workspace middleware has checked
// the membership, and a write the role. Every write goes through the write path (T-006) with the
// request's `writeContext`, so it has its audit-log row, its version check and its change event
// (entities `container`, `folder` and `pin`). The contract is packages/schema/src/container-api.ts.
import {
  type ContainerItem,
  CreateFolderRequest,
  CreateItemRequest,
  DEFAULT_PROJECT_STATUS,
  DeleteRequest,
  type Folder,
  type FolderResponse,
  type ItemResponse,
  type ItemWriteResponse,
  MoveFolderRequest,
  MoveItemRequest,
  type Pin,
  type PinResponse,
  type TaskCounts,
  placeRank,
  RenameFolderRequest,
  type TreeResponse,
  UpdateItemRequest,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import {
  containerEntity,
  createEntity,
  deleteEntity,
  type EntityRow,
  folderEntity,
  getEntity,
  pinEntity,
  restoreEntity,
  updateEntity,
  type WriteContext,
  writeBatch,
} from '../entities/index.ts';
import { requireAssignableSite, requireSitesFeature } from '../sites/rules.ts';
import { trashItem } from '../trash/trash.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';

type ContainerRow = EntityRow<typeof containerEntity.table>;
type FolderRow = EntityRow<typeof folderEntity.table>;

const P = WORKSPACE_ROUTE_PREFIX;

/** Live projects and areas first by manual order, then by name; rows without a rank last. */
const ITEM_ORDER = 'ORDER BY rank IS NULL, rank, name COLLATE NOCASE, id';

// --- reading ------------------------------------------------------------------------------

export function toItem(row: ContainerRow): ContainerItem {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name ?? null,
    folderId: row.folderId ?? null,
    rank: row.rank ?? null,
    captureCode: row.captureCode ?? null,
    status: row.status ?? null,
    statusLine: row.statusLine ?? null,
    reviewDate: row.reviewDate ?? null,
    siteId: row.siteId ?? null,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
  };
}

function toFolder(row: FolderRow): Folder {
  return { id: row.id, name: row.name, parentFolderId: row.parentFolderId ?? null, rank: row.rank, version: row.version };
}

/** The rows of the IDs a query returned, read with the write path's reader so that every column is mapped in one place. */
function rows<T>(ids: string[], read: (id: string) => T | undefined): T[] {
  return ids.flatMap((id) => {
    const row = read(id);
    return row ? [row] : [];
  });
}

function liveItems(db: Db, folderId: string | null | undefined): ContainerRow[] {
  const where = folderId === undefined ? '' : folderId === null ? 'AND folder_id IS NULL' : 'AND folder_id = ?';
  const ids = db
    .prepare(`SELECT id FROM container WHERE kind IN ('project', 'area') AND deleted_at IS NULL ${where} ${ITEM_ORDER}`)
    .pluck()
    .all(...(folderId ? [folderId] : [])) as string[];
  return rows(ids, (id) => getEntity(db, containerEntity, id));
}

function liveFolders(db: Db, parentId: string | null | undefined): FolderRow[] {
  const where = parentId === undefined ? '' : parentId === null ? 'AND parent_folder_id IS NULL' : 'AND parent_folder_id = ?';
  const ids = db
    .prepare(`SELECT id FROM folder WHERE deleted_at IS NULL ${where} ORDER BY rank, name COLLATE NOCASE, id`)
    .pluck()
    .all(...(parentId ? [parentId] : [])) as string[];
  return rows(ids, (id) => getEntity(db, folderEntity, id));
}

function inbox(db: Db): ContainerRow {
  const id = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string | undefined;
  const row = id === undefined ? undefined : getEntity(db, containerEntity, id);
  // The invariant `one-inbox` guarantees it; a missing Inbox is a broken file, not a refusal.
  if (!row) throw new Error('the workspace has no Inbox container');
  return row;
}

/** A project, an area or the Inbox, live or in the trash; `not-found` otherwise. */
function requireItem(db: Db, id: string): ContainerRow {
  const row = getEntity(db, containerEntity, id);
  if (!row) throw new ApiError('not-found', 'no such project, area or Inbox in this workspace');
  return row;
}

/** A project or an area: the Inbox refuses every change (spec § 5: one Inbox per workspace). */
function requireChangeable(db: Db, id: string): ContainerRow {
  const row = requireItem(db, id);
  if (row.kind === 'inbox') throw new ApiError('inbox-protected', 'the Inbox cannot be renamed, moved, changed or deleted');
  return row;
}

function requireFolder(db: Db, id: string): FolderRow {
  const row = getEntity(db, folderEntity, id);
  if (!row) throw new ApiError('not-found', 'no such folder in this workspace');
  return row;
}

/** A folder that items can be put into: it exists and is not in the trash. `null` is the top level. */
export function requireTargetFolder(db: Db, id: string | null | undefined): string | null {
  if (id === null || id === undefined) return null;
  const row = requireFolder(db, id);
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the folder is in the trash', { current: toFolder(row) });
  return row.id;
}

function folderPath(db: Db, folderId: string | null): { id: string; name: string }[] {
  const path: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id !== null && !seen.has(id); ) {
    seen.add(id);
    const f = getEntity(db, folderEntity, id);
    if (!f) break;
    path.unshift({ id: f.id, name: f.name });
    id = f.parentFolderId ?? null;
  }
  return path;
}

/** T-046: the live top-level tasks of an item that are not dropped, and how many of them are done. */
function taskCounts(db: Db, containerId: string): TaskCounts {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS done
         FROM task
        WHERE container_id = ? AND deleted_at IS NULL AND parent_task_id IS NULL AND status <> 'dropped'`,
    )
    .get(containerId) as { total: number; done: number };
  return { done: row.done, total: row.total };
}

function livePin(db: Db, userId: string, containerId: string) {
  const id = db.prepare('SELECT id FROM pin WHERE user_id = ? AND container_id = ?').pluck().get(userId, containerId) as string | undefined;
  return id === undefined ? undefined : getEntity(db, pinEntity, id);
}

/** The user's live pins in their order, pins of items in the trash included. */
function userPins(db: Db, userId: string) {
  const ids = db.prepare('SELECT id FROM pin WHERE user_id = ? AND deleted_at IS NULL ORDER BY rank, id').pluck().all(userId) as string[];
  return rows(ids, (id) => getEntity(db, pinEntity, id));
}

// --- ordering -----------------------------------------------------------------------------

/**
 * The rank for a create, a pin or a move (T-011 O7, T-035): after the sibling `afterId`, first when
 * it is null, last when it is undefined. When no rank fits within the length limit (`placeRank`),
 * every sibling gets a new rank first, each written with `rewrite`; call inside `writeBatch`.
 */
function placeMoving<T extends { id: string; rank: string | null }>(
  siblings: readonly T[],
  afterId: string | null | undefined,
  rewrite: (sibling: T, rank: string) => void,
): string {
  let index = siblings.length;
  if (afterId === null) index = 0;
  else if (afterId !== undefined) {
    const i = siblings.findIndex((s) => s.id === afterId);
    if (i < 0) throw new ApiError('invalid-input', 'afterId must be a sibling in the target folder');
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

/** Capture codes are unique among projects and areas of the workspace, the trash included (spec UC32). */
function assertCaptureCodeFree(db: Db, code: string | null | undefined, except?: string): void {
  if (!code) return;
  const other = db.prepare('SELECT id FROM container WHERE capture_code = ? AND id IS NOT ?').pluck().get(code, except ?? null) as string | undefined;
  if (other) throw new ApiError('capture-code-taken', `the capture code ${code} belongs to another project or area`);
}

/** The object without its undefined values: an absent field of a patch is "unchanged". */
function withoutUndefined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  return value === '' ? null : value;
}

function itemWritten(c: Context, row: ContainerRow, status: 200 | 201 = 200) {
  const body: ItemWriteResponse = { item: toItem(row) };
  return c.json(body, status);
}

function folderWritten(c: Context, row: FolderRow, status: 200 | 201 = 200) {
  const body: FolderResponse = { folder: toFolder(row) };
  return c.json(body, status);
}

/**
 * Creates a project or area last in its folder (T-010); when no rank fits, the siblings get new
 * ranks in the same batch (T-035). T-020 "turn into project" uses it too. Call inside `writeBatch`.
 */
export function createItemRow(
  ctx: WriteContext,
  values: { kind: 'project' | 'area'; name: string; folderId: string | null; captureCode: string | null; status: ContainerRow['status'] | null },
): ContainerRow {
  const rank = placeMoving(liveItems(ctx.db, values.folderId), undefined, (s, r) =>
    updateEntity(ctx, containerEntity, s.id, { rank: r }, { expectedVersion: s.version, merge: false }),
  );
  return createEntity(ctx, containerEntity, { ...values, rank }).row;
}

/**
 * T-020 (spec UC30 "a folder must be empty to be deleted"): the live standalone notes and meetings
 * of a folder (a switched-away half is never in a folder).
 */
function standaloneInFolder(db: Db, folderId: string): number {
  const notes = db.prepare('SELECT count(*) FROM note WHERE folder_id = ? AND deleted_at IS NULL').pluck().get(folderId) as number;
  const meetings = db.prepare('SELECT count(*) FROM meeting WHERE folder_id = ? AND deleted_at IS NULL').pluck().get(folderId) as number;
  return notes + meetings;
}

// --- routes -------------------------------------------------------------------------------

export function registerContainerRoutes(app: Hono): void {
  app.get(`${P}/tree`, (c) => {
    const db = c.get('workspace').db;
    const pins = db
      .prepare(
        `SELECT p.id, p.container_id AS containerId, p.rank FROM pin p JOIN container c ON c.id = p.container_id
         WHERE p.user_id = ? AND p.deleted_at IS NULL AND c.deleted_at IS NULL AND c.kind IN ('project', 'area') ORDER BY p.rank, p.id`,
      )
      .all(c.get('user').id) as Pin[];
    const body: TreeResponse = {
      inbox: toItem(inbox(db)),
      folders: liveFolders(db, undefined).map(toFolder),
      items: liveItems(db, undefined).map(toItem),
      pins,
    };
    return c.json(body);
  });

  // --- projects and areas ---------------------------------------------------------------------

  app.post(`${P}/items`, async (c) => {
    const request = await parseBody(c, CreateItemRequest);
    const db = c.get('workspace').db;
    if (request.kind === 'area' && request.status !== undefined) throw new ApiError('invalid-input', 'status is a project field');
    const folderId = requireTargetFolder(db, request.folderId);
    assertCaptureCodeFree(db, request.captureCode);
    const ctx = writeContext(c);
    // Last in its folder; when no rank fits, the siblings get new ranks in the same batch (T-035).
    const row = writeBatch(ctx, () =>
      createItemRow(ctx, {
        kind: request.kind,
        name: request.name,
        folderId,
        captureCode: request.captureCode ?? null,
        status: request.kind === 'project' ? (request.status ?? DEFAULT_PROJECT_STATUS) : null,
      }),
    );
    return itemWritten(c, row, 201);
  });

  app.get(`${P}/items/:itemId`, (c) => {
    const db = c.get('workspace').db;
    const row = requireItem(db, c.req.param('itemId'));
    const pin = livePin(db, c.get('user').id, row.id);
    const body: ItemResponse = {
      item: toItem(row),
      folderPath: folderPath(db, row.folderId ?? null),
      pinned: pin !== undefined && pin.deletedAt === null,
      taskCounts: taskCounts(db, row.id),
    };
    return c.json(body);
  });

  app.patch(`${P}/items/:itemId`, async (c) => {
    const { expectedVersion, ...patch } = await parseBody(c, UpdateItemRequest);
    const db = c.get('workspace').db;
    const row = requireChangeable(db, c.req.param('itemId'));
    const kind = patch.kind ?? row.kind;
    if (kind === 'area' && patch.status !== undefined) throw new ApiError('invalid-input', 'status is a project field');
    if (patch.captureCode !== undefined) assertCaptureCodeFree(db, patch.captureCode, row.id);
    // T-013: the default site of a project's new tasks; a project field of the feature `sites`, kept, hidden, while the item is an area.
    if (patch.siteId !== undefined) {
      requireSitesFeature(db);
      if (kind === 'area') throw new ApiError('invalid-input', 'the default site is a project field');
    }
    const siteId = patch.siteId === undefined ? undefined : requireAssignableSite(db, patch.siteId, row.siteId ?? null);
    // Spec UC30: the switch keeps the ID and every link; a project's status is kept while it is an area.
    const status = patch.status ?? (kind === 'project' && (row.status ?? null) === null ? DEFAULT_PROJECT_STATUS : undefined);
    const { row: updated } = updateEntity(
      writeContext(c),
      containerEntity,
      row.id,
      withoutUndefined({
        name: patch.name,
        kind: patch.kind,
        captureCode: patch.captureCode,
        status,
        statusLine: emptyToNull(patch.statusLine),
        reviewDate: patch.reviewDate,
        siteId,
      }),
      { expectedVersion, merge: false },
    );
    return itemWritten(c, updated);
  });

  app.post(`${P}/items/:itemId/move`, async (c) => {
    const request = await parseBody(c, MoveItemRequest);
    const db = c.get('workspace').db;
    const row = requireChangeable(db, c.req.param('itemId'));
    const folderId = requireTargetFolder(db, request.folderId);
    const ctx = writeContext(c);
    const updated = writeBatch(ctx, () => {
      const siblings = liveItems(db, folderId).filter((s) => s.id !== row.id);
      const rank = placeMoving(siblings, request.afterId, (s, r) =>
        updateEntity(ctx, containerEntity, s.id, { rank: r }, { expectedVersion: s.version, merge: false }),
      );
      return updateEntity(ctx, containerEntity, row.id, { folderId, rank }, { expectedVersion: request.expectedVersion, merge: false }).row;
    });
    return itemWritten(c, updated);
  });

  app.delete(`${P}/items/:itemId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeleteRequest);
    const db = c.get('workspace').db;
    const row = requireChangeable(db, c.req.param('itemId'));
    // UC28 (T-026 O6): its live tasks go to the trash with it, in the same batch.
    trashItem(writeContext(c), { entity: 'container', id: row.id }, expectedVersion);
    return itemWritten(c, requireItem(db, row.id));
  });

  // --- folders --------------------------------------------------------------------------------

  app.post(`${P}/folders`, async (c) => {
    const request = await parseBody(c, CreateFolderRequest);
    const db = c.get('workspace').db;
    const parentFolderId = requireTargetFolder(db, request.parentFolderId);
    const ctx = writeContext(c);
    // Last under its parent; when no rank fits, the siblings get new ranks in the same batch (T-035).
    const row = writeBatch(ctx, () => {
      const rank = placeMoving(liveFolders(db, parentFolderId), undefined, (s, r) =>
        updateEntity(ctx, folderEntity, s.id, { rank: r }, { expectedVersion: s.version, merge: false }),
      );
      return createEntity(ctx, folderEntity, { name: request.name, parentFolderId, rank }).row;
    });
    return folderWritten(c, row, 201);
  });

  app.patch(`${P}/folders/:folderId`, async (c) => {
    const { expectedVersion, name } = await parseBody(c, RenameFolderRequest);
    const db = c.get('workspace').db;
    const row = requireFolder(db, c.req.param('folderId'));
    const { row: updated } = updateEntity(writeContext(c), folderEntity, row.id, { name }, { expectedVersion, merge: false });
    return folderWritten(c, updated);
  });

  app.post(`${P}/folders/:folderId/move`, async (c) => {
    const request = await parseBody(c, MoveFolderRequest);
    const db = c.get('workspace').db;
    const row = requireFolder(db, c.req.param('folderId'));
    const parentFolderId = requireTargetFolder(db, request.parentFolderId);
    // A folder cannot move into itself or into one of its own subfolders.
    if (parentFolderId !== null && folderPath(db, parentFolderId).some((f) => f.id === row.id)) {
      throw new ApiError('invalid-input', 'a folder cannot move inside itself');
    }
    const ctx = writeContext(c);
    const updated = writeBatch(ctx, () => {
      const siblings = liveFolders(db, parentFolderId).filter((s) => s.id !== row.id);
      const rank = placeMoving(siblings, request.afterId, (s, r) =>
        updateEntity(ctx, folderEntity, s.id, { rank: r }, { expectedVersion: s.version, merge: false }),
      );
      return updateEntity(ctx, folderEntity, row.id, { parentFolderId, rank }, { expectedVersion: request.expectedVersion, merge: false }).row;
    });
    return folderWritten(c, updated);
  });

  app.delete(`${P}/folders/:folderId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeleteRequest);
    const db = c.get('workspace').db;
    const row = requireFolder(db, c.req.param('folderId'));
    // Spec UC30: a folder must be empty to be deleted. Items and folders in the trash do not count.
    const folders = liveFolders(db, row.id).length;
    const items = liveItems(db, row.id).length;
    const standalone = standaloneInFolder(db, row.id);
    if (folders + items + standalone > 0) {
      throw new ApiError(
        'folder-not-empty',
        `the folder holds ${folders} folder(s), ${items} project(s) or area(s) and ${standalone} note(s) or meeting(s); move them out first`,
      );
    }
    const { row: deleted } = deleteEntity(writeContext(c), folderEntity, row.id, { expectedVersion });
    return folderWritten(c, deleted);
  });

  // --- pins of the current user ---------------------------------------------------------------

  app.put(`${P}/pins/:itemId`, (c) => {
    const db = c.get('workspace').db;
    const row = requireChangeable(db, c.req.param('itemId'));
    if (row.deletedAt !== null) throw new ApiError('deleted', 'the project or area is in the trash', { current: toItem(row) });
    const userId = c.get('user').id;
    const ctx = writeContext(c);
    const existing = livePin(db, userId, row.id);
    if (!existing || existing.deletedAt !== null) {
      // Last among the user's pins; when no rank fits, the other pins get new ranks in the same batch (T-035).
      writeBatch(ctx, () => {
        const rank = placeMoving(userPins(db, userId), undefined, (s, r) =>
          updateEntity(ctx, pinEntity, s.id, { rank: r }, { expectedVersion: s.version, merge: false }),
        );
        if (!existing) {
          createEntity(ctx, pinEntity, { userId, containerId: row.id, rank });
        } else {
          // Pinned again: the pin comes back from the trash, at the end of the user's pins.
          const restored = restoreEntity(ctx, pinEntity, existing.id, { expectedVersion: existing.version });
          updateEntity(ctx, pinEntity, existing.id, { rank }, { expectedVersion: restored.row.version, merge: false });
        }
      });
    }
    const body: PinResponse = { pinned: true };
    return c.json(body);
  });

  app.delete(`${P}/pins/:itemId`, (c) => {
    const db = c.get('workspace').db;
    const row = requireChangeable(db, c.req.param('itemId'));
    const existing = livePin(db, c.get('user').id, row.id);
    if (existing && existing.deletedAt === null) deleteEntity(writeContext(c), pinEntity, existing.id, { expectedVersion: existing.version });
    const body: PinResponse = { pinned: false };
    return c.json(body);
  });
}
