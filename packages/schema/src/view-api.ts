// The HTTP contract of the Tasks screen (task T-019; spec § 6 "Tasks", UC26 saved views, § 5
// `SavedView`): the grid's tasks, the bulk edit, and saved views with their definition. Saved views
// are core (spec § 3.1 "Always on"): no feature toggle. Every route is under `/api/w/:workspaceId/`;
// the task file docs/tasks/T-019.md lists them.
import { z } from 'zod';
import { EntityId } from './container-api.ts';
import { CalendarDateSchema } from './core/dates.ts';
import { OPEN_SUBTASK_CHOICES, Task, TASK_STATUSES, TaskPriorityValue } from './task-api.ts';

// --- the view definition -----------------------------------------------------------------------

/** The columns of the task grid, in their default order. `title` is always shown. */
export const GRID_COLUMNS = ['title', 'status', 'priority', 'container', 'owner', 'waiting', 'site', 'tags', 'due', 'start', 'created', 'updated'] as const;
export type GridColumn = (typeof GRID_COLUMNS)[number];

/** T-023: the column of a custom field is `cf:<field ID>` (spec UC33 "They can be shown as grid columns, filtered and searched"). */
export const CUSTOM_FIELD_COLUMN_PREFIX = 'cf:';
export type CustomFieldColumn = `cf:${string}`;
/** A column of the grid: a built-in one, or the column of a custom field. */
export type GridColumnId = GridColumn | CustomFieldColumn;
/** At most this many custom field columns and filters in one view. */
export const VIEW_CUSTOM_FIELDS_MAX = 50;

/** The column ID of a custom field. */
export function customFieldColumn(fieldId: string): CustomFieldColumn {
  return `${CUSTOM_FIELD_COLUMN_PREFIX}${fieldId}`;
}

/** The field ID of a custom field column, or null for a built-in column. */
export function customFieldOfColumn(id: string): string | null {
  return id.startsWith(CUSTOM_FIELD_COLUMN_PREFIX) ? id.slice(CUSTOM_FIELD_COLUMN_PREFIX.length) : null;
}

const CustomFieldColumnId = z
  .string()
  .refine((s): s is CustomFieldColumn => s.startsWith(CUSTOM_FIELD_COLUMN_PREFIX) && EntityId.safeParse(s.slice(CUSTOM_FIELD_COLUMN_PREFIX.length)).success, 'expected cf:<field ID>')
  .transform((s) => s as CustomFieldColumn);

/** The columns a view can sort by (every column but the tags, which have no single value). */
export const SORT_COLUMNS = ['title', 'status', 'priority', 'container', 'owner', 'waiting', 'site', 'due', 'start', 'created', 'updated'] as const;
export type SortColumn = (typeof SORT_COLUMNS)[number];

/** What a view groups by (spec § 6 "group (by project, owner, site, asset)", UC24 "group by tag"). Assets come with `T-024`. */
export const VIEW_GROUPS = ['none', 'container', 'owner', 'site', 'status', 'priority', 'tag'] as const;
export type ViewGroup = (typeof VIEW_GROUPS)[number];

/** How subtasks are shown (UC25, UC26; `D-031`: no kanban mode in the MVP): every task a row of its own, or under its parent. */
export const VIEW_MODES = ['grid', 'tree'] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

/** The due-date filter: before today, today, in the ISO week of today (Monday to Sunday), no date, any date. Today is in the workspace time zone. */
export const DUE_FILTERS = ['overdue', 'today', 'this-week', 'none', 'any'] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

export const VIEW_TEXT_MAX = 200;
const IdList = z.array(EntityId).max(500);
const NullableIdList = z.array(EntityId.nullable()).max(500);

/**
 * The filters of a view; every one that is given must hold (AND); a list matches any of its values
 * (OR). A `null` in a list is "none" (no owner, no site, no priority).
 */
