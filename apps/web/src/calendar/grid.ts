// The date logic of the calendar (task T-030; spec UC21, § 6.2 "the week starts on Monday and
// ISO week numbers are shown"). Pure functions on calendar dates `YYYY-MM-DD` of @valmu/schema,
// which compute with UTC midnights: nothing here reads the browser's or the process's time zone,
// so a daylight-saving change cannot add or drop a day. "Today" is the date of an injected instant
// in the workspace time zone (spec § 3.3).
import { addDays, type CalendarDate, calendarDate, calendarDateIn, isoWeek, isoWeekday, type Task } from '@valmu/schema';

export const CALENDAR_VIEWS = ['month', 'week'] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

/** How the keyboard moves the selected day: by a day, a week (7 days) or a month. */
export type CalendarMove = 'prevDay' | 'nextDay' | 'prevWeek' | 'nextWeek' | 'prevMonth' | 'nextMonth';

/** "Today" for the workspace: the date of `now` (the injected clock) in the workspace time zone. */
export function calendarToday(now: Date, timeZone: string): CalendarDate {
  return calendarDateIn(now, timeZone);
}

/** The Monday of the ISO week of `date`. */
export function startOfIsoWeek(date: CalendarDate): CalendarDate {
  return addDays(date, 1 - isoWeekday(date));
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function parts(date: CalendarDate): { year: number; month: number; day: number } {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The first day of the month of `date`. */
export function startOfMonth(date: CalendarDate): CalendarDate {
  return calendarDate(`${date.slice(0, 7)}-01`);
}

/** `date` moved by whole months; the day is kept, or the last day of a shorter month (31 Jan + 1 = 28 Feb). */
export function addMonths(date: CalendarDate, months: number): CalendarDate {
  const { year, month, day } = parts(date);
  const index = year * 12 + (month - 1) + months;
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  return calendarDate(`${pad(y, 4)}-${pad(m)}-${pad(Math.min(day, daysInMonth(y, m)))}`);
}

/** The ISO year and month number of `date`. */
export function monthOf(date: CalendarDate): { year: number; month: number } {
  const { year, month } = parts(date);
  return { year, month };
}

export interface CalendarWeek {
  /** ISO 8601 week-numbering year and week 1–53. */
  year: number;
  week: number;
  /** Monday to Sunday. */
  days: CalendarDate[];
}

function weekFrom(monday: CalendarDate): CalendarWeek {
  const { year, week } = isoWeek(monday);
  return { year, week, days: Array.from({ length: 7 }, (_, i) => addDays(monday, i)) };
}

/** The week of `date`, Monday to Sunday, with its ISO week number. */
export function weekOf(date: CalendarDate): CalendarWeek {
  return weekFrom(startOfIsoWeek(date));
}

/**
 * The weeks of the month of `date`: every ISO week, Monday to Sunday, that has at least one day of
 * the month (four to six weeks). The first and last week show days of the neighbouring months.
 */
export function monthWeeks(date: CalendarDate): CalendarWeek[] {
  const first = startOfMonth(date);
  const last = addDays(addMonths(first, 1), -1);
  const weeks: CalendarWeek[] = [];
  for (let monday = startOfIsoWeek(first); monday <= last; monday = addDays(monday, 7)) weeks.push(weekFrom(monday));
  return weeks;
}

/** The weeks a view shows around the selected day. */
export function visibleWeeks(view: CalendarView, selected: CalendarDate): CalendarWeek[] {
  return view === 'month' ? monthWeeks(selected) : [weekOf(selected)];
}

/** The first and last day a view shows: the range of the calendar query. */
export function visibleRange(view: CalendarView, selected: CalendarDate): { from: CalendarDate; to: CalendarDate } {
  const weeks = visibleWeeks(view, selected);
  const from = weeks[0]?.days[0] ?? selected;
  const to = weeks.at(-1)?.days[6] ?? selected;
  return { from, to };
}

/** The selected day after a keyboard move or a "previous" / "next" button. */
export function moveSelected(selected: CalendarDate, move: CalendarMove): CalendarDate {
  switch (move) {
    case 'prevDay':
      return addDays(selected, -1);
    case 'nextDay':
      return addDays(selected, 1);
    case 'prevWeek':
      return addDays(selected, -7);
    case 'nextWeek':
      return addDays(selected, 7);
    case 'prevMonth':
      return addMonths(selected, -1);
    case 'nextMonth':
      return addMonths(selected, 1);
  }
}

/** "Previous" and "next" of a view: a month in the month view, a week in the week view. */
export function stepView(view: CalendarView, selected: CalendarDate, direction: -1 | 1): CalendarDate {
  if (view === 'month') return moveSelected(selected, direction === 1 ? 'nextMonth' : 'prevMonth');
  return moveSelected(selected, direction === 1 ? 'nextWeek' : 'prevWeek');
}

/** The tasks of each due date, keeping the order of the list (the server's order). Tasks without a due date are left out. */
export function tasksByDate(tasks: readonly Task[]): Map<string, Task[]> {
  const out = new Map<string, Task[]>();
  for (const task of tasks) {
    if (task.dueDate === null || task.deletedAt !== null) continue;
    out.set(task.dueDate, [...(out.get(task.dueDate) ?? []), task]);
  }
  return out;
}
