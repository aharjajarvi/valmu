// Data of sites and locations in the client (task T-013; spec UC6, UC32). Sites are the optional
// feature `sites`: every query is off while the feature is off in the active workspace, so no
// request reaches a route that answers `feature-disabled`. Reads go through TanStack Query with keys
// of the active workspace (`workspaceQueryKey`, T-033) and refetch on the change events of `site`,
// `location`, `task` and `container`; writes go through `apiFetch` and then refetch at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiErrorBody, type Location, LocationResponse, type Site, SiteResponse, SitesResponse, SiteTasksResponse } from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspace, useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities the site screens show: a task's site and a project's default site change the counts too. */
export const SITE_ENTITIES = ['site', 'location', 'task', 'container'] as const;

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
  const res = await apiFetch(path, init);
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const parsed = ApiErrorBody.safeParse(json);
    throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
  }
  return json;
}

/** Whether the feature `sites` is on in the active workspace: every site control, column, chip, group and picker follows it. */
export function useSitesEnabled(): boolean {
  return useActiveWorkspace().settings.features.includes('sites');
}

/** The sites and locations of a workspace (the active one by default); nothing while the feature is off there. */
export function useSites(workspaceId?: string, enabled?: boolean) {
  const activeId = useActiveWorkspaceId();
  const activeOn = useSitesEnabled();
  const id = workspaceId ?? activeId;
  const on = enabled ?? activeOn;
  const query = useQuery({
    queryKey: workspaceQueryKey(id, 'sites'),
    queryFn: async () => SitesResponse.parse(await request('GET', workspacePath(id, '/sites/all'))),
    enabled: on,
  });
  useLiveRefresh(SITE_ENTITIES, (event) => {
    if (on && (event === null || event.workspaceId === undefined || event.workspaceId === id)) void query.refetch();
  });
  return { sites: on ? query.data?.sites : NO_SITES, locations: on ? query.data?.locations : NO_LOCATIONS, isError: query.isError, enabled: on };
}

/** Stable empty lists while the feature is off, so that memoised values do not change on every render. */
const NO_SITES: Site[] = [];
const NO_LOCATIONS: Location[] = [];

/** One site with its open tasks across every project (UC6, UC32). */
export function useSiteTasks(siteId: string) {
  const workspaceId = useActiveWorkspaceId();
  const on = useSitesEnabled();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'site-tasks', siteId),
    queryFn: async () => SiteTasksResponse.parse(await request('GET', workspacePath(workspaceId, `/sites/sites/${encodeURIComponent(siteId)}/tasks`))),
    enabled: on,
  });
  useLiveRefresh(SITE_ENTITIES, () => {
    if (on) void query.refetch();
  });
  return { data: query.data, isError: query.isError };
}

export interface SiteWrites {
  createSite(body: { name: string; captureCode?: string | null }): Promise<Site>;
  updateSite(site: Pick<Site, 'id' | 'version'>, patch: { name?: string; captureCode?: string | null; archived?: boolean }): Promise<Site>;
  moveSite(site: Pick<Site, 'id' | 'version'>, afterId: string | null): Promise<Site>;
  mergeSite(site: Pick<Site, 'id' | 'version'>, intoId: string): Promise<Site>;
  deleteSite(site: Pick<Site, 'id' | 'version'>): Promise<Site>;
  createLocation(body: { siteId: string; name: string }): Promise<Location>;
  updateLocation(location: Pick<Location, 'id' | 'version'>, patch: { name?: string; archived?: boolean }): Promise<Location>;
  moveLocation(location: Pick<Location, 'id' | 'version'>, afterId: string | null): Promise<Location>;
  mergeLocation(location: Pick<Location, 'id' | 'version'>, intoId: string): Promise<Location>;
  deleteLocation(location: Pick<Location, 'id' | 'version'>): Promise<Location>;
}

/** The writes of the site screens, against the active workspace (or `workspaceId`). Each refetches the site, task and tree queries after it. */
export function useSiteWrites(workspaceId?: string): SiteWrites {
  const activeId = useActiveWorkspaceId();
  const id = workspaceId ?? activeId;
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<unknown> => {
      try {
        return await request(method, workspacePath(id, `/sites${path}`), body);
      } finally {
        await Promise.all(['sites', 'site-tasks', 'tasks', 'task', 'tree', 'item'].map((key) => client.invalidateQueries({ queryKey: workspaceQueryKey(id, key) })));
      }
    },
    [id, client],
  );
  return useMemo(() => {
    const site = async (p: Promise<unknown>) => SiteResponse.parse(await p).site;
    const location = async (p: Promise<unknown>) => LocationResponse.parse(await p).location;
    return {
      createSite: (body) => site(write('POST', '/sites', body)),
      updateSite: (s, patch) => site(write('PATCH', `/sites/${s.id}`, { expectedVersion: s.version, ...patch })),
      moveSite: (s, afterId) => site(write('POST', `/sites/${s.id}/move`, { expectedVersion: s.version, afterId })),
      mergeSite: (s, intoId) => site(write('POST', `/sites/${s.id}/merge`, { expectedVersion: s.version, intoId })),
      deleteSite: (s) => site(write('DELETE', `/sites/${s.id}`, { expectedVersion: s.version })),
      createLocation: (body) => location(write('POST', '/locations', body)),
      updateLocation: (l, patch) => location(write('PATCH', `/locations/${l.id}`, { expectedVersion: l.version, ...patch })),
      moveLocation: (l, afterId) => location(write('POST', `/locations/${l.id}/move`, { expectedVersion: l.version, afterId })),
      mergeLocation: (l, intoId) => location(write('POST', `/locations/${l.id}/merge`, { expectedVersion: l.version, intoId })),
      deleteLocation: (l) => location(write('DELETE', `/locations/${l.id}`, { expectedVersion: l.version })),
    };
  }, [write]);
}
