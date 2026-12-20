// The dense task list of a project, an area or the Inbox (task T-011; spec § 6 "Priority and status
// can also be changed with one click in the list row", UC25, § 6.1 list shortcuts). Tree view and
// flat view; another order than the manual one only changes how the rows are shown, never the
// stored order (C3). The editor opens in the editor dialog without leaving the list.
import type { MessageKey } from '@valmu/i18n';
import type { DependencyState, OpenSubtaskChoice, Site, Task, TaskPriority, TaskStatus } from '@valmu/schema';
import type { ReactNode } from 'react';
import { useSites } from '../sites/data.ts';
import { filterBySite, groupBySite, type SiteFilter, type SiteGroup } from '../sites/logic.ts';
import { TaskSiteBadge } from '../sites/SiteFields.tsx';
import { DependencyBadge } from '../dependencies/DependencySection.tsx';
import { useDependencyStates } from '../dependencies/data.ts';
import { SiteListControls } from '../sites/SiteListControls.tsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { EmptyState } from '../components/EmptyState.tsx';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { focusCaptureLine } from '../shell/focus.ts';
import { useEditorDialog } from '../shell/editor-dialog.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { type Direction, indexAfterMoves, useListMoves } from '../shortcuts/list-moves.ts';
import { ApiFailure, useTaskRowWrites, useTasks, useTaskWrites } from './data.ts';
import { fieldClass, priorityText, SORT_LABELS, STATUS_SYMBOLS, TASK_STATUS_LABELS, useDateLabel, useToday, VIEW_LABELS } from './fields.tsx';
import {
  afterIdForStep,
  isOpen,
  nextPriority,
  nextStatus,
  openSubtasks,
  TASK_SORTS,
  TASK_VIEWS,
  type TaskRow,
  type TaskSort,
  type TaskView,
  taskRows,
  toggledDone,
} from './logic.ts';
import { CompletePrompt } from './TaskDialogs.tsx';
import { WaitingLabel } from '../people/TaskPeople.tsx';
import { PriorityLimitWarning } from '../overview/PriorityLimitWarning.tsx';
import { TaskListPrint } from '../print/layouts.tsx';
import { PrintButton } from '../print/PrintView.tsx';
import { type EditorFocus, errorMessage, useTaskEditor } from './TaskEditor.tsx';

/** A write started from the list; its refusal becomes the list's error message. */
export type Action = () => Promise<unknown>;
/** Runs a write and shows its refusal. */
export type RunAction = (action: Action) => Promise<void>;

export interface StatusWrite {
  setStatus(task: Task, status: TaskStatus, choice?: OpenSubtaskChoice): void;
  /** The question of UC25, to render once. */
  prompt: ReactNode;
}

/**
 * The one-click status control of a task row (spec § 6 "Priority and status can also be changed with
 * one click in the list row"). T-037 O2: the site page uses the same control as its done box.
 */
export function TaskStatusButton({ task, label, onClick }: { task: Task; label: string; onClick(): void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      data-testid="task-row-status"
      aria-label={label}
      title={t(TASK_STATUS_LABELS[task.status])}
      onClick={onClick}
      className="h-6 w-6 flex-none rounded border border-line bg-surface text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      {STATUS_SYMBOLS[task.status]}
    </button>
  );
}

/**
 * The status write of a task list (T-011), shared with the site page (T-037 O2): one versioned
 * `PATCH tasks/:id` through `useTaskWrites` with the version of the row the user saw, so a stale
 * row is refused (409 `version-conflict`) and `run` shows why. Completing a parent with open
 * subtasks asks first (UC25): from `known` (the tasks of the list) before any request, otherwise
 * on the server's 409 `open-subtasks`, which changes nothing. `prompt` is that question.
 */
