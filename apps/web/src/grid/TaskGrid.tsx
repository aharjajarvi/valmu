// The data grid of the Tasks screen (task T-019; spec § 6 "Tasks", § 9 "Grid: AG Grid Community
// (MIT)"). AG Grid draws the rows that `gridRows` (logic.ts) gives: group headers as full-width rows,
// tasks with inline editing of title, status, priority, owner, site and due date, and check boxes for
// the multi-select of the bulk edit. The order of the rows is the view's (`postSortRows` keeps it), so
// sorting by a header only changes the view's sort keys. Only Community modules are registered; no
// licence key is set and none is needed.
import { type MessageKey, msg } from '@valmu/i18n';
import { type CustomField, customFieldOfColumn, type GridColumn, type GridColumnId, type Site, type Task, TASK_STATUSES, type TaskStatus, type ViewSort } from '@valmu/schema';
import {
  CellStyleModule,
  ClientSideRowModelModule,
  type ColDef,
  ColumnApiModule,
  DateEditorModule,
  EventApiModule,
  type GridApi,
  type ICellRendererParams,
  LocaleModule,
  ModuleRegistry,
  RenderApiModule,
  RowApiModule,
  RowSelectionModule,
  ScrollApiModule,
  SelectEditorModule,
  type SuppressKeyboardEventParams,
  TextEditorModule,
  ValidationModule,
} from 'ag-grid-community';
import { AgGridReact } from 'ag-grid-react';
import { forwardRef, useCallback, useImperativeHandle, useMemo, useRef } from 'react';
import { FieldValue } from '../custom-fields/ItemFields.tsx';
import { useI18n } from '../i18n/context.tsx';
import type { PeopleData } from '../people/data.ts';
import { TagChips } from '../tags/TagParts.tsx';
import { priorityText, STATUS_SYMBOLS, TASK_STATUS_LABELS, useDateLabel } from '../tasks/fields.tsx';
import { isOpen } from '../tasks/logic.ts';
import type { Tag } from '@valmu/schema';
import type { ColumnState, GridContext, GridRow, GroupKey } from './logic.ts';
import { groupName } from './logic.ts';
import { gridTheme } from './theme.ts';

ModuleRegistry.registerModules([
  ClientSideRowModelModule,
  RowSelectionModule,
  TextEditorModule,
  SelectEditorModule,
  DateEditorModule,
  CellStyleModule,
  ColumnApiModule,
  RowApiModule,
  RenderApiModule,
  ScrollApiModule,
  EventApiModule,
  LocaleModule,
  // Explains a wrong option in the console of a development build; left out of the package.
  ...(import.meta.env.DEV ? [ValidationModule] : []),
]);

export const COLUMN_LABELS: Readonly<Record<GridColumn, MessageKey>> = {
  title: msg('grid.column.title'),
  status: msg('grid.column.status'),
  priority: msg('grid.column.priority'),
  container: msg('grid.column.container'),
  owner: msg('grid.column.owner'),
  waiting: msg('grid.column.waiting'),
  site: msg('grid.column.site'),
  tags: msg('grid.column.tags'),
  due: msg('grid.column.due'),
  start: msg('grid.column.start'),
  created: msg('grid.column.created'),
  updated: msg('grid.column.updated'),
};

const DEFAULT_WIDTHS: Readonly<Record<GridColumn, number>> = {
  title: 300,
  status: 120,
  priority: 80,
  container: 160,
  owner: 140,
  waiting: 170,
  site: 120,
  tags: 160,
  due: 110,
  start: 120,
  created: 120,
  updated: 120,
};

/** The keys the grid leaves to the shortcut table (spec § 6.1 "Lists and grid") while no cell is being edited: single keys, `Enter`, `Delete`, `↑ ↓` and `Shift+↑/↓`. */
function leftToShortcuts(params: SuppressKeyboardEventParams): boolean {
  if (params.editing) return false;
  const e = params.event;
  if (e.type !== 'keydown' || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key === 'Enter' || e.key === 'Delete' || e.key === 'ArrowUp' || e.key === 'ArrowDown') return true;
  // A printable key would start editing the cell; here it is a shortcut (or nothing).
  return e.key.length === 1 && e.key !== ' ';
}

