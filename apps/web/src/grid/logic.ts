// The rules of the Tasks screen's grid (task T-019; spec § 6 "Tasks": sort, filter, group; UC26 saved
// views; UC25 tree and flat display of subtasks). Pure functions, so the unit suite tests them: a view
// definition and the workspace's tasks give the rows of the grid, group header rows included. The grid
// component only draws them; AG Grid Community has no row grouping (spec § 9), so grouping, sorting
// and filtering are done here, and the same definition gives the same rows after a reload (C3).
import {
  addDays,
  type CalendarDate,
  customFieldColumn,
  customFieldOfColumn,
  type DueFilter,
  GRID_COLUMNS,
  type GridColumnId,
  isoWeekday,
  type SortColumn,
  TASK_STATUSES,
  type Task,
  type ViewColumn,
  type ViewDefinition,
  type ViewFilters,
  type ViewGroup,
  type ViewSort,
} from '@valmu/schema';

/** What the rules need to know besides the tasks; the names are in the UI language where they are UI strings. */
export interface GridContext {
  today: CalendarDate;
  inboxId: string;
  /** The person of the viewing user ("me"), or null. */
  mePersonId: string | null;
  /** Whether the optional feature `sites` is on: the site filter, column and grouping follow it. */
  sitesOn: boolean;
  tagsOf(taskId: string): readonly string[];
  containerName(id: string): string;
  personName(id: string): string;
  siteName(id: string): string;
  tagName(id: string): string;
  /** The collation of the UI language, for names and titles. */
  locale: string;
  /** T-023: whether the optional feature `custom-fields` is on: the custom field columns and filters follow it. */
  customFieldsOn?: boolean;
  /** T-023: the value of a custom field on a task, or null. */
  customValue?(taskId: string, fieldId: string): string | null;
}

/** The Monday and the Sunday of the ISO week of `day`. */
export function isoWeekRange(day: CalendarDate): { from: CalendarDate; to: CalendarDate } {
  const from = addDays(day, 1 - isoWeekday(day));
  return { from, to: addDays(from, 6) };
}

export function dueMatches(due: string | null, filter: DueFilter, today: CalendarDate): boolean {
  switch (filter) {
    case 'overdue':
      return due !== null && due < today;
    case 'today':
      return due === today;
    case 'this-week': {
      const week = isoWeekRange(today);
      return due !== null && due >= week.from && due <= week.to;
    }
    case 'none':
      return due === null;
    case 'any':
      return due !== null;
  }
}

/** Whether a task passes every filter of the view (AND); a list matches any of its values (OR). */
export function passes(task: Task, filters: ViewFilters, ctx: GridContext): boolean {
  const f = filters;
  if (f.text && !task.title.toLocaleLowerCase(ctx.locale).includes(f.text.trim().toLocaleLowerCase(ctx.locale))) return false;
  if (f.statuses && f.statuses.length > 0 && !f.statuses.includes(task.status)) return false;
  if (f.priorities && f.priorities.length > 0 && !f.priorities.includes(task.priority)) return false;
  const containers = f.containerIds ?? [];
  if (containers.length > 0 || f.inbox) {
    const inContainers = containers.includes(task.containerId);
    const inInbox = f.inbox === true && task.containerId === ctx.inboxId;
    if (!inContainers && !inInbox) return false;
  }
  if (f.ownerMe && (ctx.mePersonId === null || task.ownerPersonId !== ctx.mePersonId)) return false;
  if (f.ownerIds && f.ownerIds.length > 0 && !f.ownerIds.includes(task.ownerPersonId)) return false;
  if (ctx.sitesOn && f.siteIds && f.siteIds.length > 0 && !f.siteIds.includes(task.siteId)) return false;
  if (f.tagIds && f.tagIds.length > 0) {
    const tags = ctx.tagsOf(task.id);
    if (!f.tagIds.some((id) => tags.includes(id))) return false;
  }
  if (f.due && !dueMatches(task.dueDate, f.due, ctx.today)) return false;
  // T-023: each custom field filter: the task's value contains its text, ignoring case.
  if (ctx.customFieldsOn && f.customFields) {
    for (const c of f.customFields) {
      const value = ctx.customValue?.(task.id, c.fieldId) ?? null;
      if (value === null || !value.toLocaleLowerCase(ctx.locale).includes(c.text.trim().toLocaleLowerCase(ctx.locale))) return false;
    }
  }
  return true;
}

