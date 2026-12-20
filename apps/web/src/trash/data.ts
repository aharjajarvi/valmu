// Data of the Trash screen (task T-026; spec UC28). The list goes through TanStack Query with a key
// of the active workspace (`workspaceQueryKey`, T-033) and refetches on the change events of every
// entity the trash lists; a restore goes through `apiFetch`, then refetches the trash and the task
// and project queries at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiErrorBody, type RestoreParentChoice, RestoreResponse, type TrashItem, TrashListResponse, type TrashType } from '@valmu/schema';
import { useCallback } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities whose rows the trash lists. */
export const TRASH_ENTITIES_WATCHED = ['task', 'container', 'folder', 'site', 'location', 'meeting_series', 'meeting', 'agenda_topic', 'decision', 'attachment'] as const;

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

/** The items in the trash of the active workspace, newest delete first, filtered on the server. */
export function useTrash(type: TrashType | null, q: string) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'trash', type, q),
    queryFn: async () => {
      const params = new URLSearchParams();
      if (type) params.set('type', type);
      if (q.trim()) params.set('q', q.trim());
      const search = params.toString();
      return TrashListResponse.parse(await request('GET', workspacePath(workspaceId, `/trash${search ? `?${search}` : ''}`))).items;
    },
    placeholderData: (previous) => previous,
  });
  useLiveRefresh(TRASH_ENTITIES_WATCHED, () => void query.refetch());
  return { items: query.data, isError: query.isError };
}

/** Restores an item; refetches the trash and every list a restored row can appear in. */
export function useRestore(): (item: TrashItem, parent?: RestoreParentChoice) => Promise<RestoreResponse> {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  return useCallback(
    async (item, parent) => {
      try {
        return RestoreResponse.parse(
          await request('POST', workspacePath(workspaceId, `/trash/${item.entity}/${item.id}/restore`), {
            expectedVersion: item.version,
            ...(parent ? { parent } : {}),
          }),
        );
      } finally {
        await Promise.all(
          ['trash', 'tree', 'item', 'tasks', 'task', 'meeting-series', 'meeting'].map((part) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, part) })),
        );
      }
    },
    [workspaceId, client],
  );
}
