// The print layouts of the MVP (task T-031; spec UC29, § 13 v0.1 "Print to PDF for notes, task lists,
// meeting notes and project status"): a note or log entry, the log of a project, the task list of a
// project (or the Inbox) as shown, meeting notes with the agenda outcomes and decisions, the project
// status page, and the current view of the tasks grid. Each reads the same data as its page and draws
// it as plain text and tables: no controls, no app navigation, and no column that can clip (a cell
// wraps instead; print.css).
import type { MessageKey } from '@valmu/i18n';
import { type ContainerItem, customFieldOfColumn, type CustomField, type GridColumn, type Site, type Tag, type Task } from '@valmu/schema';
import { useMemo } from 'react';
import { useItem, useTree } from '../containers/data.ts';
import { KIND_LABELS, STATUS_LABELS } from '../containers/labels.tsx';
import { MarkdownView } from '../editor/MarkdownView.tsx';
import type { ColumnState, GridContext, GridRow, GroupKey } from '../grid/logic.ts';
import { groupName } from '../grid/logic.ts';
import { COLUMN_LABELS, NONE_LABELS } from '../grid/TaskGrid.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useMeeting } from '../meetings/data.ts';
import { OUTCOME_LABELS, OUTCOME_SYMBOLS, useItemName } from '../meetings/parts.tsx';
import { useNote, useNotes } from '../notes/data.ts';
import { NOTE_TYPE_LABELS } from '../notes/labels.ts';
import { type PeopleData, usePeople } from '../people/data.ts';
import { targetName } from '../people/PersonPicker.tsx';
import { useTasks } from '../tasks/data.ts';
import { priorityText, STATUS_SYMBOLS, TASK_STATUS_LABELS, useDateLabel } from '../tasks/fields.tsx';
import { isOpen, openSubtasks, type TaskRow, type TaskView, taskRows } from '../tasks/logic.ts';
import { PrintLoading, PrintSheet } from './PrintView.tsx';

type T = (key: MessageKey, params?: Record<string, string | number>) => string;

/** The class of a cell of the user's text: a word longer than the column breaks anywhere (print.css). */
const WRAP = 'valmu-print-wrap';
/** Grid columns of the app's own short texts (a status, a priority, a date); every other column is the user's text. */
const SHORT_COLUMNS: ReadonlySet<string> = new Set<GridColumn>(['status', 'priority', 'due', 'start', 'created', 'updated']);

const statusText = (t: T, task: Task): string => `${STATUS_SYMBOLS[task.status]} ${t(TASK_STATUS_LABELS[task.status])}`;
const closed = (task: Task): boolean => task.status === 'done' || task.status === 'dropped';

/** The name of a project or area for the header, `null` for the Inbox or nothing. */
function useContainerName(): (id: string | null) => string | null {
  const { tree } = useTree();
  return (id) => {
    if (id === null || !tree || id === tree.inbox.id) return null;
    return tree.items.find((i) => i.id === id)?.name ?? null;
  };
}

/** The text of a note, log entry or meeting; "no text" for an empty one. */
function Body({ markdown, testId }: { markdown: string; testId: string }) {
  const { t } = useI18n();
  if (markdown.trim() === '') return <p className="valmu-print-closed">{t('print.noText')}</p>;
  return <MarkdownView markdown={markdown} testId={testId} />;
}

// --- note, log ------------------------------------------------------------------------------------

/** A note, reference note or log entry: its title, type, date and text. */
export function NotePrint({ noteId }: { noteId: string }) {
  const { t } = useI18n();
  const { note } = useNote(noteId);
  const containerName = useContainerName();
  const dateLabel = useDateLabel();
  if (!note) return <PrintLoading />;
  const type = t(NOTE_TYPE_LABELS[note.type]);
  const date = note.date ? dateLabel(note.date) : null;
  return (
    <PrintSheet kind="note" title={note.title ?? (date ? `${type} ${date}` : type)} project={containerName(note.containerId)}>
      <p className="valmu-print-meta">
        <span>{type}</span>
        {date ? <span data-testid="print-note-date">{date}</span> : null}
      </p>
      <Body markdown={note.bodyMd} testId="print-note-body" />
    </PrintSheet>
  );
}

