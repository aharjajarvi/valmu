// The history routes (task T-027; spec UC23, § 6.1 undo and redo). Workspace-scoped
// (`/api/w/:workspaceId/…`, T-007): any member reads a history; a restore and an undo need the role
// editor or owner (the workspace middleware). The contract is packages/schema/src/history-api.ts.
import {
  HistoryEntity,
  type HistoryResponse,
  RestoreVersionRequest,
  type RestoreVersionResponse,
  UndoRequest,
  type UndoResponse,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import { requireMeetingsFeature } from '../meetings/rules.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { readHistory, restoreVersion, undoWrites } from './history.ts';

const P = WORKSPACE_ROUTE_PREFIX;

function entityOf(c: Context): HistoryEntity {
  const parsed = HistoryEntity.safeParse(c.req.param('entity'));
  if (!parsed.success) throw new ApiError('not-found', 'no history for this kind of item');
  // T-017: a meeting belongs to the feature `meetings`.
  if (parsed.data === 'meeting') requireMeetingsFeature(c.get('workspace').db);
  return parsed.data;
}

export function registerHistoryRoutes(app: Hono, workspaces: WorkspaceService): void {
  /** The name of an instance user (spec § 3.1: user IDs in a workspace file are instance users). */
  const userName = (id: string): string | null =>
    (workspaces.instanceDb.prepare('SELECT name FROM user WHERE id = ?').pluck().get(id) as string | undefined) ?? null;

  app.post(`${P}/history/undo`, async (c) => {
    const { writes } = await parseBody(c, UndoRequest);
    const body: UndoResponse = { items: undoWrites(writeContext(c), writes) };
    return c.json(body);
  });

  app.get(`${P}/history/:entity/:itemId`, (c) => {
    const body: HistoryResponse = readHistory(c.get('workspace').db, entityOf(c), c.req.param('itemId'), userName);
    return c.json(body);
  });

  app.post(`${P}/history/:entity/:itemId/restore`, async (c) => {
    const entity = entityOf(c);
    const { versionNo, expectedVersion } = await parseBody(c, RestoreVersionRequest);
    const body: RestoreVersionResponse = restoreVersion(writeContext(c), entity, c.req.param('itemId'), versionNo, expectedVersion);
    return c.json(body);
  });
}
