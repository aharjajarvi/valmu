// The calendar (task T-030; spec UC21, § 6 Calendar). The MVP calendar shows the due dates of
// tasks; it has no rows of its own (UC21 "the calendar has no entries of its own"). It is core
// (spec § 3.1 lists "calendar" as always on; only the ICS feed is an optional feature), so the
// route has no feature toggle. Workspace-scoped (`/api/w/:workspaceId/…`, T-007): the workspace
// middleware has checked the membership. The contract is `CalendarTasksResponse` in
// packages/schema/src/task-api.ts.
//
// A due date is a plain calendar date `YYYY-MM-DD` (spec § 3.3): the range is compared as text,
// so neither the server's nor the workspace's time zone can move a task to another day.
import { CALENDAR_MAX_DAYS, type CalendarTasksResponse, daysBetween, parseCalendarDate } from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError } from '../api/errors.ts';
import { getEntity, taskEntity } from '../entities/index.ts';
import { toTask } from '../tasks/routes.ts';
import { WORKSPACE_ROUTE_PREFIX } from '../workspaces/routing.ts';

const P = WORKSPACE_ROUTE_PREFIX;

/** By due date; open tasks before done and dropped ones; priority (none last); creation; ID. */
const CALENDAR_ORDER = "due_date, status IN ('done', 'dropped'), priority IS NULL, priority, created_at, id";

export function registerCalendarRoutes(app: Hono): void {
  app.get(`${P}/calendar/tasks`, (c) => {
    const from = parseCalendarDate(c.req.query('from') ?? '');
    const to = parseCalendarDate(c.req.query('to') ?? '');
    if (from === null || to === null) throw new ApiError('invalid-input', 'give from and to as calendar dates YYYY-MM-DD');
    const days = daysBetween(from, to) + 1;
    if (days < 1) throw new ApiError('invalid-input', 'from must not be after to');
    if (days > CALENDAR_MAX_DAYS) throw new ApiError('invalid-input', `the range is at most ${CALENDAR_MAX_DAYS} days`);
    const db = c.get('workspace').db;
    // Live tasks only; a task whose project or area is in the trash is not shown either (UC28).
    const ids = db
      .prepare(
        `SELECT id FROM task
         WHERE deleted_at IS NULL AND due_date >= ? AND due_date <= ?
           AND container_id IN (SELECT id FROM container WHERE deleted_at IS NULL)
         ORDER BY ${CALENDAR_ORDER}`,
      )
      .pluck()
      .all(from, to) as string[];
    const tasks = ids.flatMap((id) => {
      const row = getEntity(db, taskEntity, id);
      return row ? [toTask(row)] : [];
    });
    const body: CalendarTasksResponse = { from, to, tasks };
    return c.json(body);
  });
}
