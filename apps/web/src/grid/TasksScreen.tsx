// The Tasks screen (task T-019; spec § 6 "Tasks": "Data grid: sort, filter, group (by project, owner,
// site …), inline edit, multi-select bulk edit, saved views. Tag and site filter chips"; UC24, UC26;
// § 6.1 "Lists and grid" shortcuts). `/tasks` shows every task with an unsaved setup; `/tasks/views/:id`
// opens a saved view, and reloading that address shows the same filters, sort, grouping and columns
// (C3); `/tasks/tags/:id` opens the tasks of one tag (the tag list of the sidebar). The kanban mode is
// not in the MVP (D-031).
import { focusCaptureLine } from '../shell/focus.ts';
import { EmptyState } from '../components/EmptyState.tsx';
import { useNavigate, useParams } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import { emptyDefinition, type OpenSubtaskChoice, type SavedView, type Site, type Task, type ViewDefinition } from '@valmu/schema';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useTree } from '../containers/data.ts';
import { useCustomFields, useCustomFieldValues } from '../custom-fields/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { usePeople } from '../people/data.ts';
import { useRowWrites } from '../lib/row-writes.ts';
import { useEditorDialog } from '../shell/editor-dialog.tsx';
import { PagePath } from '../shell/breadcrumb.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { useSites } from '../sites/data.ts';
import { useTags } from '../tags/data.ts';
import { ApiFailure, useTaskRowWrites, useTaskWrites } from '../tasks/data.ts';
import { useToday } from '../tasks/fields.tsx';
import { openSubtasks, toggledDone } from '../tasks/logic.ts';
import { CompletePrompt } from '../tasks/TaskDialogs.tsx';
import { errorMessage, useTaskEditor } from '../tasks/TaskEditor.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { GridPrint } from '../print/layouts.tsx';
import { PrintButton } from '../print/PrintView.tsx';
import { workspaceQueryKey } from '../workspace/api.ts';
import { type BulkAction, BulkBar } from './BulkBar.tsx';
import { staleOf, useBulkEdit, useGridTasks, useViews, useViewWrites } from './data.ts';
import { FilterBar, GridToolbar } from './FilterBar.tsx';
import { columnsOf, type GridContext, gridRows, sameDefinition, storedColumns } from './logic.ts';
import { TaskGrid, type TaskGridHandle } from './TaskGrid.tsx';
import { useViewName, ViewBar, viewPath } from './ViewBar.tsx';

/** Whether the keyboard focus is in the editor dialog: the grid's single keys then belong to the editor. */
function focusInEditor(): boolean {
  return document.activeElement?.closest('[data-testid="editor-dialog"]') != null;
}

/** Whether the focus is in the grid, or nowhere (the page after `g t`): then `↑ ↓ j k` move in the grid. */
function focusInGridOrNowhere(): boolean {
  const el = document.activeElement;
  return el === null || el === document.body || el.closest('[data-testid="task-grid"]') != null;
}

const NO_SITES: Site[] = [];

/** A write of a saved view, from the view bar. */
type ViewAction = () => Promise<SavedView | null>;

/** A write of a saved view, given its ID and the version to send. */
type ViewSend = (at: Pick<SavedView, 'id' | 'version'>) => Promise<SavedView>;

type Pending = { kind: 'bulk'; action: BulkAction } | { kind: 'edit'; task: Task; patch: Record<string, unknown> };

