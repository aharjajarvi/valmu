// The Overview screen (task T-021; spec UC18 "what next", UC30, § 6 "Overview", § 6.3 mockup):
// the counters, each opening the list it counts; Next 5 with the reason of each task; the widgets
// "waiting on others" (longest first), "my tasks", "on-site per site" (feature `sites`) and "stale
// tasks" (feature `weekly-review`); and the project table with its three views. Everything comes
// from one request (`GET overview`), computed by the rules of spec § 7 on the server.
import { type MessageKey, msg } from '@valmu/i18n';
import type { FeatureKey, OverviewResponse, Task } from '@valmu/schema';
import { type ReactNode, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { TaskLinks, useCloseEditorOnLeave } from '../people/TaskPeople.tsx';
import { useTaskEditor } from '../tasks/TaskEditor.tsx';
import { Today } from '../shell/Today.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { useNextReasonText } from './AttentionMark.tsx';
import { useOverview } from './data.ts';
import { ProjectTable, type ProjectView } from './ProjectTable.tsx';

type CounterId = 'overdue' | 'dueToday' | 'dueSoon' | 'waiting' | 'inbox' | 'flagged';

const COUNTERS: readonly { id: CounterId; label: MessageKey; tone?: 'danger' | 'warn' }[] = [
  { id: 'overdue', label: msg('overview.counter.overdue'), tone: 'danger' },
  { id: 'dueToday', label: msg('overview.counter.dueToday'), tone: 'warn' },
  { id: 'dueSoon', label: msg('overview.counter.dueSoon') },
  { id: 'waiting', label: msg('overview.counter.waiting') },
  { id: 'inbox', label: msg('overview.counter.inbox') },
  { id: 'flagged', label: msg('overview.counter.flagged') },
];

function Panel({ testId, title, children, className }: { testId: string; title: ReactNode; children: ReactNode; className?: string }) {
  const id = `${testId}-heading`;
  return (
    <section data-testid={testId} aria-labelledby={id} className={cn('flex min-w-0 flex-col gap-1.5 rounded-md border border-line bg-surface p-3', className)}>
      <h2 id={id} className="text-sm font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function NextFive({ data }: { data: OverviewResponse }) {
  const { t } = useI18n();
  const editor = useTaskEditor();
  const opened = useCloseEditorOnLeave();
  const reasonText = useNextReasonText();
  const names = new Map(data.projects.map((p) => [p.containerId, p.name]));
  const where = (task: Task) => names.get(task.containerId) ?? t('nav.inbox');
  if (data.next.length === 0)
    return (
      <p data-testid="next-empty" className="text-sm text-muted">
        {t('overview.next.empty')}
      </p>
    );
  return (
    <ol data-testid="next-list" className="flex flex-col">
      {data.next.map(({ task, reason }, i) => (
        <li key={task.id} data-testid="next-row" data-task-id={task.id} data-reason={reason.kind} className="flex items-start gap-2 border-b border-line py-1.5 text-[13px] last:border-b-0">
          <span aria-hidden="true" className="w-4 flex-none font-mono text-muted">
            {i + 1}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <button
              type="button"
              data-testid="next-title"
              className="min-w-0 truncate text-left text-fg hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              onClick={() => {
                opened();
                editor.openEdit(task.id);
              }}
            >
              {task.title}
            </button>
            <span className="truncate text-xs text-muted">{where(task)}</span>
          </span>
          <span
            data-testid="next-reason"
            className={cn('flex-none text-right text-xs', reason.kind === 'overdue' ? 'text-danger' : reason.kind === 'due-soon' && reason.days === 0 ? 'text-warn' : 'text-muted')}
          >
            {reasonText(reason)}
          </span>
        </li>
      ))}
    </ol>
  );
}

function SitesWidget({ data }: { data: OverviewResponse }) {
  const { t } = useI18n();
  const groups = data.sites ?? [];
  return (
    // T-043: the heading opens the Site visit screen, which has no navigation entry (spec § 6 "Site visit").
    <Panel
      testId="overview-sites"
      title={
        <Link to="/site-visit" data-testid="overview-sites-open" className="text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          {t('overview.sites.title')}
        </Link>
      }
    >
      {groups.length === 0 ? (
        <p data-testid="overview-sites-empty" className="text-sm text-muted">
          {t('overview.sites.empty')}
        </p>
      ) : (
        groups.map((g) => (
          <section key={g.siteId ?? 'none'} data-testid="overview-site-group" aria-label={g.name ?? t('overview.sites.noSite')} className="flex flex-col gap-0.5">
            <h3 className="flex items-baseline gap-2 text-xs font-semibold text-muted">
              <span data-testid="overview-site-name">{g.name ?? t('overview.sites.noSite')}</span>
              {g.archived ? <span className="font-normal">{t('overview.sites.archived')}</span> : null}
              <span className="ml-auto font-mono">{g.tasks.length}</span>
            </h3>
            <TaskLinks tasks={g.tasks} testId="overview-site-tasks" empty={msg('overview.sites.empty')} />
          </section>
        ))
      )}
    </Panel>
  );
}

