// The project page and the area page (task T-010; spec § 6 Project and Area rows, UC30, UC15,
// § 6.3 mockup): the header with move, pin, change of type, status, status line and review date,
// and the tabs. T-044: the open tab is the last part of the address (`/projects/<id>/log`; none for
// Overview), and the folder path is in the breadcrumb. T-046 (spec § 6 "Project", § 6.2 "Icons"): the
// header shows the type icon, the name, the capture code, the status as a pill with a menu, the
// attention signal and the progress of done tasks; pin and edit are icon buttons and move, change of
// type and move to trash are in the "more" menu. Each tab has an icon and its label. The tabs are empty until their tasks fill them: Tasks (T-011),
// Notes and meetings (T-015, T-020), Log (T-015), Files (T-016); the Overview tab gets its next
// tasks and milestones with T-011 and T-021. Budget, schedule, issues, orders and costs come with
// v0.2 and v0.3.
import { useNavigate, useParams } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import { type ContainerItem, isCalendarDate, PROJECT_STATUSES, type ProjectStatus, type TaskCounts } from '@valmu/schema';
import { ChevronDown, LayoutDashboard, ListChecks, type LucideIcon, MoreHorizontal, NotebookText, Paperclip, Pencil, Pin, PinOff, ScrollText } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Button, buttonVariants, IconButton } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { MenuButton } from '../components/ui/menu.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { FilesTab } from '../attachments/FilesTab.tsx';
import { ItemFieldsAndLinks } from '../custom-fields/ItemFields.tsx';
import { RecurringSection } from '../recurring/RecurringSection.tsx';
import { LogTab } from '../notes/LogTab.tsx';
import { NotesTab } from '../notes/NotesTab.tsx';
import { isDigitsOnlyCode } from '../sites/logic.ts';
import { ProjectSiteField } from '../sites/SiteFields.tsx';
import { NextTasks, TaskList } from '../tasks/TaskList.tsx';
import { AttentionMark, useAttentionReasonText } from '../overview/AttentionMark.tsx';
import { useAttention } from '../overview/data.ts';
import { ApiFailure, folderOptions, useContainerWrites, useItem, useTree } from './data.ts';
import { itemPath, STATUS_LABELS, TypeMarker } from './labels.tsx';
import { HistoryPanel } from '../history/HistoryPanel.tsx';
import { ItemPrintBar } from '../print/ItemPrintBar.tsx';
import { type ItemTab, itemTabPath, PagePath, useContainerCrumbs } from '../shell/breadcrumb.tsx';

export const TABS: readonly { id: ItemTab; label: MessageKey; icon: LucideIcon }[] = [
  { id: 'overview', label: msg('project.tab.overview'), icon: LayoutDashboard },
  { id: 'tasks', label: msg('project.tab.tasks'), icon: ListChecks },
  { id: 'notes', label: msg('project.tab.notes'), icon: NotebookText },
  { id: 'log', label: msg('project.tab.log'), icon: ScrollText },
  { id: 'files', label: msg('project.tab.files'), icon: Paperclip },
];

/** The colours of the status pill. The status is always its text too (spec § 6.2: an icon or colour never carries a meaning alone). */
const STATUS_PILL: Readonly<Record<ProjectStatus, string>> = {
  next: 'border-accent bg-surface text-accent',
  active: 'border-ok bg-surface text-ok',
  waiting: 'border-warn bg-warn-bg text-warn',
  done: 'border-line bg-surface-2 text-muted',
  dropped: 'border-line bg-surface-2 text-muted',
};

/** The tab named by the last part of the address; an address without one (or with an unknown one) is Overview. */
function tabOf(segment: string | undefined): ItemTab {
  return TABS.find((tab) => tab.id === segment)?.id ?? 'overview';
}

const ERRORS: Partial<Record<string, MessageKey>> = {
  'version-conflict': msg('project.error.versionConflict'),
  'capture-code-taken': msg('project.error.captureCodeTaken'),
  'invalid-input': msg('project.error.invalid'),
  'inbox-protected': msg('project.error.inboxProtected'),
  // T-013: the default site.
  'site-archived': msg('site.error.archived'),
};

