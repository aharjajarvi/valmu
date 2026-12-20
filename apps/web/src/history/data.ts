// Data of the History panel and of undo in the client (task T-027). The history of an item is a
// TanStack query of the active workspace that refetches on the change events of the item's table
// (live refresh, spec § 3.3); restore and undo go through `apiFetch`.
import { useQuery } from '@tanstack/react-query';
import {
  ApiErrorBody,
  type HistoryEntity,
  HistoryResponse,
  parseWrites,
  RestoreVersionResponse,
  WRITES_HEADER,
  type WriteRef,
} from '@valmu/schema';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';
import type { UndoAction } from './undo.ts';

async function post(path: string, body: unknown): Promise<{ json: unknown; writes: WriteRef[] }> {
  const res = await apiFetch(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const parsed = ApiErrorBody.safeParse(json);
    throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
  }
  return { json, writes: parseWrites(res.headers.get(WRITES_HEADER)) };
}

/** The versions of one item, newest first; nothing while `id` is null. */
export function useHistory(entity: HistoryEntity, id: string | null) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'history', entity, id),
    queryFn: async () => {
      const res = await apiFetch(workspacePath(workspaceId, `/history/${entity}/${encodeURIComponent(id ?? '')}`));
      const json: unknown = await res.json().catch(() => undefined);
      if (!res.ok) {
        const parsed = ApiErrorBody.safeParse(json);
        throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
      }
      return HistoryResponse.parse(json);
    },
    enabled: id !== null,
  });
  useLiveRefresh([entity], () => {
    if (id !== null) void query.refetch();
  });
  return { history: query.data, isError: query.isError, refetch: query.refetch };
}

/** Restores version `versionNo` of an item as a new version (UC23). */
export async function restoreVersion(workspaceId: string, entity: HistoryEntity, id: string, versionNo: number, expectedVersion: number): Promise<RestoreVersionResponse> {
  const { json } = await post(workspacePath(workspaceId, `/history/${entity}/${encodeURIComponent(id)}/restore`), { versionNo, expectedVersion });
  return RestoreVersionResponse.parse(json);
}

/** Sets back the versions of one action; returns the versions the undo wrote (for its redo). */
export async function sendUndo(action: UndoAction): Promise<WriteRef[]> {
  return (await post(workspacePath(action.workspaceId, '/history/undo'), { writes: action.writes })).writes;
}
