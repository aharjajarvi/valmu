// The calendar (task T-030; spec UC21, § 6 Calendar, § 6.1 `g c`, § 6.2). The MVP step: the due
// dates of tasks in a month view and a week view, both with ISO week numbers and the week starting
// on Monday in both languages. Everything on it comes from the tasks; it has no entries of its own.
// A click on a task, or `Enter`, opens the task editor of T-011 in the editor dialog. Not here (v0.2):
// the agenda view, start dates and the other item types, drag to reschedule, capture on a day,
// filters and the `.ics` export.
//
// The state is the selected day and the view; the month or week shown is the one of the selected
// day. "Today" is the date of the browser clock in the workspace time zone (not the browser's), and
// a task is on its due date as stored: neither time zone moves it.
import { type MessageKey, msg } from '@valmu/i18n';
import { type CalendarDate, isoWeekday, type Task } from '@valmu/schema';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useTree } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useEditorDialog } from '../shell/editor-dialog.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { STATUS_SYMBOLS, TASK_STATUS_LABELS } from '../tasks/fields.tsx';
import { useTaskEditor } from '../tasks/TaskEditor.tsx';
import { useCalendarTasks, useCalendarToday } from './data.ts';
import { type CalendarMove, type CalendarView, type CalendarWeek, monthOf, moveSelected, stepView, tasksByDate, visibleRange, visibleWeeks } from './grid.ts';

/** ISO weekdays, Monday first (spec § 6.2), short and long. */
const WEEKDAYS_SHORT: readonly MessageKey[] = [
  msg('calendar.weekday.short.1'),
  msg('calendar.weekday.short.2'),
  msg('calendar.weekday.short.3'),
  msg('calendar.weekday.short.4'),
  msg('calendar.weekday.short.5'),
  msg('calendar.weekday.short.6'),
  msg('calendar.weekday.short.7'),
];
const WEEKDAYS_LONG: readonly MessageKey[] = [
  msg('journal.weekday.1'),
  msg('journal.weekday.2'),
  msg('journal.weekday.3'),
  msg('journal.weekday.4'),
  msg('journal.weekday.5'),
  msg('journal.weekday.6'),
  msg('journal.weekday.7'),
];
const MONTHS: readonly MessageKey[] = [
  msg('calendar.month.1'),
  msg('calendar.month.2'),
  msg('calendar.month.3'),
  msg('calendar.month.4'),
  msg('calendar.month.5'),
  msg('calendar.month.6'),
  msg('calendar.month.7'),
  msg('calendar.month.8'),
  msg('calendar.month.9'),
  msg('calendar.month.10'),
  msg('calendar.month.11'),
  msg('calendar.month.12'),
];
const VIEW_LABELS: Readonly<Record<CalendarView, MessageKey>> = { month: msg('calendar.view.month'), week: msg('calendar.view.week') };

/** Whether the keyboard focus is in the editor dialog: the calendar's keys then belong to the editor. */
function focusInEditor(): boolean {
  return document.activeElement?.closest('[data-testid="editor-dialog"]') != null;
}

/** A calendar date in the UI language's format, formatted in UTC so that no time zone moves it. */
function useCalendarDateLabel(): (date: CalendarDate) => string {
  return useI18n().formatCalendarDate;
}

