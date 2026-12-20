// The Trash screen (task T-026; spec UC28, § 6 "Trash", § 6.1 `g r`): the deleted items of the active
// workspace with type, title, where they were, who deleted them and when; a filter by type and a
// search by title; restore, with the choice of UC28 when the item's place is in the trash; and a
// read-only view of a deleted task (the task editor in the editor dialog shows a task in the trash
// read-only) or project or area (its page says it is in the trash). Purge is v0.2; the version
// history panel is T-027.
import { EmptyState } from '../components/EmptyState.tsx';
import { Link } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import { type FeatureKey, type RestoreParentChoice, TRASH_TYPES, type TrashItem, type TrashPlaceType, type TrashRef, type TrashType } from '@valmu/schema';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { itemPath } from '../containers/labels.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useEditorDialog } from '../shell/editor-dialog.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { type Direction, indexAfterMoves, useListMoves } from '../shortcuts/list-moves.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { errorMessage, useTaskEditor } from '../tasks/TaskEditor.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { useRestore, useTrash } from './data.ts';

/** The type of a row, as a label. */
export const TRASH_TYPE_LABELS: Readonly<Record<TrashType, MessageKey>> = {
  task: msg('trash.type.task'),
  project: msg('tree.kind.project'),
  area: msg('tree.kind.area'),
  folder: msg('trash.type.folder'),
  person: msg('trash.type.person'),
  organization: msg('organization.one'),
  // T-015: notes, log entries, reference notes and journal pages.
  note: msg('note.type.note'),
  log: msg('note.type.log'),
  reference: msg('note.type.reference'),
  journal: msg('note.type.journal'),
  // T-013: sites and their locations.
  site: msg('site.type.site'),
  location: msg('site.type.location'),
  // T-017: meeting series, meetings, agenda topics and decisions.
  series: msg('series.type'),
  meeting: msg('meeting.type'),
  topic: msg('agenda.type'),
  decision: msg('meeting.decision.type'),
  // T-016: a file of a project, area, note, task or meeting.
  attachment: msg('attachment.type'),
  // T-019: a tag and a saved view.
  tag: msg('tag.type'),
  view: msg('view.type'),
  // T-023: a custom field and a link of an item.
  'custom-field': msg('customFields.type'),
  link: msg('links.type'),
  // T-022: a recurring task template.
  'recurring-template': msg('tasks.recurrence.type'),
};

/** The filter buttons: one per type, with the plural label. */
const FILTER_LABELS: Readonly<Record<TrashType, MessageKey>> = {
  task: msg('trash.filter.tasks'),
  project: msg('tree.type.projects'),
  area: msg('tree.type.areas'),
  folder: msg('trash.filter.folders'),
  person: msg('trash.filter.people'),
  organization: msg('trash.filter.organizations'),
  note: msg('note.filter.notes'),
  log: msg('note.filter.log'),
  reference: msg('note.filter.references'),
  journal: msg('note.filter.journal'),
  site: msg('site.filter.sites'),
  location: msg('site.filter.locations'),
  series: msg('series.filter'),
  meeting: msg('meeting.filter'),
  topic: msg('agenda.filter'),
  decision: msg('meeting.decision.filter'),
  attachment: msg('attachment.filter'),
  tag: msg('tag.filter'),
  view: msg('view.filter'),
  'custom-field': msg('customFields.filter'),
  link: msg('links.filter'),
  'recurring-template': msg('tasks.recurrence.filter'),
};

/** T-013: the types of an optional feature; their filter buttons are shown only while it is on (spec § 3.1). */
const TYPE_FEATURES: Partial<Record<TrashType, FeatureKey>> = {
  site: 'sites',
  location: 'sites',
  series: 'meetings',
  meeting: 'meetings',
  topic: 'meetings',
  decision: 'meetings',
  'custom-field': 'custom-fields',
  link: 'custom-fields',
  'recurring-template': 'recurring-tasks',
};

/** T-013, T-017, T-016: rows that live only in their place (a site, a series, a meeting, the item of an attachment) have no "detach" choice. */
const NO_DETACH: ReadonlySet<string> = new Set(['location', 'agenda_topic', 'decision', 'attachment', 'resource_link', 'recurring_template']);

