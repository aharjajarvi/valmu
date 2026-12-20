// Tasks (task T-011; spec § 5 `Task`, UC25, § 6 Task editor). Every route is workspace-scoped
// (`/api/w/:workspaceId/…`, T-007): the workspace middleware has checked the membership, and a write
// the role. Every write goes through the write path (T-006) with the request's `writeContext`, so it
// has its audit-log row, its version check and its change event (entity `task`). Writes that change
// several rows (subtasks, a rewrite of the ranks) are one `writeBatch`. The contract is
// packages/schema/src/task-api.ts.
import {
  CreateTaskRequest,
  DeleteTaskRequest,
  MoveTaskRequest,
  OPEN_TASK_STATUSES,
  placeRank,
  type Task,
  type TaskListResponse,
  type TaskResponse,
  type TaskStatus,
  toUtcTimestamp,
  UpdateTaskRequest,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import {
  containerEntity,
  createEntity,
  type EntityRow,
  getEntity,
  meetingEntity,
  noteEntity,
  taskEntity,
  updateEntity,
  type WriteContext,
  writeBatch,
} from '../entities/index.ts';
import { requireMeetingsFeature } from '../meetings/rules.ts';
import { storedMarkdown, syncLinks } from '../notes/links.ts';
import { mePersonId, requireLivePerson, waitingAfter } from '../people/waiting.ts';
import { defaultSiteFor, requireAssignableSite, requireSitesFeature } from '../sites/rules.ts';
import { trashItem } from '../trash/trash.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';

type TaskRow = EntityRow<typeof taskEntity.table>;

const P = WORKSPACE_ROUTE_PREFIX;

/** Siblings in manual order; the ID breaks a tie, so the order is always the same. */
const TASK_ORDER = 'ORDER BY rank, id';

// --- reading ------------------------------------------------------------------------------

export function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    containerId: row.containerId,
    parentTaskId: row.parentTaskId ?? null,
    rank: row.rank,
    title: row.title,
    bodyMd: row.bodyMd ?? null,
    status: row.status,
    priority: (row.priority ?? null) as Task['priority'],
    dueDate: row.dueDate ?? null,
    startDate: row.startDate ?? null,
    doneAt: row.doneAt ?? null,
    sourceRef: row.sourceRef ?? null,
    ownerPersonId: row.ownerPersonId ?? null,
    waitingPersonId: row.waitingPersonId ?? null,
    waitingOrganizationId: row.waitingOrganizationId ?? null,
    waitingSince: row.waitingSince ?? null,
    siteId: row.siteId ?? null,
    needsPresence: row.needsPresence === 1,
    recurringTemplateId: row.recurringTemplateId ?? null,
    occurrenceDate: row.occurrenceDate ?? null,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
  };
}

function readTasks(db: Db, ids: string[]): TaskRow[] {
  return ids.flatMap((id) => {
    const row = getEntity(db, taskEntity, id);
    return row ? [row] : [];
  });
}

/** The live tasks of a container with this parent (`null`: the top-level tasks), in manual order. */
export function liveSiblings(db: Db, containerId: string, parentTaskId: string | null): TaskRow[] {
  const ids = db
    .prepare(`SELECT id FROM task WHERE container_id = ? AND parent_task_id IS ? AND deleted_at IS NULL ${TASK_ORDER}`)
    .pluck()
    .all(containerId, parentTaskId) as string[];
  return readTasks(db, ids);
}

/** The live subtasks of a task, in manual order. */
function liveSubtasks(db: Db, parentTaskId: string): TaskRow[] {
  const ids = db.prepare(`SELECT id FROM task WHERE parent_task_id = ? AND deleted_at IS NULL ${TASK_ORDER}`).pluck().all(parentTaskId) as string[];
  return readTasks(db, ids);
}

function requireTask(db: Db, id: string): TaskRow {
  const row = getEntity(db, taskEntity, id);
  if (!row) throw new ApiError('not-found', 'no such task in this workspace');
  return row;
}

/** A project, an area or the Inbox that tasks can be put into: it exists and is not in the trash. */
export function requireTargetContainer(db: Db, id: string): string {
  const row = getEntity(db, containerEntity, id);
  if (!row) throw new ApiError('not-found', 'no such project, area or Inbox in this workspace');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the project or area is in the trash');
  return row.id;
}