/** A write started from the header; its refusal becomes the header's error message. */
type Action = () => Promise<unknown>;

const fieldClass =
  'min-h-[30px] rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** A calendar date `YYYY-MM-DD` in the UI language's format, as that day whatever the browser's time zone (T-030). */
function useDateLabel(): (date: string) => string {
  const { formatCalendarDate } = useI18n();
  return (date) => (isCalendarDate(date) ? formatCalendarDate(date) : date);
}

function EditForm({ item, onDone, onError }: { item: ContainerItem; onDone(): void; onError(e: unknown): void }) {
  const { t } = useI18n();
  const writes = useContainerWrites();
  const ids = { name: useId(), code: useId(), line: useId(), review: useId() };
  const [name, setName] = useState(item.name ?? '');
  const [code, setCode] = useState(item.captureCode ?? '');
  const [line, setLine] = useState(item.statusLine ?? '');
  const [review, setReview] = useState(item.reviewDate ?? '');

  const [codeError, setCodeError] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // T-012 O10: a code of digits only cannot be typed in capture; say why before asking the server.
    setCodeError(isDigitsOnlyCode(code));
    if (isDigitsOnlyCode(code)) return;
    const patch: Record<string, unknown> = {};
    if (name.trim() !== (item.name ?? '')) patch['name'] = name;
    if (code.trim().toLowerCase() !== (item.captureCode ?? '')) patch['captureCode'] = code.trim() === '' ? null : code;
    if (line.trim() !== (item.statusLine ?? '')) patch['statusLine'] = line.trim() === '' ? null : line;
    if (review !== (item.reviewDate ?? '')) patch['reviewDate'] = review === '' ? null : review;
    try {
      if (Object.keys(patch).length > 0) await writes.updateItem(item, patch);
      onDone();
    } catch (err) {
      onError(err);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} data-testid="item-edit-form" className="grid max-w-xl grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
      <label htmlFor={ids.name} className="text-xs text-muted">
        {t('tree.form.name')}
      </label>
      <input id={ids.name} data-testid="edit-name" className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} />
      <label htmlFor={ids.code} className="text-xs text-muted">
        {t('project.captureCode')}
      </label>
      <input id={ids.code} data-testid="edit-capture-code" className={cn(fieldClass, 'font-mono')} value={code} onChange={(e) => setCode(e.target.value)} />
      {codeError ? (
        <p role="alert" data-testid="edit-capture-code-error" className="col-start-2 text-xs text-danger">
          {t('site.code.needsLetter')}
        </p>
      ) : null}
      <label htmlFor={ids.line} className="text-xs text-muted">
        {t('project.statusLine')}
      </label>
      <textarea id={ids.line} data-testid="edit-status-line" rows={3} className={cn(fieldClass, 'py-1')} value={line} onChange={(e) => setLine(e.target.value)} />
      <label htmlFor={ids.review} className="text-xs text-muted">
        {t('project.reviewDate')}
      </label>
      <input id={ids.review} data-testid="edit-review-date" type="date" className={fieldClass} value={review} onChange={(e) => setReview(e.target.value)} />
      <div className="col-start-2 flex gap-1.5">
        <Button type="submit" size="sm" variant="primary" data-testid="edit-save">
          {t('project.save')}
        </Button>
        <Button size="sm" onClick={onDone}>
          {t('tree.form.cancel')}
        </Button>
      </div>
    </form>
  );
}

/**
 * The attention signal of the item (UC30, spec § 7), as on the Overview: the mark of its level and its
 * reasons as text. Nothing while the item is not flagged.
 */
function HeaderSignal({ containerId }: { containerId: string }) {
  const { data } = useAttention();
  const reasonText = useAttentionReasonText();
  const row = data?.flagged.find((r) => r.containerId === containerId);
  if (!row) return null;
  return (
    <span data-testid="item-signal" data-level={row.level} className={cn('inline-flex items-center gap-1.5 text-[13px]', row.level === 'red' ? 'text-danger' : 'text-warn')}>
      <AttentionMark level={row.level} />
      <span data-testid="item-signal-text">{row.reasons.map(reasonText).join(' · ')}</span>
    </span>
  );
}

