// The filters, grouping, mode and columns of the Tasks screen (task T-019; spec § 6 "Tasks": "Data
// grid: sort, filter, group (by project, owner, site …) … Tag and site filter chips"; UC24 "Filter by
// tag"). Every control changes the view definition; the grid follows. The site chips, the site group
// and the site column follow the optional feature `sites` (spec § 3.1).
import { type MessageKey, msg } from '@valmu/i18n';
import {
  type CustomField,
  customFieldColumn,
  DUE_FILTERS,
  type DueFilter,
  GRID_COLUMNS,
  type GridColumnId,
  type Site,
  type Tag,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type TreeResponse,
  VIEW_GROUPS,
  VIEW_MODES,
  type ViewDefinition,
  type ViewFilters,
  type ViewGroup,
  type ViewMode,
} from '@valmu/schema';
import { useId } from 'react';
import { Button } from '../components/ui/button.tsx';
import { X } from 'lucide-react';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import type { PeopleData } from '../people/data.ts';
import { pickableSites } from '../sites/logic.ts';
import { accentStyle } from '../theme/accent.ts';
import { useTheme } from '../theme/theme.tsx';
import { fieldClass, priorityText, STATUS_SYMBOLS, TASK_STATUS_LABELS } from '../tasks/fields.tsx';
import { type ColumnState, hasFilters } from './logic.ts';
import { COLUMN_LABELS } from './TaskGrid.tsx';

export const DUE_FILTER_LABELS: Readonly<Record<DueFilter, MessageKey>> = {
  overdue: msg('grid.due.overdue'),
  today: msg('grid.due.today'),
  'this-week': msg('grid.due.thisWeek'),
  none: msg('grid.due.none'),
  any: msg('grid.due.any'),
};

export const GROUP_LABELS: Readonly<Record<ViewGroup, MessageKey>> = {
  none: msg('grid.groupBy.none'),
  container: msg('grid.groupBy.container'),
  owner: msg('grid.groupBy.owner'),
  site: msg('grid.groupBy.site'),
  status: msg('grid.groupBy.status'),
  priority: msg('grid.groupBy.priority'),
  tag: msg('grid.groupBy.tag'),
};

const MODE_LABELS: Readonly<Record<ViewMode, MessageKey>> = {
  grid: msg('grid.mode.grid'),
  tree: msg('grid.mode.tree'),
};

const chip = 'min-h-7 rounded-full border px-2 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const on = 'border-accent bg-accent font-semibold text-on-accent';
const off = 'border-line bg-surface text-fg hover:bg-surface-2';

function toggle<T>(list: readonly T[] | undefined, value: T): T[] {
  const current = list ?? [];
  return current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
}

/** A filter's list without empty lists: an empty list is no filter. */
function clean(filters: ViewFilters): ViewFilters {
  return Object.fromEntries(Object.entries(filters).filter(([, v]) => !(Array.isArray(v) && v.length === 0) && v !== undefined && v !== '' && v !== false)) as ViewFilters;
}

