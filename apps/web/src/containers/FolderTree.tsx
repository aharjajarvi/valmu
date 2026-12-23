// The sidebar's pinned section and folder tree (task T-010; spec § 6 Sidebar, UC30, § 6.3 mockup):
// a name filter, a type filter with counts, folders that open and close, projects and areas with
// their type marker, and the forms that create a project, an area or a folder. T-020 (UC30, UC31):
// standalone notes and meetings (`N`, `M`) are in their folder or at the top level; a linked one is
// listed inside its project, not here; a meeting of a series is listed in its series. The form also
// creates a standalone note or meeting. T-021 (UC30): flagged projects and areas
// sort first inside their folder with the mark of their level and their reasons as the tooltip, and
// a folder shows a roll-up badge ("3 late · 2 flagged") as text, so a collapsed one still reports it.
// T-043: the section is headed "Projects" (a link to the Projects screen), and the name and type
// filters open from a filter button. T-044: the row of the project or area of the open page is marked,
// also while one of its notes, log entries or meetings is open. T-045 (`D-074`): the form under the
// tree is gone; a "+" in the heading and on each folder row opens the create dialog at that place.
// T-040 (UC30): the type filter also has Notes and Meetings, which list the linked ones too; Meetings
// is there only while the feature `meetings` is on (spec § 3.1).
// T-046 (UC30, spec § 6.2): every row shows the icon of its type: project, area, note, meeting, folder.
import { Link } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import type { ContainerItem, ContainerSignalRow, Entry, FolderRollupRow, ItemKind } from '@valmu/schema';
import { ChevronDown, ChevronRight, ListFilter, Plus } from 'lucide-react';
import { type ReactElement, useMemo, useState } from 'react';
import { useCreateDialog } from '../create/context.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useMeetingsEnabled } from '../meetings/data.ts';
import { AttentionMark, useAttentionReasonText } from '../overview/AttentionMark.tsx';
import { useAttention } from '../overview/data.ts';
import { flaggedFirst } from '../overview/ProjectTable.tsx';
import { entryPath, useEntries } from '../standalone/data.ts';
import { EntryMarker } from '../standalone/parts.tsx';
import { usePageInfo } from '../shell/breadcrumb.tsx';
import { useTree } from './data.ts';
import { ItemTypeIcon, itemPath, TypeMarker } from './labels.tsx';

type TypeFilter = 'all' | ItemKind | 'note' | 'meeting';

const TYPE_FILTERS: readonly { id: TypeFilter; label: MessageKey }[] = [
  { id: 'all', label: msg('tree.type.all') },
  { id: 'project', label: msg('tree.type.projects') },
  { id: 'area', label: msg('tree.type.areas') },
  { id: 'note', label: msg('notes.standalone.filter') },
  { id: 'meeting', label: msg('meetings.standalone.filter') },
];

/** Whether an entry is in the tree's "All" view: it stands alone, and (a meeting) belongs to no series (spec UC30 "The tree stays short"). */
export function inAllView(entry: Pick<Entry, 'containerId' | 'seriesId'>): boolean {
  return entry.containerId === null && entry.seriesId === null;
}

function entryMatches(entry: Entry, query: string): boolean {
  return query === '' || (entry.title ?? '').toLocaleLowerCase().includes(query.toLocaleLowerCase());
}

/** A standalone note or meeting in the tree (T-020): its type icon and its title. */
function EntryRow({ entry, depth }: { entry: Entry; depth: number }) {
  const { t } = useI18n();
  return (
    <li>
      <Link
        to={entryPath(entry)}
        data-testid="tree-entry"
        data-entity={entry.entity}
        className={rowClass}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        activeProps={{ className: 'bg-surface-2 font-semibold' }}
      >
        <EntryMarker entity={entry.entity} />
        <span className="min-w-0 flex-1 truncate">{entry.title ?? entry.date ?? t('notes.standalone.untitled')}</span>
      </Link>
    </li>
  );
}

const rowClass =
  'flex min-h-[30px] w-full items-center gap-1.5 rounded-[5px] pr-2 text-left text-[13px] text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const headingClass = 'flex items-center px-2.5 text-xs font-semibold uppercase tracking-wide text-muted';
const inputClass =
  'min-h-[30px] w-full rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

function matches(item: ContainerItem, query: string): boolean {
  if (query === '') return true;
  const q = query.toLocaleLowerCase();
  return (item.name ?? '').toLocaleLowerCase().includes(q) || (item.captureCode ?? '').includes(q);
}

function ItemRow({ item, depth, signal }: { item: ContainerItem; depth: number; signal?: ContainerSignalRow | undefined }) {
  const kind = item.kind === 'area' ? 'area' : 'project';
  const reasonText = useAttentionReasonText();
  const marked = usePageInfo()?.container === item.id;
  return (
    <li>
      <Link
        to={itemPath(item)}
        data-testid="tree-item"
        data-kind={kind}
        data-level={signal?.level ?? 'quiet'}
        data-marked={marked}
        title={signal ? signal.reasons.map(reasonText).join(' · ') : undefined}
        className={cn(rowClass, marked && 'bg-surface-2 font-semibold')}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
      >
        <TypeMarker kind={kind} />
        <span className="min-w-0 flex-1 truncate">{item.name}</span>
        {signal ? <AttentionMark level={signal.level} /> : null}
      </Link>
    </li>
  );
}