/** Whether the view has any filter set. */
export function hasFilters(filters: ViewFilters): boolean {
  return Object.entries(filters).some(([, v]) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== false && v !== ''));
}

type SortValue = string | number | null;

function sortValue(task: Task, column: SortColumn, ctx: GridContext): SortValue {
  switch (column) {
    case 'title':
      return task.title;
    case 'status':
      return TASK_STATUSES.indexOf(task.status);
    case 'priority':
      return task.priority;
    case 'container':
      return task.containerId === ctx.inboxId ? '' : ctx.containerName(task.containerId);
    case 'owner':
      return task.ownerPersonId === null ? null : ctx.personName(task.ownerPersonId);
    case 'waiting':
      return task.waitingSince;
    case 'site':
      return task.siteId === null ? null : ctx.siteName(task.siteId);
    case 'due':
      return task.dueDate;
    case 'start':
      return task.startDate;
    case 'created':
      return task.createdAt;
    case 'updated':
      return task.updatedAt;
  }
}

function compareValues(a: SortValue, b: SortValue, locale: string): number {
  // An empty value comes last in both directions (the direction is applied by the caller).
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), locale, { sensitivity: 'base', numeric: true });
}

/**
 * The order of the view: its sort keys, then (as with no sort) the project, area or Inbox (the
 * Inbox first), the manual order and the ID, so the same tasks always come in the same order.
 */