/**
 * The progress of done tasks (spec § 6 "Project"): a bar and "n of m tasks done", where m counts the
 * live tasks that are not dropped and are not subtasks. Nothing when there is no such task.
 */
function Progress({ counts }: { counts: TaskCounts }) {
  const { t } = useI18n();
  if (counts.total === 0) return null;
  const text = t('item.progress', { done: counts.done, total: counts.total });
  const percent = Math.round((counts.done / counts.total) * 100);
  return (
    <div data-testid="item-progress" data-done={counts.done} data-total={counts.total} className="flex items-center gap-2 text-xs text-muted">
      <div
        role="progressbar"
        aria-label={t('item.progress.label')}
        aria-valuemin={0}
        aria-valuemax={counts.total}
        aria-valuenow={counts.done}
        aria-valuetext={text}
        className="h-1.5 w-40 flex-none overflow-hidden rounded-full border border-line bg-surface-2"
      >
        <div data-testid="item-progress-bar" className="h-full bg-accent" style={{ width: `${percent}%` }} />
      </div>
      <span data-testid="item-progress-text">{text}</span>
    </div>
  );
}

function Header({ item, tab, pinned, counts }: { item: ContainerItem; tab: ItemTab; pinned: boolean; counts: TaskCounts }) {
  const { t } = useI18n();
  const writes = useContainerWrites();
  const { tree } = useTree();
  const navigate = useNavigate();
  const dateLabel = useDateLabel();
  const moveId = useId();
  const trashTitleId = useId();
  const [editing, setEditing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const kind = item.kind === 'area' ? 'area' : 'project';
  const live = item.deletedAt === null;

  const fail = (err: unknown) => setError((err instanceof ApiFailure ? ERRORS[err.code] : undefined) ?? msg('project.error.generic'));
  const run = async (action: Action) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      fail(err);
    }
  };

  const changeKind = () =>
    run(async () => {
      const updated = await writes.updateItem(item, { kind: kind === 'project' ? 'area' : 'project' });
      await navigate({ to: itemTabPath(updated, tab), replace: true });
    });

  // T-034: to the trash after a confirmation; the item leaves the tree and the pins, and the
  // Projects screen opens. Restore is the trash screen's (T-026).
  const moveToTrash = () =>
    run(async () => {
      setConfirmTrash(false);
      await writes.deleteItem(item);
      await navigate({ to: '/projects' });
    });

  const statusText = item.status ? t(STATUS_LABELS[item.status]) : '\u2014';
  const statusName = t('item.status.button', { status: statusText });

  return (
    <section data-testid="item-header" className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="flex min-w-0 items-center gap-2 text-xl font-bold">
          <TypeMarker kind={kind} size={20} />
          <span data-testid="item-name" className="min-w-0 truncate">
            {item.name}
          </span>
          {item.captureCode ? (
            <span data-testid="item-capture-code" className="font-mono text-base font-normal text-muted">
              {`#${item.captureCode}`}
            </span>
          ) : null}
        </h1>
        {kind === 'project' ? (
          <MenuButton
            testId="item-status"
            menuTestId="item-status-menu"
            label={t('item.status.menu')}
            buttonLabel={statusName}
            disabled={!live}
            buttonClassName={cn(
              'inline-flex min-h-6 items-center gap-1 rounded-full border px-2.5 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-70',
              item.status ? STATUS_PILL[item.status] : 'border-line bg-surface text-muted',
            )}
            entries={PROJECT_STATUSES.map((s) => ({
              id: s,
              label: t(STATUS_LABELS[s]),
              testId: `item-status-${s}`,
              checked: item.status === s,
              onSelect: () => {
                if (item.status !== s) void run(() => writes.updateItem(item, { status: s }));
              },
            }))}
          >
            <span data-testid="item-status-text" data-status={item.status ?? ''}>
              {statusText}
            </span>
            {live ? <ChevronDown aria-hidden="true" size={12} /> : null}
          </MenuButton>
        ) : null}
        <HeaderSignal containerId={item.id} />
        {live ? (
          <div className="ml-auto flex items-center gap-0.5">
            <IconButton
              icon={pinned ? PinOff : Pin}
              data-testid="item-pin"
              data-pinned={pinned}
              label={pinned ? t('project.unpin') : t('project.pin')}
              onClick={() => void run(() => writes.setPinned(item, !pinned))}
            />
            <IconButton icon={Pencil} data-testid="item-edit" label={t('project.edit')} aria-expanded={editing} onClick={() => setEditing(!editing)} />
            <MenuButton
              testId="item-more"
              menuTestId="item-more-menu"
              label={t('item.more')}
              buttonLabel={t('item.more')}
              buttonClassName={cn(buttonVariants({ variant: 'ghost', size: 'icon' }))}
              entries={[
                { id: 'move', label: t('project.move'), testId: 'item-move', onSelect: () => setMoving(true) },
                { id: 'kind', label: kind === 'project' ? t('project.toArea') : t('project.toProject'), testId: 'item-change-kind', onSelect: () => void changeKind() },
                { id: 'trash', label: t('project.trash.button'), testId: 'item-trash', onSelect: () => setConfirmTrash(true) },
              ]}
            >
              <MoreHorizontal aria-hidden="true" size={16} />
            </MenuButton>
          </div>
        ) : null}
      </div>
      <Progress counts={counts} />
      {moving ? (
        <div className="flex items-center gap-2">
          <label htmlFor={moveId} className="text-xs text-muted">
            {t('project.moveTo')}
          </label>
          <select
            id={moveId}
            data-testid="item-move-select"
            className={fieldClass}
            value={item.folderId ?? ''}
            // biome-ignore lint/a11y/noAutofocus: chosen from the "more" menu to move the item now
            autoFocus
            onChange={(e) =>
              void run(async () => {
                await writes.moveItem(item, e.target.value || null);
                setMoving(false);
              })
            }
          >
            <option value="">{t('tree.topLevel')}</option>
            {folderOptions(tree?.folders ?? []).map(({ folder, depth }) => (
              <option key={folder.id} value={folder.id}>
                {`${'  '.repeat(depth)}${folder.name}`}
              </option>
            ))}
          </select>
          <Button size="sm" data-testid="item-move-cancel" onClick={() => setMoving(false)}>
            {t('tree.form.cancel')}
          </Button>
        </div>
      ) : null}
      {item.deletedAt !== null ? (
        <p role="status" className="text-[13px] text-danger">
          {t('project.inTrash')}
        </p>
      ) : null}
      <p data-testid="item-status-line" className={cn('whitespace-pre-line text-sm', item.statusLine ? 'text-fg' : 'text-muted')}>
        {item.statusLine ?? t('project.noStatusLine')}
      </p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
        {/* T-013: the default site of the project's new tasks; nothing while the feature `sites` is off. */}
        <ProjectSiteField item={item} disabled={!live} onChange={(siteId) => void run(() => writes.updateItem(item, { siteId }))} />
        <span data-testid="item-review-date" className="text-muted">
          {item.reviewDate ? t('project.reviewDue', { date: dateLabel(item.reviewDate) }) : t('project.noReviewDate')}
        </span>
      </div>
      {error ? (
        <p role="alert" data-testid="item-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      {editing ? (
        <EditForm
          key={item.version}
          item={item}
          onDone={() => setEditing(false)}
          onError={(err) => {
            fail(err);
          }}
        />
      ) : null}
      <Dialog open={confirmTrash} onClose={() => setConfirmTrash(false)} labelledBy={trashTitleId} testId="item-trash-confirm" className="w-[min(480px,calc(100vw-32px))]">
        <div className="flex flex-col gap-3 p-4">
          <h2 id={trashTitleId} className="font-bold">
            {t('project.trash.title', { name: item.name ?? '' })}
          </h2>
          <p className="text-sm">{t('project.trash.body')}</p>
          <div className="flex gap-2">
            <Button data-testid="item-trash-cancel" onClick={() => setConfirmTrash(false)}>
              {t('tree.form.cancel')}
            </Button>
            <Button variant="primary" data-testid="item-trash-yes" onClick={() => void moveToTrash()}>
              {t('project.trash.confirm')}
            </Button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}