/** The pinned projects and areas of the current user (spec UC30 "Pinned … per user"). */
export function PinnedSection() {
  const { t } = useI18n();
  const { tree } = useTree();
  const { signalOf } = useSignals();
  const pinned = (tree?.pins ?? []).flatMap((p) => {
    const item = tree?.items.find((i) => i.id === p.containerId);
    return item ? [item] : [];
  });
  if (pinned.length === 0) return null;
  return (
    <section aria-labelledby="pinned-heading" data-testid="pinned-section" className="flex flex-col gap-px">
      <h2 id="pinned-heading" className={headingClass}>
        {t('tree.pinned')}
      </h2>
      <ul className="flex flex-col gap-px">
        {pinned.map((item) => (
          <ItemRow key={item.id} item={item} depth={0} signal={signalOf.get(item.id)} />
        ))}
      </ul>
    </section>
  );
}

/** The flagged projects and areas and the folder roll-ups of the active workspace (T-021), by ID. */
function useSignals(): { signalOf: ReadonlyMap<string, ContainerSignalRow>; rollupOf: ReadonlyMap<string, FolderRollupRow> } {
  const { data } = useAttention();
  return useMemo(
    () => ({
      signalOf: new Map((data?.flagged ?? []).map((s) => [s.containerId, s])),
      rollupOf: new Map((data?.folders ?? []).map((f) => [f.folderId, f])),
    }),
    [data],
  );
}

/** The roll-up badge of a folder (UC30 "3 late", "2 flagged"): text, shown while anything inside is flagged. */
function FolderBadge({ rollup }: { rollup: FolderRollupRow | undefined }) {
  const { t } = useI18n();
  if (!rollup || rollup.flagged === 0) return null;
  return (
    <span
      data-testid="folder-badge"
      className={cn(
        'flex-none rounded-full border px-1.5 text-[11px] leading-4',
        rollup.late > 0 ? 'border-danger bg-danger-bg text-danger' : 'border-warn bg-warn-bg text-warn',
      )}
    >
      {rollup.late > 0 ? t('attention.badgeLate', { late: rollup.late, flagged: rollup.flagged }) : t('attention.badge', { flagged: rollup.flagged })}
    </span>
  );
}

const iconButtonClass =
  'inline-flex h-[30px] w-[30px] flex-none items-center justify-center rounded-[5px] text-muted hover:bg-surface-2 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/**
 * The section "Projects" of the sidebar (spec § 6 Sidebar; T-043): its heading opens the Projects
 * screen; the filter button opens the name and type filters, which stay open while a filter is set;
 * then the folder tree. The "+" of the heading opens the create dialog at the top level; the "+" of a
 * folder row, shown on hover and on keyboard focus, opens it in that folder (T-045 C4).
 */