// --- writing ------------------------------------------------------------------------------

/** The index among `siblings` (in order, the placed task left out): after `afterId`, first for null, last for undefined. */
function indexAfter(siblings: readonly TaskRow[], afterId: string | null | undefined): number {
  if (afterId === undefined) return siblings.length;
  if (afterId === null) return 0;
  const i = siblings.findIndex((s) => s.id === afterId);
  if (i < 0) throw new ApiError('invalid-input', 'afterId must be a live sibling of the task');
  return i + 1;
}

/**
 * The rank for a task placed at `index` among `siblings`. When no rank fits within the length
 * limit, the siblings get new ranks first (T-011 O7), each through the write path; call inside
 * `writeBatch`.
 */
export function placeAt(ctx: WriteContext, siblings: readonly TaskRow[], index: number): string {
  const placed = placeRank(
    siblings.map((s) => s.rank),
    index,
  );
  placed.rewrite?.forEach((rank, i) => {
    const s = siblings[i];
    if (s && s.rank !== rank) updateEntity(ctx, taskEntity, s.id, { rank }, { expectedVersion: s.version, merge: false });
  });
  return placed.rank;
}

/** `done_at` for a status change: the time of completion, or none. Undefined when the status does not change. */
function doneAtFor(ctx: WriteContext, before: TaskStatus | null, after: TaskStatus | undefined): string | null | undefined {
  if (after === undefined || after === before) return undefined;
  return after === 'done' ? toUtcTimestamp(ctx.clock.now()) : null;
}

/** The object without its undefined values: an absent field of a patch is "unchanged". */
function withoutUndefined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  return value === '' ? null : value;
}

/** A task's text as stored: empty is null, and a link to nothing becomes text (T-015, spec § 9). Undefined: unchanged. */
function bodyToStore(db: Db, value: string | null | undefined): string | null | undefined {
  const body = emptyToNull(value);
  return typeof body === 'string' ? storedMarkdown(db, body) : body;
}

function written(c: Context, row: TaskRow, status: 200 | 201 = 200) {
  const body: TaskResponse = { task: toTask(row) };
  return c.json(body, status);
}

// --- routes -------------------------------------------------------------------------------