export interface TaskGridHandle {
  /** The task of the focused row, or null; null too while a cell is being edited (the keys are the editor's then). */
  focusedTask(): Task | null;
  /** Moves the focus by `step` task rows (group headers are passed over); from outside the grid, to the first task. */
  moveFocus(step: 1 | -1, extend?: boolean): void;
  /** Selects or unselects the focused row. */
  toggleFocused(): void;
  /** Starts editing the title of the focused row. */
  editTitle(): void;
  clearSelection(): void;
  /** Puts the keyboard focus back on the cell that had it (after the editor dialog closed). */
  restoreFocus(): void;
  /** T-053: the IDs of the task rows in the order shown (group headers are passed over). */
  taskIds(): string[];
  /** T-053: makes the row of this task the focused row and scrolls it into view; the DOM focus follows at `restoreFocus`. */
  focusTask(taskId: string): void;
}

export interface TaskGridProps {
  rows: readonly GridRow[];
  columns: readonly ColumnState[];
  sort: readonly ViewSort[];
  ctx: GridContext;
  people: PeopleData | undefined;
  sites: readonly Site[];
  tagsById: ReadonlyMap<string, Tag>;
  /** T-023: the custom fields that can be columns (the feature on); their columns are `cf:<field ID>`. */
  customFields?: readonly CustomField[];
  readOnly: boolean;
  /** True until the tasks are loaded: the grid says so instead of "no tasks". */
  loading: boolean;
  onEdit(task: Task, patch: Record<string, unknown>): void;
  onOpen(task: Task): void;
  onSelection(ids: string[]): void;
  /** The user sorted by a header, moved, resized: the new sort keys and columns. */
  onSort(sort: ViewSort[]): void;
  onColumns(columns: ColumnState[]): void;
}

function GroupRow(props: ICellRendererParams<GridRow> & { label: (key: GroupKey) => string }) {
  const { t } = useI18n();
  const row = props.data;
  if (row?.kind !== 'group') return null;
  return (
    <div data-testid="grid-group-row" data-group={row.key} className="flex h-full items-center gap-2 bg-surface-2 px-3 text-[13px] font-semibold text-fg">
      <span data-testid="grid-group-name">{props.label(row.group)}</span>
      <span data-testid="grid-group-count" className="font-normal text-muted">
        {t('grid.group.count', { count: row.count })}
      </span>
    </div>
  );
}

function TitleCell(props: ICellRendererParams<GridRow> & { onOpen(task: Task): void }) {
  const { t } = useI18n();
  const row = props.data;
  if (row?.kind !== 'task') return null;
  const { task } = row;
  const closed = task.status === 'done' || task.status === 'dropped';
  return (
    <span className="flex h-full min-w-0 items-center gap-1" style={{ paddingLeft: row.depth === 1 ? 22 : 0 }}>
      <button
        type="button"
        tabIndex={-1}
        data-testid="grid-title"
        data-task-id={task.id}
        title={t('grid.open', { title: task.title })}
        onClick={() => props.onOpen(task)}
        className={`min-w-0 truncate text-left hover:underline ${closed ? 'text-muted line-through' : 'text-fg'}`}
      >
        {row.parentTitle ? `${row.parentTitle} › ${task.title}` : task.title}
      </button>
    </span>
  );
}

/**
 * A cell that shows a name looked up by ID (T-058, T-064). It is a cell renderer, not a value getter or
 * formatter alone: AG Grid 36 computes those when it creates the cell and ignores a new column
 * definition until React has mounted the cell (`CellCtrl.onColDefChanged`), so names that load in
 * between would never show. The parameters of a renderer are read when the cell is mounted.
 */