export function TasksScreen() {
  const { t, language } = useI18n();
  const params = useParams({ strict: false }) as { viewId?: string; tagId?: string };
  const navigate = useNavigate();
  const client = useQueryClient();
  const workspace = useActiveWorkspace();
  const { tasks, isError } = useGridTasks();
  const { views } = useViews();
  const viewWrites = useViewWrites();
  // The writes of one saved view are chained like the task rows' (`lib/row-writes.ts`): a click sent
  // before the previous one's answer has arrived goes after it, with its version.
  const viewRows = useRowWrites();
  const onView = (view: SavedView, send: ViewSend) => viewRows.write(view.id, view.version, (version) => send({ id: view.id, version }));
  const { tree } = useTree();
  const { data: people } = usePeople();
  const { sites, enabled: sitesOn } = useSites();
  const tagData = useTags();
  // T-023: the custom fields of tasks (live, not archived) as columns and filters, while the feature is on.
  const { fields: allFields, enabled: customFieldsOn } = useCustomFields();
  const taskFields = useMemo(() => (allFields ?? []).filter((f) => f.archivedAt === null && f.appliesTo.includes('task')), [allFields]);
  const taskValues = useCustomFieldValues('task', null);
  const customValueOf = useMemo(() => {
    const byKey = new Map((taskValues ?? []).map((v) => [`${v.entityId}:${v.fieldId}`, v.value]));
    return (taskId: string, fieldId: string) => byKey.get(`${taskId}:${fieldId}`) ?? null;
  }, [taskValues]);
  const today = useToday();
  const taskEditor = useTaskEditor();
  const { close, content } = useEditorDialog();
  // The editor that this screen opened closes when the screen goes away (another screen or workspace), as in T-011's list.
  const opened = useRef(false);
  useEffect(
    () => () => {
      if (opened.current) close();
    },
    [close],
  );
  // Esc closes the editor that the grid opened, and the keyboard is back on the grid's row (spec § 6.1):
  // the row of the last task the dialog showed (T-053). The dialog gives the focus back to the cell
  // it was opened from first, so this waits for the next frame.
  const hadEditor = useRef(false);
  useEffect(() => {
    const open = content !== null;
    if (hadEditor.current && !open && opened.current) {
      requestAnimationFrame(() => {
        if (focusInGridOrNowhere()) grid.current?.restoreFocus();
      });
    }
    hadEditor.current = open;
  }, [content]);
  const editor = useMemo(
    () => ({
      openEdit: (...args: Parameters<typeof taskEditor.openEdit>) => {
        opened.current = true;
        taskEditor.openEdit(...args);
      },
      openCreate: (...args: Parameters<typeof taskEditor.openCreate>) => {
        opened.current = true;
        taskEditor.openCreate(...args);
      },
    }),
    [taskEditor],
  );
  const writes = useTaskWrites();
  const bulk = useBulkEdit();
  const nameOf = useViewName();
  const grid = useRef<TaskGridHandle>(null);
  const [gridFocused, setGridFocused] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; alert: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Pending | null>(null);

  // The open view and the setup being shown: the view's own until the user changes something.
  const active: SavedView | null = params.viewId ? (views?.find((v) => v.id === params.viewId) ?? null) : null;
  const key = `${params.viewId ?? ''}|${params.tagId ?? ''}`;
  const base = useMemo<ViewDefinition>(() => {
    if (active) return active.definition;
    const empty = emptyDefinition();
    return params.tagId ? { ...empty, filters: { tagIds: [params.tagId] } } : empty;
  }, [active, params.tagId]);
  const [draft, setDraft] = useState<{ key: string; definition: ViewDefinition } | null>(null);
  const definition = draft?.key === key ? draft.definition : base;
  const setDefinition = (next: ViewDefinition) => setDraft({ key, definition: next });
  const dirty = !sameDefinition(definition, base);

  const ctx = useMemo<GridContext>(() => {
    const items = new Map((tree?.items ?? []).map((i) => [i.id, i.name ?? '']));
    return {
      today,
      inboxId: tree?.inbox.id ?? '',
      mePersonId: people?.mePersonId ?? null,
      sitesOn,
      tagsOf: (id) => tagData.byItem.get(id) ?? [],
      containerName: (id) => items.get(id) ?? '',
      personName: (id) => people?.personById.get(id)?.name ?? '',
      siteName: (id) => sites?.find((s) => s.id === id)?.name ?? '',
      tagName: (id) => tagData.byId.get(id)?.name ?? '',
      locale: language,
      customFieldsOn,
      customValue: customValueOf,
    };
  }, [tree, people, sitesOn, sites, tagData, today, language, customFieldsOn, customValueOf]);
  const rows = useMemo(() => (tasks ? gridRows(tasks, definition, ctx) : []), [tasks, definition, ctx]);
  const columns = useMemo(() => columnsOf(definition, sitesOn, taskFields.map((f) => f.id)), [definition, sitesOn, taskFields]);
  const taskById = useMemo(() => new Map((tasks ?? []).map((x) => [x.id, x])), [tasks]);
  const shownCount = rows.filter((r) => r.kind === 'task').length;

  // --- writes ---------------------------------------------------------------------------------

  const refreshGrid = useCallback(() => client.invalidateQueries({ queryKey: workspaceQueryKey(workspace.id, 'grid-tasks') }), [client, workspace.id]);

  // The writes of one task are chained (`useTaskRowWrites`): a second key pressed before the first
  // key's answer has arrived waits for it and is sent with its version, so it is not refused as a
  // conflict with itself (CI run 43630581068). A change made elsewhere still raises the version past
  // it and is refused (spec § 3.3).
  const rowWrites = useTaskRowWrites();
  const edit = useCallback(
    async (task: Task, patch: Record<string, unknown>) => {
      setError(null);
      try {
        // A grid edit is one version (UC23): never merged.
        await rowWrites.write(task.id, task.version, (version) => writes.update({ id: task.id, version }, patch, false));
      } catch (err) {
        if (err instanceof ApiFailure && err.code === 'open-subtasks') setAsking({ kind: 'edit', task, patch });
        else setError(t(errorMessage(err)));
      } finally {
        await refreshGrid();
      }
    },
    [writes, rowWrites, refreshGrid, t],
  );

  const onGridEdit = useCallback((task: Task, patch: Record<string, unknown>) => void edit(task, patch), [edit]);

  const apply = async (action: BulkAction, openSubtasks?: OpenSubtaskChoice) => {
    const selected = selection.flatMap((id) => taskById.get(id) ?? []);
    if (selected.length === 0 || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      // The keys' writes of these tasks first; the bulk edit is then based on their versions.
      await rowWrites.settled(selected.map((x) => x.id));
      const result = await bulk({ tasks: selected.map((x) => ({ id: x.id, expectedVersion: rowWrites.version(x.id, x.version) })), ...action, ...(openSubtasks ? { openSubtasks } : {}) });
      setMessage({ text: t('grid.bulk.done', { count: result.tasks.length }), alert: false });
    } catch (err) {
      const stale = staleOf(err);
      if (stale) setMessage({ text: t('grid.bulk.stale', { count: stale.tasks.length + stale.missing.length }), alert: true });
      else if (err instanceof ApiFailure && err.code === 'open-subtasks') setAsking({ kind: 'bulk', action });
      else setMessage({ text: t(errorMessage(err)), alert: true });
    } finally {
      setBusy(false);
    }
  };

  const runView = async (action: ViewAction, done: MessageKey) => {
    setBusy(true);
    setError(null);
    try {
      const view = await action();
      setMessage({ text: t(done), alert: false });
      return view;
    } catch (err) {
      setError(t(errorMessage(err)));
      return null;
    } finally {
      setBusy(false);
    }
  };

  // --- shortcuts (spec § 6.1 "Lists and grid") --------------------------------------------------

  const focused = () => grid.current?.focusedTask() ?? null;
  const inGrid = (handler: (task: Task) => void) => () => {
    if (focusInEditor()) return;
    const task = focused();
    if (task) handler(task);
  };
  // T-053 (`D-093`): the editor dialog steps through the task rows as shown and moves the grid's focused row with it.
  const open = useCallback(
    (task: Task, focus?: Parameters<typeof editor.openEdit>[1]) =>
      editor.openEdit(task.id, focus, { ids: () => grid.current?.taskIds() ?? [], onShow: (id) => grid.current?.focusTask(id) }),
    [editor],
  );
  useShortcut('list.down', () => {
    if (!focusInEditor() && focusInGridOrNowhere()) grid.current?.moveFocus(1);
  });
  useShortcut('list.up', () => {
    if (!focusInEditor() && focusInGridOrNowhere()) grid.current?.moveFocus(-1);
  });
  useShortcut('list.extendDown', () => grid.current?.moveFocus(1, true), gridFocused);
  useShortcut('list.extendUp', () => grid.current?.moveFocus(-1, true), gridFocused);
  useShortcut('list.select', () => grid.current?.toggleFocused(), gridFocused);
  useShortcut('list.open', inGrid((task) => open(task)), gridFocused);
  useShortcut('list.editTitle', () => grid.current?.editTitle(), gridFocused);
  useShortcut('list.done', inGrid((task) => void edit(task, { status: toggledDone(task.status) })), gridFocused);
  useShortcut('list.priority1', inGrid((task) => void edit(task, { priority: 1 })), gridFocused);
  useShortcut('list.priority2', inGrid((task) => void edit(task, { priority: 2 })), gridFocused);
  useShortcut('list.priority3', inGrid((task) => void edit(task, { priority: 3 })), gridFocused);
  useShortcut('list.due', inGrid((task) => open(task, 'due')), gridFocused);
  useShortcut('list.move', inGrid((task) => open(task, 'container')), gridFocused);
  useShortcut('list.tags', inGrid((task) => open(task, 'tags')), gridFocused);
  useShortcut('list.waiting', inGrid((task) => open(task, 'waiting')), gridFocused);
  useShortcut('list.subtask', inGrid((task) => editor.openCreate(task.containerId, task.parentTaskId ?? task.id)), gridFocused);
  useShortcut('list.new', () => editor.openCreate(tree?.inbox.id ?? ''), gridFocused && tree !== undefined);
  useShortcut(
    'list.trash',
    inGrid((task) => {
      grid.current?.moveFocus(1);
      void rowWrites
        .write(task.id, task.version, (version) => writes.remove({ id: task.id, version }))
        .catch((err: unknown) => setError(t(errorMessage(err))))
        .finally(() => void refreshGrid());
    }),
    gridFocused,
  );

  // T-044: Tasks › view or tag; the screen alone is Tasks.
  const ownName = active ? nameOf(active) : params.tagId ? tagData.byId.get(params.tagId)?.name : undefined;
  const pagePath = (
    <PagePath parts={params.viewId || params.tagId ? [{ label: t('nav.tasks'), to: '/tasks' }, { label: ownName ?? '…' }] : [{ label: t('nav.tasks') }]} nav="tasks" />
  );

  if (params.viewId && views && !active) {
    return (
      <div className="flex flex-col gap-2 p-4" data-testid="tasks-screen">
        {pagePath}
        <h1 className="text-lg font-semibold">{t('nav.tasks')}</h1>
        <p role="alert" data-testid="view-missing" className="text-sm text-danger">
          {t('view.missing')}
        </p>
        <Button size="sm" className="self-start" onClick={() => void navigate({ to: '/tasks' })}>
          {t('view.all')}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="tasks-screen">
      {pagePath}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">{t('nav.tasks')}</h1>
        <span data-testid="grid-count" className="text-xs text-muted">
          {tasks ? t('grid.count', { shown: shownCount, total: tasks.length }) : ''}
        </span>
        <Button size="sm" variant="primary" className="ml-auto" data-testid="grid-new" disabled={!tree} onClick={() => tree && editor.openCreate(tree.inbox.id)}>
          {t('task.new')}
        </Button>
        {/* T-031: the current view: its filters, sort, grouping and visible columns. */}
        <PrintButton>
          <GridPrint
            title={active ? nameOf(active) : t('view.all')}
            rows={rows}
            columns={columns}
            ctx={ctx}
            people={people}
            sites={sites ?? NO_SITES}
            tagsById={tagData.byId}
            customFields={taskFields}
            shown={shownCount}
            total={tasks?.length ?? 0}
          />
        </PrintButton>
      </div>
      {views ? (
        <ViewBar
          views={views}
          active={active}
          dirty={dirty}
          busy={busy}
          onSave={() => active && void runView(() => onView(active, (at) => viewWrites.update(at, { definition })), msg('view.saved'))}
          onCreate={(name) =>
            void runView(async () => {
              const created = await viewWrites.create({ name, definition });
              setDraft(null);
              await navigate({ to: viewPath(created) });
              return created;
            }, msg('view.created'))
          }
          onRename={(name) => active && void runView(() => onView(active, (at) => viewWrites.update(at, { name })), msg('view.renamed'))}
          onPin={(pinned) => active && void runView(() => onView(active, (at) => viewWrites.update(at, { pinned })), pinned ? msg('view.pinDone') : msg('view.unpinDone'))}
          onReset={() =>
            active &&
            void runView(async () => {
              const reset = await onView(active, (at) => viewWrites.reset(at));
              setDraft(null);
              return reset;
            }, msg('view.resetDone'))
          }
          onDelete={() =>
            active &&
            void runView(async () => {
              const removed = await onView(active, (at) => viewWrites.remove(at));
              setDraft(null);
              await navigate({ to: '/tasks' });
              return removed;
            }, msg('view.deleted'))
          }
        />
      ) : null}
      {message && selection.length === 0 ? (
        <p role="status" data-testid="view-message" className="text-xs text-muted">
          {message.text}
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-testid="grid-error" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
      <FilterBar definition={definition} onChange={setDefinition} tree={tree} people={people} sites={sites ?? []} sitesOn={sitesOn} tags={tagData.tags ?? []} customFields={taskFields} />
      <GridToolbar definition={definition} onChange={setDefinition} columns={columns} sitesOn={sitesOn} customFields={taskFields} />
      {selection.length > 0 ? (
        <BulkBar
          count={selection.length}
          people={people}
          sites={sites ?? []}
          sitesOn={sitesOn}
          tags={tagData.tags ?? []}
          busy={busy}
          message={message}
          onApply={(action) => void apply(action)}
          onClear={() => {
            grid.current?.clearSelection();
            setMessage(null);
          }}
        />
      ) : null}
      {isError ? <p className="text-sm text-danger">{t('grid.error.load')}</p> : null}
      {/* T-043: no task in the workspace, or none that the filter lets through. */}
      {tasks && tasks.length === 0 ? (
        <EmptyState
          testId="grid-empty"
          heading={t('empty.tasks.heading')}
          text={t('empty.tasks.text')}
          action={
            <Button size="sm" data-testid="empty-capture" onClick={focusCaptureLine}>
              {t('empty.capture')}
            </Button>
          }
        />
      ) : tasks && shownCount === 0 ? (
        <EmptyState
          testId="grid-empty"
          heading={t('empty.tasksFilter.heading')}
          text={t('empty.tasksFilter.text')}
          action={
            <Button size="sm" data-testid="empty-clear-filter" onClick={() => setDefinition({ ...definition, filters: {} })}>
              {t('empty.tasksFilter.clear')}
            </Button>
          }
        />
      ) : null}
      <section
        onFocus={() => setGridFocused(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setGridFocused(false);
        }}
        aria-label={active ? nameOf(active) : t('view.all')}
      >
        <TaskGrid
          ref={grid}
          rows={rows}
          columns={columns}
          sort={definition.sort}
          ctx={ctx}
          people={people}
          sites={sitesOn ? (sites ?? NO_SITES) : NO_SITES}
          tagsById={tagData.byId}
          customFields={taskFields}
          readOnly={workspace.role === 'viewer'}
          loading={tasks === undefined}
          onEdit={onGridEdit}
          onOpen={open}
          onSelection={setSelection}
          onSort={(sort) => setDefinition({ ...definition, sort })}
          onColumns={(next) => setDefinition({ ...definition, columns: storedColumns(next, definition.columns, sitesOn) })}
        />
      </section>
      <CompletePrompt
        open={asking !== null}
        count={asking === null || !tasks ? 0 : asking.kind === 'edit' ? openSubtasks(tasks, asking.task.id).length : selection.flatMap((id) => openSubtasks(tasks, id)).filter((s) => !selection.includes(s.id)).length}
        onChoose={(choice) => {
          const pending = asking;
          setAsking(null);
          if (!pending || !choice) return;
          if (pending.kind === 'bulk') void apply(pending.action, choice);
          else void edit(pending.task, { ...pending.patch, openSubtasks: choice });
        }}
      />
    </div>
  );
}