/** The kind of a place, in a sentence ("its project … is in the trash"). */
const PLACE_LABELS: Readonly<Record<TrashPlaceType, MessageKey>> = {
  task: msg('trash.place.task'),
  project: msg('trash.place.project'),
  area: msg('trash.place.area'),
  folder: msg('trash.place.folder'),
  inbox: msg('nav.inbox'),
  person: msg('trash.place.person'),
  organization: msg('trash.place.organization'),
  note: msg('note.type.note'),
  log: msg('note.type.log'),
  reference: msg('note.type.reference'),
  journal: msg('note.type.journal'),
  site: msg('site.type.site'),
  location: msg('site.type.location'),
  series: msg('series.type'),
  meeting: msg('meeting.type'),
  topic: msg('agenda.type'),
  decision: msg('meeting.decision.type'),
  attachment: msg('attachment.type'),
  tag: msg('tag.type'),
  view: msg('view.type'),
  'custom-field': msg('customFields.type'),
  link: msg('links.type'),
  'recurring-template': msg('tasks.recurrence.type'),
};

/** The page of a project, area, person or organization in the trash; each page says it is in the trash. */
function viewPath(item: TrashItem): string {
  // T-017: a series and a meeting in the trash open read-only.
  if (item.entity === 'meeting_series') return `/meetings/series/${item.id}`;
  if (item.entity === 'meeting') return `/meetings/${item.id}`;
  if (item.entity === 'person') return `/people/${item.id}`;
  // T-013: the site's page lists its open tasks (none: a site in use is never in the trash).
  if (item.entity === 'site') return `/sites/${item.id}`;
  if (item.entity === 'organization') return `/organizations/${item.id}`;
  // T-015: the note page shows a note in the trash read-only.
  if (item.entity === 'note') return `/notes/${item.id}`;
  return itemPath({ id: item.id, kind: item.type === 'area' ? 'area' : 'project' });
}

/** Whether the keyboard focus is in the editor dialog: the list's single keys then belong to it. */
function focusInEditor(): boolean {
  return document.activeElement?.closest('[data-testid="editor-dialog"]') != null;
}

function Row({
  item,
  selected,
  onSelect,
  onRestore,
  onView,
  rowRef,
}: {
  item: TrashItem;
  selected: boolean;
  onSelect(): void;
  onRestore(): void;
  onView(): void;
  rowRef(el: HTMLLIElement | null): void;
}) {
  const { t, formatDate } = useI18n();
  const placeName = (ref: TrashRef) => (ref.type === 'inbox' ? t('nav.inbox') : (ref.title ?? ''));
  const origin = item.origin ? placeName(item.origin) : '';
  return (
    <li
      ref={rowRef}
      data-testid="trash-row"
      data-entity={item.entity}
      data-id={item.id}
      data-type={item.type}
      data-selected={selected}
      aria-current={selected ? 'true' : undefined}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      onKeyDown={() => undefined}
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-2 py-1.5 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
        selected ? 'bg-surface-2' : 'bg-surface',
      )}
    >
      <span data-testid="trash-row-type" className="w-20 flex-none text-xs text-muted">
        {t(TRASH_TYPE_LABELS[item.type])}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span data-testid="trash-row-title" className="truncate font-medium text-fg">
          {item.title}
        </span>
        <span data-testid="trash-row-origin" className="text-xs text-muted">
          {item.origin === null
            ? item.type === 'journal'
              ? t('nav.journal')
              : t('trash.row.topLevel')
            : item.origin.inTrash
              ? t('trash.row.originInTrash', { place: origin })
              : t('trash.row.origin', { place: origin })}
          {item.deletedWith ? ` · ${t('trash.row.deletedWith', { title: placeName(item.deletedWith) })}` : ''}
        </span>
      </span>
      <span data-testid="trash-row-deleted" className="flex-none text-xs text-muted">
        {t('trash.row.deleted', { date: formatDate(new Date(item.deletedAt)), name: item.deletedBy.name ?? t('trash.row.unknownUser') })}
      </span>
      <Button size="sm" variant="primary" data-testid="trash-restore" onClick={onRestore}>
        {t('trash.restore')}
      </Button>
      {item.entity === 'task' ? (
        <Button size="sm" data-testid="trash-view" onClick={onView}>
          {t('trash.view')}
        </Button>
      ) : item.entity !== 'folder' &&
        item.entity !== 'location' &&
        item.entity !== 'agenda_topic' &&
        item.entity !== 'decision' &&
        item.entity !== 'attachment' &&
        // T-019: a tag and a view in the trash have no page.
        item.entity !== 'tag' &&
        item.entity !== 'saved_view' &&
        // T-023: neither has a custom field or a link.
        item.entity !== 'custom_field' &&
        item.entity !== 'resource_link' ? (
        <Button size="sm" asChild>
          <Link data-testid="trash-view" to={viewPath(item)}>
            {t('trash.view')}
          </Link>
        </Button>
      ) : null}
    </li>
  );
}