export const ViewFilters = z.strictObject({
  /** A part of the title, ignoring case. */
  text: z.string().max(VIEW_TEXT_MAX).optional(),
  statuses: z.array(z.enum(TASK_STATUSES)).max(TASK_STATUSES.length).optional(),
  priorities: z.array(TaskPriorityValue.nullable()).max(4).optional(),
  /** Projects, areas and the Inbox. */
  containerIds: IdList.optional(),
  /** The Inbox of the workspace (the built-in view `Inbox`), whatever its ID. */
  inbox: z.boolean().optional(),
  ownerIds: NullableIdList.optional(),
  /** Owned by the person of the viewing user ("me", `T-014`). */
  ownerMe: z.boolean().optional(),
  /** Only while the feature `sites` is on; ignored while it is off. */
  siteIds: NullableIdList.optional(),
  /** Tasks that have any of these tags (spec UC24 "filter by tag"). */
  tagIds: IdList.optional(),
  due: z.enum(DUE_FILTERS).optional(),
  /**
   * T-023: tasks whose value of each field contains its text, ignoring case (spec UC33 "filtered").
   * Only while the feature `custom-fields` is on; ignored while it is off.
   */
  customFields: z
    .array(z.strictObject({ fieldId: EntityId, text: z.string().trim().min(1).max(VIEW_TEXT_MAX) }))
    .max(VIEW_CUSTOM_FIELDS_MAX)
    .refine((list) => new Set(list.map((f) => f.fieldId)).size === list.length, 'a field is filtered twice')
    .optional(),
});
export type ViewFilters = z.infer<typeof ViewFilters>;

export const ViewSort = z.strictObject({ column: z.enum(SORT_COLUMNS), dir: z.enum(['asc', 'desc']) });
export type ViewSort = z.infer<typeof ViewSort>;

export const GRID_COLUMN_MIN_WIDTH = 40;
export const GRID_COLUMN_MAX_WIDTH = 1200;

/** A column of the view: its place is its place in the list; `width` in CSS pixels. */
export const ViewColumn = z.strictObject({
  id: z.union([z.enum(GRID_COLUMNS), CustomFieldColumnId]),
  width: z.number().int().min(GRID_COLUMN_MIN_WIDTH).max(GRID_COLUMN_MAX_WIDTH).optional(),
  hidden: z.boolean().optional(),
});
export type ViewColumn = z.infer<typeof ViewColumn>;

/**
 * What a saved view stores (spec UC26: "filters, sort, grouping, visible columns and their widths,
 * and grid / kanban / tree mode"; kanban is not in the MVP, `D-031`). Stored as `definition_json`.
 */
export const ViewDefinition = z.strictObject({
  filters: ViewFilters,
  /** The first entry sorts first; at most three keys. Empty: by project, then manual order. */
  sort: z.array(ViewSort).max(3),
  group: z.enum(VIEW_GROUPS),
  /** Every column at most once; a column left out is shown after the listed ones. */
  columns: z
    .array(ViewColumn)
    .max(GRID_COLUMNS.length + VIEW_CUSTOM_FIELDS_MAX)
    .refine((list) => new Set(list.map((c) => c.id)).size === list.length, 'a column is listed twice'),
  mode: z.enum(VIEW_MODES),
});
export type ViewDefinition = z.infer<typeof ViewDefinition>;

/** The built-in views (spec UC26: `Omat tehtävät`, `Odottaa muita`, `Myöhässä`, `Inbox`, `Tällä viikolla`), in their order. */
export const BUILTIN_VIEW_KEYS = ['my-tasks', 'waiting', 'overdue', 'inbox', 'this-week'] as const;
export type BuiltinViewKey = (typeof BUILTIN_VIEW_KEYS)[number];

/** The default columns of a new view. */
export function defaultColumns(): ViewColumn[] {
  const hidden: readonly GridColumn[] = ['waiting', 'start', 'created', 'updated'];
  return GRID_COLUMNS.map((id) => (hidden.includes(id) ? { id, hidden: true } : { id }));
}

