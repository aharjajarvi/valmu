// The open tasks of one site across every project (task T-013; spec UC6 "open on-site tasks across
// all projects", UC32 "a visit to one site needs the open tasks there across all projects"): the
// page `/sites/$siteId`, and the Site visit screen that lists the sites with their open counts. A
// task has one site, so it is listed once. The mobile visit checklist with large tick boxes and
// quick add (spec § 6 "Site visit") is not built here (docs/tasks/T-013.md, Goal).
//
// T-037 O2 (finding F10 of T-032): each row has the status control of the task list as its done box,
// and `d` (shortcut row `list.done`) marks the task of the focused row done; `↓ ↑` (`list.down`,
// `list.up`) move between the rows. Both write through the task list's write path (`useStatusWrite`):
// one versioned change, refused for a stale row. A done task leaves the list.
import { EmptyState } from '../components/EmptyState.tsx';
import { Link, useParams } from '@tanstack/react-router';
import { PagePath } from '../shell/breadcrumb.tsx';
import { msg, type MessageKey } from '@valmu/i18n';
import type { Task } from '@valmu/schema';
import { useEffect, useRef, useState } from 'react';
import { useTree } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { settingsPath } from '../settings/sections.ts';
import { FeatureOff } from '../shell/EmptyScreen.tsx';
import { useEditorDialog } from '../shell/editor-dialog.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { type Direction, indexAfterMoves, useListMoves } from '../shortcuts/list-moves.ts';
import { useDateLabel } from '../tasks/fields.tsx';
import { toggledDone } from '../tasks/logic.ts';
import { errorMessage, useTaskEditor } from '../tasks/TaskEditor.tsx';
import { type Action, TaskStatusButton, useStatusWrite } from '../tasks/TaskList.tsx';
import { useSites, useSitesEnabled, useSiteTasks } from './data.ts';
import { pickableSites } from './logic.ts';

