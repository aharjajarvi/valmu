// The HTTP contract of quick capture and of the command palette's task search (task T-012; spec
// UC1, UC32, § 6 "Capture line", "Command palette"), shared by the server, the client and the tests.
// Every route is under `/api/w/:workspaceId/`; the task file docs/tasks/T-012.md lists them.
import { z } from 'zod';
import { CalendarDateSchema, UtcTimestamp } from './core/dates.ts';
import { EntityId } from './container-api.ts';
import { Task, TaskPriorityValue, WaitingOn } from './task-api.ts';

/** The longest capture line the server parses. */
export const CAPTURE_LINE_MAX = 2000;
/** The most lines one capture request (a multi-line paste) may create. */
export const CAPTURE_LINES_MAX = 200;

/** `CaptureFields` of the parser (packages/schema/src/core/capture.ts): the task the chips show. */
export const CaptureFieldsSchema = z.strictObject({
  containerId: EntityId,
  title: z.string(),
  priority: TaskPriorityValue.nullable(),
  dueDate: CalendarDateSchema.nullable(),
  /** Null: the line names no owner; the task gets "me" (T-014). */
  owner: EntityId.nullable(),
  waitingOn: WaitingOn.nullable(),
  /** T-013: the site of the task; left out is read as null (no site). */
  siteId: EntityId.nullable().optional(),
  /** T-019: the tags of the `%` tokens, each once; left out is read as none. */
  tagIds: z.array(EntityId).max(50).optional(),
});

/** What the user chose for an ambiguous token (`CaptureChoices` of the parser). */
export const CaptureChoicesSchema = z.strictObject({
  project: EntityId.optional(),
  owner: EntityId.optional(),
  waiting: WaitingOn.optional(),
  /** T-013: the site picked for an ambiguous `+` token. */
  site: EntityId.optional(),
  /** T-019: the tag picked for an ambiguous `%` token, by the token's value in lower case. */
  tags: z.record(z.string().max(200), EntityId).optional(),
});

/**
 * One line of a capture. `text` is the line without a workspace capture prefix (the client routes a
 * prefixed line to its workspace). `expect` is what the chips showed: the server parses `text`
 * again with the same parser at `now` in the workspace time zone, resolves it against its own
 * data, and refuses with 409 `capture-changed` when the result differs (T-012 C3).
 */
export const CaptureLineRequest = z.strictObject({
  text: z.string().max(CAPTURE_LINE_MAX),
  choices: CaptureChoicesSchema.optional(),
  expect: CaptureFieldsSchema,
});

/**
 * `POST /api/w/:id/capture`: one task per line, all in one transaction, in the order of the lines.
 * `now` is the instant the chips were computed at; `defaultContainerId` the project or area of the
 * open page (spec UC1), or null. A line with an ambiguous or duplicate token or an empty title
 * makes the request fail with 409 `capture-unresolved`, and nothing is created.
 */
export const CaptureRequest = z.strictObject({
  now: UtcTimestamp,
  defaultContainerId: EntityId.nullable(),
  /**
   * T-037 O6: the site of the open site page, or null. A line without a `+` token gets it while it
   * is a live site that is not archived and the feature `sites` is on; otherwise it is ignored.
   */
  defaultSiteId: EntityId.nullable().optional(),
  lines: z.array(CaptureLineRequest).min(1).max(CAPTURE_LINES_MAX),
});
export type CaptureRequest = z.infer<typeof CaptureRequest>;

/** 201: the created tasks, in the order of the lines. */
export const CaptureResponse = z.object({ tasks: z.array(Task) });
export type CaptureResponse = z.infer<typeof CaptureResponse>;

/** `current` of a 409 `capture-unresolved` or `capture-changed`: the server's result of each line. */
export const CaptureRefusal = z.object({
  lines: z.array(z.object({ fields: CaptureFieldsSchema, problems: z.array(z.string()), changed: z.boolean() })),
});
export type CaptureRefusal = z.infer<typeof CaptureRefusal>;

/** The most tasks `GET find-tasks` returns. */
export const FIND_TASKS_LIMIT = 20;

/**
 * `GET /api/w/:id/find-tasks?q=<text>`: live tasks whose title contains `q` (case does not
 * matter), titles that start with it first, then the most recently changed; at most
 * `FIND_TASKS_LIMIT`. For the command palette's "jump to any entity"; not the full-text search of
 * `T-028` (no index, titles only).
 */
export const FindTasksResponse = z.object({ tasks: z.array(Task) });
export type FindTasksResponse = z.infer<typeof FindTasksResponse>;
