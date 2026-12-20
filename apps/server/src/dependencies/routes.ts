// Task dependencies (task T-022; spec § 5 `TaskDependency`, § 7 "Next 5", "Unblock"). The optional
// feature `task-dependencies`: every route is registered with `featureRoutes`, so it answers 403
// `feature-disabled` while the feature is off, and switching it off keeps every row. Every write goes
// through the write path with the request's `writeContext` (audit row, version check, change event
// `task_dependency`). The contract and the list of routes are in packages/schema/src/dependency-api.ts;
// the rules (blocked, now unblocked, cycles) are the pure functions of core/dependencies.ts.
import {
  closesCycle,
  CreateDependencyRequest,
  DeleteDependencyRequest,
  type DependencyEdge,
  type DependencyResponse,
  type DependencyState,
  dependencyStates,
  type DependencyStatesResponse,
  type DependencyTask,
  type DependencyWithTask,
  type FeatureKey,
  type TaskDependenciesResponse,
  type TaskDependency,
} from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { createEntity, deleteEntity, type EntityRow, getEntity, restoreEntity, taskDependencyEntity, taskEntity, writeBatch } from '../entities/index.ts';
import { toTask } from '../tasks/routes.ts';
import { registerFeatureRowCounter } from '../workspaces/feature-rows.ts';
import { featureRoutes } from '../workspaces/features.ts';
import { writeContext } from '../workspaces/routing.ts';
import { enabledFeatures } from '../workspaces/settings.ts';

type DependencyRow = EntityRow<typeof taskDependencyEntity.table>;

export function toDependency(row: DependencyRow): TaskDependency {
  return {
    id: row.id,
    taskId: row.taskId,
    blockerTaskId: row.blockerTaskId,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
  };
}

/** Every live dependency row: the edges of the cycle check (whatever the state of their tasks). */
export function liveEdges(db: Db): DependencyEdge[] {
  return db.prepare('SELECT task_id AS taskId, blocker_task_id AS blockerTaskId FROM task_dependency WHERE deleted_at IS NULL ORDER BY id').all() as DependencyEdge[];
}

/**
 * The state of every task that has one: one query for the live dependencies and the status and trash
 * state of the tasks they name. A task of a project or area in the trash counts as in the trash.
 * Empty while the feature `task-dependencies` is off (spec § 3.1: a disabled feature changes nothing);
 * `features` saves the read of the settings when the caller has them.
 */
export function readDependencyStates(db: Db, features: readonly FeatureKey[] = enabledFeatures(db)): Map<string, DependencyState> {
  if (!features.includes('task-dependencies')) return new Map();
  const rows = db
    .prepare(
      `SELECT d.task_id AS taskId, d.blocker_task_id AS blockerTaskId,
              t.status AS taskStatus, (t.deleted_at IS NULL AND tc.deleted_at IS NULL) AS taskLive,
              b.status AS blockerStatus, (b.deleted_at IS NULL AND bc.deleted_at IS NULL) AS blockerLive
       FROM task_dependency d
       JOIN task t ON t.id = d.task_id JOIN container tc ON tc.id = t.container_id
       JOIN task b ON b.id = d.blocker_task_id JOIN container bc ON bc.id = b.container_id
       WHERE d.deleted_at IS NULL ORDER BY d.id`,
    )
    .all() as { taskId: string; blockerTaskId: string; taskStatus: DependencyTask['status']; taskLive: number; blockerStatus: DependencyTask['status']; blockerLive: number }[];
  const tasks = new Map<string, DependencyTask>();
  for (const r of rows) {
    tasks.set(r.taskId, { status: r.taskStatus, live: r.taskLive === 1 });
    tasks.set(r.blockerTaskId, { status: r.blockerStatus, live: r.blockerLive === 1 });
  }
  return dependencyStates(rows, tasks);
}

function requireTask(db: Db, id: string, what: string) {
  const row = getEntity(db, taskEntity, id);
  if (!row) throw new ApiError('not-found', `no such ${what} in this workspace`);
  return row;
}

function pairRow(db: Db, taskId: string, blockerTaskId: string): DependencyRow | undefined {
  const id = db.prepare('SELECT id FROM task_dependency WHERE task_id = ? AND blocker_task_id = ?').pluck().get(taskId, blockerTaskId) as string | undefined;
  return id ? getEntity(db, taskDependencyEntity, id) : undefined;
}