/** An empty view: no filter, no sort, no grouping, the default columns, grid mode. */
export function emptyDefinition(): ViewDefinition {
  return { filters: {}, sort: [], group: 'none', columns: defaultColumns(), mode: 'grid' };
}

const OPEN: ViewFilters['statuses'] = ['todo', 'doing', 'waiting'];

/**
 * The definition a built-in view ships with, and goes back to on reset. "My tasks" and "waiting on
 * others" follow `D-035`: owned by me with the status to do or doing; every waiting task, the one
 * waiting longest first.
 */
export function builtinDefinition(key: BuiltinViewKey): ViewDefinition {
  const base = emptyDefinition();
  const due: ViewSort[] = [
    { column: 'due', dir: 'asc' },
    { column: 'priority', dir: 'asc' },
  ];
  switch (key) {
    case 'my-tasks':
      return { ...base, filters: { ownerMe: true, statuses: ['todo', 'doing'] }, sort: due };
    case 'waiting':
      return {
        ...base,
        filters: { statuses: ['waiting'] },
        sort: [{ column: 'waiting', dir: 'asc' }],
        columns: base.columns.map((c) => (c.id === 'waiting' ? { id: 'waiting' } : c)),
      };
    case 'overdue':
      return { ...base, filters: { due: 'overdue', statuses: OPEN }, sort: due };
    case 'inbox':
      return { ...base, filters: { inbox: true, statuses: OPEN }, sort: [{ column: 'created', dir: 'asc' }] };
    case 'this-week':
      return { ...base, filters: { due: 'this-week', statuses: OPEN }, sort: due };
  }
}

// --- saved views --------------------------------------------------------------------------------

export const VIEW_NAME_MAX = 80;

/** A view's own name: trimmed, 1 to 80 characters, one line. */
export const ViewName = z
  .string()
  .trim()
  .min(1)
  .max(VIEW_NAME_MAX)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'a view name has no control characters');

/** What a filter of a view names that no longer exists or is in the trash (spec UC26 "show a warning on the view"). */
export const VIEW_WARNING_KINDS = ['container', 'person', 'tag', 'site'] as const;
export const ViewWarning = z.object({ kind: z.enum(VIEW_WARNING_KINDS), id: z.string() });
export type ViewWarning = z.infer<typeof ViewWarning>;

/** A saved view as the API returns it. */
export const SavedView = z.object({
  id: EntityId,
  /** The user's own name; null for a built-in view that keeps its name in the viewer's language. */
  name: z.string().nullable(),
  builtinKey: z.enum(BUILTIN_VIEW_KEYS).nullable(),
  screen: z.literal('tasks'),
  shared: z.boolean(),
  pinned: z.boolean(),
  definition: ViewDefinition,
  rank: z.string(),
  version: z.number().int().positive(),
  /** Each project, area, person, tag or site that a filter names and that is missing or in the trash. */
  warnings: z.array(ViewWarning),
});
export type SavedView = z.infer<typeof SavedView>;

/** `GET /api/w/:id/views`: the views of the Tasks screen the user may see: the built-in ones first, then the others in their order. */
export const ViewsResponse = z.object({ views: z.array(SavedView) });
export type ViewsResponse = z.infer<typeof ViewsResponse>;

export const ViewResponse = z.object({ view: SavedView });
export type ViewResponse = z.infer<typeof ViewResponse>;

const ExpectedVersion = z.number().int().positive();

/** `POST /api/w/:id/views`: a new view of the user, last in the order. */
export const CreateViewRequest = z.strictObject({ name: ViewName, definition: ViewDefinition, pinned: z.boolean().optional() });
export type CreateViewRequest = z.infer<typeof CreateViewRequest>;

