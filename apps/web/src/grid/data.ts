// Data of the Tasks screen in the client (task T-019): every live task of the active workspace for
// the grid, the saved views, and the bulk edit. Reads go through TanStack Query with keys of the
// active workspace (`workspaceQueryKey`, T-033) and refetch on their change events (live refresh,
// spec § 3.3); writes go through `apiFetch` and then refetch at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiErrorBody,
  BulkStale,
  type BulkTaskRequest,
  BulkTaskResponse,
  GridTasksResponse,
  type SavedView,
  type ViewDefinition,
  ViewResponse,
  ViewsResponse,
} from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change events that change the grid: tasks, and the projects, areas and the Inbox they are in. */
export const GRID_ENTITIES = ['task', 'container'] as const;
/** The change events of saved views; a view's warnings follow the projects, people, tags and sites it names. */
export const VIEW_ENTITIES = ['saved_view', 'container', 'person', 'tag', 'site'] as const;

/** A refused request, with the error body's `current` (a bulk edit's stale rows). */
export class GridFailure extends ApiFailure {
  constructor(
    status: number,
    code: ApiFailure['code'],
    readonly current: unknown,
  ) {
    super(status, code);
  }
}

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
    throw new GridFailure(res.status, parsed.success ? parsed.data.error : 'unknown', parsed.success ? parsed.data.current : undefined);
  }
  return json;
}

/** Every live task of the active workspace in a live project, area or the Inbox. */
export function useGridTasks() {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'grid-tasks'),
    queryFn: async () => GridTasksResponse.parse(await request('GET', workspacePath(workspaceId, '/grid/tasks'))).tasks,
  });
  useLiveRefresh(GRID_ENTITIES, () => void query.refetch());
  return { tasks: query.data, isError: query.isError };
}

/** The saved views of the Tasks screen that the user sees: the built-in ones first. */
export function useViews() {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'views'),
    queryFn: async () => ViewsResponse.parse(await request('GET', workspacePath(workspaceId, '/views'))).views,
  });
  useLiveRefresh(VIEW_ENTITIES, () => void query.refetch());
  return { views: query.data, isError: query.isError };
}

export interface ViewWrites {
  create(body: { name: string; definition: ViewDefinition; pinned?: boolean }): Promise<SavedView>;
  update(view: Pick<SavedView, 'id' | 'version'>, patch: { name?: string; definition?: ViewDefinition; pinned?: boolean }): Promise<SavedView>;
  reset(view: Pick<SavedView, 'id' | 'version'>): Promise<SavedView>;
  remove(view: Pick<SavedView, 'id' | 'version'>): Promise<SavedView>;
}

export function useViewWrites(): ViewWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<SavedView> => {
      try {
        return ViewResponse.parse(await request(method, workspacePath(workspaceId, path), body)).view;
      } finally {
        await client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, 'views') });
      }
    },
    [workspaceId, client],
  );
  return useMemo(
    () => ({
      create: (body) => write('POST', '/views', body),
      update: (v, patch) => write('PATCH', `/views/${v.id}`, { expectedVersion: v.version, ...patch }),
      reset: (v) => write('POST', `/views/${v.id}/reset`, { expectedVersion: v.version }),
      remove: (v) => write('DELETE', `/views/${v.id}`, { expectedVersion: v.version }),
    }),
    [write],
  );
}

/** The result of a refused bulk edit: the tasks that changed since the selection read them. */
export function staleOf(err: unknown): BulkStale | null {
  if (!(err instanceof GridFailure) || err.code !== 'bulk-stale') return null;
  const parsed = BulkStale.safeParse(err.current);
  return parsed.success ? parsed.data : { tasks: [], missing: [] };
}

/** The bulk edit (all or nothing), against the active workspace; it refetches the task and tag queries after it. */
export function useBulkEdit(): (body: BulkTaskRequest) => Promise<BulkTaskResponse> {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  return useCallback(
    async (body) => {
      try {
        return BulkTaskResponse.parse(await request('POST', workspacePath(workspaceId, '/tasks/bulk'), body));
      } finally {
        await Promise.all(['grid-tasks', 'tasks', 'task', 'tags', 'views'].map((key) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, key) })));
      }
    },
    [workspaceId, client],
  );
}
