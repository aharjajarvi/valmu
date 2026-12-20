// The bulk edit of the Tasks screen (task T-019; spec § 6 "multi-select bulk edit"): while tasks are
// selected, each control here is one action on all of them (one request, one version per task, all or
// nothing). A selection that changed elsewhere since it was read is refused as a whole; the bar says
// how many tasks changed, and the user repeats the action on the fresh rows.
import { type BulkSet, isCalendarDate, type Site, type Tag, TASK_PRIORITIES, TASK_STATUSES } from '@valmu/schema';
import { useId } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import type { PeopleData } from '../people/data.ts';
import { pickableSites } from '../sites/logic.ts';
import { fieldClass, priorityText, STATUS_SYMBOLS, TASK_STATUS_LABELS } from '../tasks/fields.tsx';

export interface BulkAction {
  set?: BulkSet;
  addTagIds?: string[];
  removeTagIds?: string[];
}

export function BulkBar({
  count,
  people,
  sites,
  sitesOn,
  tags,
  busy,
  message,
  onApply,
  onClear,
}: {
  count: number;
  people: PeopleData | undefined;
  sites: readonly Site[];
  sitesOn: boolean;
  tags: readonly Tag[];
  busy: boolean;
  /** The result or the refusal of the last action. */
  message: { text: string; alert: boolean } | null;
  onApply(action: BulkAction): void;
  onClear(): void;
}) {
  const { t } = useI18n();
  const ids = { status: useId(), priority: useId(), due: useId(), owner: useId(), site: useId(), add: useId(), remove: useId() };
  const select = (id: string, testId: string, label: string, options: { value: string; text: string }[], onPick: (value: string) => void) => (
    <span className="flex items-center gap-1">
      <label htmlFor={id} className="text-xs font-semibold text-muted">
        {label}
      </label>
      <select
        id={id}
        data-testid={testId}
        disabled={busy}
        className={fieldClass}
        value=""
        onChange={(e) => {
          if (e.target.value !== '') onPick(e.target.value);
        }}
      >
        <option value="">{t('grid.bulk.choose')}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.text}
          </option>
        ))}
      </select>
    </span>
  );
  const NONE = '-';
  return (
    <section aria-label={t('grid.bulk.label')} data-testid="grid-bulk" className="flex flex-col gap-1.5 rounded-md border border-accent bg-surface p-2">
      <div className="flex flex-wrap items-center gap-2">
        <span data-testid="grid-bulk-count" className="text-[13px] font-semibold">
          {t('grid.bulk.count', { count })}
        </span>
        {select(
          ids.status,
          'grid-bulk-status',
          t('grid.column.status'),
          TASK_STATUSES.map((s) => ({ value: s, text: `${STATUS_SYMBOLS[s]} ${t(TASK_STATUS_LABELS[s])}` })),
          (v) => onApply({ set: { status: TASK_STATUSES.find((s) => s === v) ?? 'todo' } }),
        )}
        {select(
          ids.priority,
          'grid-bulk-priority',
          t('grid.column.priority'),
          [...TASK_PRIORITIES.map((p) => ({ value: String(p), text: priorityText(t, p) })), { value: NONE, text: priorityText(t, null) }],
          (v) => onApply({ set: { priority: v === NONE ? null : (Number(v) as 1 | 2 | 3) } }),
        )}
        <span className="flex items-center gap-1">
          <label htmlFor={ids.due} className="text-xs font-semibold text-muted">
            {t('grid.column.due')}
          </label>
          <input
            id={ids.due}
            type="date"
            data-testid="grid-bulk-due"
            disabled={busy}
            className={cn(fieldClass, 'w-40')}
            value=""
            onChange={(e) => {
              if (isCalendarDate(e.target.value)) onApply({ set: { dueDate: e.target.value } });
            }}
          />
          <Button size="sm" data-testid="grid-bulk-due-clear" disabled={busy} onClick={() => onApply({ set: { dueDate: null } })}>
            {t('grid.bulk.clearDue')}
          </Button>
        </span>
        {select(
          ids.owner,
          'grid-bulk-owner',
          t('grid.column.owner'),
          [...(people?.people ?? []).map((p) => ({ value: p.id, text: p.name })), { value: NONE, text: t('grid.filter.noOwner') }],
          (v) => onApply({ set: { ownerPersonId: v === NONE ? null : v } }),
        )}
        {sitesOn
          ? select(
              ids.site,
              'grid-bulk-site',
              t('grid.column.site'),
              [...pickableSites(sites).map((s) => ({ value: s.id, text: s.name })), { value: NONE, text: t('site.none') }],
              (v) => onApply({ set: { siteId: v === NONE ? null : v } }),
            )
          : null}
        {tags.length > 0
          ? select(
              ids.add,
              'grid-bulk-tag-add',
              t('grid.bulk.addTag'),
              tags.map((tag) => ({ value: tag.id, text: tag.name })),
              (v) => onApply({ addTagIds: [v] }),
            )
          : null}
        {tags.length > 0
          ? select(
              ids.remove,
              'grid-bulk-tag-remove',
              t('grid.bulk.removeTag'),
              tags.map((tag) => ({ value: tag.id, text: tag.name })),
              (v) => onApply({ removeTagIds: [v] }),
            )
          : null}
        <Button size="sm" data-testid="grid-bulk-clear" onClick={onClear}>
          {t('grid.bulk.clear')}
        </Button>
      </div>
      {message ? (
        <p role={message.alert ? 'alert' : 'status'} data-testid="grid-bulk-message" className={cn('text-[13px]', message.alert ? 'text-danger' : 'text-muted')}>
          {message.text}
        </p>
      ) : null}
    </section>
  );
}