/** The log of a project or area: every entry in full, newest first (as its Log tab). */
export function LogPrint({ item }: { item: ContainerItem }) {
  const { t } = useI18n();
  const { notes } = useNotes(item.id, 'log');
  const dateLabel = useDateLabel();
  if (!notes) return <PrintLoading />;
  return (
    <PrintSheet kind="log" title={t('print.log.title', { name: item.name ?? '' })} project={item.name}>
      {notes.length === 0 ? <p>{t('log.none')}</p> : null}
      {notes.map((note) => (
        <section key={note.id} className="valmu-print-entry" data-testid="print-log-entry">
          <h2>{[note.date ? dateLabel(note.date) : '', note.title ?? ''].filter((x) => x !== '').join(' · ')}</h2>
          <Body markdown={note.bodyMd} testId="print-log-body" />
        </section>
      ))}
    </PrintSheet>
  );
}

// --- the task list of a project -------------------------------------------------------------------

export interface TaskListGroup {
  /** The heading of a site group; null when the list is not grouped. */
  label: string | null;
  rows: readonly TaskRow[];
}

/** The task list of a project, area or the Inbox as the list shows it: its view, sort, site filter and grouping. */
export function TaskListPrint({ containerId, groups, view, sites }: { containerId: string; groups: readonly TaskListGroup[]; view: TaskView; sites: readonly Site[] | null }) {
  const { t } = useI18n();
  const containerName = useContainerName();
  const dateLabel = useDateLabel();
  const { tree } = useTree();
  if (!tree) return <PrintLoading />;
  const name = containerName(containerId);
  const siteName = (id: string | null) => (id === null ? '' : (sites?.find((s) => s.id === id)?.name ?? ''));
  const count = groups.reduce((n, g) => n + g.rows.length, 0);
  return (
    <PrintSheet kind="task-list" title={t('print.tasks.title', { name: name ?? t('nav.inbox') })} project={name}>
      <p className="valmu-print-meta">{t('print.count', { count })}</p>
      {count === 0 ? <p>{t('task.empty')}</p> : null}
      {count > 0 ? (
        <table className="valmu-print-table" data-testid="print-table">
          <thead>
            <tr>
              <th>{t('grid.column.status')}</th>
              <th>{t('grid.column.priority')}</th>
              <th>{t('grid.column.title')}</th>
              <th>{t('print.column.subtasks')}</th>
              {sites ? <th>{t('grid.column.site')}</th> : null}
              <th>{t('grid.column.due')}</th>
            </tr>
          </thead>
          {groups.map((g, i) => (
            <tbody key={g.label ?? `group-${i}`}>
              {g.label !== null ? (
                <tr className="valmu-print-group">
                  <th colSpan={sites ? 6 : 5} className={WRAP}>
                    {g.label}
                  </th>
                </tr>
              ) : null}
              {g.rows.map(({ task, depth, parentTitle, progress }) => (
                <tr key={task.id} data-testid="print-row">
                  <td>{statusText(t, task)}</td>
                  <td>{task.priority === null ? '–' : priorityText(t, task.priority)}</td>
                  <td className={cn(WRAP, closed(task) && 'valmu-print-closed')} style={depth === 1 ? { paddingLeft: '6mm' } : undefined}>
                    {view === 'flat' && parentTitle ? `${parentTitle} › ${task.title}` : task.title}
                  </td>
                  <td>{progress ? `${progress.done}/${progress.total}` : ''}</td>
                  {sites ? <td className={WRAP}>{siteName(task.siteId)}</td> : null}
                  <td>{task.dueDate ? dateLabel(task.dueDate) : ''}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      ) : null}
    </PrintSheet>
  );
}

// --- meeting notes --------------------------------------------------------------------------------

/** A meeting: date, series, project and attendees; the agenda with the outcome of each topic; the notes; the decisions. */
export function MeetingPrint({ meetingId }: { meetingId: string }) {
  const { t } = useI18n();
  const { data } = useMeeting(meetingId);
  const { data: people } = usePeople();
  const itemName = useItemName();
  const dateLabel = useDateLabel();
  if (!data) return <PrintLoading />;
  const { meeting, series, agenda, decisions } = data;
  const project = itemName(meeting.containerId);
  const person = (id: string) => targetName(people, { kind: 'person', id }, t('person.inTrash'), t('person.me'));
  // T-066: the people, then the free-text attendees.
  const attendees = [...meeting.attendeeIds.map(person), ...meeting.guestNames];
  return (
    <PrintSheet kind="meeting" title={meeting.title} project={project}>
      <p className="valmu-print-meta">
        <span>{`${t('meeting.field.date')}: ${dateLabel(meeting.date)}`}</span>
        {series ? <span>{`${t('agenda.add.series')}: ${series.name}`}</span> : null}
        {project ? <span>{`${t('meeting.field.project')}: ${project}`}</span> : null}
        {meeting.location ? <span data-testid="print-location">{`${t('meeting.field.location')}: ${meeting.location}`}</span> : null}
      </p>
      <p data-testid="print-attendees">{`${t('meeting.attendees')}: ${attendees.length > 0 ? attendees.join(', ') : t('meeting.attendees.none')}`}</p>
      <h2>{t('agenda.title')}</h2>
      {agenda.length === 0 ? <p>{t('agenda.emptyRecord')}</p> : null}
      {agenda.length > 0 ? (
        <table className="valmu-print-table" data-testid="print-agenda">
          <tbody>
            {agenda.map(({ topic, outcome }) => {
              const state = outcome ?? 'open';
              const topicProject = itemName(topic.containerId);
              return (
                <tr key={topic.id} data-testid="print-agenda-topic" data-outcome={state}>
                  <td>{`${OUTCOME_SYMBOLS[state]} ${t(OUTCOME_LABELS[state])}`}</td>
                  <td className={WRAP}>
                    {topic.text}
                    {topicProject ? ` (${topicProject})` : ''}
                    {topic.carriedCount > 0 ? ` · ${t('agenda.carriedCount', { count: topic.carriedCount })}` : ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      <h2>{t('meeting.notes')}</h2>
      <Body markdown={meeting.bodyMd} testId="print-meeting-body" />
      <h2>{t('meeting.decisions')}</h2>
      {decisions.length === 0 ? <p>{t('meeting.decisions.none')}</p> : null}
      {decisions.length > 0 ? (
        <ul className="valmu-print-list" data-testid="print-decisions">
          {decisions.map((d) => {
            const name = itemName(d.containerId);
            return <li key={d.id}>{name ? `${d.text} (${name})` : d.text}</li>;
          })}
        </ul>
      ) : null}
    </PrintSheet>
  );
}

// --- the project status page ----------------------------------------------------------------------

/** How many of the newest log entries the status page shows. */
const STATUS_LOG_ENTRIES = 3;

/**
 * The status page of a project or area (spec § 6 Project, Overview tab "status line, next tasks"):
 * the header facts, the status line, the open tasks by status, the next tasks, and the newest log entries.
 */
export function ProjectStatusPrint({ item }: { item: ContainerItem }) {
  const { t } = useI18n();
  const { data } = useItem(item.id);
  const { tasks } = useTasks(item.id);
  const { notes } = useNotes(item.id, 'log');
  const dateLabel = useDateLabel();
  // The next tasks of the Overview tab (`NextTasks` of TaskList.tsx): the first five open ones in manual order, without a parent whose work is in open subtasks.
  const ordered = useMemo(
    () =>
      tasks
        ? taskRows(tasks, 'flat', 'manual')
            .map((r) => r.task)
            .filter((x) => isOpen(x.status) && openSubtasks(tasks, x.id).length === 0)
            .slice(0, 5)
        : [],
    [tasks],
  );
  if (!data || !tasks || !notes) return <PrintLoading />;
  const kind = item.kind === 'area' ? 'area' : 'project';
  const openTasks = tasks.filter((x) => isOpen(x.status));
  const byStatus = (['todo', 'doing', 'waiting'] as const).map((s) => ({ status: s, count: openTasks.filter((x) => x.status === s).length }));
  return (
    <PrintSheet kind="status" title={item.name ?? ''} project={item.name}>
      <table className="valmu-print-table" data-testid="print-status-facts">
        <tbody>
          <tr>
            <th>{t('print.status.kind')}</th>
            <td>{t(KIND_LABELS[kind])}</td>
          </tr>
          {kind === 'project' && item.status ? (
            <tr>
              <th>{t('project.status.label')}</th>
              <td data-testid="print-status">{t(STATUS_LABELS[item.status])}</td>
            </tr>
          ) : null}
          <tr>
            <th>{t('print.status.folder')}</th>
            <td className={WRAP}>{data.folderPath.length > 0 ? data.folderPath.map((f) => f.name).join(' / ') : t('tree.topLevel')}</td>
          </tr>
          <tr>
            <th>{t('print.status.review')}</th>
            <td>{item.reviewDate ? dateLabel(item.reviewDate) : t('project.noReviewDate')}</td>
          </tr>
          <tr>
            <th>{t('print.status.open')}</th>
            <td data-testid="print-open-count">{`${openTasks.length} (${byStatus.map((b) => `${t(TASK_STATUS_LABELS[b.status])} ${b.count}`).join(', ')})`}</td>
          </tr>
        </tbody>
      </table>
      <h2>{t('project.statusLine')}</h2>
      <p data-testid="print-status-line" style={{ whiteSpace: 'pre-line' }}>
        {item.statusLine ?? t('project.noStatusLine')}
      </p>
      <h2>{t('task.next.heading')}</h2>
      {ordered.length === 0 ? <p>{t('task.next.none')}</p> : null}
      {ordered.length > 0 ? (
        <table className="valmu-print-table" data-testid="print-next-tasks">
          <tbody>
            {ordered.map((task) => (
              <tr key={task.id}>
                <td>{statusText(t, task)}</td>
                <td className={WRAP}>{task.title}</td>
                <td>{task.dueDate ? dateLabel(task.dueDate) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <h2>{t('print.status.log')}</h2>
      {notes.length === 0 ? <p>{t('log.none')}</p> : null}
      {notes.slice(0, STATUS_LOG_ENTRIES).map((note) => (
        <section key={note.id} className="valmu-print-entry" data-testid="print-log-entry">
          <h3>{[note.date ? dateLabel(note.date) : '', note.title ?? ''].filter((x) => x !== '').join(' · ')}</h3>
          <Body markdown={note.bodyMd} testId="print-log-body" />
        </section>
      ))}
    </PrintSheet>
  );
}

// --- the current view of the tasks grid -----------------------------------------------------------

export interface GridPrintProps {
  /** The view's name, or "All tasks". */
  title: string;
  rows: readonly GridRow[];
  columns: readonly ColumnState[];
  ctx: GridContext;
  people: PeopleData | undefined;
  sites: readonly Site[];
  tagsById: ReadonlyMap<string, Tag>;
  customFields: readonly CustomField[];
  /** `grid.count`'s numbers. */
  shown: number;
  total: number;
}

/** The text of one cell of the grid, as the grid shows it. */
function cellText(column: string, task: Task, p: GridPrintProps, t: T, dateLabel: (d: string) => string, formatDate: (d: Date) => string): string {
  const fieldId = customFieldOfColumn(column);
  if (fieldId !== null) return p.ctx.customValue?.(task.id, fieldId) ?? '';
  const person = (id: string | null) => (id === null ? '' : (p.people?.personById.get(id)?.name ?? ''));
  switch (column as GridColumn) {
    case 'title':
      return task.title;
    case 'status':
      return statusText(t, task);
    case 'priority':
      return task.priority === null ? '–' : priorityText(t, task.priority);
    case 'container':
      return task.containerId === p.ctx.inboxId ? t('nav.inbox') : p.ctx.containerName(task.containerId);
    case 'owner':
      return person(task.ownerPersonId);
    case 'waiting': {
      if (task.status !== 'waiting') return '';
      const who = task.waitingPersonId ? person(task.waitingPersonId) : task.waitingOrganizationId ? (p.people?.organizationById.get(task.waitingOrganizationId)?.name ?? '') : '';
      const since = task.waitingSince ? formatDate(new Date(task.waitingSince)) : '';
      return who ? t('grid.waiting.who', { name: who, date: since }) : t('grid.waiting.since', { date: since });
    }
    case 'site':
      return task.siteId === null ? '' : (p.sites.find((s) => s.id === task.siteId)?.name ?? '');
    case 'tags':
      return p.ctx
        .tagsOf(task.id)
        .map((id) => p.tagsById.get(id)?.name ?? '')
        .filter((x) => x !== '')
        .join(', ');
    case 'due':
      return task.dueDate ? dateLabel(task.dueDate) : '';
    case 'start':
      return task.startDate ? dateLabel(task.startDate) : '';
    case 'created':
      return formatDate(new Date(task.createdAt));
    case 'updated':
      return formatDate(new Date(task.updatedAt));
    default:
      return '';
  }
}

/** The current view of the Tasks screen: its filters, sort, grouping and visible columns, every row. */
export function GridPrint(props: GridPrintProps) {
  const { t, formatDate } = useI18n();
  const dateLabel = useDateLabel();
  const fieldById = new Map(props.customFields.map((f) => [f.id, f]));
  const columns = props.columns.filter((c) => {
    if (c.hidden) return false;
    const fieldId = customFieldOfColumn(c.id);
    return fieldId === null || fieldById.has(fieldId);
  });
  const header = (c: ColumnState): string => {
    const fieldId = customFieldOfColumn(c.id);
    return fieldId !== null ? (fieldById.get(fieldId)?.name ?? '') : t(COLUMN_LABELS[c.id as GridColumn]);
  };
  const groupLabel = (key: GroupKey): string => {
    const name = groupName(key, props.ctx);
    if (name !== null) return name;
    if (key.value === null) return t(NONE_LABELS[key.by]);
    if (key.by === 'container') return t('nav.inbox');
    if (key.by === 'status') return t(TASK_STATUS_LABELS[key.value as Task['status']]);
    return priorityText(t, Number(key.value) as 1 | 2 | 3);
  };
  return (
    <PrintSheet kind="grid" title={props.title} project={null}>
      <p className="valmu-print-meta">{t('grid.count', { shown: props.shown, total: props.total })}</p>
      <table className="valmu-print-table" data-testid="print-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.id}>{header(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) =>
            row.kind === 'group' ? (
              <tr key={row.key} className="valmu-print-group" data-testid="print-group">
                <th colSpan={columns.length} className={WRAP}>{`${groupLabel(row.group)} (${row.count})`}</th>
              </tr>
            ) : (
              <tr key={row.key} data-testid="print-row">
                {columns.map((c) => (
                  <td
                    key={c.id}
                    className={cn(!SHORT_COLUMNS.has(c.id) && WRAP, c.id === 'title' && closed(row.task) && 'valmu-print-closed')}
                    style={c.id === 'title' && row.depth === 1 ? { paddingLeft: '6mm' } : undefined}
                  >
                    {c.id === 'title' && row.parentTitle ? `${row.parentTitle} › ${row.task.title}` : cellText(c.id, row.task, props, t, dateLabel, formatDate)}
                  </td>
                ))}
              </tr>
            ),
          )}
        </tbody>
      </table>
    </PrintSheet>
  );
}