function Tabs({ item, active }: { item: ContainerItem; active: ItemTab }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const tabId = (id: string) => `item-tab-${id}`;
  return (
    <div className="flex flex-col gap-2.5">
      <div role="tablist" aria-label={t('project.tabs')} className="flex flex-wrap gap-1">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            id={tabId(tab.id)}
            type="button"
            role="tab"
            data-testid={tabId(tab.id)}
            aria-selected={active === tab.id}
            aria-controls="item-tab-panel"
            onClick={() => void navigate({ to: itemTabPath(item, tab.id) })}
            className={cn(
              'inline-flex min-h-[30px] items-center gap-1.5 rounded-md border px-3 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
              active === tab.id ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-line bg-surface text-fg hover:bg-surface-2',
            )}
          >
            <tab.icon aria-hidden="true" size={14} />
            {t(tab.label)}
          </button>
        ))}
      </div>
      <div id="item-tab-panel" role="tabpanel" aria-labelledby={tabId(active)} data-testid="item-tab-panel" className="rounded-lg border border-line bg-surface p-3.5">
        {/* T-031: "Tulosta / PDF" of the status page (Overview) and of the log (Log). */}
        <ItemPrintBar item={item} tab={active} />
        {/* T-011: the task list, and the next tasks on the Overview tab. */}
        {active === 'tasks' ? (
          <TaskList containerId={item.id} />
        ) : active === 'overview' ? (
          <NextTasks containerId={item.id} />
        ) : active === 'notes' ? (
          // T-015: notes and reference notes, and what links to the item.
          <NotesTab item={item} />
        ) : active === 'log' ? (
          // T-015: the dated log entries, newest first.
          <LogTab item={item} />
        ) : active === 'files' ? (
          // T-016: the attachments of the item and of its notes, log entries, tasks and meetings.
          <FilesTab item={item} />
        ) : (
          <p className="text-sm text-muted">{t('project.tab.later')}</p>
        )}
      </div>
    </div>
  );
}

