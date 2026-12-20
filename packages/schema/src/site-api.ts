// The HTTP contract of sites and locations (task T-013; spec UC6, UC32, § 5 `Site ─< Location`),
// shared by the server, the client and the tests. Sites are the optional feature `sites` (spec
// § 3.1 "Sites and site visits"): every route here is under `/api/w/:workspaceId/sites/` and answers
// 403 `feature-disabled` while the feature is off. The task file docs/tasks/T-013.md lists them.
import { z } from 'zod';
import { CaptureCode, EntityId, ItemName } from './container-api.ts';
import { RANK_PATTERN } from './core/rank.ts';
import { Task } from './task-api.ts';

/** The path prefix of the site routes under `/api/w/:workspaceId`. */
export const SITES_PATH = '/sites';

/** A site as the API returns it. */
export const Site = z.object({
  id: EntityId,
  name: z.string(),
  /** What `+code` names in capture; null for none. */
  captureCode: z.string().nullable(),
  rank: z.string().regex(RANK_PATTERN),
  /** Set while the site is archived: hidden from pickers, capture and filters for new work (UC32). */
  archivedAt: z.string().nullable(),
  /** What uses the site: live tasks (open ones apart), live projects and live locations. */
  usage: z.object({ tasks: z.number().int().nonnegative(), openTasks: z.number().int().nonnegative(), projects: z.number().int().nonnegative(), locations: z.number().int().nonnegative() }),
  version: z.number().int().positive(),
});
export type Site = z.infer<typeof Site>;

/** A location (department or hall) of a site, as the API returns it. */
export const Location = z.object({
  id: EntityId,
  siteId: EntityId,
  name: z.string(),
  rank: z.string().regex(RANK_PATTERN),
  archivedAt: z.string().nullable(),
  version: z.number().int().positive(),
});
export type Location = z.infer<typeof Location>;

/**
 * `GET /api/w/:id/sites/all`: every live site (archived ones included) in manual order, and every
 * live location of a live site, by site, then manual order. Rows in the trash are the Trash screen's.
 */
export const SitesResponse = z.object({ sites: z.array(Site), locations: z.array(Location) });
export type SitesResponse = z.infer<typeof SitesResponse>;

export const SiteResponse = z.object({ site: Site });
export type SiteResponse = z.infer<typeof SiteResponse>;

export const LocationResponse = z.object({ location: Location });
export type LocationResponse = z.infer<typeof LocationResponse>;

const ExpectedVersion = z.number().int().positive();
/** `afterId`: placed right after this sibling; `null` first; left out, last. */
const AfterId = EntityId.nullable().optional();

/** `POST /api/w/:id/sites/sites`: a new site, last in the manual order. */
export const CreateSiteRequest = z.strictObject({
  name: ItemName,
  captureCode: CaptureCode.nullable().optional(),
});
export type CreateSiteRequest = z.infer<typeof CreateSiteRequest>;

/**
 * `PATCH /api/w/:id/sites/sites/:siteId`: rename (UC32: "changes the name everywhere at once"),
 * capture code (`null` clears it), archive (`true`) or un-archive (`false`).
 */
export const UpdateSiteRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    name: ItemName.optional(),
    captureCode: CaptureCode.nullable().optional(),
    archived: z.boolean().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one value to change');
export type UpdateSiteRequest = z.infer<typeof UpdateSiteRequest>;

/** `POST /api/w/:id/sites/sites/:siteId/move` and `…/locations/:locationId/move`: another place in the manual order. */
export const MoveSiteRequest = z.strictObject({ expectedVersion: ExpectedVersion, afterId: AfterId });
export type MoveSiteRequest = z.infer<typeof MoveSiteRequest>;

/**
 * `POST /api/w/:id/sites/sites/:siteId/merge` (UC32): every task, project and location of the site
 * moves to `intoId`, the trash included, in one batch; the site then goes to the trash. Its capture
 * code goes to `intoId` when that site has none. Also `…/locations/:locationId/merge` within one site.
 */
export const MergeSiteRequest = z.strictObject({ expectedVersion: ExpectedVersion, intoId: EntityId });
export type MergeSiteRequest = z.infer<typeof MergeSiteRequest>;

/** `DELETE /api/w/:id/sites/sites/:siteId` and `…/locations/:locationId`: to the trash. A site in use answers 409 `site-in-use`. */
export const DeleteSiteRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeleteSiteRequest = z.infer<typeof DeleteSiteRequest>;

/** `POST /api/w/:id/sites/locations`: a new location of a live site, last among its locations. */
export const CreateLocationRequest = z.strictObject({ siteId: EntityId, name: ItemName });
export type CreateLocationRequest = z.infer<typeof CreateLocationRequest>;

/** `PATCH /api/w/:id/sites/locations/:locationId`: rename, archive or un-archive. */
export const UpdateLocationRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    name: ItemName.optional(),
    archived: z.boolean().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one value to change');
export type UpdateLocationRequest = z.infer<typeof UpdateLocationRequest>;

/**
 * `GET /api/w/:id/sites/sites/:siteId/tasks`: the open tasks (to do, doing, waiting) of the site in
 * every project, area and the Inbox, each task once (UC6, UC32): those that need presence first,
 * then by due date (none last), priority (none last), creation.
 */
export const SiteTasksResponse = z.object({ site: Site, tasks: z.array(Task) });
export type SiteTasksResponse = z.infer<typeof SiteTasksResponse>;