/** `/sites/$siteId`. */
export function SitePage() {
  const { t } = useI18n();
  const params = useParams({ strict: false }) as { siteId?: string };
  const siteId = params.siteId ?? '';
  const { data, isError } = useSiteTasks(siteId);
  const { tree } = useTree();
  const editor = useTaskEditor();
  const { close } = useEditorDialog();
  const dateLabel = useDateLabel();
  const enabled = useSitesEnabled();
  const opened = useRef(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const run = async (action: Action) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const { setStatus, prompt } = useStatusWrite(run, undefined);

  // The row that has the keyboard focus (its title or its done box), and the title buttons of every row.
  const titles = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[data-testid="site-task-title"]') ?? []);
  const focusedRow = (): number => titles().findIndex((b) => b.closest('li')?.contains(document.activeElement) ?? false);
  const moveFocus = (directions: readonly Direction[]) => {
    const all = titles();
    if (all.length === 0) return;
    all[indexAfterMoves(focusedRow(), directions, all.length)]?.focus();
  };
  // ↓ ↑ pressed before the site's tasks have arrived are applied when they arrive.
  const move = useListMoves(data !== undefined, moveFocus);
  useShortcut('list.down', () => move(1), enabled);
  useShortcut('list.up', () => move(-1), enabled);
  useShortcut(
    'list.done',
    () => {
      const i = focusedRow();
      const task = i < 0 ? undefined : data?.tasks[i];
      if (!task) return;
      // The focus goes to the next row (or the one before), since a done task leaves the list.
      const all = titles();
      (all[i + 1] ?? all[i - 1])?.focus();
      setStatus(task, toggledDone(task.status));
    },
    enabled,
  );

  // The editor closes when the page goes away (like the task lists, T-011).
  useEffect(
    () => () => {
      if (opened.current) close();
    },
    [close],
  );

  // A disabled feature disappears completely (spec § 3.1); its routes answer "feature disabled".
  if (!enabled) return <FeatureOff label={msg('nav.siteVisit')} />;
  if (isError) return <h1 className="text-xl font-bold">{t('site.notFound')}</h1>;
  if (!data) return <p className="text-sm text-muted">{t('project.loading')}</p>;
  const placeOf = (task: Task): string => {
    if (tree && task.containerId === tree.inbox.id) return t('nav.inbox');
    return tree?.items.find((i) => i.id === task.containerId)?.name ?? '';
  };
  return (
    <div data-testid="site-page" data-site-id={data.site.id} className="flex flex-col gap-3">
      {/* T-044: Site visit › name. */}
      <PagePath parts={[{ label: t('nav.siteVisit'), to: '/site-visit' }, { label: data.site.name }]} nav="site-visit" />
      <h1 className="flex items-center gap-2 text-xl font-bold">
        <span data-testid="site-page-name">{data.site.name}</span>
        {data.site.captureCode ? <span className="font-mono text-base font-normal text-muted">{`+${data.site.captureCode}`}</span> : null}
      </h1>
      {data.site.archivedAt ? (
        <p role="status" className="text-[13px] text-muted">
          {t('site.page.archived')}
        </p>
      ) : null}
      <p data-testid="site-page-count" className="text-[13px] text-muted">
        {t('site.page.count', { count: data.tasks.length })}
      </p>
      {error ? (
        <p role="alert" data-testid="task-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      <ul ref={list} aria-label={t('site.page.listLabel', { name: data.site.name })} data-testid="site-tasks" className="flex flex-col rounded-md border border-line">
        {data.tasks.map((task) => (
          <li key={task.id} data-testid="site-task" data-task-id={task.id} className="flex min-h-8 items-center gap-2 border-b border-line bg-surface px-2 py-0.5 text-[13px] last:border-b-0">
            <TaskStatusButton
              task={task}
              label={task.status === 'done' ? t('site.task.notDone', { title: task.title }) : t('site.task.done', { title: task.title })}
              onClick={() => setStatus(task, toggledDone(task.status))}
            />
            <button
              type="button"
              data-testid="site-task-title"
              className="min-w-0 flex-1 truncate text-left hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => {
                opened.current = true;
                editor.openEdit(task.id);
              }}
            >
              {task.title}
            </button>
            {task.needsPresence ? (
              <span data-testid="site-task-presence" className="flex-none text-xs font-semibold text-fg">
                {t('site.needsPresence')}
              </span>
            ) : null}
            <span data-testid="site-task-container" className="flex-none text-xs text-muted">
              {placeOf(task)}
            </span>
            {task.dueDate ? <span className="flex-none text-xs text-muted">{dateLabel(task.dueDate)}</span> : null}
          </li>
        ))}
      </ul>
      {data.tasks.length === 0 ? (
        <p data-testid="site-tasks-empty" className="text-sm text-muted">
          {t('site.page.empty')}
        </p>
      ) : null}
      {prompt}
    </div>
  );
}

/** The Site visit screen (`/site-visit`): the sites that are not archived, each with its open count and a link to its list. */
export function SiteVisitScreen() {
  const { t } = useI18n();
  const { sites } = useSites();
  const list = pickableSites(sites ?? []);
  return (
    <div data-testid="site-visit" className="flex flex-col gap-3">
      <h1 className="text-xl font-bold">{t('nav.siteVisit')}</h1>
      <p className="text-[13px] text-muted">{t('site.visit.intro')}</p>
      {sites && list.length === 0 ? (
        <EmptyState
          testId="site-visit-empty"
          heading={t('empty.sites.heading')}
          text={t('empty.sites.text')}
          action={
            <Link to={settingsPath('sites')} data-testid="site-visit-settings" className="text-[13px] text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              {t('empty.sites.open')}
            </Link>
          }
        />
      ) : null}
      <ul data-testid="site-visit-list" className="flex flex-col rounded-md border border-line">
        {list.map((s) => (
          <li key={s.id} className="flex min-h-8 items-center gap-2 border-b border-line bg-surface px-2 text-[13px] last:border-b-0">
            <Link data-testid="site-visit-link" data-site-id={s.id} to="/sites/$siteId" params={{ siteId: s.id }} className="min-w-0 flex-1 truncate font-semibold hover:underline">
              {s.name}
            </Link>
            <span data-testid="site-visit-open" className="text-xs text-muted">
              {t('site.group.open', { count: s.usage.openTasks })}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