/** `/projects/$itemId` and `/areas/$itemId`. An item opened under the other path moves to its own. */
export function ItemPage() {
  const { t } = useI18n();
  const params = useParams({ strict: false }) as { itemId?: string; tab?: string };
  const itemId = params.itemId ?? '';
  const tab = tabOf(params.tab);
  const containerCrumbs = useContainerCrumbs();
  const { data, isError } = useItem(itemId);
  const navigate = useNavigate();
  const item = data?.item;

  useEffect(() => {
    if (!item) return;
    // The Inbox has its own screen.
    const target = item.kind === 'inbox' ? '/inbox' : itemTabPath(item, tab);
    if (window.location.pathname !== target) void navigate({ to: target, replace: true });
  }, [item, tab, navigate]);

  if (isError) return <h1 className="text-xl font-bold">{t('project.notFound')}</h1>;
  if (!data || !item) return <p className="text-sm text-muted">{t('project.loading')}</p>;
  // T-044: Projects › folders › name › tab. A project in the trash is not in the tree: its folder path comes with the item.
  const crumbs = containerCrumbs(item.id)?.crumbs ?? [
    { label: t('nav.projects'), to: '/projects' },
    ...data.folderPath.map((f) => ({ label: f.name, to: '/projects', search: { folder: f.id } })),
    { label: item.name ?? '', to: itemPath(item) },
  ];
  const tabLabel = TABS.find((x) => x.id === tab)?.label ?? msg('project.tab.overview');
  return (
    <div data-testid="item-page" data-kind={item.kind} data-tab={tab} className="flex flex-col gap-3">
      <PagePath parts={[...crumbs, { label: t(tabLabel) }]} title={item.name ?? ''} container={item.id} />
      <Header item={item} tab={tab} pinned={data.pinned} counts={data.taskCounts} />
      {/* T-023: custom fields and links; nothing while the feature `custom-fields` is off. */}
      <ItemFieldsAndLinks entity="container" entityId={item.id} type={item.kind === 'area' ? 'area' : 'project'} readOnly={item.deletedAt !== null} />
      {/* T-022: the recurring tasks of the project or area; nothing while the feature `recurring-tasks` is off. */}
      <RecurringSection containerId={item.id} readOnly={item.deletedAt !== null} />
      <Tabs item={item} active={tab} />
      <HistoryPanel key={`history-${item.id}`} entity="container" id={item.id} />
    </div>
  );
}