export function OverviewScreen() {
  const { t } = useI18n();
  const { data, isError } = useOverview();
  const features: readonly FeatureKey[] = useActiveWorkspace().settings.features;
  const [open, setOpen] = useState<CounterId | null>(null);
  const [view, setView] = useState<ProjectView>('attention');
  const tableRef = useRef<HTMLTableElement>(null);

  if (isError)
    return (
      <p role="alert" className="text-danger">
        {t('overview.error')}
      </p>
    );
  if (!data)
    return (
      <div data-testid="overview-screen" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="text-xl font-bold">{t('nav.overview')}</h1>
          <Today />
        </div>
        <p className="text-sm text-muted">{t('project.loading')}</p>
      </div>
    );

  const flagged = data.projects.filter((p) => p.level !== 'quiet');
  const lists: Record<Exclude<CounterId, 'flagged'>, Task[]> = {
    overdue: data.lists.overdue,
    dueToday: data.lists.dueToday,
    dueSoon: data.lists.dueSoon,
    waiting: data.lists.waiting,
    inbox: data.lists.inbox,
  };
  const count = (id: CounterId) => (id === 'flagged' ? flagged.length : lists[id].length);
  const label = (key: MessageKey) => t(key, { days: data.settings.dueSoonDays });
  const opened = COUNTERS.find((c) => c.id === open);

  const choose = (id: CounterId) => {
    if (id === 'flagged') {
      setOpen(null);
      setView('attention');
      tableRef.current?.focus();
      return;
    }
    setOpen(open === id ? null : id);
  };

  return (
    <div data-testid="overview-screen" className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-xl font-bold">{t('nav.overview')}</h1>
        {/* T-043: today's date and ISO week are on the heading line (spec § 6 "Overview"). */}
        <Today />
        <span data-testid="overview-summary" className="text-[13px] text-muted">
          {t('overview.summary', { projects: data.projects.length, flagged: flagged.length })}
        </span>
      </div>

      <fieldset aria-label={t('overview.counters')} data-testid="overview-counters" className="m-0 flex min-w-0 flex-wrap gap-2.5 border-0 p-0">
        {COUNTERS.map((c) => {
          const n = count(c.id);
          return (
            <button
              key={c.id}
              type="button"
              data-testid={`counter-${c.id}`}
              aria-pressed={c.id === 'flagged' ? undefined : open === c.id}
              onClick={() => choose(c.id)}
              className={cn(
                'flex min-w-[120px] flex-col items-start gap-0.5 rounded-md border bg-surface px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                open === c.id ? 'border-accent' : 'border-line',
              )}
            >
              <b data-testid="counter-value" className={cn('font-mono text-xl', n > 0 && c.tone === 'danger' && 'text-danger', n > 0 && c.tone === 'warn' && 'text-warn')}>
                {n}
              </b>
              <span className="text-xs text-muted">{label(c.label)}</span>
            </button>
          );
        })}
      </fieldset>

      {opened && opened.id !== 'flagged' ? (
        <Panel testId="counter-panel" title={label(opened.label)}>
          <TaskLinks tasks={lists[opened.id]} testId="counter-list" empty={msg('overview.list.empty')} showWaiting={opened.id === 'waiting'} />
        </Panel>
      ) : null}

      <div className="grid gap-3.5 lg:grid-cols-2">
        <Panel testId="overview-next" title={t('overview.next.title')}>
          <NextFive data={data} />
        </Panel>
        <Panel testId="waiting-tasks" title={t('task.waiting.others')}>
          <TaskLinks tasks={data.lists.waiting} testId="waiting-tasks-list" empty={msg('task.waiting.othersNone')} showWaiting />
        </Panel>
        <Panel testId="my-tasks" title={t('task.owner.myTasks')}>
          <TaskLinks tasks={data.lists.mine} testId="my-tasks-list" empty={msg('task.owner.myTasksNone')} />
        </Panel>
        {features.includes('sites') && data.sites ? <SitesWidget data={data} /> : null}
        {features.includes('weekly-review') && data.lists.stale ? (
          <Panel testId="overview-stale" title={t('overview.stale.title', { days: data.settings.staleDays })}>
            <TaskLinks tasks={data.lists.stale} testId="stale-list" empty={msg('overview.stale.empty')} />
          </Panel>
        ) : null}
      </div>

      <ProjectTable rows={data.projects} folders={data.folders} view={view} onView={setView} limit={data.settings.priorityOneLimit} tableRef={tableRef} />
    </div>
  );
}