/** The choice of UC28 when the item's project, area, folder or parent task is in the trash. */
function ParentChoice({ item, onChoose }: { item: TrashItem | null; onChoose(choice: RestoreParentChoice | null): void }) {
  const { t } = useI18n();
  const titleId = useId();
  const parent = item?.parentInTrash;
  const place = parent ? (parent.type === 'inbox' ? t('nav.inbox') : (parent.title ?? '')) : '';
  return (
    <Dialog open={item !== null && parent != null} onClose={() => onChoose(null)} labelledBy={titleId} testId="trash-choice" className="w-[min(520px,calc(100vw-32px))]">
      {item && parent ? (
        <div className="flex flex-col gap-3 p-4">
          <h2 id={titleId} className="font-bold">
            {t('trash.choice.title', { title: item.title })}
          </h2>
          <p className="text-sm">{t('trash.choice.body', { kind: t(PLACE_LABELS[parent.type]), place })}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" data-testid="trash-choice-restore" onClick={() => onChoose('restore')}>
              {t('trash.choice.restoreBoth', { place })}
            </Button>
            {/* T-013: a location has no place but its site, so it has no "detach"; T-017: nor a topic, a decision, or a meeting whose series is in the trash. */}
            {NO_DETACH.has(item.entity) || (item.entity === 'meeting' && parent.entity !== 'container') ? null : (
              <Button data-testid="trash-choice-detach" onClick={() => onChoose('detach')}>
                {item.entity === 'task' || item.entity === 'note'
                  ? t('trash.choice.toInbox')
                  : item.entity === 'meeting'
                    ? t('meeting.trash.unlink')
                    : t('trash.choice.toTopLevel')}
              </Button>
            )}
            <Button data-testid="trash-choice-cancel" onClick={() => onChoose(null)}>
              {t('trash.choice.cancel')}
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

export function TrashScreen() {
  const { t } = useI18n();
  const searchId = useId();
  const [type, setType] = useState<TrashType | null>(null);
  const [q, setQ] = useState('');
  const { items, isError } = useTrash(type, q);
  const { features } = useActiveWorkspace().settings;
  const restore = useRestore();
  const editor = useTaskEditor();
  const { close } = useEditorDialog();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [asking, setAsking] = useState<TrashItem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const rowElements = useRef(new Map<string, HTMLLIElement>());
  const openedPanel = useRef(false);
  const rows = items ?? [];

  // The read-only task view closes when the Trash screen goes away.
  useEffect(
    () => () => {
      if (openedPanel.current) close();
    },
    [close],
  );

  const select = (id: string | null, focus = false) => {
    setSelectedId(id);
    if (focus && id) requestAnimationFrame(() => rowElements.current.get(id)?.focus());
  };
  const moveSelection = (directions: readonly Direction[]) => {
    if (rows.length === 0) return;
    const next = indexAfterMoves(rows.findIndex((r) => r.id === selectedId), directions, rows.length);
    select(rows[next]?.id ?? null, true);
  };
  // ↓ ↑ pressed before the rows have arrived (`g r` and then `j`) are applied when they arrive.
  const move = useListMoves(items !== undefined, moveSelection);
  const view = (item: TrashItem) => {
    setSelectedId(item.id);
    if (item.entity !== 'task') return;
    openedPanel.current = true;
    editor.openEdit(item.id);
  };
  const run = async (item: TrashItem, parent?: RestoreParentChoice) => {
    setError(null);
    setNotice(null);
    const i = rows.findIndex((r) => r.id === item.id);
    const next = rows[i + 1] ?? rows[i - 1];
    try {
      const { restored } = await restore(item, parent);
      setNotice(restored.length > 1 ? t('trash.restoredMany', { title: item.title, count: restored.length - 1 }) : t('trash.restored', { title: item.title }));
      select(next && next.id !== item.id ? next.id : null, true);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const startRestore = (item: TrashItem) => {
    setSelectedId(item.id);
    if (item.parentInTrash) setAsking(item);
    else void run(item);
  };

  const onList = (handler: () => void) => () => {
    if (!focusInEditor()) handler();
  };
  const selected = rows.find((r) => r.id === selectedId) ?? null;
  useShortcut('list.down', onList(() => move(1)));
  useShortcut('list.up', onList(() => move(-1)));
  useShortcut(
    'list.open',
    onList(() => {
      // `Enter` is the list's "open" key, so it reaches a focused button or link only through here.
      const active = document.activeElement;
      if (active instanceof HTMLButtonElement || active instanceof HTMLAnchorElement) active.click();
      else if (selected) view(selected);
    }),
  );

  return (
    <div data-testid="trash-screen" className="flex flex-col gap-3">
      <h1 className="text-xl font-bold">{t('nav.trash')}</h1>
      <p className="text-sm text-muted">{t('trash.intro')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <fieldset aria-label={t('trash.filter.label')} className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
          <Button size="sm" data-testid="trash-filter-all" aria-pressed={type === null} onClick={() => setType(null)} className={cn(type === null && 'border-accent font-semibold')}>
            {t('tree.type.all')}
          </Button>
          {TRASH_TYPES.filter((x) => {
            const feature = TYPE_FEATURES[x];
            return feature === undefined || features.includes(feature);
          }).map((x) => (
            <Button key={x} size="sm" data-testid={`trash-filter-${x}`} aria-pressed={type === x} onClick={() => setType(x)} className={cn(type === x && 'border-accent font-semibold')}>
              {t(FILTER_LABELS[x])}
            </Button>
          ))}
        </fieldset>
        <label htmlFor={searchId} className="text-xs text-muted">
          {t('trash.search')}
        </label>
        <input id={searchId} data-testid="trash-search" type="search" className={cn(fieldClass, 'w-56')} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {notice ? (
        <p role="status" data-testid="trash-notice" className="text-[13px] text-ok">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-testid="trash-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      {isError ? <p className="text-sm text-danger">{t('trash.error.load')}</p> : null}
      {items && rows.length === 0 ? (
        type !== null || q.trim() ? (
          <p data-testid="trash-empty" className="text-sm text-muted">
            {t('tree.noMatch')}
          </p>
        ) : (
          <EmptyState testId="trash-empty" heading={t('empty.trash.heading')} text={t('empty.trash.text')} />
        )
      ) : null}
      <ul aria-label={t('trash.list.label')} data-testid="trash-rows" className="flex flex-col rounded-md border border-line">
        {rows.map((item) => (
          <Row
            key={`${item.entity}-${item.id}`}
            item={item}
            selected={item.id === selectedId}
            rowRef={(el) => {
              if (el) rowElements.current.set(item.id, el);
              else rowElements.current.delete(item.id);
            }}
            onSelect={() => setSelectedId(item.id)}
            onRestore={() => startRestore(item)}
            onView={() => view(item)}
          />
        ))}
      </ul>
      <ParentChoice
        item={asking}
        onChoose={(choice) => {
          const item = asking;
          setAsking(null);
          if (item && choice) void run(item, choice);
          else if (item) select(item.id, true);
        }}
      />
    </div>
  );
}
