// The rules of sites that other routes share (task T-013; spec UC6, UC32): whether the feature is
// on, which site a task or a project may be given, the default site of a new task, and the sites
// that capture resolves `+` against.
import type { CaptureSite, Site } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { containerEntity, type EntityRow, getEntity, siteEntity, taskEntity } from '../entities/index.ts';
import { enabledFeatures } from '../workspaces/settings.ts';

export type SiteRow = EntityRow<typeof siteEntity.table>;

/** Whether the optional feature `sites` is on in this workspace (spec § 3.1). */
export function sitesEnabled(db: Db): boolean {
  return enabledFeatures(db).includes('sites');
}

/**
 * Refuses (403 `feature-disabled`) a request that sets a site field while the feature is off: the
 * task and project routes are core, but their site fields belong to the feature (spec § 3.1 "Its
 * API routes answer feature disabled").
 */
export function requireSitesFeature(db: Db): void {
  if (!sitesEnabled(db)) throw new ApiError('feature-disabled', 'the feature sites is disabled in this workspace', { feature: 'sites' });
}

/** A site of this workspace, live or in the trash; `not-found` otherwise. */
export function requireSite(db: Db, id: string): SiteRow {
  const row = getEntity(db, siteEntity, id);
  if (!row) throw new ApiError('not-found', 'no such site in this workspace');
  return row;
}

/**
 * The site a task or a project may be given: live and not archived (spec UC32 "Archive hides a site
 * from pickers, capture and filters for new work"). The row's own site (`current`) stays allowed even
 * when it is archived, so an unchanged value is never refused. `null` clears the site.
 */
export function requireAssignableSite(db: Db, id: string | null, current: string | null = null): string | null {
  if (id === null || id === current) return id;
  const row = requireSite(db, id);
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the site is in the trash');
  if (row.archivedAt !== null) throw new ApiError('site-archived', 'the site is archived; un-archive it in Settings → Sites first');
  return row.id;
}

/** Whether a site can be picked for new work: live and not archived. */
function pickable(db: Db, id: string | null | undefined): id is string {
  if (!id) return false;
  const row = getEntity(db, siteEntity, id);
  return row !== undefined && row.deletedAt === null && row.archivedAt === null;
}

/**
 * The site a new task gets when the request names none (spec UC32: "It defaults to the project's
 * site when the project has one"): a subtask takes its parent's site; a top-level task the default
 * site of its project. Only while the feature is on and the site can be picked; otherwise none.
 */
export function defaultSiteFor(db: Db, containerId: string, parentTaskId: string | null): string | null {
  if (!sitesEnabled(db)) return null;
  if (parentTaskId !== null) {
    const parent = getEntity(db, taskEntity, parentTaskId);
    return pickable(db, parent?.siteId) ? (parent?.siteId ?? null) : null;
  }
  const container = getEntity(db, containerEntity, containerId);
  return container?.kind === 'project' && pickable(db, container.siteId) ? (container.siteId ?? null) : null;
}

/** The sites `+` resolves against (spec UC32): live and not archived, in manual order; none while the feature is off. */
export function captureSites(db: Db): CaptureSite[] {
  if (!sitesEnabled(db)) return [];
  return db
    .prepare('SELECT id, name, capture_code AS captureCode FROM site WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY rank, id')
    .all() as CaptureSite[];
}

/** What uses a site: its live tasks (and the open ones among them), live projects and live locations. */
export function siteUsage(db: Db, id: string): Site['usage'] {
  const count = (sql: string) => db.prepare(sql).pluck().get(id) as number;
  return {
    tasks: count('SELECT count(*) FROM task WHERE site_id = ? AND deleted_at IS NULL'),
    openTasks: count("SELECT count(*) FROM task WHERE site_id = ? AND deleted_at IS NULL AND status IN ('todo', 'doing', 'waiting')"),
    projects: count("SELECT count(*) FROM container WHERE site_id = ? AND deleted_at IS NULL AND kind IN ('project', 'area')"),
    locations: count('SELECT count(*) FROM location WHERE site_id = ? AND deleted_at IS NULL'),
  };
}

export function toSite(db: Db, row: SiteRow): Site {
  return {
    id: row.id,
    name: row.name,
    captureCode: row.captureCode ?? null,
    rank: row.rank,
    archivedAt: row.archivedAt ?? null,
    usage: siteUsage(db, row.id),
    version: row.version,
  };
}
