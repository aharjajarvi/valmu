// The HTTP contract of tasks (task T-011; spec § 5 `Task`, UC25, § 6 Task editor), shared by the
// server, the client and the tests. Every route is under `/api/w/:workspaceId/`; the task file
// docs/tasks/T-011.md lists them.
import { z } from 'zod';
import { CalendarDateSchema } from './core/dates.ts';
import { RANK_PATTERN } from './core/rank.ts';
import { EntityId } from './container-api.ts';

/** `task.status` (spec § 5). */
export const TASK_STATUSES = ['todo', 'doing', 'waiting', 'done', 'dropped'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
/** The statuses of a task that is still to be done: it counts as open for its parent's progress and completion. */
export const OPEN_TASK_STATUSES: readonly TaskStatus[] = ['todo', 'doing', 'waiting'];
/** Priority 1 (highest), 2 or 3 (spec § 5); a task may have none. */
export const TASK_PRIORITIES = [1, 2, 3] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const TASK_TITLE_MAX = 500;
export const TASK_BODY_MAX = 1_000_000;

/** A title: one line, trimmed, 1 to 500 characters, no control characters. */
export const TaskTitle = z
  .string()
  .trim()
  .min(1)
  .max(TASK_TITLE_MAX)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters, line breaks included
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'a title is one line without control characters');

/** The Markdown text of a task; an empty text is stored as null. */
export const TaskBody = z.string().max(TASK_BODY_MAX);

export const TaskPriorityValue = z.union([z.literal(1), z.literal(2), z.literal(3)]);

/** A task as the API returns it. */
export const Task = z.object({
  id: EntityId,
  /** The project, area or Inbox; a subtask always has the container of its parent (UC25). */
  containerId: EntityId,
  /** Set for a subtask (one level deep). */
  parentTaskId: EntityId.nullable(),
  /** Manual order among the siblings (the top-level tasks of the container, or the subtasks of one parent). */
  rank: z.string().regex(RANK_PATTERN),
  title: z.string(),
  bodyMd: z.string().nullable(),
  status: z.enum(TASK_STATUSES),
  priority: TaskPriorityValue.nullable(),
  dueDate: z.string().nullable(),
  startDate: z.string().nullable(),
  /** UTC timestamp of the completion; set exactly while the status is `done`. */
  doneAt: z.string().nullable(),
  /** The note, log entry or meeting the task came from (spec § 5). */
  sourceRef: z.string().nullable(),
  /** The person who owns the task (T-014); null for none. A new task gets "me" unless the request says otherwise. */
  ownerPersonId: z.string().nullable(),
  /** Who a `waiting` task waits on (spec § 5 `WaitingOn`): a person or an organization, or neither. */
  waitingPersonId: z.string().nullable(),
  waitingOrganizationId: z.string().nullable(),
  /** UTC timestamp since the task waits; set exactly while the status is `waiting`. */
  waitingSince: z.string().nullable(),
  /** The one site of the task (T-013, spec UC32); null for none. Shown only while the feature `sites` is on. */
  siteId: z.string().nullable(),
  /** "Needs presence at site" (spec UC6): the task can only be done there. */
  needsPresence: z.boolean(),
  /** T-022: the recurring template the task was created from, and the date of its occurrence; null for an ordinary task. */
  recurringTemplateId: z.string().nullable(),
  occurrenceDate: z.string().nullable(),
  /** Optimistic-lock version; send it back as `expectedVersion`. */
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Set when the task is in the trash. */
  deletedAt: z.string().nullable(),
});
export type Task = z.infer<typeof Task>;

/**
 * `GET /api/w/:id/tasks?containerId=<id>`: the live tasks of one container in tree order: the
 * top-level tasks by manual order, each followed by its live subtasks by manual order.
 */
export const TaskListResponse = z.object({ tasks: z.array(Task) });
export type TaskListResponse = z.infer<typeof TaskListResponse>;

/** `GET /api/w/:id/tasks/:taskId` (also a task in the trash), and the answer of every write. */
export const TaskResponse = z.object({ task: Task });
export type TaskResponse = z.infer<typeof TaskResponse>;

const ExpectedVersion = z.number().int().positive();

/**
 * Who a task waits on (spec § 5 `WaitingOn`, T-014): one person or one organization. Setting it
 * makes the task `waiting`; the owner of the task stays as it is (C3).
 */
export const WaitingOn = z.union([z.strictObject({ personId: EntityId }), z.strictObject({ organizationId: EntityId })]);
export type WaitingOn = z.infer<typeof WaitingOn>;

/** `afterId`: placed right after this sibling; `null` first; left out, last. */
const AfterId = EntityId.nullable().optional();

/**
 * `POST /api/w/:id/tasks`: a new task in `containerId`, or a subtask of `parentTaskId` (it takes
 * the parent's container). Placed last among its siblings unless `afterId` says otherwise.
 */
