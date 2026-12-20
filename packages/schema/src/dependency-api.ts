// The HTTP contract of task dependencies (task T-022; spec § 5 `TaskDependency`, § 7 "Next 5",
// "Unblock"), shared by the server, the client and the tests. The optional feature
// `task-dependencies`: every route is under `/api/w/:workspaceId/task-dependencies` and answers 403
// `feature-disabled` while the feature is off; switching it off keeps every row.
//
// | Route | What it does |
// |---|---|
// | `GET task-dependencies/tasks/:taskId` | The task's state, its blockers and the tasks it blocks (`TaskDependenciesResponse`) |
// | `GET task-dependencies/states?containerId=` | The state of every task of a container that has one (`DependencyStatesResponse`); without `containerId`, of every task |
// | `POST task-dependencies/dependencies` | `{ taskId, blockerTaskId }`: the blocker blocks the task (201); a removed dependency of the pair comes back (200). 409 `dependency-cycle` when it would close a cycle |
// | `DELETE task-dependencies/dependencies/:dependencyId` | `{ expectedVersion }`: removes it (to the trash, never listed) |
import { z } from 'zod';
import { EntityId } from './container-api.ts';
import { Task } from './task-api.ts';

/** A dependency: `blockerTaskId` blocks `taskId`. */
export const TaskDependency = z.object({
  id: EntityId,
  taskId: EntityId,
  blockerTaskId: EntityId,
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Set when the dependency was removed. */
  deletedAt: z.string().nullable(),
});
export type TaskDependency = z.infer<typeof TaskDependency>;

/** `blocked`: an open blocker; `unblocked`: every blocker resolved and the task not started ("now unblocked"). */
export const DEPENDENCY_STATES = ['blocked', 'unblocked'] as const;
export const DependencyStateSchema = z.enum(DEPENDENCY_STATES);

/** One dependency with the other task (a blocker, or a task blocked); the other task may be in the trash. */
export const DependencyWithTask = z.object({ dependency: TaskDependency, task: Task });
export type DependencyWithTask = z.infer<typeof DependencyWithTask>;

/** `GET task-dependencies/tasks/:taskId`: the live dependencies of the task, in creation order. */
export const TaskDependenciesResponse = z.object({
  state: DependencyStateSchema.nullable(),
  /** The tasks that block this one. */
  blockers: z.array(DependencyWithTask),
  /** The tasks this one blocks. */
  blocking: z.array(DependencyWithTask),
});
export type TaskDependenciesResponse = z.infer<typeof TaskDependenciesResponse>;

/** `GET task-dependencies/states`: task ID → state, for the tasks that have one. */
export const DependencyStatesResponse = z.object({ states: z.record(z.string(), DependencyStateSchema) });
export type DependencyStatesResponse = z.infer<typeof DependencyStatesResponse>;

export const CreateDependencyRequest = z
  .strictObject({ taskId: EntityId, blockerTaskId: EntityId })
  .refine((r) => r.taskId !== r.blockerTaskId, 'a task cannot block itself');
export type CreateDependencyRequest = z.infer<typeof CreateDependencyRequest>;

export const DeleteDependencyRequest = z.strictObject({ expectedVersion: z.number().int().positive() });
export type DeleteDependencyRequest = z.infer<typeof DeleteDependencyRequest>;

/** The answer of every write. */
export const DependencyResponse = z.object({ dependency: TaskDependency });
export type DependencyResponse = z.infer<typeof DependencyResponse>;
