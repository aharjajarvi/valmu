// Data of task dependencies in the client (task T-022; spec § 7 "Next 5", "Unblock"). They are the
// optional feature `task-dependencies`: every query is off while the feature is off in the active
// workspace, so no request reaches a route that answers `feature-disabled`, and no badge or blocker
// is shown (spec § 3.1). Reads refetch on the change events of `task_dependency` and `task` (a
// blocker's status decides the state); writes refetch at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiErrorBody,
  type DependencyState,
  DependencyStatesResponse,
  DependencyResponse,
  FindTasksResponse,
  type Task,
  type TaskDependency,
  TaskDependenciesResponse,
} from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspace, useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

export const DEPENDENCY_ENTITIES = ['task_dependency', 'task', 'container'] as const;

const BASE = '/task-dependencies';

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

/** Whether the feature `task-dependencies` is on in the active workspace. */
export function useDependenciesEnabled(): boolean {
  return useActiveWorkspace().settings.features.includes('task-dependencies');
}

const NO_STATES: Readonly<Record<string, DependencyState>> = {};

/** The state of each task of a container that has one ("blocked", "now unblocked"); none while the feature is off. */
export function useDependencyStates(containerId: string | null): Readonly<Record<string, DependencyState>> {
  const workspaceId = useActiveWorkspaceId();
  const on = useDependenciesEnabled() && containerId !== null;
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'dependency-states', containerId),
    queryFn: async () => DependencyStatesResponse.parse(await request('GET', workspacePath(workspaceId, `${BASE}/states?containerId=${encodeURIComponent(containerId ?? '')}`))).states,
    enabled: on,
  });
  useLiveRefresh(DEPENDENCY_ENTITIES, () => {
    if (on) void query.refetch();
  });
  return on ? (query.data ?? NO_STATES) : NO_STATES;
}

/** One task's state, blockers and the tasks it blocks; undefined while loading or while the feature is off. */
export function useTaskDependencies(taskId: string) {
  const workspaceId = useActiveWorkspaceId();
  const on = useDependenciesEnabled();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'task-dependencies', taskId),
    queryFn: async () => TaskDependenciesResponse.parse(await request('GET', workspacePath(workspaceId, `${BASE}/tasks/${encodeURIComponent(taskId)}`))),
    enabled: on,
  });
  useLiveRefresh(DEPENDENCY_ENTITIES, () => {
    if (on) void query.refetch();
  });
  return { data: on ? query.data : undefined, enabled: on };
}

export interface DependencyWrites {
  add(taskId: string, blockerTaskId: string): Promise<TaskDependency>;
  remove(dependency: Pick<TaskDependency, 'id' | 'version'>): Promise<TaskDependency>;
  /** Live tasks whose title contains `q` (the `find-tasks` route of the command palette). */
  find(q: string): Promise<Task[]>;
}

export function useDependencyWrites(): DependencyWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<TaskDependency> => {
      try {
        return DependencyResponse.parse(await request(method, workspacePath(workspaceId, `${BASE}${path}`), body)).dependency;
      } finally {
        await Promise.all(
          ['task-dependencies', 'dependency-states', 'overview'].map((key) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, key) })),
        );
      }
    },
    [workspaceId, client],
  );
  return useMemo(
    () => ({
      add: (taskId, blockerTaskId) => write('POST', '/dependencies', { taskId, blockerTaskId }),
      remove: (d) => write('DELETE', `/dependencies/${d.id}`, { expectedVersion: d.version }),
      find: async (q) => FindTasksResponse.parse(await request('GET', workspacePath(workspaceId, `/find-tasks?q=${encodeURIComponent(q)}`))).tasks,
    }),
    [write, workspaceId],
  );
}
