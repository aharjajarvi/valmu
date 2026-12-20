// Data of the Overview and the attention signals in the client (task T-021). Reads go through
// TanStack Query with keys of the active workspace and refetch on the change events of tasks, items,
// folders, people, sites and the workspace settings (the thresholds). The keys do not start with
// `tasks`: a task write then does not wait for these reads (`useTaskWrites` awaits its
// invalidations, and the grid bases a second key press on that write). Several components share one
// query; a change event joins a refetch already running instead of cancelling it.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiErrorBody, AttentionResponse, AttentionSettingsResponse, OverviewResponse, type UpdateAttentionSettingsRequest } from '@valmu/schema';
import { useCallback } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities the Overview and the sidebar signals depend on. */
export const OVERVIEW_ENTITIES = ['task', 'container', 'folder', 'person', 'organization', 'site', 'workspace'] as const;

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

/** Everything the Overview screen shows (`GET overview`). */
export function useOverview() {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'overview'),
    queryFn: async () => OverviewResponse.parse(await request('GET', workspacePath(workspaceId, '/overview'))),
  });
  useLiveRefresh(OVERVIEW_ENTITIES, () => void query.refetch({ cancelRefetch: false }));
  return { data: query.data, isError: query.isError };
}

/** The flagged projects and areas and the folder roll-ups, for the sidebar (`GET attention`). */
export function useAttention() {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'attention'),
    queryFn: async () => AttentionResponse.parse(await request('GET', workspacePath(workspaceId, '/attention'))),
  });
  useLiveRefresh(OVERVIEW_ENTITIES, () => void query.refetch({ cancelRefetch: false }));
  return { data: query.data, isError: query.isError };
}

/** The thresholds of the active workspace and their change (owner only). */
export function useAttentionSettings() {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const key = workspaceQueryKey(workspaceId, 'attention-settings');
  const query = useQuery({
    queryKey: key,
    queryFn: async () => AttentionSettingsResponse.parse(await request('GET', workspacePath(workspaceId, '/attention-settings'))).settings,
  });
  useLiveRefresh(['workspace'], () => void query.refetch());
  const save = useCallback(
    async (body: UpdateAttentionSettingsRequest) => {
      try {
        const saved = AttentionSettingsResponse.parse(await request('PATCH', workspacePath(workspaceId, '/attention-settings'), body)).settings;
        client.setQueryData(key, saved);
        return saved;
      } finally {
        await Promise.all(['overview', 'attention'].map((k) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, k) })));
      }
    },
    [client, key, workspaceId],
  );
  return { settings: query.data, isError: query.isError, save, refetch: query.refetch };
}