export function compareTasks(sort: readonly ViewSort[], ctx: GridContext): (a: Task, b: Task) => number {
  const keys: ViewSort[] = [
    ...sort.filter((s) => ctx.sitesOn || s.column !== 'site'),
    { column: 'container', dir: 'asc' },
  ];
  return (a, b) => {
    for (const key of keys) {
      const va = sortValue(a, key.column, ctx);
      const vb = sortValue(b, key.column, ctx);
      if (va === null || vb === null) {
        const c = compareValues(va, vb, ctx.locale);
        if (c !== 0) return c;
        continue;
      }
      const c = compareValues(va, vb, ctx.locale);
      if (c !== 0) return key.dir === 'asc' ? c : -c;
    }
    return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
}

/** One row of the grid: a group header or a task. `key` is unique among the rows (a task with two tags is in two tag groups). */
export type GridRow =
  | { kind: 'group'; key: string; group: GroupKey; count: number }
  | { kind: 'task'; key: string; task: Task; depth: 0 | 1; parentTitle: string | null; group: GroupKey | null };

/** A group: what the tasks share, `null` for "none" (no owner, no site, no tag, no priority). */
export interface GroupKey {
  by: Exclude<ViewGroup, 'none'>;
  value: string | number | null;
}

function groupValues(task: Task, by: Exclude<ViewGroup, 'none'>, ctx: GridContext): (string | number | null)[] {
  switch (by) {
    case 'container':
      return [task.containerId];
    case 'owner':
      return [task.ownerPersonId];
    case 'site':
      return [task.siteId];
    case 'status':
      return [task.status];
    case 'priority':
      return [task.priority];
    case 'tag': {
      // Spec UC24 "group by tag": a task with two tags is in both groups; one without is in "none".
      const tags = ctx.tagsOf(task.id);
      return tags.length > 0 ? [...tags] : [null];
    }
  }
}

function groupLabel(key: GroupKey, ctx: GridContext): string {
  if (key.value === null) return '';
  switch (key.by) {
    case 'container':
      return key.value === ctx.inboxId ? '' : ctx.containerName(String(key.value));
    case 'owner':
      return ctx.personName(String(key.value));
    case 'site':
      return ctx.siteName(String(key.value));
    case 'tag':
      return ctx.tagName(String(key.value));
    default:
      return String(key.value);
  }
}

/** The order of groups: statuses and priorities in their own order; names by the collation; "none" last; the Inbox first. */
function compareGroups(a: GroupKey, b: GroupKey, ctx: GridContext): number {
  if (a.value === null || b.value === null) return a.value === b.value ? 0 : a.value === null ? 1 : -1;
  if (a.by === 'status') return TASK_STATUSES.indexOf(a.value as Task['status']) - TASK_STATUSES.indexOf(b.value as Task['status']);
  if (a.by === 'priority') return Number(a.value) - Number(b.value);
  if (a.by === 'container' && (a.value === ctx.inboxId || b.value === ctx.inboxId)) return a.value === ctx.inboxId ? (b.value === ctx.inboxId ? 0 : -1) : 1;
  const c = groupLabel(a, ctx).localeCompare(groupLabel(b, ctx), ctx.locale, { sensitivity: 'base', numeric: true });
  return c !== 0 ? c : String(a.value) < String(b.value) ? -1 : 1;
}

const groupId = (key: GroupKey): string => `${key.by}:${key.value === null ? '-' : String(key.value)}`;

/** The task rows in display order: `grid` mode flat (a subtask carries its parent's title), `tree` mode a subtask right after its parent. */
function taskRows(tasks: readonly Task[], definition: ViewDefinition, ctx: GridContext, all: ReadonlyMap<string, Task>): Omit<Extract<GridRow, { kind: 'task' }>, 'key' | 'group'>[] {
  const compare = compareTasks(definition.sort, ctx);
  const sorted = [...tasks].sort(compare);
  const parentTitle = (t: Task): string | null => (t.parentTaskId ? (all.get(t.parentTaskId)?.title ?? null) : null);
  if (definition.mode === 'grid') return sorted.map((task) => ({ kind: 'task' as const, task, depth: 0 as const, parentTitle: parentTitle(task) }));
  const shown = new Set(sorted.map((t) => t.id));
  const children = new Map<string, Task[]>();
  for (const t of sorted) {
    if (t.parentTaskId && shown.has(t.parentTaskId)) children.set(t.parentTaskId, [...(children.get(t.parentTaskId) ?? []), t]);
  }
  const out: Omit<Extract<GridRow, { kind: 'task' }>, 'key' | 'group'>[] = [];
  for (const t of sorted) {
    if (t.parentTaskId && shown.has(t.parentTaskId)) continue;
    // A subtask whose parent is filtered out stands alone and names its parent.
    out.push({ kind: 'task', task: t, depth: 0, parentTitle: parentTitle(t) });
    for (const c of children.get(t.id) ?? []) out.push({ kind: 'task', task: c, depth: 1, parentTitle: null });
  }
  return out;
}

/**
 * The rows of the grid for a view: the tasks that pass its filters, in its order, grouped when it
 * groups (a header row before each group, with the number of its tasks). In `tree` mode a subtask
 * is in the group of its parent.
 */
export function gridRows(tasks: readonly Task[], definition: ViewDefinition, ctx: GridContext): GridRow[] {
  const all = new Map(tasks.map((t) => [t.id, t]));
  const kept = tasks.filter((t) => passes(t, definition.filters, ctx));
  const group = definition.group === 'site' && !ctx.sitesOn ? 'none' : definition.group;
  const rows = taskRows(kept, definition, ctx, all);
  if (group === 'none') return rows.map((r) => ({ ...r, key: r.task.id, group: null }));
  // Rows of a subtask under its parent (tree mode) follow the parent's group.
  const units: (typeof rows)[] = [];
  for (const r of rows) {
    if (r.depth === 1) units.at(-1)?.push(r);
    else units.push([r]);
  }
  const groups = new Map<string, { key: GroupKey; rows: typeof rows }>();
  for (const unit of units) {
    const head = unit[0];
    if (!head) continue;
    for (const value of groupValues(head.task, group, ctx)) {
      const key: GroupKey = { by: group, value };
      const id = groupId(key);
      const g = groups.get(id) ?? { key, rows: [] };
      g.rows.push(...unit);
      groups.set(id, g);
    }
  }
  const out: GridRow[] = [];
  for (const g of [...groups.values()].sort((a, b) => compareGroups(a.key, b.key, ctx))) {
    const id = groupId(g.key);
    out.push({ kind: 'group', key: `group:${id}`, group: g.key, count: g.rows.length });
    for (const r of g.rows) out.push({ ...r, key: `${id}:${r.task.id}`, group: g.key });
  }
  return out;
}

/** The name a group header shows, or null when the UI gives the text ("No owner", "Inbox", a status name). */
export function groupName(key: GroupKey, ctx: GridContext): string | null {
  if (key.value === null) return null;
  if (key.by === 'container' && key.value === ctx.inboxId) return null;
  if (key.by === 'status' || key.by === 'priority') return null;
  return groupLabel(key, ctx);
}

export interface ColumnState {
  id: GridColumnId;
  width: number | undefined;
  hidden: boolean;
}

/**
 * Every grid column in the view's order with its width and whether it is hidden: the listed columns
 * first, then the others in the default order (hidden). `title` is never hidden; the site column is
 * hidden while the feature `sites` is off. T-023: `fieldIds` are the custom fields that can be
 * columns now (the feature on, the field live, not archived, on tasks); a stored column of another
 * field is left out, and a field that is not listed is a hidden column after the others.
 */
export function columnsOf(definition: ViewDefinition, sitesOn: boolean, fieldIds: readonly string[] = []): ColumnState[] {
  const known = new Set<string>([...GRID_COLUMNS, ...fieldIds.map(customFieldColumn)]);
  const listed = definition.columns.filter((c) => known.has(c.id));
  const all: GridColumnId[] = [...GRID_COLUMNS, ...fieldIds.map(customFieldColumn)];
  const rest = all.filter((id) => !listed.some((c) => c.id === id)).map((id): ViewColumn => ({ id, hidden: true }));
  return [...listed, ...rest].map((c) => ({
    id: c.id,
    width: c.width,
    hidden: c.id === 'title' ? false : (c.hidden ?? false) || (c.id === 'site' && !sitesOn),
  }));
}

/**
 * The columns to store after the user changed the grid (order, width, a column shown or hidden). The
 * site column keeps its stored visibility while the feature is off, so switching it on brings it back.
 */
export function storedColumns(next: readonly ColumnState[], before: readonly ViewColumn[], sitesOn: boolean): ViewColumn[] {
  const stored = next.map((c) => {
    const hidden = c.id === 'site' && !sitesOn ? (before.find((b) => b.id === 'site')?.hidden ?? false) : c.hidden;
    const out: ViewColumn = { id: c.id };
    if (c.width !== undefined) out.width = Math.round(c.width);
    if (hidden) out.hidden = true;
    return out;
  });
  // T-023: a custom field column that is not shown now (the feature off, the field archived) keeps its place in the view.
  const kept = before.filter((b) => customFieldOfColumn(b.id) !== null && !next.some((c) => c.id === b.id));
  return [...stored, ...kept];
}

/** Whether two definitions store the same setup (the "unsaved changes" mark of the view bar). */
export function sameDefinition(a: ViewDefinition, b: ViewDefinition): boolean {
  return JSON.stringify(normalise(a)) === JSON.stringify(normalise(b));
}

function normalise(d: ViewDefinition): unknown {
  const filters = Object.fromEntries(
    Object.entries(d.filters)
      .filter(([, v]) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== false && v !== ''))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return { filters, sort: d.sort, group: d.group, mode: d.mode, columns: d.columns.map((c) => [c.id, c.width ?? null, c.hidden ?? false]) };
}