function withTasks(db: Db, rows: DependencyRow[], other: (row: DependencyRow) => string): DependencyWithTask[] {
  return rows.flatMap((row) => {
    const task = getEntity(db, taskEntity, other(row));
    return task ? [{ dependency: toDependency(row), task: toTask(task) }] : [];
  });
}

function liveRows(db: Db, column: 'task_id' | 'blocker_task_id', taskId: string): DependencyRow[] {
  const ids = db.prepare(`SELECT id FROM task_dependency WHERE ${column} = ? AND deleted_at IS NULL ORDER BY created_at, id`).pluck().all(taskId) as string[];
  return ids.flatMap((id) => getEntity(db, taskDependencyEntity, id) ?? []);
}

export function registerDependencyRoutes(app: Hono): void {
  // The "switch off" question of spec § 3.1 counts the live dependencies (T-033).
  registerFeatureRowCounter('task-dependencies', 'task_dependency', (db) => db.prepare('SELECT count(*) FROM task_dependency WHERE deleted_at IS NULL').pluck().get() as number);

  featureRoutes(app, 'task-dependencies', (r) => {
    r.get('/tasks/:taskId', (c) => {
      const db = c.get('workspace').db;
      const taskId = requireTask(db, c.req.param('taskId'), 'task').id;
      const body: TaskDependenciesResponse = {
        state: readDependencyStates(db).get(taskId) ?? null,
        blockers: withTasks(db, liveRows(db, 'task_id', taskId), (row) => row.blockerTaskId),
        blocking: withTasks(db, liveRows(db, 'blocker_task_id', taskId), (row) => row.taskId),
      };
      return c.json(body);
    });

    r.get('/states', (c) => {
      const db = c.get('workspace').db;
      const containerId = c.req.query('containerId');
      const states = readDependencyStates(db);
      const inContainer = containerId ? new Set(db.prepare('SELECT id FROM task WHERE container_id = ?').pluck().all(containerId) as string[]) : null;
      const body: DependencyStatesResponse = { states: Object.fromEntries([...states].filter(([id]) => inContainer === null || inContainer.has(id))) };
      return c.json(body);
    });

    r.post('/dependencies', async (c) => {
      const request = await parseBody(c, CreateDependencyRequest);
      const db = c.get('workspace').db;
      for (const [id, what] of [
        [request.taskId, 'task'],
        [request.blockerTaskId, 'blocking task'],
      ] as const) {
        if (requireTask(db, id, what).deletedAt !== null) throw new ApiError('deleted', `the ${what} is in the trash`);
      }
      const existing = pairRow(db, request.taskId, request.blockerTaskId);
      if (existing && existing.deletedAt === null) return c.json({ dependency: toDependency(existing) } satisfies DependencyResponse);
      // Spec § 7: a cycle would hide its tasks from Next 5 for ever; it is refused.
      if (closesCycle(liveEdges(db), request.taskId, request.blockerTaskId)) {
        throw new ApiError('dependency-cycle', 'the task already blocks this task, directly or through others');
      }
      const ctx = writeContext(c);
      const row = writeBatch(ctx, () =>
        existing
          ? restoreEntity(ctx, taskDependencyEntity, existing.id, { expectedVersion: existing.version }).row
          : createEntity(ctx, taskDependencyEntity, { taskId: request.taskId, blockerTaskId: request.blockerTaskId }).row,
      );
      return c.json({ dependency: toDependency(row) } satisfies DependencyResponse, existing ? 200 : 201);
    });

    r.delete('/dependencies/:dependencyId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteDependencyRequest);
      const db = c.get('workspace').db;
      const row = getEntity(db, taskDependencyEntity, c.req.param('dependencyId'));
      if (!row) throw new ApiError('not-found', 'no such dependency in this workspace');
      const ctx = writeContext(c);
      const removed = writeBatch(ctx, () => deleteEntity(ctx, taskDependencyEntity, row.id, { expectedVersion }).row);
      return c.json({ dependency: toDependency(removed) } satisfies DependencyResponse);
    });
  });
}
