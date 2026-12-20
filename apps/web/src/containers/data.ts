// Data of projects, areas, the Inbox, folders and pins in the client (task T-010). Reads go
// through TanStack Query and refetch on the change events of `container`, `folder` and `pin`
// (live refresh, spec § 3.3); writes go through `apiFetch` and then refetch at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ApiErrorBody, ApiErrorBody as ApiErrorSchema, type ContainerItem, type Folder, ItemResponse, TreeResponse } from '@valmu/schema';
import { useCallback } from 'react';
import { apiFetch } from '../api.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities these screens show. */
export const CONTAINER_ENTITIES = ['container', 'folder', 'pin'] as const;

/** The change-event entities of an item page's header: its own, and the tasks it counts (T-046). */
const ITEM_ENTITIES = [...CONTAINER_ENTITIES, 'task'] as const;

/** A refused write: the API's error code (for a translated message) and its HTTP status. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorBody['error'] | 'unknown',
  ) {
    super(`request refused: ${status} ${code}`);
    this.name = 'ApiFailure';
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
    const parsed = ApiErrorSchema.safeParse(json);
    throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
  }
  return json;
}

/** The sidebar data of the active workspace: Inbox, folders, projects and areas, the user's pins. */
export function useTree() {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'tree'),
    queryFn: async () => TreeResponse.parse(await request('GET', workspacePath(workspaceId, '/tree'))),
  });
  useLiveRefresh(CONTAINER_ENTITIES, () => void query.refetch());
  return { workspaceId, tree: query.data, isError: query.isError };
}

/** One project, area or Inbox of the active workspace, with its folder path, pin state and task counts. */
export function useItem(itemId: string) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'item', itemId),
    queryFn: async () => ItemResponse.parse(await request('GET', workspacePath(workspaceId, `/items/${encodeURIComponent(itemId)}`))),
  });
  // T-046: a task change changes the item's task counts.
  useLiveRefresh(ITEM_ENTITIES, () => void query.refetch());
  return { workspaceId, data: query.data, isError: query.isError };
}

export interface ContainerWrites {
  createItem(body: { kind: 'project' | 'area'; name: string; folderId: string | null; captureCode?: string }): Promise<ContainerItem>;
  updateItem(item: ContainerItem, patch: Record<string, unknown>): Promise<ContainerItem>;
  /** Into `folderId`, right after the sibling `afterId`: first when it is null, last when it is left out. */
  moveItem(item: ContainerItem, folderId: string | null, afterId?: string | null): Promise<ContainerItem>;
  /** To the trash (T-034). */
  deleteItem(item: ContainerItem): Promise<ContainerItem>;
  setPinned(item: ContainerItem, pinned: boolean): Promise<void>;
  createFolder(body: { name: string; parentFolderId: string | null }): Promise<Folder>;
  renameFolder(folder: Folder, name: string): Promise<Folder>;
  /** Under `parentFolderId`, right after the sibling `afterId`, like `moveItem` (T-034). */
  moveFolder(folder: Folder, parentFolderId: string | null, afterId?: string | null): Promise<Folder>;
  deleteFolder(folder: Folder): Promise<void>;
}

/** The writes of these screens, against the active workspace. Each refetches the tree and the item pages after it. */
export function useContainerWrites(): ContainerWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<unknown> => {
      try {
        return await request(method, workspacePath(workspaceId, path), body);
      } finally {
        await Promise.all([
          client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, 'tree') }),
          client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, 'item') }),
        ]);
      }
    },
    [workspaceId, client],
  );
  const item = (json: unknown) => (json as { item: ContainerItem }).item;
  const folder = (json: unknown) => (json as { folder: Folder }).folder;
  return {
    createItem: async (body) => item(await write('POST', '/items', body)),
    updateItem: async (current, patch) => item(await write('PATCH', `/items/${current.id}`, { expectedVersion: current.version, ...patch })),
    moveItem: async (current, folderId, afterId) =>
      item(await write('POST', `/items/${current.id}/move`, { expectedVersion: current.version, folderId, ...(afterId === undefined ? {} : { afterId }) })),
    deleteItem: async (current) => item(await write('DELETE', `/items/${current.id}`, { expectedVersion: current.version })),
    setPinned: async (current, pinned) => {
      await write(pinned ? 'PUT' : 'DELETE', `/pins/${current.id}`);
    },
    createFolder: async (body) => folder(await write('POST', '/folders', body)),
    renameFolder: async (current, name) => folder(await write('PATCH', `/folders/${current.id}`, { expectedVersion: current.version, name })),
    moveFolder: async (current, parentFolderId, afterId) =>
      folder(
        await write('POST', `/folders/${current.id}/move`, { expectedVersion: current.version, parentFolderId, ...(afterId === undefined ? {} : { afterId }) }),
      ),
    deleteFolder: async (current) => {
      await write('DELETE', `/folders/${current.id}`, { expectedVersion: current.version });
    },
  };
}

/** Folders in tree order with their depth, for folder pickers ("Inside", "Move to folder"). */
export function folderOptions(folders: readonly Folder[]): { folder: Folder; depth: number }[] {
  const out: { folder: Folder; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const f of folders.filter((x) => x.parentFolderId === parent)) {
      out.push({ folder: f, depth });
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/**
 * The `afterId` that moves the sibling at `index` one place up (`step` -1) or down (+1) among
 * `siblingIds` (in their order, the moving one included): `null` puts it first. `undefined` when it
 * cannot move that way (T-034).
 */
export function afterIdForStep(siblingIds: readonly string[], index: number, step: -1 | 1): string | null | undefined {
  if (index < 0 || index >= siblingIds.length) return undefined;
  if (step === -1) return index === 0 ? undefined : index === 1 ? null : siblingIds[index - 2];
  return index === siblingIds.length - 1 ? undefined : siblingIds[index + 1];
}

/** The names of a folder and its ancestors, from the top. */
export function folderNames(folders: readonly Folder[], folderId: string | null): string[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names: string[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id !== null && !seen.has(id); ) {
    seen.add(id);
    const f = byId.get(id);
    if (!f) break;
    names.unshift(f.name);
    id = f.parentFolderId;
  }
  return names;
}