export function useStatusWrite(run: RunAction, known: readonly Task[] | undefined): StatusWrite {
  const writes = useTaskWrites();
  const rowWrites = useTaskRowWrites();
  const [asking, setAsking] = useState<Task | null>(null);
  // The tasks of the asked task's container, for the count of its open subtasks, when the list has none.
  const { tasks: theirs } = useTasks(asking && !known ? asking.containerId : null);
  const tasks = known ?? theirs;
  const setStatus = (task: Task, status: TaskStatus, choice?: OpenSubtaskChoice) => {
    if (status === 'done' && task.status !== 'done' && task.parentTaskId === null && choice === undefined && known && openSubtasks(known, task.id).length > 0) {
      setAsking(task);
      return;
    }
    void run(async () => {
      try {
        await rowWrites.write(task.id, task.version, (version) => writes.update({ id: task.id, version }, choice ? { status, openSubtasks: choice } : { status }));
      } catch (err) {
        if (err instanceof ApiFailure && err.code === 'open-subtasks' && choice === undefined) {
          setAsking(task);
          return;
        }
        throw err;
      }
    });
  };
  const prompt = (
    <CompletePrompt
      open={asking !== null}
      count={asking && tasks ? openSubtasks(tasks, asking.id).length : 0}
      onChoose={(choice) => {
        const task = asking;
        setAsking(null);
        if (task && choice) setStatus(task, 'done', choice);
      }}
    />
  );
  return { setStatus, prompt };
}

/** Whether the keyboard focus is in the editor dialog: the list's single keys then belong to the editor. */
function focusInEditor(): boolean {
  return document.activeElement?.closest('[data-testid="editor-dialog"]') != null;
}

/** Closes the editor dialog when the list that opened the editor goes away (another page or workspace). */
function useCloseEditorOnLeave(): () => void {
  const { close } = useEditorDialog();
  const opened = useRef(false);
  useEffect(
    () => () => {
      if (opened.current) close();
    },
    [close],
  );
  return () => {
    opened.current = true;
  };
}

function Row({
  row,
  view,
  selected,
  today,
  sites,
  dependency,
  onSelect,
  onStatus,
  onPriority,
  onOpen,
  rowRef,
}: {
  row: TaskRow;
  view: TaskView;
  selected: boolean;
  today: string;
  /** T-022: "blocked" or "now unblocked"; undefined for none or while the feature `task-dependencies` is off. */
  dependency: DependencyState | undefined;
  /** T-013: the sites of the workspace for the row's site label; null while the feature `sites` is off. */
  sites: readonly Site[] | null;
  onSelect(): void;
  onStatus(): void;
  onPriority(): void;
  onOpen(): void;
  rowRef(el: HTMLLIElement | null): void;
}) {
  const { t } = useI18n();
  const dateLabel = useDateLabel();
  const { task, progress } = row;
  const overdue = task.dueDate !== null && task.dueDate < today && isOpen(task.status);
  const title = view === 'flat' && row.parentTitle ? `${row.parentTitle} › ${task.title}` : task.title;
  return (
    <li
      ref={rowRef}
      data-testid="task-row"
      data-task-id={task.id}
      data-status={task.status}
      data-depth={row.depth}
      data-selected={selected}
      aria-current={selected ? 'true' : undefined}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      onKeyDown={() => undefined}
      className={cn(
        'flex min-h-8 items-center gap-1.5 border-b border-line px-1.5 py-0.5 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
        selected ? 'bg-surface-2' : 'bg-surface',
        row.depth === 1 && 'pl-7',
      )}
    >
      <TaskStatusButton task={task} label={t('task.row.status', { status: t(TASK_STATUS_LABELS[task.status]) })} onClick={onStatus} />
      <button
        type="button"
        data-testid="task-row-priority"
        aria-label={t('task.row.priority', { priority: priorityText(t, task.priority) })}
        onClick={onPriority}
        className={cn(
          'h-6 min-w-8 flex-none rounded border border-line px-1 text-xs hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
          task.priority === 1 ? 'bg-surface font-bold text-danger' : 'bg-surface text-muted',
        )}
      >
        {task.priority === null ? '–' : priorityText(t, task.priority)}
      </button>
      <button
        type="button"
        data-testid="task-row-title"
        onClick={onOpen}
        className={cn(
          'min-w-0 flex-1 truncate text-left hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
          task.status === 'done' || task.status === 'dropped' ? 'text-muted line-through' : 'text-fg',
        )}
      >
        {title}
      </button>
      {progress ? (
        <span data-testid="task-row-progress" className="flex-none text-xs text-muted" title={t('task.row.progress')}>
          {`${progress.done}/${progress.total}`}
        </span>
      ) : null}
      {task.status === 'waiting' ? <WaitingLabel task={task} /> : null}
      <DependencyBadge state={dependency} />
      <TaskSiteBadge task={task} sites={sites} />
      {task.dueDate ? (
        <span data-testid="task-row-due" className={cn('flex-none text-xs', overdue ? 'font-semibold text-danger' : 'text-muted')}>
          {dateLabel(task.dueDate)}
        </span>
      ) : null}
    </li>
  );
}

