// Data of tags in the client (task T-019; spec UC24). Tags are core (spec § 3.1): no feature toggle.
// One query (`GET tags`) gives every live tag and every live link, for the grid, the editor, the
// filters and the chips. Reads go through TanStack Query with keys of the active workspace
// (`workspaceQueryKey`, T-033) and refetch on the change events of tags, links and the items they are
// on; writes go through `apiFetch` and then refetch at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type MessageKey, msg } from '@valmu/i18n';
import { ApiErrorBody, type Tag, type TagLinkEntity, TagResponse, TagsResponse } from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';

/** The change-event entities that change what the tag query answers: a deleted task hides its links. */
export const TAG_ENTITIES = ['tag', 'tag_link', 'task', 'note', 'container'] as const;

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

const NO_TAGS: Tag[] = [];
const NO_LINKS = new Map<string, string[]>();

export interface TagData {
  /** The live tags by name; undefined while loading. */
  tags: Tag[] | undefined;
  /** Item ID → its live tag IDs. */
  byItem: ReadonlyMap<string, readonly string[]>;
  byId: ReadonlyMap<string, Tag>;
  isError: boolean;
}

/** The tags of a workspace (the active one by default) and their links to items. */
export function useTags(workspaceId?: string): TagData {
  const activeId = useActiveWorkspaceId();
  const id = workspaceId ?? activeId;
  const query = useQuery({
    queryKey: workspaceQueryKey(id, 'tags'),
    queryFn: async () => TagsResponse.parse(await request('GET', workspacePath(id, '/tags'))),
  });
  useLiveRefresh(TAG_ENTITIES, (event) => {
    if (event === null || event.workspaceId === undefined || event.workspaceId === id) void query.refetch();
  });
  return useMemo(() => {
    const data = query.data;
    if (!data) return { tags: undefined, byItem: NO_LINKS, byId: new Map(), isError: query.isError };
    const tags = [...data.tags].sort((a, b) => a.name.localeCompare(b.name, 'fi'));
    const byItem = new Map<string, string[]>();
    for (const l of data.links) byItem.set(l.entityId, [...(byItem.get(l.entityId) ?? []), l.tagId]);
    return { tags: tags.length > 0 ? tags : NO_TAGS, byItem, byId: new Map(tags.map((t) => [t.id, t])), isError: query.isError };
  }, [query.data, query.isError]);
}

export interface TagWrites {
  create(body: { name: string; colour?: string }): Promise<Tag>;
  update(tag: Pick<Tag, 'id' | 'version'>, patch: { name?: string; colour?: string }): Promise<Tag>;
  merge(tag: Pick<Tag, 'id' | 'version'>, intoId: string): Promise<Tag>;
  remove(tag: Pick<Tag, 'id' | 'version'>): Promise<Tag>;
  /** Puts the tag on an item; nothing happens when it has it. */
  add(tagId: string, entity: TagLinkEntity, entityId: string): Promise<void>;
  /** Takes the tag off an item; nothing happens when it does not have it. */
  take(tagId: string, entity: TagLinkEntity, entityId: string): Promise<void>;
}

/** The writes of tags against the active workspace (or `workspaceId`). Each refetches the tag, task and view queries after it. */
export function useTagWrites(workspaceId?: string): TagWrites {
  const activeId = useActiveWorkspaceId();
  const id = workspaceId ?? activeId;
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<unknown> => {
      try {
        return await request(method, workspacePath(id, path), body);
      } finally {
        await Promise.all(['tags', 'views', 'grid-tasks'].map((key) => client.invalidateQueries({ queryKey: workspaceQueryKey(id, key) })));
      }
    },
    [id, client],
  );
  return useMemo(() => {
    const tag = async (p: Promise<unknown>) => TagResponse.parse(await p).tag;
    return {
      create: (body) => tag(write('POST', '/tags', body)),
      update: (t, patch) => tag(write('PATCH', `/tags/${t.id}`, { expectedVersion: t.version, ...patch })),
      merge: (t, intoId) => tag(write('POST', `/tags/${t.id}/merge`, { expectedVersion: t.version, intoId })),
      remove: (t) => tag(write('DELETE', `/tags/${t.id}`, { expectedVersion: t.version })),
      add: async (tagId, entity, entityId) => void (await write('POST', '/tag-links', { tagId, entity, entityId })),
      take: async (tagId, entity, entityId) => void (await write('DELETE', '/tag-links', { tagId, entity, entityId })),
    };
  }, [write]);
}

/** The tags whose name contains `query` (ignoring case), names that start with it first; every tag for an empty query. */
export function matchTags(tags: readonly Tag[], query: string): Tag[] {
  const q = query.trim().toLocaleLowerCase('fi');
  if (q === '') return [...tags];
  const starts = tags.filter((t) => t.name.toLocaleLowerCase('fi').startsWith(q));
  const contains = tags.filter((t) => !starts.includes(t) && t.name.toLocaleLowerCase('fi').includes(q));
  return [...starts, ...contains];
}

/** Whether a live tag has exactly this name, ignoring case (then "create" is not offered). */
export function hasTagNamed(tags: readonly Tag[], name: string): boolean {
  const key = name.trim().toLocaleLowerCase('fi');
  return tags.some((t) => t.name.toLocaleLowerCase('fi') === key);
}

/** A refused tag write as a message key. */
export function tagErrorMessage(err: unknown): MessageKey {
  return err instanceof ApiFailure && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : msg('tag.error.generic');
}
