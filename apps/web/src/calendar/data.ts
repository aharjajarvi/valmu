// Data of the calendar (task T-030). The tasks of a date range come from
// `GET /api/w/:id/calendar/tasks` with a key of the active workspace (T-033). The key starts with
// `tasks`, so a write of the task editor refetches it at once (`useTaskWrites`), and the change
// events of tasks and of projects and areas refetch it from other tabs (live refresh, spec § 3.3).
import { useQuery } from '@tanstack/react-query';
import { ApiErrorBody, type CalendarDate, CalendarTasksResponse } from '@valmu/schema';
import { apiFetch } from '../api.ts';
import { useNow } from '../capture/data.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspace, useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';
import { calendarToday } from './grid.ts';

/** The change-event entities that can change what the calendar shows. */
export const CALENDAR_ENTITIES = ['task', 'container'] as const;

/** The live tasks of the active workspace due from `from` to `to`, both included. */
export function useCalendarTasks(from: CalendarDate, to: CalendarDate) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'tasks', 'calendar', from, to),
    queryFn: async () => {
      const res = await apiFetch(workspacePath(workspaceId, `/calendar/tasks?from=${from}&to=${to}`));
      const json: unknown = await res.json().catch(() => undefined);
      if (!res.ok) {
        const parsed = ApiErrorBody.safeParse(json);
        throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
      }
      return CalendarTasksResponse.parse(json).tasks;
    },
    placeholderData: (previous) => previous,
  });
  useLiveRefresh(CALENDAR_ENTITIES, () => void query.refetch());
  return { tasks: query.data, isError: query.isError, isPlaceholder: query.isPlaceholderData };
}

/** "Today" in the workspace time zone, from the browser clock (the clock a test fixes), read again every minute. */
export function useCalendarToday(): CalendarDate {
  const now = useNow(60_000);
  return calendarToday(now, useActiveWorkspace().settings.timeZone);
}
