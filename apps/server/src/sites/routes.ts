// Sites and locations (task T-013; spec UC6, UC32, § 5 `Site ─< Location`, § 6 Settings "sites (add,
// rename, reorder, archive, merge, delete; capture codes), locations per site"). Sites are the
// optional feature `sites`: every route is registered with `featureRoutes`, so it answers 403
// `feature-disabled` while the feature is off and the rows stay (spec § 3.1). Every write goes
// through the write path (T-006) with the request's `writeContext`, so it has its audit-log row, its
// version check and its change event (entities `site`, `location`, and `task` and `container` for a
// merge). Writes of several rows (a merge, a rewrite of the ranks, a delete with its locations) are
// one `writeBatch`. The contract is packages/schema/src/site-api.ts.
//
// | UC32 action | Site | Location |
// |---|---|---|
// | Add | last in the manual order | last among the site's locations |
// | Rename | everywhere at once (rows point to the ID) | the same |
// | Reorder | `placeRank`, with the rank rewrite of D-033 | the same, within its site |
// | Archive | `archived_at`; hidden from pickers and capture, kept on its tasks; can be undone | the same |
// | Merge | tasks, projects and locations (the trash included) move to the other site; the site goes to the trash | within one site; the location goes to the trash |
// | Delete | to the trash, with its live locations; refused (409 `site-in-use`) while a live task or project uses it | to the trash; nothing points to a location yet |
import {
  CreateLocationRequest,
  CreateSiteRequest,
  DeleteSiteRequest,
  type Location,
  type LocationResponse,
  MergeSiteRequest,
  MoveSiteRequest,
  OPEN_TASK_STATUSES,
  placeRank,
  type SiteResponse,
  type SitesResponse,
  type SiteTasksResponse,
  toUtcTimestamp,
  UpdateLocationRequest,
  UpdateSiteRequest,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import {
  containerEntity,
  createEntity,
  deleteEntity,
  type EntityRow,
  getEntity,
  locationEntity,
  parseDeletedWith,
  restoreEntity,
  siteEntity,
  taskEntity,
  updateEntity,
  type WriteContext,
  writeBatch,
} from '../entities/index.ts';
import { toTask } from '../tasks/routes.ts';
import { trashItem } from '../trash/trash.ts';
import { registerFeatureRowCounter } from '../workspaces/feature-rows.ts';
import { featureRoutes } from '../workspaces/features.ts';
import { writeContext } from '../workspaces/routing.ts';
import { requireSite, type SiteRow, siteUsage, toSite } from './rules.ts';

type LocationRow = EntityRow<typeof locationEntity.table>;

const ORDER = 'ORDER BY rank, name COLLATE NOCASE, id';

function rowsOf<T>(ids: string[], read: (id: string) => T | undefined): T[] {
  return ids.flatMap((id) => {
    const row = read(id);
    return row ? [row] : [];
  });
}

function liveSites(db: Db): SiteRow[] {
  const ids = db.prepare(`SELECT id FROM site WHERE deleted_at IS NULL ${ORDER}`).pluck().all() as string[];
  return rowsOf(ids, (id) => getEntity(db, siteEntity, id));
}

function liveLocations(db: Db, siteId: string): LocationRow[] {
  const ids = db.prepare(`SELECT id FROM location WHERE site_id = ? AND deleted_at IS NULL ${ORDER}`).pluck().all(siteId) as string[];
  return rowsOf(ids, (id) => getEntity(db, locationEntity, id));
}

function toLocation(row: LocationRow): Location {
  return { id: row.id, siteId: row.siteId, name: row.name, rank: row.rank, archivedAt: row.archivedAt ?? null, version: row.version };
}

function requireLocation(db: Db, id: string): LocationRow {
  const row = getEntity(db, locationEntity, id);
  if (!row) throw new ApiError('not-found', 'no such location in this workspace');
  return row;
}

function requireLive<T extends { deletedAt: string | null }>(row: T, what: string): T {
  if (row.deletedAt !== null) throw new ApiError('deleted', `the ${what} is in the trash`);
  return row;
}

/** Capture codes are unique among the sites of the workspace, the trash included (spec UC32, like projects and areas in D-030). */
function assertSiteCodeFree(db: Db, code: string | null | undefined, except?: string): void {
  if (!code) return;
  const other = db.prepare('SELECT id FROM site WHERE capture_code = ? AND id IS NOT ?').pluck().get(code, except ?? null) as string | undefined;
  if (other) throw new ApiError('capture-code-taken', `the capture code ${code} belongs to another site`);
}

/**
 * The rank of a row placed after `afterId` among `siblings` (in order, the row itself left out):
 * first for null, last for undefined. When no rank fits, the siblings get new ranks first through
 * `rewrite` (the rank rewrite of D-033); call inside `writeBatch`.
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

const rerankSite = (ctx: WriteContext) => (s: SiteRow, rank: string) => void updateEntity(ctx, siteEntity, s.id, { rank }, { expectedVersion: s.version, merge: false });
const rerankLocation = (ctx: WriteContext) => (s: LocationRow, rank: string) =>
  void updateEntity(ctx, locationEntity, s.id, { rank }, { expectedVersion: s.version, merge: false });

/** `archived: true` sets `archived_at` (kept when it is set already); `false` clears it; undefined leaves it. */
function archivedAtFor(ctx: WriteContext, current: string | null, archived: boolean | undefined): string | null | undefined {
  if (archived === undefined) return undefined;
  if (!archived) return null;
  return current ?? toUtcTimestamp(ctx.clock.now());
}

function withoutUndefined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

function siteWritten(c: Context, row: SiteRow, status: 200 | 201 = 200) {
  const body: SiteResponse = { site: toSite(c.get('workspace').db, row) };
  return c.json(body, status);
}

function locationWritten(c: Context, row: LocationRow, status: 200 | 201 = 200) {
  const body: LocationResponse = { location: toLocation(row) };
  return c.json(body, status);
}

/**
 * Gives a row another site (a merge, UC32). A live row is updated. A row in the trash is moved too,
 * so that its restore lands on the merged site: it is restored, updated and deleted again with the
 * same cause ("deleted with", T-026), each step with its history row, inside the merge's batch.
 */
function moveToSite(ctx: WriteContext, def: typeof taskEntity | typeof containerEntity | typeof locationEntity, id: string, patch: { siteId: string; rank?: string }): void {
  const entity = def as typeof locationEntity;
  const row = getEntity(ctx.db, entity, id);
  if (!row) return;
  const update = (version: number) => updateEntity(ctx, entity, id, patch, { expectedVersion: version, merge: false }).row.version;
  if (row.deletedAt === null) {
    update(row.version);
    return;
  }
  const code = ctx.db.prepare('SELECT summary_code FROM audit_log WHERE entity = ? AND entity_id = ? ORDER BY version_no DESC LIMIT 1').pluck().get(entity.name, id) as
    | string
    | undefined;
  const cause = code ? parseDeletedWith(code) : null;
  const updated = update(restoreEntity(ctx, entity, id, { expectedVersion: row.version }).row.version);
  deleteEntity(ctx, entity, id, cause ? { expectedVersion: updated, deletedWith: cause } : { expectedVersion: updated });
}

/** The IDs of every row (the trash included) of `table` whose site is `siteId`, in manual order. */
function idsOfSite(db: Db, table: 'task' | 'container' | 'location', siteId: string): string[] {
  return db.prepare(`SELECT id FROM ${table} WHERE site_id = ? ORDER BY rank, id`).pluck().all(siteId) as string[];
}

/**
 * Merges a site into another (spec UC32 "merge it into another site, which moves everything across
 * in one versioned step"): every task, project and location of `from`, the trash included, gets
 * `into`, each with its own history row; `into` takes the capture code of `from` when it has none;
 * then `from` goes to the trash. One batch, so nothing is half merged.
 */
function mergeSite(ctx: WriteContext, from: SiteRow, into: SiteRow): SiteRow {
  return writeBatch(ctx, () => {
    const db = ctx.db;
    for (const id of idsOfSite(db, 'task', from.id)) moveToSite(ctx, taskEntity, id, { siteId: into.id });
    for (const id of idsOfSite(db, 'container', from.id)) moveToSite(ctx, containerEntity, id, { siteId: into.id });
    // Locations go last among the locations of `into`, in their own order.
    for (const id of idsOfSite(db, 'location', from.id)) {
      const rank = placeAmong(
        liveLocations(db, into.id).filter((x) => x.id !== id),
        undefined,
        rerankLocation(ctx),
      );
      moveToSite(ctx, locationEntity, id, { siteId: into.id, rank });
    }
    let version = from.version;
    const code = from.captureCode ?? null;
    if (code !== null) {
      // Codes are unique among the sites: the code leaves `from` before `into` takes it, so `+code` keeps naming the same place.
      version = updateEntity(ctx, siteEntity, from.id, { captureCode: null }, { expectedVersion: version, merge: false }).row.version;
      const target = getEntity(db, siteEntity, into.id) as SiteRow;
      if ((target.captureCode ?? null) === null) updateEntity(ctx, siteEntity, into.id, { captureCode: code }, { expectedVersion: target.version, merge: false });
    }
    deleteEntity(ctx, siteEntity, from.id, { expectedVersion: version });
    return getEntity(db, siteEntity, into.id) as SiteRow;
  });
}

export function registerSiteRoutes(app: Hono): void {
  // The "switch off" question of spec § 3.1 counts the live sites and locations (T-033).
  registerFeatureRowCounter('sites', 'site', (db) => db.prepare('SELECT count(*) FROM site WHERE deleted_at IS NULL').pluck().get() as number);
  registerFeatureRowCounter('sites', 'location', (db) => db.prepare('SELECT count(*) FROM location WHERE deleted_at IS NULL').pluck().get() as number);

  featureRoutes(app, 'sites', (r) => {
    r.get('/all', (c) => {
      const db = c.get('workspace').db;
      const sites = liveSites(db);
      const body: SitesResponse = { sites: sites.map((s) => toSite(db, s)), locations: sites.flatMap((s) => liveLocations(db, s.id).map(toLocation)) };
      return c.json(body);
    });

    // --- sites --------------------------------------------------------------------------------

    r.post('/sites', async (c) => {
      const request = await parseBody(c, CreateSiteRequest);
      const db = c.get('workspace').db;
      assertSiteCodeFree(db, request.captureCode);
      const ctx = writeContext(c);
      const row = writeBatch(ctx, () => {
        const rank = placeAmong(liveSites(db), undefined, rerankSite(ctx));
        return createEntity(ctx, siteEntity, { name: request.name, captureCode: request.captureCode ?? null, rank, archivedAt: null }).row;
      });
      return siteWritten(c, row, 201);
    });

    r.get('/sites/:siteId/tasks', (c) => {
      const db = c.get('workspace').db;
      const site = requireSite(db, c.req.param('siteId'));
      const open = OPEN_TASK_STATUSES.map(() => '?').join(', ');
      // Each task once (UC32: a task has one site): one row per task, in every container.
      const ids = db
        .prepare(
          `SELECT id FROM task WHERE site_id = ? AND deleted_at IS NULL AND status IN (${open})
           ORDER BY needs_presence DESC, due_date IS NULL, due_date, priority IS NULL, priority, created_at, id`,
        )
        .pluck()
        .all(site.id, ...OPEN_TASK_STATUSES) as string[];
      const body: SiteTasksResponse = { site: toSite(db, site), tasks: rowsOf(ids, (id) => getEntity(db, taskEntity, id)).map(toTask) };
      return c.json(body);
    });

    r.patch('/sites/:siteId', async (c) => {
      const { expectedVersion, archived, ...patch } = await parseBody(c, UpdateSiteRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireSite(db, c.req.param('siteId')), 'site');
      if (patch.captureCode !== undefined) assertSiteCodeFree(db, patch.captureCode, row.id);
      const ctx = writeContext(c);
      const { row: updated } = updateEntity(
        ctx,
        siteEntity,
        row.id,
        withoutUndefined({ name: patch.name, captureCode: patch.captureCode, archivedAt: archivedAtFor(ctx, row.archivedAt ?? null, archived) }),
        { expectedVersion, merge: false },
      );
      return siteWritten(c, updated);
    });

    r.post('/sites/:siteId/move', async (c) => {
      const { expectedVersion, afterId } = await parseBody(c, MoveSiteRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireSite(db, c.req.param('siteId')), 'site');
      const ctx = writeContext(c);
      const updated = writeBatch(ctx, () => {
        const rank = placeAmong(
          liveSites(db).filter((s) => s.id !== row.id),
          afterId,
          rerankSite(ctx),
        );
        return updateEntity(ctx, siteEntity, row.id, { rank }, { expectedVersion, merge: false }).row;
      });
      return siteWritten(c, updated);
    });

    r.post('/sites/:siteId/merge', async (c) => {
      const { expectedVersion, intoId } = await parseBody(c, MergeSiteRequest);
      const db = c.get('workspace').db;
      const from = requireLive(requireSite(db, c.req.param('siteId')), 'site');
      if (intoId === from.id) throw new ApiError('invalid-input', 'a site cannot be merged into itself');
      const into = requireLive(requireSite(db, intoId), 'site');
      if (from.version !== expectedVersion) {
        throw new ApiError('version-conflict', `site ${from.id} is at version ${from.version}, the merge was based on version ${expectedVersion}`, { current: toSite(db, from) });
      }
      const merged = mergeSite(writeContext(c), from, into);
      return siteWritten(c, merged);
    });

    r.delete('/sites/:siteId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteSiteRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireSite(db, c.req.param('siteId')), 'site');
      // UC32: "Delete is allowed only when no task, project or asset uses the site" (assets: T-024).
      const usage = siteUsage(db, row.id);
      if (usage.tasks + usage.projects > 0) {
        throw new ApiError('site-in-use', `the site is used by ${usage.tasks} task(s) and ${usage.projects} project(s); archive it or merge it into another site`, {
          current: toSite(db, row),
        });
      }
      // Its live locations go to the trash with it (T-026 "deleted with it").
      trashItem(writeContext(c), { entity: 'site', id: row.id }, expectedVersion);
      return siteWritten(c, requireSite(db, row.id));
    });

    // --- locations ----------------------------------------------------------------------------

    r.post('/locations', async (c) => {
      const request = await parseBody(c, CreateLocationRequest);
      const db = c.get('workspace').db;
      const site = requireLive(requireSite(db, request.siteId), 'site');
      const ctx = writeContext(c);
      const row = writeBatch(ctx, () => {
        const rank = placeAmong(liveLocations(db, site.id), undefined, rerankLocation(ctx));
        return createEntity(ctx, locationEntity, { siteId: site.id, name: request.name, rank, archivedAt: null }).row;
      });
      return locationWritten(c, row, 201);
    });

    r.patch('/locations/:locationId', async (c) => {
      const { expectedVersion, archived, name } = await parseBody(c, UpdateLocationRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireLocation(db, c.req.param('locationId')), 'location');
      const ctx = writeContext(c);
      const { row: updated } = updateEntity(ctx, locationEntity, row.id, withoutUndefined({ name, archivedAt: archivedAtFor(ctx, row.archivedAt ?? null, archived) }), {
        expectedVersion,
        merge: false,
      });
      return locationWritten(c, updated);
    });

    r.post('/locations/:locationId/move', async (c) => {
      const { expectedVersion, afterId } = await parseBody(c, MoveSiteRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireLocation(db, c.req.param('locationId')), 'location');
      const ctx = writeContext(c);
      const updated = writeBatch(ctx, () => {
        const rank = placeAmong(
          liveLocations(db, row.siteId).filter((s) => s.id !== row.id),
          afterId,
          rerankLocation(ctx),
        );
        return updateEntity(ctx, locationEntity, row.id, { rank }, { expectedVersion, merge: false }).row;
      });
      return locationWritten(c, updated);
    });

    r.post('/locations/:locationId/merge', async (c) => {
      const { expectedVersion, intoId } = await parseBody(c, MergeSiteRequest);
      const db = c.get('workspace').db;
      const from = requireLive(requireLocation(db, c.req.param('locationId')), 'location');
      if (intoId === from.id) throw new ApiError('invalid-input', 'a location cannot be merged into itself');
      const into = requireLive(requireLocation(db, intoId), 'location');
      if (into.siteId !== from.siteId) throw new ApiError('invalid-input', 'a location merges only into another location of the same site');
      // No row points to a location yet (assets, investment lines and ideas: later tasks); the location goes to the trash.
      deleteEntity(writeContext(c), locationEntity, from.id, { expectedVersion });
      return locationWritten(c, into);
    });

    r.delete('/locations/:locationId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteSiteRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireLocation(db, c.req.param('locationId')), 'location');
      trashItem(writeContext(c), { entity: 'location', id: row.id }, expectedVersion);
      return locationWritten(c, requireLocation(db, row.id));
    });
  });
}