/** `empty`: which empty state the list shows (T-043): the Inbox screen's, or the Tasks tab's of a project or area. */
export function TaskList({ containerId, empty = 'container' }: { containerId: string; empty?: 'inbox' | 'container' }) {
  const { t, language } = useI18n();
  const { tasks, isError } = useTasks(containerId);
  const writes = useTaskWrites();
  const editor = useTaskEditor();
  const opened = useCloseEditorOnLeave();
  const today = useToday();
  const sortId = useId();
  const [view, setView] = useState<TaskView>('tree');
  const [sort, setSort] = useState<TaskSort>('manual');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const rowElements = useRef(new Map<string, HTMLLIElement>());

  // T-013: grouping by site with open counts, and site filter chips, while the feature `sites` is on (spec UC32).
  const { sites, enabled: sitesOn } = useSites();
  // T-022: the "blocked" and "now unblocked" badges of the rows.
  const dependencies = useDependencyStates(containerId);
  const [bySite, setBySite] = useState(false);
  const [siteFilter, setSiteFilter] = useState<SiteFilter>({ kind: 'all' });
  const shown = useMemo(() => (tasks && sitesOn ? filterBySite(tasks, siteFilter) : tasks), [tasks, sitesOn, siteFilter]);
  const groups = useMemo(
    () =>
      shown && sitesOn && bySite
        ? groupBySite(shown, sites ?? []).map((g) => ({ ...g, rows: taskRows(g.tasks, view, sort, language) }))
        : null,
    [shown, sitesOn, bySite, sites, view, sort, language],
  );
  const rows = useMemo(() => (groups ? groups.flatMap((g) => g.rows) : shown ? taskRows(shown, view, sort, language) : []), [groups, shown, view, sort, language]);
  const selected = rows.find((r) => r.task.id === selectedId)?.task ?? null;
  const siteGroupLabel = (g: SiteGroup): string =>
    g.siteId === null ? t('site.group.none') : g.name === null ? t('site.unknown') : g.archived ? t('site.archivedName', { name: g.name }) : g.name;
  const renderRow = (row: TaskRow) => (
    <Row
      key={row.task.id}
      row={row}
      view={view}
      selected={row.task.id === selectedId}
      today={today}
      sites={sitesOn ? (sites ?? []) : null}
      dependency={dependencies[row.task.id]}
      rowRef={(el) => {
        if (el) rowElements.current.set(row.task.id, el);
        else rowElements.current.delete(row.task.id);
      }}
      onSelect={() => setSelectedId(row.task.id)}
      onStatus={() => setStatus(row.task, nextStatus(row.task.status))}
      onPriority={() => setPriority(row.task, nextPriority(row.task.priority))}
      onOpen={() => openEdit(row.task)}
    />
  );

  const run = async (action: Action) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const select = (id: string | null, focus = false) => {
    setSelectedId(id);
    if (focus && id) requestAnimationFrame(() => rowElements.current.get(id)?.focus());
  };
  // T-053 (`D-093`): the editor dialog steps through the rows as shown, marks the open row and,
  // when it closes, puts the focus on the row of the last task it showed.
  const rowsNow = useRef(rows);
  rowsNow.current = rows;
  const openEdit = (task: Task, focus?: EditorFocus) => {
    setSelectedId(task.id);
    opened();
    editor.openEdit(task.id, focus, {
      ids: () => rowsNow.current.map((r) => r.task.id),
      onShow: (id) => {
        setSelectedId(id);
        rowElements.current.get(id)?.scrollIntoView({ block: 'nearest' });
      },
      onClose: (id) => {
        if (rowsNow.current.some((r) => r.task.id === id)) select(id, true);
      },
    });
  };
  const openCreate = (parentTaskId: string | null = null) => {
    opened();
    editor.openCreate(containerId, parentTaskId);
  };

  const { setStatus, prompt: completePrompt } = useStatusWrite(run, tasks);
  // The writes of one row are chained (`useTaskRowWrites`, CI run 43630581068): `1` and then `d`
  // pressed before the first answer has arrived send the second with the first one's version.
  const rowWrites = useTaskRowWrites();
  const setPriority = (task: Task, priority: TaskPriority | null) =>
    void run(() => rowWrites.write(task.id, task.version, (version) => writes.update({ id: task.id, version }, { priority })));
  // One move at a time: the next one is computed from the order the server answered with.
  const moving = useRef(false);
  const step = (direction: -1 | 1) => {
    if (!selected || !tasks || sort !== 'manual' || moving.current) return;
    const afterId = afterIdForStep(tasks, selected, direction);
    if (afterId === undefined) return;
    moving.current = true;
    void run(() => rowWrites.write(selected.id, selected.version, (version) => writes.move({ id: selected.id, version }, { afterId }))).finally(() => {
      moving.current = false;
    });
    select(selected.id, true);
  };
  const moveSelection = (directions: readonly Direction[]) => {
    if (rows.length === 0) return;
    const next = indexAfterMoves(rows.findIndex((r) => r.task.id === selectedId), directions, rows.length);
    select(rows[next]?.task.id ?? null, true);
  };
  // ↓ ↑ pressed before the tasks have arrived (`g i` and then `j`) are applied when they arrive.
  const move = useListMoves(tasks !== undefined, moveSelection);

  // The list shortcuts of spec § 6.1. Not here: x and Shift+↑/↓ (bulk selection is the Tasks screen's grid, T-019).
  const onList = (handler: () => void) => () => {
    if (!focusInEditor()) handler();
  };
  const withSelected = (handler: (task: Task) => void) =>
    onList(() => {
      if (selected) handler(selected);
    });
  useShortcut('list.down', onList(() => move(1)));
  useShortcut('list.up', onList(() => move(-1)));
  useShortcut('list.open', withSelected((task) => openEdit(task)));
  useShortcut('list.editTitle', withSelected((task) => openEdit(task, 'title')));
  useShortcut('list.due', withSelected((task) => openEdit(task, 'due')));
  useShortcut('list.move', withSelected((task) => openEdit(task, 'container')));
  // T-014: `w` sets waiting: the editor opens on the person picker of "waiting on".
  useShortcut('list.waiting', withSelected((task) => openEdit(task, 'waiting')));
  // T-019: `l` opens the editor on the tag picker.
  useShortcut('list.tags', withSelected((task) => openEdit(task, 'tags')));
  useShortcut('list.done', withSelected((task) => setStatus(task, toggledDone(task.status))));
  useShortcut('list.priority1', withSelected((task) => setPriority(task, 1)));
  useShortcut('list.priority2', withSelected((task) => setPriority(task, 2)));
  useShortcut('list.priority3', withSelected((task) => setPriority(task, 3)));
  useShortcut('list.subtask', withSelected((task) => openCreate(task.parentTaskId ?? task.id)));
  useShortcut('list.orderUp', onList(() => step(-1)));
  useShortcut('list.orderDown', onList(() => step(1)));
  useShortcut('list.new', onList(() => openCreate()));
  useShortcut(
    'list.trash',
    withSelected((task) => {
      const i = rows.findIndex((r) => r.task.id === task.id);
      const next = rows.slice(i + 1).find((r) => r.task.parentTaskId !== task.id) ?? rows[i - 1];
      void run(() => rowWrites.write(task.id, task.version, (version) => writes.remove({ id: task.id, version })));
      select(next && next.task.id !== task.id ? next.task.id : null, true);
    }),
  );

  return (
    <div data-testid="task-list" className="flex flex-col gap-2">
      {/* T-021: the priority-1 limit of spec § 7. */}
      <PriorityLimitWarning containerId={containerId} tasks={tasks ?? []} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" data-testid="task-new" onClick={() => openCreate()}>
          {t('task.new')}
        </Button>
        <fieldset aria-label={t('task.view.label')} className="m-0 flex min-w-0 gap-1 border-0 p-0">
          {TASK_VIEWS.map((v) => (
            <Button key={v} size="sm" data-testid={`task-view-${v}`} aria-pressed={view === v} onClick={() => setView(v)} className={cn(view === v && 'border-accent font-semibold')}>
              {t(VIEW_LABELS[v])}
            </Button>
          ))}
        </fieldset>
        <label htmlFor={sortId} className="text-xs text-muted">
          {t('task.sort.label')}
        </label>
        <select
          id={sortId}
          data-testid="task-sort"
          className={fieldClass}
          value={sort}
          onChange={(e) => setSort(TASK_SORTS.find((s) => s === e.target.value) ?? 'manual')}
        >
          {TASK_SORTS.map((s) => (
            <option key={s} value={s}>
              {t(SORT_LABELS[s])}
            </option>
          ))}
        </select>
        {/* T-031: the list as shown (view, sort, site filter and grouping). */}
        <PrintButton className="ml-auto">
          <TaskListPrint
            containerId={containerId}
            view={view}
            sites={sitesOn ? (sites ?? []) : null}
            groups={groups ? groups.map((g) => ({ label: siteGroupLabel(g), rows: g.rows })) : [{ label: null, rows }]}
          />
        </PrintButton>
      </div>
      {error ? (
        <p role="alert" data-testid="task-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      {isError ? <p className="text-sm text-danger">{t('task.error.load')}</p> : null}
      {tasks && rows.length === 0 ? (
        empty === 'inbox' ? (
          <EmptyState
            testId="task-empty"
            heading={t('empty.inbox.heading')}
            text={t('empty.inbox.text')}
            action={
              <Button size="sm" data-testid="empty-capture" onClick={focusCaptureLine}>
                {t('empty.capture')}
              </Button>
            }
          />
        ) : (
          <EmptyState
            testId="task-empty"
            level={3}
            heading={t('empty.tabTasks.heading')}
            text={t('empty.tabTasks.text')}
            action={
              <Button size="sm" data-testid="empty-task-new" onClick={() => openCreate()}>
                {t('task.new')}
              </Button>
            }
          />
        )
      ) : null}
      {sitesOn && tasks ? (
        <SiteListControls tasks={tasks} sites={sites ?? []} bySite={bySite} onBySite={setBySite} filter={siteFilter} onFilter={setSiteFilter} />
      ) : null}
      {groups ? (
        <div data-testid="task-site-groups" className="flex flex-col gap-2">
          {groups.map((g) => (
            <section key={g.siteId ?? 'none'} data-testid="task-site-group" data-site-id={g.siteId ?? ''} aria-label={siteGroupLabel(g)} className="flex flex-col gap-1">
              <h3 className="flex items-center gap-2 text-[13px] font-semibold">
                <span data-testid="task-site-group-name">{siteGroupLabel(g)}</span>
                <span data-testid="task-site-group-open" className="text-xs font-normal text-muted">
                  {t('site.group.open', { count: g.open })}
                </span>
              </h3>
              <ul aria-label={siteGroupLabel(g)} data-testid="task-rows" className="flex flex-col rounded-md border border-line">
                {g.rows.map(renderRow)}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <ul aria-label={t('task.list.label')} data-testid="task-rows" className="flex flex-col rounded-md border border-line">
          {rows.map(renderRow)}
        </ul>
      )}
      {completePrompt}
    </div>
  );
}

/** The next open tasks of a project or area, for its Overview tab: the first five in manual order. A parent whose work is in open subtasks is not listed itself (UC25). */
export function NextTasks({ containerId }: { containerId: string }) {
  const { t } = useI18n();
  const { tasks } = useTasks(containerId);
  const editor = useTaskEditor();
  const opened = useCloseEditorOnLeave();
  const dateLabel = useDateLabel();
  const next = useMemo(() => {
    if (!tasks) return [];
    return taskRows(tasks, 'flat', 'manual')
      .map((r) => r.task)
      .filter((task) => isOpen(task.status) && openSubtasks(tasks, task.id).length === 0)
      .slice(0, 5);
  }, [tasks]);
  return (
    <section data-testid="next-tasks" className="flex flex-col gap-1.5">
      <h2 className="text-sm font-semibold">{t('task.next.heading')}</h2>
      {tasks && next.length === 0 ? <p className="text-sm text-muted">{t('task.next.none')}</p> : null}
      <ul className="flex flex-col">
        {next.map((task) => (
          <li key={task.id} data-testid="next-task" className="flex items-center gap-2 py-0.5 text-[13px]">
            <span aria-hidden="true" className="text-muted">
              {STATUS_SYMBOLS[task.status]}
            </span>
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left hover:underline"
              onClick={() => {
                opened();
                editor.openEdit(task.id);
              }}
            >
              {task.title}
            </button>
            {task.dueDate ? <span className="text-xs text-muted">{dateLabel(task.dueDate)}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
