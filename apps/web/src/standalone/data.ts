// Data of standalone and linked notes and meetings in the client (task T-020; spec UC31, UC30): the
// entries of the folder tree and of a project's "Notes and meetings" tab, the note ↔ meeting switch
// and "turn into project". Reads refetch on the change events of notes, meetings and containers
// (live refresh, spec § 3.3); a write refetches the note, meeting, tree and entry queries at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ActionItemsToTasksResponse, ApiErrorBody, EntriesResponse, type EntryEntity, TurnIntoProjectResponse, TypeSwitchResponse } from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities the entry lists show. */
export const ENTRY_ENTITIES = ['note', 'meeting', 'container', 'folder'] as const;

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

/** The live notes and meetings: of one project or area (its tab), or of the workspace (`null`: the tree). */
export function useEntries(containerId: string | null) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'entries', containerId ?? 'all'),
    queryFn: async () =>
      EntriesResponse.parse(await request('GET', workspacePath(workspaceId, containerId ? `/entries?containerId=${encodeURIComponent(containerId)}` : '/entries'))).entries,
  });
  useLiveRefresh(ENTRY_ENTITIES, () => void query.refetch());
  return { entries: query.data, isError: query.isError };
}

export interface StandaloneWrites {
  /** Switches the item (now a note or a meeting) to the other type; resolves with its new entity. */
  switchType(entity: EntryEntity, id: string, expectedVersion: number): Promise<TypeSwitchResponse>;
  /** Makes a project of a standalone note or meeting. */
  turnIntoProject(entity: EntryEntity, id: string, expectedVersion: number): Promise<TurnIntoProjectResponse>;
  /** T-041: makes a task of the open action item on `line`, or of every one; `ownerPersonId` left out is "me". */
  actionItemsToTasks(entity: EntryEntity, id: string, expectedVersion: number, options: { line?: number; ownerPersonId?: string | null }): Promise<ActionItemsToTasksResponse>;
}

export function useStandaloneWrites(): StandaloneWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (path: string, body: unknown, before?: () => void): Promise<unknown> => {
      try {
        return await request('POST', workspacePath(workspaceId, path), body);
      } finally {
        before?.();
        await Promise.all(
          ['note', 'notes', 'journal', 'meeting', 'meeting-series', 'entries', 'tree', 'item', 'backlinks', 'history'].map((part) =>
            client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, part) }),
          ),
        );
      }
    },
    [workspaceId, client],
  );
  return useMemo(
    () => ({
      // The page of the other type must not open on what it read before the switch (it would send the
      // reader straight back): the cached other half is dropped before anything refetches. The page of
      // this half then refetches and, seeing `switchedTo`, opens the other page.
      switchType: async (entity, id, expectedVersion) =>
        TypeSwitchResponse.parse(
          await write('/type-switch', { entity, id, expectedVersion }, () =>
            client.removeQueries({ queryKey: workspaceQueryKey(workspaceId, entity === 'note' ? 'meeting' : 'note', id) }),
          ),
        ),
      turnIntoProject: async (entity, id, expectedVersion) => TurnIntoProjectResponse.parse(await write('/turn-into-project', { entity, id, expectedVersion })),
      actionItemsToTasks: async (entity, id, expectedVersion, options) =>
        ActionItemsToTasksResponse.parse(await write('/action-items-to-tasks', { entity, id, expectedVersion, ...options })),
    }),
    [write, client, workspaceId],
  );
}

/** The page of a note or meeting entry. */
export function entryPath(entry: { entity: EntryEntity; id: string }): string {
  return entry.entity === 'meeting' ? `/meetings/${encodeURIComponent(entry.id)}` : `/notes/${encodeURIComponent(entry.id)}`;
}
