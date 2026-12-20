// The Tasks screen (task T-019; spec § 6 "Tasks": "Data grid: sort, filter, group …, inline edit,
// multi-select bulk edit"): every live task of the workspace for the grid, and the bulk edit. The
// grid's inline edit is the task route `PATCH tasks/:id` with `merge: false` (UC23, D-025). The
// contract is packages/schema/src/view-api.ts.
//
// The bulk edit is all or nothing (the proposed rule of T-019): the request names the version of
// every selected task as the client read it. When any of them changed since, is in the trash or is
// gone, nothing is written and the answer is 409 `bulk-stale` with the current rows, so a change made
// elsewhere is never overwritten silently. Otherwise every task is written in one transaction, each
// with one history version (merge: false), and the tags are added and removed with their link rows.
import {
  BulkTaskRequest,
  type BulkStale,
  type BulkTaskResponse,
  type GridTasksResponse,
  OPEN_TASK_STATUSES,
  toUtcTimestamp,
} from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import { type EntityRow, getEntity, taskEntity, updateEntity, writeBatch } from '../entities/index.ts';
import { requireLivePerson, waitingAfter } from '../people/waiting.ts';
import { requireAssignableSite, requireSitesFeature } from '../sites/rules.ts';
import { addTag, removeTag, requireLiveTag } from '../tags/rules.ts';
import { toTask } from '../tasks/routes.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';

type TaskRow = EntityRow<typeof taskEntity.table>;

const P = WORKSPACE_ROUTE_PREFIX;

function withoutUndefined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

export function registerGridRoutes(app: Hono): void {
  app.get(`${P}/grid/tasks`, (c) => {
    const db = c.get('workspace').db;
    // Live tasks of live projects, areas and the Inbox (a task of a project in the trash went there with it, D-036).
    const ids = db
      .prepare(
        `SELECT t.id FROM task t JOIN container c ON c.id = t.container_id
         WHERE t.deleted_at IS NULL AND c.deleted_at IS NULL ORDER BY t.container_id, t.parent_task_id IS NOT NULL, t.rank, t.id`,
      )
      .pluck()
      .all() as string[];
    const body: GridTasksResponse = { tasks: ids.flatMap((id) => getEntity(db, taskEntity, id) ?? []).map(toTask) };
    return c.json(body);
  });

  app.post(`${P}/tasks/bulk`, async (c) => {
    const request = await parseBody(c, BulkTaskRequest);
    const db = c.get('workspace').db;
    const set = request.set ?? {};
    // The values are checked once, before anything is written.
    if (set.siteId !== undefined) requireSitesFeature(db);
    const siteId = set.siteId === undefined ? undefined : requireAssignableSite(db, set.siteId);
    const owner = set.ownerPersonId === undefined ? undefined : set.ownerPersonId === null ? null : requireLivePerson(db, set.ownerPersonId);
    const addTags = [...new Set(request.addTagIds ?? [])];
    const removeTags = [...new Set(request.removeTagIds ?? [])];
    for (const id of [...addTags, ...removeTags]) requireLiveTag(db, id);
    if (addTags.some((id) => removeTags.includes(id))) throw new ApiError('invalid-input', 'a tag cannot be added and removed in one action');

    const ctx = writeContext(c);
    const selected = new Set(request.tasks.map((t) => t.id));
    const rows = writeBatch(ctx, () => {
      // All or nothing: every selected task must be live and at the version the selection read.
      const current: TaskRow[] = [];
      const stale: BulkStale = { tasks: [], missing: [] };
      for (const { id, expectedVersion } of request.tasks) {
        const row = getEntity(db, taskEntity, id);
        if (!row) stale.missing.push(id);
        else if (row.version !== expectedVersion || row.deletedAt !== null) stale.tasks.push(toTask(row));
        else current.push(row);
      }
      if (stale.tasks.length > 0 || stale.missing.length > 0) {
        throw new ApiError('bulk-stale', `${stale.tasks.length + stale.missing.length} of the selected tasks changed since they were read; nothing was changed`, { current: stale });
      }
      // UC25: completing a parent whose open subtasks are not selected asks what happens to them.
      const completing = set.status === 'done' ? current.filter((r) => r.status !== 'done' && r.parentTaskId === null) : [];
      const openSubtasks = completing.flatMap((parent) =>
        (db.prepare('SELECT id FROM task WHERE parent_task_id = ? AND deleted_at IS NULL ORDER BY rank, id').pluck().all(parent.id) as string[])
          .filter((id) => !selected.has(id))
          .flatMap((id) => getEntity(db, taskEntity, id) ?? [])
          .filter((s) => OPEN_TASK_STATUSES.includes(s.status)),
      );
      if (openSubtasks.length > 0 && request.openSubtasks === undefined) {
        throw new ApiError('open-subtasks', `${openSubtasks.length} open subtask(s) of the selected tasks are not selected; give openSubtasks: complete or keep`);
      }
      const doneAt = (before: TaskRow['status'], after: TaskRow['status'] | undefined) =>
        after === undefined || after === before ? undefined : after === 'done' ? toUtcTimestamp(ctx.clock.now()) : null;

      for (const row of current) {
        const waiting = set.status === undefined ? undefined : waitingAfter(ctx, { ...row, waitingPersonId: row.waitingPersonId ?? null, waitingOrganizationId: row.waitingOrganizationId ?? null, waitingSince: row.waitingSince ?? null }, set.status, undefined);
        // One history version per task and action (UC23): merge is always false.
        updateEntity(
          ctx,
          taskEntity,
          row.id,
          withoutUndefined({
            status: waiting?.status,
            doneAt: doneAt(row.status, waiting?.status),
            waitingPersonId: waiting?.waitingPersonId,
            waitingOrganizationId: waiting?.waitingOrganizationId,
            waitingSince: waiting?.waitingSince,
            priority: set.priority,
            dueDate: set.dueDate,
            ownerPersonId: owner,
            siteId,
          }),
          { expectedVersion: row.version, merge: false },
        );
        for (const tagId of addTags) addTag(ctx, tagId, 'task', row.id);
        for (const tagId of removeTags) removeTag(ctx, tagId, row.id);
      }
      if (request.openSubtasks === 'complete') {
        for (const s of openSubtasks) {
          updateEntity(
            ctx,
            taskEntity,
            s.id,
            { status: 'done', doneAt: toUtcTimestamp(ctx.clock.now()), waitingPersonId: null, waitingOrganizationId: null, waitingSince: null },
            { expectedVersion: s.version, merge: false },
          );
        }
      }
      return request.tasks.flatMap(({ id }) => getEntity(db, taskEntity, id) ?? []);
    });
    const body: BulkTaskResponse = { tasks: rows.map(toTask) };
    return c.json(body);
  });
}