function NameCell(props: ICellRendererParams<GridRow> & { nameOf(task: Task): string }) {
  return props.data?.kind === 'task' ? props.nameOf(props.data.task) : null;
}

/** Options of the grid that never change: a new object on every render would make AG Grid apply them again and end an edit that is starting. */
const ROW_SELECTION = {
  mode: 'multiRow',
  checkboxes: (p: { data?: GridRow | undefined }) => p.data?.kind === 'task',
  headerCheckbox: true,
  enableClickSelection: false,
  isRowSelectable: (node: { data?: GridRow | undefined }) => node.data?.kind === 'task',
} as const;
const DEFAULT_COL_DEF: ColDef<GridRow> = { sortable: true, resizable: true, suppressKeyboardEvent: leftToShortcuts, suppressHeaderMenuButton: true };
const SELECTION_COL_DEF = { width: 44, pinned: false, sortable: false, resizable: false, suppressKeyboardEvent: leftToShortcuts } as const;

export const TaskGrid = forwardRef<TaskGridHandle, TaskGridProps>(function TaskGrid(props, ref) {
  const { t, language, formatDate } = useI18n();
  const dateLabel = useDateLabel();
  const api = useRef<GridApi<GridRow> | null>(null);
  const { rows, ctx, people, sites, tagsById } = props;
  // The rows' own order (logic.ts); read from a ref when AG Grid sorts, so it is the newest one even
  // when the grid applies new rows before it sees a new callback.
  const order = useRef(new Map<string, number>());
  order.current = useMemo(() => new Map(rows.map((r, i) => [r.key, i])), [rows]);
  // The latest callbacks and texts, read when a cell needs them: the column definitions stay the
  // same object between renders, so AG Grid does not rebuild the columns (and end an edit) each time.
  const live = useRef({ onEdit: props.onEdit, onOpen: props.onOpen, t, dateLabel, formatDate, ctx });
  live.current = { onEdit: props.onEdit, onOpen: props.onOpen, t, dateLabel, formatDate, ctx };

  const groupLabel = useCallback((key: GroupKey): string => {
    const { t: text, ctx: context } = live.current;
    const name = groupName(key, context);
    if (name !== null) return name;
    if (key.value === null) return text(NONE_LABELS[key.by]);
    if (key.by === 'container') return text('nav.inbox');
    if (key.by === 'status') return text(TASK_STATUS_LABELS[key.value as TaskStatus]);
    return priorityText(text, Number(key.value) as 1 | 2 | 3);
  }, []);
  const fullWidthParams = useMemo(() => ({ label: groupLabel }), [groupLabel]);
  const postSortRows = useCallback((p: { nodes: { data?: GridRow | undefined }[] }) => {
    const at = order.current;
    p.nodes.sort((a, b) => (at.get(a.data?.key ?? '') ?? 0) - (at.get(b.data?.key ?? '') ?? 0));
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `language` rebuilds the headers and the formatted values; the texts are read from `live`
  const columnDefs = useMemo((): ColDef<GridRow>[] => {
    const t = (...args: Parameters<typeof live.current.t>) => live.current.t(...args);
    const dateLabel = (date: string) => live.current.dateLabel(date);
    const formatDate = (date: Date) => live.current.formatDate(date);
    const onEdit = (x: Task, patch: Record<string, unknown>) => live.current.onEdit(x, patch);
    const onOpen = (x: Task) => live.current.onOpen(x);
    const task = (r: GridRow | undefined): Task | null => (r?.kind === 'task' ? r.task : null);
    const editable = (fn?: (x: Task) => boolean) => (p: { data?: GridRow | undefined }) => {
      const x = task(p.data);
      return !props.readOnly && x !== null && x.deletedAt === null && (fn ? fn(x) : true);
    };
    const set = (field: string, toValue: (v: unknown) => unknown) => (p: { data?: GridRow | undefined; newValue: unknown; oldValue: unknown }) => {
      const x = task(p.data);
      if (x && p.newValue !== p.oldValue) onEdit(x, { [field]: toValue(p.newValue) });
      // The row changes when the server answers; the grid's copy is not changed here.
      return false;
    };
    const personName = (id: string | null) => (id === null ? '' : (people?.personById.get(id)?.name ?? ''));
    const siteName = (id: string | null) => (id === null ? '' : (sites.find((s) => s.id === id)?.name ?? ''));
    const containerName = (x: Task) => (x.containerId === ctx.inboxId ? t('nav.inbox') : ctx.containerName(x.containerId));
    const waitingText = (x: Task) => {
      if (x.status !== 'waiting') return '';
      const who = x.waitingPersonId ? personName(x.waitingPersonId) : x.waitingOrganizationId ? (people?.organizationById.get(x.waitingOrganizationId)?.name ?? '') : '';
      const since = x.waitingSince ? formatDate(new Date(x.waitingSince)) : '';
      return who ? t('grid.waiting.who', { name: who, date: since }) : t('grid.waiting.since', { date: since });
    };
    const peopleIds = ['', ...(people?.people ?? []).map((p) => p.id)];
    const siteIds = ['', ...sites.filter((s) => s.archivedAt === null).map((s) => s.id)];
    const defs: Record<GridColumn, ColDef<GridRow>> = {
      title: {
        valueGetter: (p) => task(p.data)?.title ?? '',
        editable: editable(),
        cellEditor: 'agTextCellEditor',
        cellEditorParams: { maxLength: 500 },
        valueSetter: set('title', (v) => String(v ?? '').trim() || null),
        cellRenderer: TitleCell,
        cellRendererParams: { onOpen },
      },
      status: {
        valueGetter: (p) => task(p.data)?.status ?? null,
        valueFormatter: (p) => (p.value ? `${STATUS_SYMBOLS[p.value as TaskStatus]} ${t(TASK_STATUS_LABELS[p.value as TaskStatus])}` : ''),
        editable: editable(),
        cellEditor: 'agSelectCellEditor',
        cellEditorParams: { values: [...TASK_STATUSES] },
        valueSetter: set('status', (v) => v),
      },
      priority: {
        valueGetter: (p) => {
          const x = task(p.data);
          return x ? String(x.priority ?? '') : null;
        },
        valueFormatter: (p) => (p.value === null || p.value === undefined ? '' : p.value === '' ? '–' : priorityText(t, Number(p.value) as 1 | 2 | 3)),
        editable: editable(),
        cellEditor: 'agSelectCellEditor',
        cellEditorParams: { values: ['1', '2', '3', ''] },
        valueSetter: set('priority', (v) => (v === '' || v === null ? null : Number(v))),
        cellClassRules: { 'font-semibold text-danger': (p) => task(p.data)?.priority === 1 },
      },
      container: {
        valueGetter: (p) => {
          const x = task(p.data);
          return x ? containerName(x) : '';
        },
        cellRenderer: NameCell,
        cellRendererParams: { nameOf: containerName },
      },
      owner: {
        valueGetter: (p) => task(p.data)?.ownerPersonId ?? '',
        // Also the texts of the select editor's options.
        valueFormatter: (p) => personName((p.value as string) || null),
        cellRenderer: NameCell,
        cellRendererParams: { nameOf: (x: Task) => personName(x.ownerPersonId) },
        editable: editable(),
        cellEditor: 'agSelectCellEditor',
        cellEditorParams: { values: peopleIds },
        valueSetter: set('ownerPersonId', (v) => (v === '' || v === null ? null : v)),
      },
      waiting: {
        valueGetter: (p) => {
          const x = task(p.data);
          return x ? waitingText(x) : '';
        },
        cellRenderer: NameCell,
        cellRendererParams: { nameOf: waitingText },
      },
      site: {
        valueGetter: (p) => task(p.data)?.siteId ?? '',
        // Also the texts of the select editor's options.
        valueFormatter: (p) => siteName((p.value as string) || null),
        cellRenderer: NameCell,
        cellRendererParams: { nameOf: (x: Task) => siteName(x.siteId) },
        editable: editable(),
        cellEditor: 'agSelectCellEditor',
        cellEditorParams: { values: siteIds },
        valueSetter: set('siteId', (v) => (v === '' || v === null ? null : v)),
      },
      tags: {
        valueGetter: (p) => {
          const x = task(p.data);
          return x ? ctx.tagsOf(x.id).join(',') : '';
        },
        cellRenderer: (p: ICellRendererParams<GridRow>) => {
          const x = task(p.data);
          return x ? <TagChips tagIds={ctx.tagsOf(x.id)} byId={tagsById} testId="grid-tag" /> : null;
        },
        sortable: false,
      },
      due: {
        valueGetter: (p) => task(p.data)?.dueDate ?? null,
        valueFormatter: (p) => (p.value ? dateLabel(String(p.value)) : ''),
        editable: editable(),
        cellEditor: 'agDateStringCellEditor',
        valueSetter: set('dueDate', (v) => (v === '' || v === null || v === undefined ? null : v)),
        cellClassRules: {
          'font-semibold text-danger': (p) => {
            const x = task(p.data);
            return x !== null && x.dueDate !== null && x.dueDate < ctx.today && isOpen(x.status);
          },
        },
      },
      start: {
        valueGetter: (p) => task(p.data)?.startDate ?? null,
        valueFormatter: (p) => (p.value ? dateLabel(String(p.value)) : ''),
      },
      created: { valueGetter: (p) => task(p.data)?.createdAt ?? null, valueFormatter: (p) => (p.value ? formatDate(new Date(String(p.value))) : '') },
      updated: { valueGetter: (p) => task(p.data)?.updatedAt ?? null, valueFormatter: (p) => (p.value ? formatDate(new Date(String(p.value))) : '') },
    };
    // T-023: the column of a custom field shows the task's value, as a link when it has one; not sortable.
    const fieldDef = (field: CustomField): ColDef<GridRow> => ({
      valueGetter: (p) => {
        const x = task(p.data);
        return x ? (ctx.customValue?.(x.id, field.id) ?? '') : '';
      },
      cellRenderer: (p: ICellRendererParams<GridRow>) => {
        const x = task(p.data);
        const value = x ? (ctx.customValue?.(x.id, field.id) ?? null) : null;
        return value === null ? null : <FieldValue field={field} value={value} testId="grid-cf-value" />;
      },
      sortable: false,
    });
    const fieldById = new Map((props.customFields ?? []).map((f) => [f.id, f]));
    return props.columns.flatMap((c) => {
      const fieldId = customFieldOfColumn(c.id);
      const field = fieldId === null ? undefined : fieldById.get(fieldId);
      if (fieldId !== null) {
        if (!field) return [];
        return [{ ...fieldDef(field), colId: c.id, headerName: field.name, width: c.width ?? 160, hide: c.hidden, comparator: () => 0 }];
      }
      const id = c.id as GridColumn;
      const sortIndex = props.sort.findIndex((s) => s.column === id);
      return {
        ...defs[id],
        colId: id,
        headerName: t(COLUMN_LABELS[id]),
        width: c.width ?? DEFAULT_WIDTHS[id],
        hide: c.hidden,
        sort: sortIndex >= 0 ? (props.sort[sortIndex]?.dir ?? null) : null,
        sortIndex: sortIndex >= 0 ? sortIndex : null,
        // The rows come sorted (logic.ts); the grid keeps their order.
        comparator: () => 0,
      };
    });
  }, [props.columns, props.sort, props.readOnly, props.customFields, ctx, people, sites, tagsById, language]);

  const visibleTaskIndex = (from: number, step: 1 | -1): number | null => {
    const grid = api.current;
    if (!grid) return null;
    const n = grid.getDisplayedRowCount();
    for (let i = from + step; i >= 0 && i < n; i += step) if (grid.getDisplayedRowAtIndex(i)?.data?.kind === 'task') return i;
    return null;
  };
  const focusRow = (index: number) => {
    const grid = api.current;
    if (!grid) return;
    const column = grid.getFocusedCell()?.column.getColId() ?? 'title';
    grid.ensureIndexVisible(index);
    grid.setFocusedCell(index, column);
  };

  const moveFocus = (step: 1 | -1, extend: boolean) => {
    const grid = api.current;
    if (!grid || grid.getEditingCells().length > 0) return;
    const cell = grid.getFocusedCell();
    const inside = document.activeElement?.closest('[data-testid="task-grid"]') != null;
    const from = cell && inside ? cell.rowIndex : step === 1 ? -1 : grid.getDisplayedRowCount();
    const next = visibleTaskIndex(from, step);
    if (next === null) return;
    if (extend) {
      grid.getDisplayedRowAtIndex(from)?.setSelected(true);
      grid.getDisplayedRowAtIndex(next)?.setSelected(true);
    }
    focusRow(next);
  };
  // ↓ ↑ pressed before the grid has its first rows; applied in order once it has them.
  const pendingMoves = useRef<(1 | -1)[]>([]);
  const loading = useRef(props.loading);
  loading.current = props.loading;
  const rowsShown = useRef(false);
  const applyPendingMoves = () => {
    if (loading.current) return;
    rowsShown.current = true;
    if (pendingMoves.current.length === 0) return;
    const steps = pendingMoves.current;
    pendingMoves.current = [];
    const grid = api.current;
    if (!grid || grid.getEditingCells().length > 0) return;
    // The cells are not drawn yet, so the steps are counted here and the focus is set once.
    let at: number | null = null;
    for (const step of steps) at = visibleTaskIndex(at ?? (step === 1 ? -1 : grid.getDisplayedRowCount()), step) ?? at;
    if (at !== null) focusRow(at);
  };
  const latestApply = useRef(applyPendingMoves);
  latestApply.current = applyPendingMoves;

  useImperativeHandle(ref, () => ({
    focusedTask: () => {
      const grid = api.current;
      if (!grid || grid.getEditingCells().length > 0) return null;
      const cell = grid.getFocusedCell();
      const row = cell ? grid.getDisplayedRowAtIndex(cell.rowIndex)?.data : undefined;
      return row?.kind === 'task' ? row.task : null;
    },
    moveFocus: (step, extend = false) => {
      // `g t` and then `j` at once: the rows have not arrived. The key is applied when they have
      // (CI runs 43641062306 and 43570984275).
      if (!extend && !rowsShown.current && (loading.current || !api.current || api.current.getDisplayedRowCount() === 0)) {
        pendingMoves.current.push(step);
        return;
      }
      moveFocus(step, extend);
    },
    toggleFocused: () => {
      const grid = api.current;
      if (grid && grid.getEditingCells().length > 0) return;
      const cell = grid?.getFocusedCell();
      const node = cell ? grid?.getDisplayedRowAtIndex(cell.rowIndex) : undefined;
      if (node?.data?.kind === 'task') node.setSelected(!node.isSelected());
    },
    editTitle: () => {
      const grid = api.current;
      const cell = grid?.getFocusedCell();
      if (grid && cell && grid.getDisplayedRowAtIndex(cell.rowIndex)?.data?.kind === 'task') grid.startEditingCell({ rowIndex: cell.rowIndex, colKey: 'title' });
    },
    clearSelection: () => api.current?.deselectAll(),
    restoreFocus: () => {
      const grid = api.current;
      const cell = grid?.getFocusedCell();
      if (grid && cell) grid.setFocusedCell(cell.rowIndex, cell.column);
    },
    taskIds: () => {
      const grid = api.current;
      const ids: string[] = [];
      if (!grid) return ids;
      for (let i = 0; i < grid.getDisplayedRowCount(); i++) {
        const row = grid.getDisplayedRowAtIndex(i)?.data;
        if (row?.kind === 'task') ids.push(row.task.id);
      }
      return ids;
    },
    focusTask: (taskId) => {
      const grid = api.current;
      if (!grid) return;
      for (let i = 0; i < grid.getDisplayedRowCount(); i++) {
        const row = grid.getDisplayedRowAtIndex(i)?.data;
        if (row?.kind === 'task' && row.task.id === taskId) {
          focusRow(i);
          return;
        }
      }
    },
  }));

  const localeText = useMemo(
    () => ({
      noRowsToShow: t('grid.empty'),
      loadingOoo: t('grid.loading'),
      ariaRowSelect: t('grid.aria.select'),
      ariaRowDeselect: t('grid.aria.deselect'),
      ariaRowSelectAll: t('grid.aria.selectAll'),
      ariaRowToggleSelection: t('grid.aria.toggle'),
      ariaChecked: t('grid.aria.checked'),
      ariaUnchecked: t('grid.aria.unchecked'),
      ariaIndeterminate: t('grid.aria.indeterminate'),
    }),
    [t],
  );

  return (
    <div data-testid="task-grid" lang={language} className="h-[max(360px,calc(100vh-330px))] min-h-[360px] w-full">
      <AgGridReact<GridRow>
        // AG Grid reads its texts once: another language builds the grid again (the view's setup is kept outside it).
        key={language}
        theme={gridTheme}
        loading={props.loading}
        rowData={rows as GridRow[]}
        columnDefs={columnDefs}
        localeText={localeText}
        getRowId={(p) => p.data.key}
        defaultColDef={DEFAULT_COL_DEF}
        rowSelection={ROW_SELECTION}
        selectionColumnDef={SELECTION_COL_DEF}
        isFullWidthRow={isGroupRow}
        fullWidthCellRenderer={GroupRow}
        fullWidthCellRendererParams={fullWidthParams}
        postSortRows={postSortRows}
        stopEditingWhenCellsLoseFocus
        onGridReady={(e) => {
          api.current = e.api;
        }}
        onRowDataUpdated={() => latestApply.current()}
        onSelectionChanged={(e) => {
          const ids = new Set(e.api.getSelectedNodes().flatMap((n) => (n.data?.kind === 'task' ? [n.data.task.id] : [])));
          props.onSelection([...ids]);
        }}
        onSortChanged={(e) => {
          if (!e.source.startsWith('ui')) return;
          const state = e.api
            .getColumnState()
            .filter((c) => c.sort && c.colId !== 'ag-Grid-SelectionColumn')
            .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0));
          props.onSort(state.slice(0, 3).map((c) => ({ column: c.colId as ViewSort['column'], dir: c.sort === 'desc' ? 'desc' : 'asc' })));
        }}
        onColumnResized={(e) => {
          if (e.finished && e.source.startsWith('ui')) props.onColumns(columnsFrom(e.api));
        }}
        onColumnMoved={(e) => {
          if (e.finished && e.source.startsWith('ui')) props.onColumns(columnsFrom(e.api));
        }}
      />
    </div>
  );
});

function isGroupRow(p: { rowNode: { data?: GridRow | undefined } }): boolean {
  return p.rowNode.data?.kind === 'group';
}

/** The columns as the grid has them now: order, width, hidden; the selection column is left out. */
function columnsFrom(api: GridApi<GridRow>): ColumnState[] {
  return api
    .getColumnState()
    .filter((c) => c.colId !== 'ag-Grid-SelectionColumn')
    // AG Grid 36 gives `null` for a column without a width; the view stores no width then.
    .map((c) => ({ id: c.colId as GridColumnId, width: c.width ?? undefined, hidden: c.hide === true }));
}

export const NONE_LABELS: Readonly<Record<GroupKey['by'], MessageKey>> = {
  container: msg('nav.inbox'),
  owner: msg('grid.group.noOwner'),
  site: msg('grid.group.noSite'),
  status: msg('grid.group.none'),
  priority: msg('grid.group.noPriority'),
  tag: msg('grid.group.noTag'),
};
