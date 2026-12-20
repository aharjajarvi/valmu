// Pure rules of the task list and the task editor (task T-011; spec UC25, § 6 Task editor, § 6.1
// list shortcuts). No React here, so the unit suite tests them directly.
import { addDays, type CalendarDate, isoWeekday, OPEN_TASK_STATUSES, type Task, type TaskPriority, type TaskStatus } from '@valmu/schema';

/** The orders a list can be shown in. `manual` is the stored order (`rank`); the others never change it (C3). */
export const TASK_SORTS = ['manual', 'due', 'priority', 'title'] as const;
export type TaskSort = (typeof TASK_SORTS)[number];

/** Tree: subtasks indented under their parent. Flat: every task a row, a subtask with its parent's title as a prefix (UC25). */
export const TASK_VIEWS = ['tree', 'flat'] as const;
export type TaskView = (typeof TASK_VIEWS)[number];

export interface Progress {
  done: number;
  total: number;
}

export interface TaskRow {
  task: Task;
  /** 1 for a subtask shown under its parent in the tree view; 0 otherwise. */
  depth: 0 | 1;
  /** The parent's title, shown as a prefix in the flat view. */
  parentTitle: string | null;
  /** `done/total` of the live subtasks that are not dropped; null when the task has none. */
  progress: Progress | null;
}

export function isOpen(status: TaskStatus): boolean {
  return OPEN_TASK_STATUSES.includes(status);
}

/** The progress of a parent (spec UC25 `2/5`): done subtasks of the live ones that are not dropped. */
export function progressOf(tasks: readonly Task[], parentId: string): Progress | null {
  const subtasks = tasks.filter((t) => t.parentTaskId === parentId && t.status !== 'dropped');
  if (subtasks.length === 0) return null;
  return { done: subtasks.filter((t) => t.status === 'done').length, total: subtasks.length };
}

/** The open subtasks of a task: completing it asks what happens to them (UC25). */
export function openSubtasks(tasks: readonly Task[], parentId: string): Task[] {
  return tasks.filter((t) => t.parentTaskId === parentId && isOpen(t.status));
}

function byRank(a: Task, b: Task): number {
  return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1;
}

/** Nulls last; within equal values the manual order. */
function nullsLast<T>(get: (t: Task) => T | null, compare: (a: T, b: T) => number): (a: Task, b: Task) => number {
  return (a, b) => {
    const x = get(a);
    const y = get(b);
    if (x === null && y === null) return byRank(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    return compare(x, y) || byRank(a, b);
  };
}

export function comparator(sort: TaskSort, language: string): (a: Task, b: Task) => number {
  switch (sort) {
    case 'manual':
      return byRank;
    case 'due':
      return nullsLast(
        (t) => t.dueDate,
        (x, y) => (x < y ? -1 : x > y ? 1 : 0),
      );
    case 'priority':
      return nullsLast(
        (t) => t.priority,
        (x, y) => x - y,
      );
    case 'title': {
      const collator = new Intl.Collator(language, { sensitivity: 'base', numeric: true });
      return (a, b) => collator.compare(a.title, b.title) || byRank(a, b);
    }
  }
}

/**
 * The rows of a list. Tree view: the top-level tasks in the chosen order, each followed by its
 * subtasks in the same order. Flat view: in the manual order the tree order with every row at depth
 * 0; in another order all tasks sorted together. Sorting only reorders the rows; the ranks stay.
 */
export function taskRows(tasks: readonly Task[], view: TaskView, sort: TaskSort, language = 'en'): TaskRow[] {
  const compare = comparator(sort, language);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const row = (task: Task, depth: 0 | 1): TaskRow => ({
    task,
    depth,
    parentTitle: task.parentTaskId ? (byId.get(task.parentTaskId)?.title ?? null) : null,
    progress: task.parentTaskId ? null : progressOf(tasks, task.id),
  });
  // A subtask whose parent is not in the list is shown as a top-level row.
  const isTop = (t: Task) => t.parentTaskId === null || !byId.has(t.parentTaskId);
  const tree: TaskRow[] = [];
  for (const top of tasks.filter(isTop).sort(compare)) {
    tree.push(row(top, 0));
    for (const sub of tasks.filter((t) => t.parentTaskId === top.id).sort(compare)) tree.push(row(sub, view === 'tree' ? 1 : 0));
  }
  if (view === 'tree' || sort === 'manual') return tree;
  return [...tasks].sort(compare).map((t) => row(t, 0));
}

/** One click on the status of a row: to do → doing → done → to do; waiting and dropped go to to do. */
export function nextStatus(status: TaskStatus): TaskStatus {
  if (status === 'todo') return 'doing';
  if (status === 'doing') return 'done';
  return 'todo';
}

/** `d` (spec § 6.1 "Mark done / not done"). */
export function toggledDone(status: TaskStatus): TaskStatus {
  return status === 'done' ? 'todo' : 'done';
}

/** One click on the priority of a row: none → 1 → 2 → 3 → none. */
export function nextPriority(priority: TaskPriority | null): TaskPriority | null {
  if (priority === null) return 1;
  if (priority === 1) return 2;
  if (priority === 2) return 3;
  return null;
}

/** The siblings of a task in manual order: the top-level tasks, or the subtasks of its parent. */
export function siblingsOf(tasks: readonly Task[], task: Task): Task[] {
  return tasks.filter((t) => t.parentTaskId === task.parentTaskId).sort(byRank);
}

/**
 * `Alt+↑/↓` (spec § 6.1 "Move in manual order"): the `afterId` of the move that takes `task` one
 * place up (-1) or down (+1) among its siblings; undefined when it is first or last already.
 */
export function afterIdForStep(tasks: readonly Task[], task: Task, step: -1 | 1): string | null | undefined {
  const siblings = siblingsOf(tasks, task);
  const i = siblings.findIndex((t) => t.id === task.id);
  if (i < 0) return undefined;
  if (step === -1) {
    if (i === 0) return undefined;
    return i >= 2 ? (siblings[i - 2]?.id ?? null) : null;
  }
  if (i === siblings.length - 1) return undefined;
  return siblings[i + 1]?.id;
}

/** The quick choices of the due date (spec § 6 Task editor): today, tomorrow, Fri, Mon, +1 wk, none. */
export const DUE_CHOICES = ['today', 'tomorrow', 'friday', 'monday', 'week', 'none'] as const;
export type DueChoice = (typeof DUE_CHOICES)[number];

/**
 * The date of a quick choice, from `today` in the workspace time zone. Fri is the coming Friday
 * (today on a Friday); Mon is the next Monday after today (the start of next week on a Monday too).
 */
export function dueDateFor(choice: DueChoice, today: CalendarDate): CalendarDate | null {
  const weekday = isoWeekday(today);
  switch (choice) {
    case 'today':
      return today;
    case 'tomorrow':
      return addDays(today, 1);
    case 'friday':
      return addDays(today, (5 - weekday + 7) % 7);
    case 'monday':
      return addDays(today, 8 - weekday);
    case 'week':
      return addDays(today, 7);
    case 'none':
      return null;
  }
}

/** The text fields the "changed elsewhere" dialog compares (C6). */
export interface TaskText {
  title: string;
  bodyMd: string;
}

export function textOf(task: Pick<Task, 'title' | 'bodyMd'>): TaskText {
  return { title: task.title, bodyMd: task.bodyMd ?? '' };
}