/** `PATCH /api/w/:id/views/:viewId`: save the setup, rename, pin or unpin. */
export const UpdateViewRequest = z
  .strictObject({ expectedVersion: ExpectedVersion, name: ViewName.optional(), definition: ViewDefinition.optional(), pinned: z.boolean().optional() })
  .refine((r) => r.name !== undefined || r.definition !== undefined || r.pinned !== undefined, 'give a name, a definition or pinned');
export type UpdateViewRequest = z.infer<typeof UpdateViewRequest>;

/** `POST /api/w/:id/views/:viewId/reset` (spec UC26 "reset to default"): a built-in view gets its definition and its name back; it stays pinned or not. */
export const ResetViewRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type ResetViewRequest = z.infer<typeof ResetViewRequest>;

/** `DELETE /api/w/:id/views/:viewId`: to the trash. A built-in view answers 409 `view-builtin`: it is reset, not deleted. */
export const DeleteViewRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeleteViewRequest = z.infer<typeof DeleteViewRequest>;

// --- the grid and the bulk edit -----------------------------------------------------------------

/** `GET /api/w/:id/grid/tasks`: every live task of the workspace in a live project, area or the Inbox. The client filters, sorts and groups. */
export const GridTasksResponse = z.object({ tasks: z.array(Task) });
export type GridTasksResponse = z.infer<typeof GridTasksResponse>;

/** The most tasks one bulk edit changes. */
export const BULK_MAX = 1000;

/** The fields a bulk edit sets on every selected task; `null` clears one. */
export const BulkSet = z.strictObject({
  status: z.enum(TASK_STATUSES).optional(),
  priority: TaskPriorityValue.nullable().optional(),
  dueDate: CalendarDateSchema.nullable().optional(),
  ownerPersonId: EntityId.nullable().optional(),
  /** Only while the feature `sites` is on (403 `feature-disabled` otherwise); an archived site is refused. */
  siteId: EntityId.nullable().optional(),
});
export type BulkSet = z.infer<typeof BulkSet>;

/**
 * `POST /api/w/:id/tasks/bulk` (spec § 6 "multi-select bulk edit"): one action on the selected tasks,
 * in one transaction, with one history version per changed task (UC23 "Field changes made through
 * the grid or bulk actions are one version per action"). Each task names the version the selection
 * was based on. All or nothing: when any of them changed since, is in the trash or is gone, nothing
 * is written and the answer is 409 `bulk-stale` with the current rows (`current.tasks`).
 */
export const BulkTaskRequest = z
  .strictObject({
    tasks: z
      .array(z.strictObject({ id: EntityId, expectedVersion: ExpectedVersion }))
      .min(1)
      .max(BULK_MAX)
      .refine((list) => new Set(list.map((t) => t.id)).size === list.length, 'a task is listed twice'),
    set: BulkSet.optional(),
    addTagIds: z.array(EntityId).max(50).optional(),
    removeTagIds: z.array(EntityId).max(50).optional(),
    /** Completing a parent with open subtasks that are not selected: what happens to them (UC25). */
    openSubtasks: z.enum(OPEN_SUBTASK_CHOICES).optional(),
  })
  .refine(
    (r) => (r.set !== undefined && Object.keys(r.set).length > 0) || (r.addTagIds?.length ?? 0) > 0 || (r.removeTagIds?.length ?? 0) > 0,
    'give at least one value to set, or a tag to add or remove',
  );
export type BulkTaskRequest = z.infer<typeof BulkTaskRequest>;

/** The answer of a bulk edit: every selected task as it is after it. */
export const BulkTaskResponse = z.object({ tasks: z.array(Task) });
export type BulkTaskResponse = z.infer<typeof BulkTaskResponse>;

/** `current` of a 409 `bulk-stale`: the selected tasks that changed since, as they are now (one in the trash has `deletedAt`); `missing` are gone. */
export const BulkStale = z.object({ tasks: z.array(Task), missing: z.array(z.string()) });
export type BulkStale = z.infer<typeof BulkStale>;
