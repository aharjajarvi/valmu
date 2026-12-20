// The trash routes (task T-026; spec UC28). Workspace-scoped (`/api/w/:workspaceId/…`, T-007): any
// member lists the trash; a restore needs the role editor or owner (the workspace middleware). Every
// restore goes through the write path in one batch, so each row has its `restore` audit row and the
// change events of its entity (`task`, `container`, `folder`). The contract is
// packages/schema/src/trash-api.ts.
import { RestoreRequest, type RestoreResponse, type TrashEntity, type TrashListResponse, TrashQuery } from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { listTrash, restoreItem } from './trash.ts';

const P = WORKSPACE_ROUTE_PREFIX;

export function registerTrashRoutes(app: Hono, workspaces: WorkspaceService): void {
  /** The name of an instance user (spec § 3.1: user IDs in a workspace file are instance users). */
  const userName = (id: string): string | null =>
    (workspaces.instanceDb.prepare('SELECT name FROM user WHERE id = ?').pluck().get(id) as string | undefined) ?? null;

  app.get(`${P}/trash`, (c) => {
    const parsed = TrashQuery.safeParse({ type: c.req.query('type'), q: c.req.query('q') });
    if (!parsed.success) {
      throw new ApiError('invalid-input', 'the query does not match the schema', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.filter((p): p is string | number => typeof p !== 'symbol'), message: i.message })),
      });
    }
    const body: TrashListResponse = { items: listTrash(c.get('workspace').db, userName, parsed.data) };
    return c.json(body);
  });

  app.post(`${P}/trash/:entity/:itemId/restore`, async (c) => {
    const { expectedVersion, parent } = await parseBody(c, RestoreRequest);
    const restored = restoreItem(writeContext(c), { entity: c.req.param('entity'), id: c.req.param('itemId') }, expectedVersion, parent);
    const body: RestoreResponse = { restored: restored.map((r) => ({ entity: r.entity as TrashEntity, id: r.id })) };
    return c.json(body);
  });
}
