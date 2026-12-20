// Data of search (task T-028; spec § 6 "Search"): one call of the server's search interface
// (`GET /api/w/:id/search`, packages/schema/src/search-api.ts), used by the Search screen and by the
// command palette. The key starts with the workspace ID (`workspaceQueryKey`, T-033), and the
// results are fetched again when any indexed entity changes.
import { useQuery } from '@tanstack/react-query';
import { ApiErrorBody, SEARCH_ENTITIES, type SearchOpen, SearchResponse, type SearchType } from '@valmu/schema';
import { apiFetch } from '../api.ts';
import { itemPath } from '../containers/labels.tsx';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { seriesPath } from '../meetings/parts.tsx';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** Fetches the results of `q` in a workspace; `types` empty means every type. */
export async function fetchSearch(workspaceId: string, q: string, types: readonly SearchType[], limit?: number): Promise<SearchResponse> {
  const params = new URLSearchParams({ q });
  if (types.length > 0) params.set('types', types.join(','));
  if (limit !== undefined) params.set('limit', String(limit));
  const res = await apiFetch(workspacePath(workspaceId, `/search?${params.toString()}`));
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const parsed = ApiErrorBody.safeParse(json);
    throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
  }
  return SearchResponse.parse(json);
}

/** The search results of the text `q` (trimmed); nothing is fetched for an empty text. */
export function useSearchResults(workspaceId: string, q: string, types: readonly SearchType[], limit?: number) {
  const text = q.trim();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'search', text, types.join(','), limit ?? null),
    queryFn: () => fetchSearch(workspaceId, text, types, limit),
    enabled: text !== '',
    placeholderData: (previous) => previous,
  });
  useLiveRefresh(SEARCH_ENTITIES, () => {
    if (text !== '') void query.refetch();
  });
  return { data: text === '' ? undefined : query.data, isError: query.isError, isFetching: query.isFetching };
}

/** The route of a result's page; a task opens in the editor dialog instead (null here). */
export function pathOf(open: SearchOpen): string | null {
  switch (open.page) {
    case 'task':
      return null;
    case 'container':
      return itemPath({ id: open.id, kind: open.kind });
    case 'note':
      return `/notes/${open.id}`;
    case 'journal':
      return `/journal/${open.date}`;
    case 'meeting':
      return `/meetings/${open.id}`;
    case 'series':
      return seriesPath(open.id);
    case 'person':
      return `/people/${open.id}`;
    case 'organization':
      return `/organizations/${open.id}`;
    case 'site':
      return `/sites/${open.id}`;
    case 'tag':
      return `/tasks/tags/${open.id}`;
    case 'none':
      return null;
  }
}
