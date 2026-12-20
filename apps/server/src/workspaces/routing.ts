// Request routing to a workspace (task T-007, spec § 3.1): every workspace-scoped route lives
// under `/api/w/:workspaceId/`. For each such request, in this order:
//
// 1. the auth middleware has set `c.var.user` (apps/server/src/api/auth.ts);
// 2. the user's membership is read from the instance database; without one the request is
//    refused (403 `not-a-member`) and no workspace file is reached;
// 3. only then `WorkspaceService.open()` hands out the workspace's database;
// 4. a write (any method other than GET and HEAD) needs the role `owner` or `editor` and a
//    writable database.
//
// The route then reads `c.var.workspace`, and builds its `WriteContext` with `writeContext(c)`.
import { type ChangeInput, formatWrites, MAX_UNDO_WRITES, WRITES_HEADER } from '@valmu/schema';
import type { WorkspaceRole } from '@valmu/schema';
import type { Context, MiddlewareHandler } from 'hono';
import { ApiError } from '../api/errors.ts';
import { type Clock, writeClock } from '../clock.ts';
import type { ChangeEvent as WriteEvent, WriteContext } from '../entities/write-path.ts';
import type { ChangeBus } from '../events.ts';
import type { WorkspaceHandle, WorkspaceService } from './service.ts';

/** The path prefix of every workspace-scoped route. */
export const WORKSPACE_ROUTE_PREFIX = '/api/w/:workspaceId';

export interface WorkspaceAccess extends WorkspaceHandle {
  role: WorkspaceRole;
}

declare module 'hono' {
  interface ContextVariableMap {
    /** The workspace of a `/api/w/:workspaceId/` request, after the membership check. */
    workspace: WorkspaceAccess;
    /** What `writeContext(c)` needs; set by the workspace middleware. */
    writeDeps: { clock: Clock; bus: ChangeBus };
    /** T-027: the versions the request's committed writes went to, for the `WRITES_HEADER` of its answer. */
    committedWrites: WriteEvent[];
  }
}

const READ_METHODS = new Set(['GET', 'HEAD']);
const RANK: Record<WorkspaceRole, number> = { viewer: 1, editor: 2, owner: 3 };

/** Authorises the request against `membership`, then opens the workspace. Mounted on `/api/w/:workspaceId/*`. */
export function workspaceMiddleware(service: WorkspaceService, deps: { clock: Clock; bus: ChangeBus }): MiddlewareHandler {
  return async (c, next) => {
    const workspaceId = c.req.param('workspaceId') ?? '';
    const user = c.get('user');
    const role = service.membership(user.id, workspaceId);
    if (!role) throw new ApiError('not-a-member', 'no such workspace for this user');
    const handle = service.open(workspaceId);
    const write = !READ_METHODS.has(c.req.method);
    if (write) {
      if (RANK[role] < RANK.editor) throw new ApiError('forbidden-role', `a write needs the role editor or owner; the user is ${role}`);
      if (handle.readOnly) throw new ApiError('workspace-read-only', `workspace ${workspaceId} is read-only after a failed update`);
      // T-029: no write while a restore runs; a restore waits for the writes in flight.
      if (service.isBusy(workspaceId)) throw new ApiError('workspace-busy', `workspace ${workspaceId} is being restored`);
    }
    c.set('workspace', { ...handle, role });
    c.set('writeDeps', deps);
    if (!write) {
      await next();
      return;
    }
    service.beginWrite(workspaceId);
    c.set('committedWrites', []);
    try {
      await next();
    } finally {
      service.endWrite(workspaceId);
    }
    setWritesHeader(c);
  };
}

/**
 * T-027: names the versions the request wrote in its answer (`WRITES_HEADER`), so the tab can undo
 * its last action (spec § 6.1). Left out when nothing was written or for more than `MAX_UNDO_WRITES`.
 */
function setWritesHeader(c: Context): void {
  const seen = new Set<string>();
  const writes = c.get('committedWrites').flatMap((e) => {
    const key = `${e.entity}/${e.entityId}/${e.versionNo}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ entity: e.entity, id: e.entityId, versionNo: e.versionNo }];
  });
  if (writes.length === 0 || writes.length > MAX_UNDO_WRITES) return;
  try {
    c.res.headers.set(WRITES_HEADER, formatWrites(writes));
  } catch {
    // An answer with fixed headers (a file stream) carries no undo.
  }
}

/** Refuses the request (403 `forbidden-role`) unless the user has at least `role` in the workspace. */
export function requireRole(role: WorkspaceRole): MiddlewareHandler {
  return async (c, next) => {
    const have = c.get('workspace').role;
    if (RANK[have] < RANK[role]) throw new ApiError('forbidden-role', `this needs the role ${role}; the user is ${have}`);
    await next();
  };
}

/** The bus operation of a write-path action: a restore makes an item reappear, a purge removes it. */
const BUS_OP: Record<WriteEvent['action'], ChangeInput['op']> = {
  create: 'create',
  update: 'update',
  restore: 'update',
  delete: 'delete',
  purge: 'delete',
};

/**
 * Publishes committed writes on the change bus (T-008): one bus event per entity and operation,
 * with the IDs and the workspace, never content.
 */
export function publishWrites(bus: ChangeBus, workspaceId: string, events: readonly WriteEvent[]): void {
  const groups = new Map<string, ChangeInput>();
  for (const e of events) {
    const op = BUS_OP[e.action];
    const key = `${e.entity}\u0000${op}`;
    const group = groups.get(key) ?? { entity: e.entity, ids: [], op, workspaceId };
    if (!group.ids.includes(e.entityId)) group.ids.push(e.entityId);
    groups.set(key, group);
  }
  for (const g of groups.values()) bus.publish(g);
}

/**
 * The `WriteContext` (T-006) of a workspace-scoped request: the workspace's database, the server
 * clock (held for one write, `writeClock`), the request's user, and `onCommitted` publishing to the change bus.
 */
export function writeContext(c: Context): WriteContext {
  const workspace = c.get('workspace');
  const { clock, bus } = c.get('writeDeps');
  return {
    db: workspace.db,
    // T-054: one clock reading per write: the rules that read the time before the write path get the same instant.
    clock: writeClock(clock),
    userId: c.get('user').id,
    onCommitted: (events) => {
      publishWrites(bus, workspace.id, events);
      c.get('committedWrites')?.push(...events);
    },
  };
}
