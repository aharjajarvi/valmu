// Data of the capture line and the command palette (task T-012). Reads go through TanStack Query
// with keys of their workspace (`workspaceQueryKey`, T-033): the tree and the people of the active
// workspace share the cache of the sidebar and the People screen; a line with another workspace's
// capture prefix reads that workspace's own. Every query refetches on its change events.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiErrorBody,
  type CaptureData,
  type CaptureRequest,
  CaptureResponse,
  PeopleResponse,
  type Task,
  TreeResponse,
  type WorkspaceSettings,
} from '@valmu/schema';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspace } from '../workspace/active.ts';
import { fetchWorkspaces, QUERY_KEYS, WORKSPACE_ENTITY, workspacePath, workspaceQueryKey } from '../workspace/api.ts';
import { type MessageKey, msg } from '@valmu/i18n';
import { useSites, useSiteWrites } from '../sites/data.ts';
import { tagErrorMessage, useTags, useTagWrites } from '../tags/data.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { captureDataFrom, type TargetWorkspace } from './model.ts';

const CAPTURE_DATA_ENTITIES = ['container', 'folder', 'pin', 'person', 'organization'] as const;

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

/** A workspace a capture can go to: the active one, or one named by its capture prefix. */
export interface CaptureWorkspace extends TargetWorkspace {
  name: string;
  active: boolean;
}

function captureWorkspace(id: string, settings: WorkspaceSettings, active: boolean): CaptureWorkspace {
  return { id, name: settings.name, capturePrefix: settings.capturePrefix, timeZone: settings.timeZone, features: settings.features, active };
}

/**
 * The workspaces a capture can go to: the active one and every other usable one that is not
 * archived (the switcher's list, T-033). Their capture prefixes are read from this list.
 */
export function useCaptureWorkspaces(): CaptureWorkspace[] {
  const active = useActiveWorkspace();
  const list = useQuery({ queryKey: QUERY_KEYS.workspaces, queryFn: fetchWorkspaces });
  useLiveRefresh([WORKSPACE_ENTITY], () => void list.refetch());
  return useMemo(() => {
    const others = (list.data ?? []).flatMap((w): CaptureWorkspace[] =>
      w.id !== active.id && w.state === 'ok' && w.settings && w.settings.archivedAt === null ? [captureWorkspace(w.id, w.settings, false)] : [],
    );
    return [captureWorkspace(active.id, active.settings, true), ...others];
  }, [list.data, active]);
}

/**
 * The projects, areas, people and organizations a capture in `workspaceId` resolves against, and
 * its sites while that workspace has the feature `sites` (T-012 O7).
 */
export function useCaptureData(workspaceId: string, features: readonly string[] = []): CaptureData | undefined {
  const sitesOn = features.includes('sites');
  const { sites } = useSites(workspaceId, sitesOn);
  // T-019: the live tags `%` resolves against.
  const { tags } = useTags(workspaceId);
  const tree = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'tree'),
    queryFn: async () => TreeResponse.parse(await request('GET', workspacePath(workspaceId, '/tree'))),
  });
  const people = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'people'),
    queryFn: async () => PeopleResponse.parse(await request('GET', workspacePath(workspaceId, '/people'))),
  });
  useLiveRefresh(CAPTURE_DATA_ENTITIES, (event) => {
    if (event === null || event.workspaceId === undefined || event.workspaceId === workspaceId) {
      void tree.refetch();
      void people.refetch();
    }
  });
  const siteList = sites;
  return useMemo(
    () => (tree.data && people.data && siteList && tags ? captureDataFrom(tree.data, people.data, siteList, tags) : undefined),
    [tree.data, people.data, siteList, tags],
  );
}

/** Sends a capture to `workspaceId` and refetches the task lists of that workspace. */
export function useCaptureSubmit(): (workspaceId: string, body: CaptureRequest) => Promise<Task[]> {
  const client = useQueryClient();
  return useCallback(
    async (workspaceId, body) => {
      try {
        return CaptureResponse.parse(await request('POST', workspacePath(workspaceId, '/capture'), body)).tasks;
      } finally {
        await Promise.all(
          ['tasks', 'task', 'task-query', 'person-tasks', 'tree', 'people', 'search', 'sites', 'site-tasks', 'tags', 'grid-tasks'].map((key) =>
            client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, key) }),
          ),
        );
      }
    },
    [client],
  );
}

/**
 * T-012 O7: "create site xyz" of an unknown `+xyz` chip (spec UC32: "Nothing is created without that
 * click"). Creates the site by that name in `workspaceId`; the capture data refetch, and the chip
 * then names the new site. Resolves to an error key when the server refuses.
 */
export function useCreateSiteFromCapture(workspaceId: string): (name: string) => Promise<MessageKey | null> {
  const writes = useSiteWrites(workspaceId);
  return useCallback(
    async (name) => {
      try {
        await writes.createSite({ name });
        return null;
      } catch (err) {
        return err instanceof ApiFailure && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : msg('site.error.generic');
      }
    },
    [writes],
  );
}

/**
 * T-019: "create tag xyz" of an unknown `%xyz` chip (spec UC24: a tag is chosen from a picker, which
 * can create one): creates the tag by that name in `workspaceId` only after the click; the capture
 * data refetch, and the chip then names the new tag. Resolves to an error key when the server refuses.
 */
export function useCreateTagFromCapture(workspaceId: string): (name: string) => Promise<MessageKey | null> {
  const writes = useTagWrites(workspaceId);
  return useCallback(
    async (name) => {
      try {
        await writes.create({ name });
        return null;
      } catch (err) {
        return tagErrorMessage(err);
      }
    },
    [writes],
  );
}

/** The current time, read again every `ms`, so "today" of the chips moves on at midnight. */
export function useNow(ms = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}