export const CreateTaskRequest = z
  .strictObject({
    containerId: EntityId.optional(),
    parentTaskId: EntityId.nullable().optional(),
    title: TaskTitle,
    bodyMd: TaskBody.nullable().optional(),
    status: z.enum(TASK_STATUSES).optional(),
    priority: TaskPriorityValue.nullable().optional(),
    dueDate: CalendarDateSchema.nullable().optional(),
    startDate: CalendarDateSchema.nullable().optional(),
    sourceRef: z.string().min(1).max(200).nullable().optional(),
    /** Left out: "me", the person of the current user (null when there is none). */
    ownerPersonId: EntityId.nullable().optional(),
    waitingOn: WaitingOn.nullable().optional(),
    /**
     * T-013: the site; left out, the default site of the project (a subtask: its parent's site).
     * `null`: no site. Only while the feature `sites` is on; an archived site is refused.
     */
    siteId: EntityId.nullable().optional(),
    needsPresence: z.boolean().optional(),
    afterId: AfterId,
  })
  .refine((r) => r.containerId !== undefined || (r.parentTaskId ?? null) !== null, 'give containerId or parentTaskId')
  .refine((r) => !r.waitingOn || r.status === undefined || r.status === 'waiting', 'a task that waits on someone has the status waiting');
export type CreateTaskRequest = z.infer<typeof CreateTaskRequest>;

/** What happens to the open subtasks when their parent is completed (UC25: "complete all, or leave them open"). */
export const OPEN_SUBTASK_CHOICES = ['complete', 'keep'] as const;
export type OpenSubtaskChoice = (typeof OPEN_SUBTASK_CHOICES)[number];

/**
 * `PATCH /api/w/:id/tasks/:taskId`. `null` clears an optional value. `merge: true` is an autosave
 * edit that may merge into the previous version (UC23); a one-click change and the first save after
 * the editor opened send `false` (the default). Completing a parent that has open subtasks needs
 * `openSubtasks`; without it the answer is 409 `open-subtasks` and nothing changes.
 */
export const UpdateTaskRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    merge: z.boolean().optional(),
    title: TaskTitle.optional(),
    bodyMd: TaskBody.nullable().optional(),
    status: z.enum(TASK_STATUSES).optional(),
    priority: TaskPriorityValue.nullable().optional(),
    dueDate: CalendarDateSchema.nullable().optional(),
    startDate: CalendarDateSchema.nullable().optional(),
    ownerPersonId: EntityId.nullable().optional(),
    /** Sets who the task waits on and makes it `waiting`; `null` clears who, the status stays. */
    waitingOn: WaitingOn.nullable().optional(),
    /** T-013: another site (an archived one is refused unless it is the task's own), or `null` for none. */
    siteId: EntityId.nullable().optional(),
    needsPresence: z.boolean().optional(),
    openSubtasks: z.enum(OPEN_SUBTASK_CHOICES).optional(),
  })
  .refine((r) => Object.keys(r).some((k) => !['expectedVersion', 'merge', 'openSubtasks'].includes(k)), 'give at least one value to change')
  .refine((r) => !r.waitingOn || r.status === undefined || r.status === 'waiting', 'a task that waits on someone has the status waiting');
export type UpdateTaskRequest = z.infer<typeof UpdateTaskRequest>;

/**
 * `POST /api/w/:id/tasks/:taskId/move`: to another container (`containerId`; a top-level task
 * takes its subtasks along, a subtask cannot leave its parent's container), and/or to another
 * place among its siblings (`afterId`; left out: last when the container changes, unchanged
 * otherwise).
 */
export const MoveTaskRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    containerId: EntityId.optional(),
    afterId: AfterId,
  })
  .refine((r) => r.containerId !== undefined || r.afterId !== undefined, 'give containerId or afterId');
export type MoveTaskRequest = z.infer<typeof MoveTaskRequest>;

/** `DELETE /api/w/:id/tasks/:taskId`: to the trash, with its live subtasks. */
export const DeleteTaskRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeleteTaskRequest = z.infer<typeof DeleteTaskRequest>;

/**
 * `GET /api/w/:id/my-tasks` ("my tasks", spec § 5: owner is me and not waiting): the live tasks
 * owned by the current user's person with the status to do or doing, by due date (none last), then
 * priority (none last), then creation. `GET /api/w/:id/waiting-tasks` ("waiting on others": status
 * waiting): every live waiting task, the one waiting longest first. Both answer `TaskListResponse`.
 */
export const TASK_QUERIES = ['my-tasks', 'waiting-tasks'] as const;

/** `GET /api/w/:id/people/:personId/tasks`: the live tasks the person owns, and those that wait on the person. */
export const PersonTasksResponse = z.object({ owned: z.array(Task), waitingOn: z.array(Task) });
export type PersonTasksResponse = z.infer<typeof PersonTasksResponse>;

/** The longest date range of one calendar query, in days, both ends counted (T-030). */
export const CALENDAR_MAX_DAYS = 366;

/**
 * `GET /api/w/:id/calendar/tasks?from=YYYY-MM-DD&to=YYYY-MM-DD` (T-030, UC21): the live tasks
 * whose due date is from `from` to `to`, both included, ordered by due date, then open before
 * done and dropped, then priority (none last), creation and ID. A task in the trash, or in a
 * project or area in the trash, is not listed. A due date is a calendar date: the server's time
 * zone and the workspace time zone do not move it.
 */
export const CalendarTasksResponse = z.object({ from: CalendarDateSchema, to: CalendarDateSchema, tasks: z.array(Task) });
export type CalendarTasksResponse = z.infer<typeof CalendarTasksResponse>;