export function FolderTree() {
  const { t } = useI18n();
  const { tree } = useTree();
  const [query, setQuery] = useState('');
  const [chosenType, setType] = useState<TypeFilter>('all');
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { openCreate } = useCreateDialog();
  const { signalOf, rollupOf } = useSignals();
  const { entries } = useEntries(null);
  const meetingsOn = useMeetingsEnabled();
  const typeFilters = meetingsOn ? TYPE_FILTERS : TYPE_FILTERS.filter((f) => f.id !== 'meeting');
  // The chip of a feature that was switched off is gone, so its filter must not stay set.
  const type = typeFilters.some((f) => f.id === chosenType) ? chosenType : 'all';

  const folders = tree?.folders ?? [];
  const items = tree?.items ?? [];
  const named = useMemo(() => items.filter((i) => matches(i, query.trim())), [items, query]);
  const namedEntries = useMemo(() => (entries ?? []).filter((e) => entryMatches(e, query.trim())), [entries, query]);
  // T-020: "All" shows the standalone notes and meetings; "Notes" and "Meetings" list all of them (spec UC30).
  const allEntries = namedEntries.filter(inAllView);
  const counts: Record<TypeFilter, number> = {
    all: named.length + allEntries.length,
    project: named.filter((i) => i.kind === 'project').length,
    area: named.filter((i) => i.kind === 'area').length,
    note: namedEntries.filter((e) => e.entity === 'note').length,
    meeting: namedEntries.filter((e) => e.entity === 'meeting').length,
  };
  const visible = type === 'all' ? named : named.filter((i) => i.kind === type);
  const visibleEntries = (type === 'all' ? allEntries : namedEntries.filter((e) => e.entity === type))
    .slice()
    .sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '', 'fi') || (a.id < b.id ? -1 : 1));
  const filtering = query.trim() !== '' || type !== 'all';

  // Number of visible items in a folder and its subfolders.
  const countIn = (folderId: string): number =>
    visible.filter((i) => i.folderId === folderId).length +
    visibleEntries.filter((e) => e.folderId === folderId).length +
    folders.filter((f) => f.parentFolderId === folderId).reduce((n, f) => n + countIn(f.id), 0);

  const toggle = (id: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const renderLevel = (parent: string | null, depth: number): ReactElement[] => {
    const rows: ReactElement[] = [];
    for (const f of folders.filter((x) => x.parentFolderId === parent)) {
      const n = countIn(f.id);
      if (filtering && n === 0) continue;
      const open = filtering || !closed.has(f.id);
      rows.push(
        <li key={f.id}>
          <div className="group flex items-center rounded-[5px] hover:bg-surface-2">
            <button
              type="button"
              data-testid="tree-folder"
              aria-expanded={open}
              onClick={() => toggle(f.id)}
              className={cn(rowClass, 'min-w-0 flex-1 hover:bg-transparent')}
              style={{ paddingLeft: `${8 + depth * 14}px` }}
            >
              <span aria-hidden="true" className="flex w-4 flex-none justify-center text-muted">
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
              <ItemTypeIcon type="folder" />
              <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
              <FolderBadge rollup={rollupOf.get(f.id)} />
              <span className="font-mono text-xs text-muted">{n}</span>
            </button>
            <button
              type="button"
              data-testid="tree-folder-new"
              aria-label={t('create.inFolder', { folder: f.name })}
              title={t('create.inFolder', { folder: f.name })}
              onClick={(e) => openCreate({ kind: 'project', folderId: f.id, opener: e.currentTarget })}
              className={cn(iconButtonClass, 'h-[26px] w-[26px] opacity-0 focus-visible:opacity-100 group-hover:opacity-100')}
            >
              <Plus aria-hidden="true" size={14} />
            </button>
          </div>
          {open ? <ul className="flex flex-col gap-px">{renderLevel(f.id, depth + 1)}</ul> : null}
        </li>,
      );
    }
    // UC30: flagged items first inside their folder (red, then amber), otherwise in the manual order.
    const level = visible
      .filter((i) => i.folderId === parent)
      .map((item) => ({ item, signal: signalOf.get(item.id), level: signalOf.get(item.id)?.level ?? ('quiet' as const) }));
    for (const { item, signal } of flaggedFirst(level)) rows.push(<ItemRow key={item.id} item={item} depth={depth} signal={signal} />);
    for (const entry of visibleEntries.filter((e) => e.folderId === parent)) rows.push(<EntryRow key={entry.id} entry={entry} depth={depth} />);
    return rows;
  };

  const rows = renderLevel(null, 0);
  const showFilters = filtersOpen || filtering;

  return (
    <section aria-labelledby="folders-heading" data-testid="folder-tree-section" className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <h2 id="folders-heading" className={cn(headingClass, 'min-w-0 flex-1 px-0')}>
          <Link
            to="/projects"
            data-testid="nav-projects"
            className="flex min-h-[30px] min-w-0 flex-1 items-center gap-1 rounded-[5px] px-2.5 hover:bg-surface-2 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            activeOptions={{ exact: true }}
            activeProps={{ className: 'text-accent' }}
          >
            <span className="flex-1 truncate">{t('nav.projects')}</span>
            <span className="font-mono">{items.length}</span>
          </Link>
        </h2>
        <button
          type="button"
          data-testid="tree-new"
          aria-label={t('create.atTop')}
          title={t('create.atTop')}
          onClick={(e) => openCreate({ kind: 'project', folderId: null, opener: e.currentTarget })}
          className={iconButtonClass}
        >
          <Plus aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          data-testid="tree-filter-toggle"
          aria-expanded={showFilters}
          aria-controls="tree-filters"
          aria-label={t('shell.treeFilters')}
          title={t('shell.treeFilters')}
          // While a filter is set the filters stay open (T-043 C4).
          onClick={() => setFiltersOpen(filtering || !filtersOpen)}
          className={cn(iconButtonClass, filtering && 'text-accent')}
        >
          <ListFilter aria-hidden="true" size={16} />
        </button>
      </div>
      {showFilters ? (
        <div id="tree-filters" data-testid="tree-filters" className="flex flex-col gap-1">
          <input
            aria-label={t('tree.filterName')}
            data-testid="tree-filter"
            type="search"
            className={inputClass}
            placeholder={t('tree.filterName')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
          />
          <fieldset data-testid="type-filter" aria-label={t('tree.filterType')} className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0 py-1">
            {typeFilters.map((f) => (
              <button
                key={f.id}
                type="button"
                data-testid={`type-filter-${f.id}`}
                aria-pressed={type === f.id}
                onClick={() => setType(f.id)}
                className={cn(
                  'inline-flex min-h-[26px] items-center gap-1 rounded-full border px-2 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                  type === f.id ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-line bg-surface text-fg hover:bg-surface-2',
                )}
              >
                {t(f.label)}
                <span className="font-mono">{counts[f.id]}</span>
              </button>
            ))}
          </fieldset>
        </div>
      ) : null}
      {rows.length > 0 ? (
        <ul data-testid="tree" className="flex flex-col gap-px">
          {rows}
        </ul>
      ) : (
        <p className="px-2 text-xs text-muted">{filtering ? t('tree.noMatch') : t('tree.empty')}</p>
      )}
    </section>
  );
}
