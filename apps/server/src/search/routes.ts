// Search routes (task T-028; spec § 6 "Search", § 3.3). Search is core (spec § 3.1 "Always on":
// "search"); the items of an optional feature are found only while it is on. Workspace-scoped
// (`/api/w/:workspaceId/…`, T-007): the workspace middleware has checked the membership, and a
// workspace's search reads only its own database file. The contract is
// packages/schema/src/search-api.ts.
//
//   GET  search?q=&types=&limit=&trash=include   any member
//   POST search/rebuild                          editor or owner (a write: the workspace must be writable)
import { SEARCH_LIMIT_MAX, SEARCH_QUERY_MAX, type SearchRebuildResponse, type SearchResponse, SearchType } from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError } from '../api/errors.ts';
import { WORKSPACE_ROUTE_PREFIX } from '../workspaces/routing.ts';
import { readSettings } from '../workspaces/settings.ts';
import { hasSearchIndex, rebuildSearchIndex } from './maintenance.ts';
import { search } from './query.ts';

const P = WORKSPACE_ROUTE_PREFIX;

export function registerSearchRoutes(app: Hono): void {
  app.get(`${P}/search`, (c) => {
    const q = c.req.query('q') ?? '';
    if (q.trim() === '') throw new ApiError('invalid-input', 'give the q query parameter');
    if (q.length > SEARCH_QUERY_MAX) throw new ApiError('invalid-input', `q is at most ${SEARCH_QUERY_MAX} characters`);
    const typesParam = c.req.query('types');
    const types: SearchType[] = [];
    for (const t of typesParam ? typesParam.split(',') : []) {
      const parsed = SearchType.safeParse(t);
      if (!parsed.success) throw new ApiError('invalid-input', 'types is a comma-separated list of search types');
      types.push(parsed.data);
    }
    const limitParam = c.req.query('limit');
    const limit = limitParam === undefined ? undefined : Number(limitParam);
    if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= SEARCH_LIMIT_MAX)) {
      throw new ApiError('invalid-input', `limit is a whole number from 1 to ${SEARCH_LIMIT_MAX}`);
    }
    const trash = c.req.query('trash');
    if (trash !== undefined && trash !== 'include') throw new ApiError('invalid-input', 'trash is "include" or not given');
    const db = c.get('workspace').db;
    if (!hasSearchIndex(db)) throw new ApiError('internal', 'the workspace database has no search index');
    const body: SearchResponse = search(db, {
      q,
      types,
      ...(limit === undefined ? {} : { limit }),
      includeTrash: trash === 'include',
      features: readSettings(db).features,
    });
    return c.json(body);
  });

  app.post(`${P}/search/rebuild`, (c) => {
    const db = c.get('workspace').db;
    if (!hasSearchIndex(db)) throw new ApiError('internal', 'the workspace database has no search index');
    const r = rebuildSearchIndex(db);
    const body: SearchRebuildResponse = { documents: r.documents, ms: Math.round(r.ms) };
    return c.json(body);
  });
}
