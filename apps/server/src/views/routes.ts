// Saved views of the Tasks screen (task T-019; spec UC26, § 5 `SavedView`). Saved views are core
// (spec § 3.1 "Always on"): no feature toggle. Every write goes through the write path with the
// request's `writeContext` (entity `saved_view`). The contract is packages/schema/src/view-api.ts.
//
// | UC26 action | What happens |
// |---|---|
// | Save | a new view of the user, last; or the setup of a view stored again (one history row) |
// | Rename, pin | the view row; a built-in view keeps its key, and its own name hides the one of the UI language |
// | Reset | a built-in view gets its definition back and its name in the UI language; it stays pinned or not |
// | Delete | a view of the user goes to the trash; a built-in view answers 409 `view-builtin` |
// | Warning | each project, area, person, tag or site a filter names that is missing or in the trash |
import { builtinDefinition, CreateViewRequest, DeleteViewRequest, ResetViewRequest, UpdateViewRequest, type ViewResponse, type ViewsResponse } from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { createEntity, getEntity, savedViewEntity, updateEntity, writeBatch } from '../entities/index.ts';
import { trashItem } from '../trash/trash.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import { lastViewRank, toView, type ViewRow, visibleViews } from './rules.ts';

const P = WORKSPACE_ROUTE_PREFIX;

/** A live view the user may see (own or shared); `not-found` otherwise, so a private view of another user is not revealed. */
function requireView(db: Db, id: string, userId: string): ViewRow {
  const row = getEntity(db, savedViewEntity, id);
  if (!row || (row.ownerUserId !== userId && row.shared !== 1)) throw new ApiError('not-found', 'no such view in this workspace');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the view is in the trash');
  return row;
}

function written(c: Context, row: ViewRow, status: 200 | 201 = 200) {
  const body: ViewResponse = { view: toView(c.get('workspace').db, row) };
  return c.json(body, status);
}

export function registerViewRoutes(app: Hono): void {
  app.get(`${P}/views`, (c) => {
    const db = c.get('workspace').db;
    const body: ViewsResponse = { views: visibleViews(db, c.get('user').id).map((v) => toView(db, v)) };
    return c.json(body);
  });

  app.post(`${P}/views`, async (c) => {
    const request = await parseBody(c, CreateViewRequest);
    const ctx = writeContext(c);
    const row = writeBatch(ctx, () =>
      createEntity(ctx, savedViewEntity, {
        name: request.name,
        screen: 'tasks',
        ownerUserId: ctx.userId,
        shared: 0,
        pinned: request.pinned ? 1 : 0,
        onOverview: 0,
        rank: lastViewRank(ctx),
        definitionJson: JSON.stringify(request.definition),
        builtinKey: null,
      }),
    ).row;
    return written(c, row, 201);
  });

  app.patch(`${P}/views/:viewId`, async (c) => {
    const { expectedVersion, name, definition, pinned } = await parseBody(c, UpdateViewRequest);
    const db = c.get('workspace').db;
    const row = requireView(db, c.req.param('viewId'), c.get('user').id);
    const patch: { name?: string; definitionJson?: string; pinned?: number } = {};
    if (name !== undefined) patch.name = name;
    if (definition !== undefined) patch.definitionJson = JSON.stringify(definition);
    if (pinned !== undefined) patch.pinned = pinned ? 1 : 0;
    // A grid action: one version per save (UC23), never merged.
    const updated = updateEntity(writeContext(c), savedViewEntity, row.id, patch, { expectedVersion, merge: false }).row;
    return written(c, updated);
  });

  app.post(`${P}/views/:viewId/reset`, async (c) => {
    const { expectedVersion } = await parseBody(c, ResetViewRequest);
    const db = c.get('workspace').db;
    const row = requireView(db, c.req.param('viewId'), c.get('user').id);
    if (row.builtinKey === null || row.builtinKey === undefined) throw new ApiError('invalid-input', 'only a built-in view can be reset to its default');
    const updated = updateEntity(
      writeContext(c),
      savedViewEntity,
      row.id,
      { name: null, definitionJson: JSON.stringify(builtinDefinition(row.builtinKey)) },
      { expectedVersion, merge: false },
    ).row;
    return written(c, updated);
  });

  app.delete(`${P}/views/:viewId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeleteViewRequest);
    const db = c.get('workspace').db;
    const row = requireView(db, c.req.param('viewId'), c.get('user').id);
    if (row.builtinKey !== null && row.builtinKey !== undefined) throw new ApiError('view-builtin', 'a built-in view is reset to its default, not deleted');
    trashItem(writeContext(c), { entity: 'saved_view', id: row.id }, expectedVersion);
    return written(c, getEntity(db, savedViewEntity, row.id) as ViewRow);
  });
}