function DayCell({
  date,
  view,
  tasks,
  today,
  selected,
  outside,
  placeOf,
  cellRef,
  onSelect,
  onOpen,
}: {
  date: CalendarDate;
  view: CalendarView;
  tasks: readonly Task[];
  today: CalendarDate;
  selected: boolean;
  outside: boolean;
  placeOf(task: Task): string;
  cellRef(el: HTMLTableCellElement | null): void;
  onSelect(): void;
  onOpen(task: Task): void;
}) {
  const { t } = useI18n();
  const dateLabel = useCalendarDateLabel();
  const isToday = date === today;
  const day = Number(date.slice(8, 10));
  return (
    <td
      ref={cellRef}
      data-testid="calendar-day"
      data-date={date}
      data-today={isToday}
      data-selected={selected}
      data-outside={outside}
      aria-current={isToday ? 'date' : undefined}
      aria-label={t('calendar.dayLabel', { day: `${t(WEEKDAYS_LONG[isoWeekday(date) - 1] ?? msg('journal.weekday.1'))} ${dateLabel(date)}`, count: tasks.length })}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      onKeyDown={() => undefined}
      className={cn(
        'border border-line p-1 align-top focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
        view === 'month' ? 'h-24' : 'h-64',
        selected ? 'bg-surface-2' : 'bg-surface',
      )}
    >
      <div className="mb-0.5 flex items-center justify-between">
        <span
          data-testid="calendar-day-number"
          className={cn(
            'inline-flex min-w-6 justify-center rounded-full px-1 text-xs',
            isToday ? 'bg-accent font-bold text-on-accent' : outside ? 'text-muted' : 'font-semibold text-fg',
          )}
        >
          {day}
        </span>
      </div>
      <ul className="flex flex-col gap-0.5">
        {tasks.map((task) => {
          const finished = task.status === 'done' || task.status === 'dropped';
          return (
            <li key={task.id} className="flex min-w-0 items-baseline gap-1 text-xs">
              <span aria-hidden="true" className="flex-none text-muted" title={t(TASK_STATUS_LABELS[task.status])}>
                {STATUS_SYMBOLS[task.status]}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <button
                  type="button"
                  data-testid="calendar-task"
                  data-task-id={task.id}
                  data-status={task.status}
                  tabIndex={selected ? 0 : -1}
                  title={task.title}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect();
                    onOpen(task);
                  }}
                  className={cn(
                    'min-w-0 text-left hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                    view === 'month' && 'truncate',
                    finished ? 'text-muted line-through' : 'text-fg',
                    task.priority === 1 && !finished && 'font-semibold',
                  )}
                >
                  {task.title}
                </button>
                {view === 'week' ? (
                  <span data-testid="calendar-task-place" className="truncate text-muted">
                    {placeOf(task)}
                  </span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </td>
  );
}

function CalendarGrid({
  view,
  weeks,
  selected,
  today,
  byDate,
  placeOf,
  cellRef,
  onSelect,
  onOpen,
}: {
  view: CalendarView;
  weeks: readonly CalendarWeek[];
  selected: CalendarDate;
  today: CalendarDate;
  byDate: ReadonlyMap<string, Task[]>;
  placeOf(task: Task): string;
  cellRef(date: CalendarDate, el: HTMLTableCellElement | null): void;
  onSelect(date: CalendarDate): void;
  onOpen(task: Task): void;
}) {
  const { t } = useI18n();
  const dateLabel = useCalendarDateLabel();
  const shownMonth = monthOf(selected);
  const firstWeek = weeks[0];
  return (
    <table aria-labelledby="calendar-title" data-testid="calendar-grid" className="w-full table-fixed border-collapse">
      <thead>
        <tr>
          <th scope="col" className="w-12 px-1 py-1 text-left text-xs font-semibold text-muted">
            {t('calendar.weekColumn')}
          </th>
          {(firstWeek?.days ?? []).map((date, i) => (
            <th key={date} scope="col" data-testid="calendar-weekday" className="px-1 py-1 text-left text-xs font-semibold text-muted">
              {view === 'month' ? t(WEEKDAYS_SHORT[i] ?? msg('calendar.weekday.short.1')) : `${t(WEEKDAYS_SHORT[i] ?? msg('calendar.weekday.short.1'))} ${dateLabel(date)}`}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week) => (
          <tr key={week.days[0]} data-testid="calendar-week" data-week={week.week} data-week-year={week.year}>
            <th scope="row" data-testid="calendar-week-number" aria-label={t('calendar.weekNumber', { week: week.week })} className="px-1 py-1 text-left align-top text-xs font-semibold text-muted">
              {week.week}
            </th>
            {week.days.map((date) => {
              const { year, month } = monthOf(date);
              return (
                <DayCell
                  key={date}
                  date={date}
                  view={view}
                  tasks={byDate.get(date) ?? []}
                  today={today}
                  selected={date === selected}
                  outside={view === 'month' && (year !== shownMonth.year || month !== shownMonth.month)}
                  placeOf={placeOf}
                  cellRef={(el) => cellRef(date, el)}
                  onSelect={() => onSelect(date)}
                  onOpen={onOpen}
                />
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function CalendarScreen() {
  const { t } = useI18n();
  const today = useCalendarToday();
  const [view, setView] = useState<CalendarView>('month');
  const [selected, setSelected] = useState<CalendarDate>(today);
  const weeks = useMemo(() => visibleWeeks(view, selected), [view, selected]);
  const range = useMemo(() => visibleRange(view, selected), [view, selected]);
  const { tasks, isError, isPlaceholder } = useCalendarTasks(range.from, range.to);
  const byDate = useMemo(() => tasksByDate(tasks ?? []), [tasks]);
  const dateLabel = useCalendarDateLabel();
  const { tree } = useTree();
  const editor = useTaskEditor();
  const { close } = useEditorDialog();
  const opened = useRef(false);
  const cells = useRef(new Map<string, HTMLTableCellElement>());

  // The editor closes when the calendar goes away (like the task lists, T-011).
  useEffect(
    () => () => {
      if (opened.current) close();
    },
    [close],
  );

  // A key that moves the selection moves the focus to the new day in the same commit (the layout
  // effect below), before the browser handles the next key. A focus deferred to the next animation
  // frame came after a quick Tab and took the focus back from the day's task to the day (T-018 F1).
  const focusPending = useRef<CalendarDate | null>(null);
  useLayoutEffect(() => {
    const date = focusPending.current;
    if (date === null) return;
    focusPending.current = null;
    cells.current.get(date)?.focus();
  });
  const select = (date: CalendarDate, focus = false) => {
    if (focus && date === selected) cells.current.get(date)?.focus();
    else if (focus) focusPending.current = date;
    setSelected(date);
  };
  // T-053 (`D-093`): the editor dialog steps through the tasks of the task's day.
  const byDateNow = useRef(byDate);
  byDateNow.current = byDate;
  const open = (task: Task) => {
    opened.current = true;
    const day = task.dueDate;
    editor.openEdit(task.id, 'title', { ids: () => (day ? (byDateNow.current.get(day) ?? []).map((x) => x.id) : []) });
  };
  const placeOf = (task: Task): string => {
    if (tree && task.containerId === tree.inbox.id) return t('nav.inbox');
    return tree?.items.find((i) => i.id === task.containerId)?.name ?? '';
  };

  // The keys of the calendar (spec § 6.1 via the shortcut table): not while the editor has the focus.
  const onKey = (handler: () => void) => () => {
    if (!focusInEditor()) handler();
  };
  const move = (m: CalendarMove) => onKey(() => select(moveSelected(selected, m), true));
  useShortcut('calendar.prevDay', move('prevDay'));
  useShortcut('calendar.nextDay', move('nextDay'));
  useShortcut('calendar.prevWeek', move('prevWeek'));
  useShortcut('calendar.nextWeek', move('nextWeek'));
  useShortcut('calendar.prevMonth', move('prevMonth'));
  useShortcut('calendar.nextMonth', move('nextMonth'));
  useShortcut('calendar.today', onKey(() => select(today, true)));
  useShortcut('calendar.monthView', onKey(() => setView('month')));
  useShortcut('calendar.weekView', onKey(() => setView('week')));
  useShortcut(
    'calendar.open',
    onKey(() => {
      const active = document.activeElement;
      // A focused task opens itself; a focused day opens its first task; another focused control keeps its own Enter.
      const focusedTask = active instanceof HTMLElement ? active.closest<HTMLElement>('[data-testid="calendar-task"]') : null;
      const task = focusedTask ? tasks?.find((x) => x.id === focusedTask.dataset['taskId']) : undefined;
      if (task) return open(task);
      const inGrid = active === document.body || active === null || (active instanceof HTMLElement && active.closest('[data-testid="calendar-day"]') !== null);
      if (inGrid) {
        const first = byDate.get(selected)?.[0];
        if (first) open(first);
      } else if (active instanceof HTMLElement) {
        active.click();
      }
    }),
  );

  const { year, month } = monthOf(selected);
  const week = weeks[0];
  const title =
    view === 'month'
      ? t('calendar.monthTitle', { month: t(MONTHS[month - 1] ?? msg('calendar.month.1')), year })
      : t('calendar.weekTitle', { week: week?.week ?? 0, year: week?.year ?? year });
  const step = (direction: -1 | 1) => select(stepView(view, selected, direction));

  return (
    <div
      data-testid="calendar-screen"
      data-view={view}
      data-selected={selected}
      data-today={today}
      data-from={range.from}
      data-to={range.to}
      data-loaded={tasks !== undefined && !isPlaceholder}
      className="flex flex-col gap-3"
    >
      <h1 className="text-xl font-bold">{t('nav.calendar')}</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" data-testid="calendar-prev" aria-label={t(view === 'month' ? 'calendar.shortcut.prevMonth' : 'calendar.shortcut.prevWeek')} onClick={() => step(-1)}>
          ←
        </Button>
        <h2 id="calendar-title" data-testid="calendar-title" className="min-w-48 text-center text-base font-semibold">
          {title}
        </h2>
        <Button size="sm" data-testid="calendar-next" aria-label={t(view === 'month' ? 'calendar.shortcut.nextMonth' : 'calendar.shortcut.nextWeek')} onClick={() => step(1)}>
          →
        </Button>
        <Button size="sm" data-testid="calendar-today" onClick={() => select(today)}>
          {t('calendar.today')}
        </Button>
        {view === 'week' && week ? (
          <span data-testid="calendar-week-range" className="text-[13px] text-muted">
            {t('calendar.weekRange', { from: dateLabel(week.days[0] ?? selected), to: dateLabel(week.days[6] ?? selected) })}
          </span>
        ) : null}
        <fieldset className="ml-auto flex gap-1 border-0 p-0" aria-label={t('calendar.view.label')}>
          {(['month', 'week'] as const).map((v) => (
            <Button key={v} size="sm" variant={v === view ? 'primary' : 'secondary'} data-testid={`calendar-view-${v}`} aria-pressed={v === view} onClick={() => setView(v)}>
              {t(VIEW_LABELS[v])}
            </Button>
          ))}
        </fieldset>
      </div>
      {isError ? (
        <p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-sm text-danger">
          {t('calendar.error')}
        </p>
      ) : null}
      <CalendarGrid
        view={view}
        weeks={weeks}
        selected={selected}
        today={today}
        byDate={byDate}
        placeOf={placeOf}
        cellRef={(date, el) => {
          if (el) cells.current.set(date, el);
          else cells.current.delete(date);
        }}
        onSelect={(date) => select(date)}
        onOpen={open}
      />
      <p className="text-xs text-muted">{t('calendar.keysHint')}</p>
    </div>
  );
}
