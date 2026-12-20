// Data of tasks in the client (task T-011). Reads go through TanStack Query with keys of the active
// workspace (`workspaceQueryKey`, T-033) and refetch on the change events of `task` (live refresh,
// spec § 3.3); writes go through `apiFetch` and then refetch the task queries at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiErrorBody, type Task, TaskListResponse, TaskResponse } from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { type RowWrites, sharedRowWrites } from '../lib/row-writes.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities the task screens show. */
export const TASK_ENTITIES = ['task'] as const;

export { ApiFailure };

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

/** The live tasks of one container of the active workspace, in tree order; nothing while `containerId` is null. */
export function useTasks(containerId: string | null) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'tasks', containerId),
    queryFn: async () =>
      TaskListResponse.parse(await request('GET', workspacePath(workspaceId, `/tasks?containerId=${encodeURIComponent(containerId ?? '')}`))).tasks,
    enabled: containerId !== null,
  });
  useLiveRefresh(TASK_ENTITIES, () => {
    if (containerId !== null) void query.refetch();
  });
  return { tasks: query.data, isError: query.isError };
}

/** One task of the active workspace (also one in the trash). */
export function useTask(taskId: string | null) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'task', taskId),
    queryFn: async () => TaskResponse.parse(await request('GET', workspacePath(workspaceId, `/tasks/${encodeURIComponent(taskId ?? '')}`))).task,
    enabled: taskId !== null,
  });
  useLiveRefresh(TASK_ENTITIES, () => {
    if (taskId !== null) void query.refetch();
  });
  return { task: query.data, isError: query.isError, refetch: query.refetch };
}

export interface CreateTaskBody {
  containerId?: string;
  parentTaskId?: string | null;
  title: string;
  status?: Task['status'];
  priority?: Task['priority'];
  dueDate?: string | null;
  afterId?: string | null;
  /** T-015: the note, log entry or journal page the task is made from; T-017: or the meeting. */
  sourceRef?: string;
  /** T-017: the owner an action item gets in the owner picker; left out, "me". */
  ownerPersonId?: string | null;
}

export interface TaskWrites {
  create(body: CreateTaskBody): Promise<Task>;
  /** `PATCH`: `merge` is the autosave rule of UC23. */
  update(task: Pick<Task, 'id' | 'version'>, patch: Record<string, unknown>, merge?: boolean): Promise<Task>;
  move(task: Pick<Task, 'id' | 'version'>, body: { containerId?: string; afterId?: string | null }): Promise<Task>;
  remove(task: Pick<Task, 'id' | 'version'>): Promise<Task>;
  /** Reads the current state of a task, bypassing the cache (after a `version-conflict`). */
  fetchCurrent(taskId: string): Promise<Task>;
}

/** The writes of the task screens, against the active workspace. Each refetches the task queries after it. */
/**
 * The task rows' write chain of the active workspace (`lib/row-writes.ts`): the single keys and
 * clicks of the task lists and the grid send the writes of one task one after another, each with
 * the version of the one before (CI run 43630581068). The editor keeps its own base version.
 */
export function useTaskRowWrites(): RowWrites {
  const workspaceId = useActiveWorkspaceId();
  return useMemo(() => sharedRowWrites('task', workspaceId), [workspaceId]);
}

export function useTaskWrites(): TaskWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<Task> => {
      try {
        const task = TaskResponse.parse(await request(method, workspacePath(workspaceId, path), body)).task;
        client.setQueryData(workspaceQueryKey(workspaceId, 'task', task.id), task);
        return task;
      } finally {
        await Promise.all([
          client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, 'tasks') }),
          client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, 'task') }),
          // T-037 O2: the open tasks of a site, whose page writes through here too.
          client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, 'site-tasks') }),
        ]);
      }
    },
    [workspaceId, client],
  );
  return useMemo(
    () => ({
      create: (body) => write('POST', '/tasks', body),
      update: (task, patch, merge = false) => write('PATCH', `/tasks/${task.id}`, { expectedVersion: task.version, merge, ...patch }),
      move: (task, body) => write('POST', `/tasks/${task.id}/move`, { expectedVersion: task.version, ...body }),
      remove: (task) => write('DELETE', `/tasks/${task.id}`, { expectedVersion: task.version }),
      fetchCurrent: async (taskId) => TaskResponse.parse(await request('GET', workspacePath(workspaceId, `/tasks/${encodeURIComponent(taskId)}`))).task,
    }),
    [write, workspaceId],
  );
}