export function FilterBar({
  definition,
  onChange,
  tree,
  people,
  sites,
  sitesOn,
  tags,
  customFields = [],
}: {
  definition: ViewDefinition;
  onChange(next: ViewDefinition): void;
  tree: TreeResponse | undefined;
  people: PeopleData | undefined;
  sites: readonly Site[];
  sitesOn: boolean;
  tags: readonly Tag[];
  /** T-023: the custom fields of tasks that can be filtered (the feature on); none hides the row. */
  customFields?: readonly CustomField[];
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const ids = { text: useId(), due: useId(), container: useId(), owner: useId() };
  const f = definition.filters;
  const setFilters = (patch: Partial<ViewFilters>) => onChange({ ...definition, filters: clean({ ...f, ...patch }) });
  const containers = (tree?.items ?? []).filter((i) => i.kind !== 'inbox' && i.name !== null);
  const containerName = (id: string) => (id === tree?.inbox.id ? t('nav.inbox') : (tree?.items.find((i) => i.id === id)?.name ?? t('grid.filter.unknown')));
  const ownerValue = f.ownerMe ? 'me' : f.ownerIds && f.ownerIds.length === 1 ? (f.ownerIds[0] ?? 'none') : f.ownerIds && f.ownerIds.length > 1 ? 'several' : '';

  return (
    <section aria-label={t('grid.filter.label')} data-testid="grid-filters" className="flex flex-col gap-2 rounded-md border border-line bg-surface p-2">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={ids.text} className="text-xs font-semibold text-muted">
          {t('grid.filter.text')}
        </label>
        <input
          id={ids.text}
          data-testid="grid-filter-text"
          className={cn(fieldClass, 'w-48')}
          value={f.text ?? ''}
          maxLength={200}
          onChange={(e) => setFilters({ text: e.target.value })}
        />
        <label htmlFor={ids.due} className="text-xs font-semibold text-muted">
          {t('grid.filter.due')}
        </label>
        <select
          id={ids.due}
          data-testid="grid-filter-due"
          className={fieldClass}
          value={f.due ?? ''}
          onChange={(e) => setFilters({ due: (DUE_FILTERS as readonly string[]).includes(e.target.value) ? (e.target.value as DueFilter) : undefined })}
        >
          <option value="">{t('grid.filter.anyDue')}</option>
          {DUE_FILTERS.map((d) => (
            <option key={d} value={d}>
              {t(DUE_FILTER_LABELS[d])}
            </option>
          ))}
        </select>
        <label htmlFor={ids.owner} className="text-xs font-semibold text-muted">
          {t('grid.filter.owner')}
        </label>
        <select
          id={ids.owner}
          data-testid="grid-filter-owner"
          className={fieldClass}
          value={ownerValue}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'me') setFilters({ ownerMe: true, ownerIds: undefined });
            else if (v === 'none') setFilters({ ownerMe: undefined, ownerIds: [null] });
            else if (v === '') setFilters({ ownerMe: undefined, ownerIds: undefined });
            else if (v !== 'several') setFilters({ ownerMe: undefined, ownerIds: [v] });
          }}
        >
          <option value="">{t('grid.filter.anyOwner')}</option>
          <option value="me">{t('grid.filter.ownerMe')}</option>
          <option value="none">{t('grid.filter.noOwner')}</option>
          {ownerValue === 'several' ? <option value="several">{t('grid.filter.several')}</option> : null}
          {(people?.people ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {/* A person of a saved filter who is in the trash stays selectable, so the filter is not changed by opening it. */}
          {f.ownerIds?.length === 1 && f.ownerIds[0] && !(people?.people ?? []).some((p) => p.id === f.ownerIds?.[0]) ? (
            <option value={f.ownerIds[0]}>{people?.personById.get(f.ownerIds[0])?.name ?? t('grid.filter.unknown')}</option>
          ) : null}
        </select>
        <label htmlFor={ids.container} className="text-xs font-semibold text-muted">
          {t('grid.filter.container')}
        </label>
        <select
          id={ids.container}
          data-testid="grid-filter-container"
          className={fieldClass}
          value=""
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'inbox') setFilters({ inbox: true });
            else if (v !== '') setFilters({ containerIds: [...(f.containerIds ?? []).filter((x) => x !== v), v] });
          }}
        >
          <option value="">{t('grid.filter.addContainer')}</option>
          <option value="inbox">{t('nav.inbox')}</option>
          {containers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {f.inbox ? (
          <span data-testid="grid-filter-container-chip" className={cn(chip, on)}>
            {t('nav.inbox')}{' '}
            <button type="button" aria-label={t('grid.filter.remove', { name: t('nav.inbox') })} title={t('grid.filter.remove', { name: t('nav.inbox') })} onClick={() => setFilters({ inbox: undefined })}>
              <X aria-hidden="true" size={12} />
            </button>
          </span>
        ) : null}
        {(f.containerIds ?? []).map((id) => (
          <span key={id} data-testid="grid-filter-container-chip" data-container-id={id} className={cn(chip, on)}>
            {containerName(id)}{' '}
            <button
              type="button"
              aria-label={t('grid.filter.remove', { name: containerName(id) })}
              title={t('grid.filter.remove', { name: containerName(id) })}
              onClick={() => setFilters({ containerIds: (f.containerIds ?? []).filter((x) => x !== id) })}
            >
              <X aria-hidden="true" size={12} />
            </button>
          </span>
        ))}
        {hasFilters(f) ? (
          <Button size="sm" data-testid="grid-filter-clear" onClick={() => onChange({ ...definition, filters: {} })}>
            {t('grid.filter.clear')}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs font-semibold text-muted">{t('grid.filter.status')}</span>
        {TASK_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            data-testid={`grid-filter-status-${s}`}
            aria-pressed={f.statuses?.includes(s) ?? false}
            className={cn(chip, f.statuses?.includes(s) ? on : off)}
            onClick={() => setFilters({ statuses: toggle(f.statuses, s) })}
          >
            {`${STATUS_SYMBOLS[s]} ${t(TASK_STATUS_LABELS[s])}`}
          </button>
        ))}
        <span className="ml-2 text-xs font-semibold text-muted">{t('grid.filter.priority')}</span>
        {[...TASK_PRIORITIES, null].map((p) => (
          <button
            key={String(p)}
            type="button"
            data-testid={`grid-filter-priority-${p ?? 'none'}`}
            aria-pressed={f.priorities?.includes(p) ?? false}
            className={cn(chip, f.priorities?.includes(p) ? on : off)}
            onClick={() => setFilters({ priorities: toggle(f.priorities, p) })}
          >
            {priorityText(t, p)}
          </button>
        ))}
      </div>
      {sitesOn ? (
        <div className="flex flex-wrap items-center gap-1" data-testid="grid-filter-sites">
          <span className="text-xs font-semibold text-muted">{t('grid.filter.site')}</span>
          {[...pickableSites(sites).map((s) => ({ id: s.id as string | null, name: s.name })), { id: null, name: t('site.none') }].map((s) => (
            <button
              key={s.id ?? 'none'}
              type="button"
              data-testid="grid-filter-site"
              data-site-id={s.id ?? ''}
              aria-pressed={f.siteIds?.includes(s.id) ?? false}
              className={cn(chip, f.siteIds?.includes(s.id) ? on : off)}
              onClick={() => setFilters({ siteIds: toggle(f.siteIds, s.id) })}
            >
              {s.name}
            </button>
          ))}
        </div>
      ) : null}
      {customFields.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="grid-filter-custom-fields">
          <span className="text-xs font-semibold text-muted">{t('customFields.gridFilter')}</span>
          {customFields.map((field) => {
            const current = f.customFields?.find((c) => c.fieldId === field.id)?.text ?? '';
            return (
              <label key={field.id} className="flex items-center gap-1 text-xs text-muted">
                {field.name}
                <input
                  data-testid="grid-filter-cf"
                  data-field-id={field.id}
                  className={cn(fieldClass, 'w-32')}
                  maxLength={200}
                  value={current}
                  onChange={(e) => {
                    const others = (f.customFields ?? []).filter((c) => c.fieldId !== field.id);
                    const text = e.target.value;
                    setFilters({ customFields: text.trim() === '' ? others : [...others, { fieldId: field.id, text }] });
                  }}
                />
              </label>
            );
          })}
        </div>
      ) : null}
      {tags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1" data-testid="grid-filter-tags">
          <span className="text-xs font-semibold text-muted">{t('grid.filter.tag')}</span>
          {tags.map((tag) => {
            const pressed = f.tagIds?.includes(tag.id) ?? false;
            return (
              <button
                key={tag.id}
                type="button"
                data-testid="grid-filter-tag"
                data-tag-id={tag.id}
                aria-pressed={pressed}
                style={accentStyle(tag.colour, theme)}
                className={cn(chip, pressed ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-accent bg-surface text-accent hover:bg-surface-2')}
                onClick={() => setFilters({ tagIds: toggle(f.tagIds, tag.id) })}
              >
                {tag.name}
              </button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/** Grouping, mode and the shown columns. */
export function GridToolbar({
  definition,
  onChange,
  columns,
  sitesOn,
  customFields = [],
}: {
  definition: ViewDefinition;
  onChange(next: ViewDefinition): void;
  columns: readonly ColumnState[];
  sitesOn: boolean;
  /** T-023: the custom fields that can be columns. */
  customFields?: readonly CustomField[];
}) {
  const { t } = useI18n();
  const ids = { group: useId(), mode: useId() };
  const groups = VIEW_GROUPS.filter((g) => sitesOn || g !== 'site');
  const setColumn = (id: GridColumnId, hidden: boolean) =>
    onChange({
      ...definition,
      columns: columns.map((c) => ({ id: c.id, ...(c.width !== undefined ? { width: Math.round(c.width) } : {}), ...((c.id === id ? hidden : c.hidden) ? { hidden: true } : {}) })),
    });
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="grid-toolbar">
      <label htmlFor={ids.group} className="text-xs font-semibold text-muted">
        {t('grid.groupBy.label')}
      </label>
      <select
        id={ids.group}
        data-testid="grid-group"
        className={fieldClass}
        value={definition.group === 'site' && !sitesOn ? 'none' : definition.group}
        onChange={(e) => onChange({ ...definition, group: groups.find((g) => g === e.target.value) ?? 'none' })}
      >
        {groups.map((g) => (
          <option key={g} value={g}>
            {t(GROUP_LABELS[g])}
          </option>
        ))}
      </select>
      <label htmlFor={ids.mode} className="text-xs font-semibold text-muted">
        {t('grid.mode.label')}
      </label>
      <select
        id={ids.mode}
        data-testid="grid-mode"
        className={fieldClass}
        value={definition.mode}
        onChange={(e) => onChange({ ...definition, mode: VIEW_MODES.find((m) => m === e.target.value) ?? 'grid' })}
      >
        {VIEW_MODES.map((m) => (
          <option key={m} value={m}>
            {t(MODE_LABELS[m])}
          </option>
        ))}
      </select>
      <details className="relative" data-testid="grid-columns">
        <summary className="min-h-7 cursor-pointer rounded-md border border-line bg-surface px-2 py-1 text-[13px] text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          {t('grid.columns.label')}
        </summary>
        <fieldset aria-label={t('grid.columns.label')} className="absolute z-10 mt-1 flex min-w-48 flex-col gap-1 rounded-md border border-line bg-surface p-2">
          {GRID_COLUMNS.filter((c) => c !== 'title' && (sitesOn || c !== 'site')).map((c) => {
            const state = columns.find((x) => x.id === c);
            return (
              <label key={c} className="flex items-center gap-2 text-[13px] text-fg">
                <input type="checkbox" data-testid={`grid-column-${c}`} checked={state ? !state.hidden : false} onChange={(e) => setColumn(c, !e.target.checked)} />
                {t(COLUMN_LABELS[c])}
              </label>
            );
          })}
          {customFields.map((field) => {
            const id = customFieldColumn(field.id);
            const state = columns.find((x) => x.id === id);
            return (
              <label key={id} className="flex items-center gap-2 text-[13px] text-fg">
                <input type="checkbox" data-testid="grid-column-cf" data-field-id={field.id} checked={state ? !state.hidden : false} onChange={(e) => setColumn(id, !e.target.checked)} />
                {field.name}
              </label>
            );
          })}
        </fieldset>
      </details>
    </div>
  );
}