export function registerTaskRoutes(app: Hono): void {
  app.get(`${P}/tasks`, (c) => {
    const db = c.get('workspace').db;
    const containerId = c.req.query('containerId');
    if (!containerId) throw new ApiError('invalid-input', 'give the containerId query parameter');
    if (!getEntity(db, containerEntity, containerId)) throw new ApiError('not-found', 'no such project, area or Inbox in this workspace');
    const top = liveSiblings(db, containerId, null);
    const subtasks = new Map<string, TaskRow[]>();
    const ids = db
      .prepare(`SELECT id FROM task WHERE container_id = ? AND parent_task_id IS NOT NULL AND deleted_at IS NULL ${TASK_ORDER}`)
      .pluck()
      .all(containerId) as string[];
    for (const s of readTasks(db, ids)) {
      const key = s.parentTaskId ?? '';
      subtasks.set(key, [...(subtasks.get(key) ?? []), s]);
    }
    const ordered: TaskRow[] = [];
    for (const t of top) {
      ordered.push(t, ...(subtasks.get(t.id) ?? []));
      subtasks.delete(t.id);
    }
    // Live subtasks whose parent is in the trash come last (a restore of T-026 can leave them so).
    for (const rest of subtasks.values()) ordered.push(...rest);
    const body: TaskListResponse = { tasks: ordered.map(toTask) };
    return c.json(body);
  });

  app.get(`${P}/tasks/:taskId`, (c) => {
    const row = requireTask(c.get('workspace').db, c.req.param('taskId'));
    return written(c, row);
  });

  app.post(`${P}/tasks`, async (c) => {
    const request = await parseBody(c, CreateTaskRequest);
    const db = c.get('workspace').db;
    let containerId: string;
    const parentTaskId = request.parentTaskId ?? null;
    if (parentTaskId !== null) {
      // UC25: one level deep, in the container of the parent.
      const parent = requireTask(db, parentTaskId);
      if (parent.deletedAt !== null) throw new ApiError('deleted', 'the parent task is in the trash');
      if (parent.parentTaskId) throw new ApiError('subtask-depth', 'a subtask cannot have subtasks');
      if (request.containerId !== undefined && request.containerId !== parent.containerId) {
        throw new ApiError('subtask-container', 'a subtask is always in the container of its parent');
      }
      containerId = parent.containerId;
    } else {
      containerId = request.containerId as string;
    }
    containerId = requireTargetContainer(db, containerId);
    // T-015: the note, log entry or journal page a task came from ("turn this line into a task").
    // T-017: or the meeting an action item came from (spec UC31), while the feature `meetings` is on.
    if (request.sourceRef) {
      const meeting = getEntity(db, meetingEntity, request.sourceRef);
      if (meeting) requireMeetingsFeature(db);
      const source = meeting ?? getEntity(db, noteEntity, request.sourceRef);
      if (!source) throw new ApiError('not-found', 'sourceRef names no note or meeting of this workspace');
      if (source.deletedAt !== null) throw new ApiError('deleted', 'the note or meeting of sourceRef is in the trash');
    }
    const ctx = writeContext(c);
    // T-014: the owner is "me" unless the request names one (or none); waiting on someone makes it waiting.
    const waiting = waitingAfter(ctx, null, request.status, request.waitingOn);
    const status = waiting.status;
    const ownerPersonId = request.ownerPersonId === undefined ? mePersonId(db, ctx.userId) : request.ownerPersonId === null ? null : requireLivePerson(db, request.ownerPersonId);
    // T-013: the site fields belong to the feature `sites`; left out, the task takes the default site (UC32).
    if (request.siteId !== undefined || request.needsPresence !== undefined) requireSitesFeature(db);
    const siteId = request.siteId === undefined ? defaultSiteFor(db, containerId, parentTaskId) : requireAssignableSite(db, request.siteId);
    const row = writeBatch(ctx, () => {
      const siblings = liveSiblings(db, containerId, parentTaskId);
      const rank = placeAt(ctx, siblings, indexAfter(siblings, request.afterId));
      // T-015: the text is stored with its links (spec § 9); a link to nothing becomes text.
      const bodyMd = bodyToStore(db, request.bodyMd);
      const created = createEntity(ctx, taskEntity, {
        containerId,
        parentTaskId,
        rank,
        title: request.title,
        bodyMd: bodyMd ?? null,
        status,
        priority: request.priority ?? null,
        dueDate: request.dueDate ?? null,
        startDate: request.startDate ?? null,
        doneAt: status === 'done' ? toUtcTimestamp(ctx.clock.now()) : null,
        sourceRef: request.sourceRef ?? null,
        ownerPersonId,
        waitingPersonId: waiting.waitingPersonId,
        waitingOrganizationId: waiting.waitingOrganizationId,
        waitingSince: waiting.waitingSince,
        siteId,
        needsPresence: request.needsPresence ? 1 : 0,
      }).row;
      if (bodyMd) syncLinks(ctx, 'task', created.id, bodyMd);
      return created;
    });
    return written(c, row, 201);
  });

  app.patch(`${P}/tasks/:taskId`, async (c) => {
    const { expectedVersion, merge, openSubtasks, waitingOn, ownerPersonId, siteId, needsPresence, ...patch } = await parseBody(c, UpdateTaskRequest);
    const db = c.get('workspace').db;
    const row = requireTask(db, c.req.param('taskId'));
    const ctx = writeContext(c);
    // T-013: the site fields belong to the feature `sites`; an archived site stays only on the tasks that have it.
    if (siteId !== undefined || needsPresence !== undefined) requireSitesFeature(db);
    const site = siteId === undefined ? undefined : requireAssignableSite(db, siteId, row.siteId ?? null);
    // T-014: the status and who the task waits on are decided together; the owner stays unless given.
    const changesWaiting = patch.status !== undefined || waitingOn !== undefined;
    const waiting = changesWaiting ? waitingAfter(ctx, { ...row, waitingPersonId: row.waitingPersonId ?? null, waitingOrganizationId: row.waitingOrganizationId ?? null, waitingSince: row.waitingSince ?? null }, patch.status, waitingOn) : undefined;
    const status = waiting?.status;
    const owner = ownerPersonId === undefined || ownerPersonId === row.ownerPersonId ? undefined : ownerPersonId === null ? null : requireLivePerson(db, ownerPersonId);
    const completing = status === 'done' && row.status !== 'done';
    const open = completing && row.parentTaskId === null && row.deletedAt === null ? liveSubtasks(db, row.id).filter((s) => OPEN_TASK_STATUSES.includes(s.status)) : [];
    // UC25: completing a parent with open subtasks asks: complete all, or leave them open.
    if (open.length > 0 && openSubtasks === undefined) {
      throw new ApiError('open-subtasks', `the task has ${open.length} open subtask(s); give openSubtasks: complete or keep`);
    }
    const updated = writeBatch(ctx, () => {
      const bodyMd = bodyToStore(db, patch.bodyMd);
      const result = updateEntity(
        ctx,
        taskEntity,
        row.id,
        withoutUndefined({
          title: patch.title,
          bodyMd,
          status,
          priority: patch.priority,
          dueDate: patch.dueDate,
          startDate: patch.startDate,
          doneAt: doneAtFor(ctx, row.status, status),
          ownerPersonId: owner,
          waitingPersonId: waiting?.waitingPersonId,
          waitingOrganizationId: waiting?.waitingOrganizationId,
          waitingSince: waiting?.waitingSince,
          siteId: site,
          needsPresence: needsPresence === undefined ? undefined : needsPresence ? 1 : 0,
        }),
        { expectedVersion, merge: merge ?? false },
      );
      if (bodyMd !== undefined && result.changed) syncLinks(ctx, 'task', row.id, bodyMd ?? '');
      if (openSubtasks === 'complete') {
        for (const s of open) {
          updateEntity(
            ctx,
            taskEntity,
            s.id,
            { status: 'done', doneAt: doneAtFor(ctx, s.status, 'done'), waitingPersonId: null, waitingOrganizationId: null, waitingSince: null },
            { expectedVersion: s.version, merge: false },
          );
        }
      }
      return result.row;
    });
    return written(c, updated);
  });

  app.post(`${P}/tasks/:taskId/move`, async (c) => {
    const request = await parseBody(c, MoveTaskRequest);
    const db = c.get('workspace').db;
    const row = requireTask(db, c.req.param('taskId'));
    if (row.deletedAt !== null) throw new ApiError('deleted', 'the task is in the trash; restore it first');
    const target = request.containerId ?? row.containerId;
    const changesContainer = target !== row.containerId;
    if (changesContainer) {
      // UC25: a subtask always lives in the container of its parent.
      if (row.parentTaskId) throw new ApiError('subtask-container', 'a subtask cannot leave the container of its parent; move the parent');
      requireTargetContainer(db, target);
    }
    const parentTaskId = row.parentTaskId ?? null;
    const ctx = writeContext(c);
    const updated = writeBatch(ctx, () => {
      const siblings = liveSiblings(db, target, parentTaskId).filter((s) => s.id !== row.id);
      const keepPlace = !changesContainer && request.afterId === undefined;
      const rank = keepPlace ? row.rank : placeAt(ctx, siblings, indexAfter(siblings, request.afterId));
      const result = updateEntity(ctx, taskEntity, row.id, { containerId: target, rank }, { expectedVersion: request.expectedVersion, merge: false });
      // The subtasks go with their parent and keep their order.
      if (changesContainer) {
        for (const s of liveSubtasks(db, row.id)) {
          updateEntity(ctx, taskEntity, s.id, { containerId: target }, { expectedVersion: s.version, merge: false });
        }
      }
      return result.row;
    });
    return written(c, updated);
  });

  app.delete(`${P}/tasks/:taskId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeleteTaskRequest);
    const db = c.get('workspace').db;
    const row = requireTask(db, c.req.param('taskId'));
    // UC25: deleting a parent moves its subtasks to the trash with it, in the same batch; each names
    // the parent as the cause, so restoring the parent brings them back (T-026).
    trashItem(writeContext(c), { entity: 'task', id: row.id }, expectedVersion);
    return written(c, requireTask(db, row.id));
  });
}
