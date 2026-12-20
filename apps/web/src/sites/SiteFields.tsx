// The site fields of tasks and projects (task T-013; spec UC32 "set … with one click in the task
// editor", UC6 "needs presence at site", § 5 Project `site_id?`). Every control here renders nothing
// while the feature `sites` is off in the active workspace (spec § 3.1).
import type { ContainerItem, Site, Task } from '@valmu/schema';
import { useId } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useSites } from './data.ts';
import { siteChoices } from './logic.ts';

const choiceClass = 'min-h-7 rounded-md border px-2 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const fieldClass =
  'min-h-[30px] rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** A site's name as a label: an archived one says so. */
export function useSiteLabel(): (site: Site) => string {
  const { t } = useI18n();
  return (site) => (site.archivedAt === null ? site.name : t('site.archivedName', { name: site.name }));
}

/**
 * The site of a task in the editor: one click on a site (or on "No site") sets it, and the
 * "needs presence at site" box. An archived site is offered only while it is the task's own.
 */
export function TaskSiteField({ task, disabled, onChange }: { task: Task; disabled?: boolean; onChange(patch: { siteId?: string | null; needsPresence?: boolean }): void }) {
  const { t } = useI18n();
  const { sites, enabled } = useSites();
  const label = useSiteLabel();
  const presenceId = useId();
  if (!enabled) return null;
  const choices = siteChoices(sites ?? [], task.siteId);
  return (
    <div data-testid="task-site-field" className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-muted">{t('site.field.label')}</span>
      <fieldset aria-label={t('site.field.label')} className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
        {choices.map((s) => (
          <button
            key={s.id}
            type="button"
            disabled={disabled}
            data-testid="task-site-option"
            data-site-id={s.id}
            aria-pressed={task.siteId === s.id}
            onClick={() => onChange({ siteId: s.id })}
            className={cn(choiceClass, task.siteId === s.id ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-line bg-surface text-fg hover:bg-surface-2')}
          >
            {label(s)}
          </button>
        ))}
        <button
          type="button"
          disabled={disabled}
          data-testid="task-site-none"
          aria-pressed={task.siteId === null}
          onClick={() => onChange({ siteId: null })}
          className={cn(choiceClass, task.siteId === null ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-line bg-surface text-fg hover:bg-surface-2')}
        >
          {t('site.none')}
        </button>
      </fieldset>
      <div className="flex items-center gap-2">
        <input
          id={presenceId}
          type="checkbox"
          data-testid="task-needs-presence"
          disabled={disabled}
          checked={task.needsPresence}
          onChange={(e) => onChange({ needsPresence: e.target.checked })}
        />
        <label htmlFor={presenceId} className="text-[13px]">
          {t('site.needsPresence')}
        </label>
      </div>
    </div>
  );
}

/** The default site of a project's new tasks, on the project page (spec UC32 "It defaults to the project's site"). */
export function ProjectSiteField({ item, onChange, disabled }: { item: ContainerItem; onChange(siteId: string | null): void; disabled?: boolean }) {
  const { t } = useI18n();
  const { sites, enabled } = useSites();
  const label = useSiteLabel();
  const id = useId();
  if (!enabled || item.kind !== 'project') return null;
  const choices = siteChoices(sites ?? [], item.siteId);
  return (
    <span className="flex items-center gap-1.5">
      <label htmlFor={id} className="text-muted">
        {t('site.projectDefault')}
      </label>
      <select id={id} data-testid="item-site" className={fieldClass} value={item.siteId ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}>
        <option value="">{t('site.none')}</option>
        {choices.map((s) => (
          <option key={s.id} value={s.id}>
            {label(s)}
          </option>
        ))}
      </select>
    </span>
  );
}

/**
 * The site of a task in a list row, and the "needs presence" mark. `sites` is the list's (one query
 * for the whole list); null while the feature is off, and then nothing is shown.
 */
export function TaskSiteBadge({ task, sites }: { task: Task; sites: readonly Site[] | null }) {
  const { t } = useI18n();
  if (sites === null || (task.siteId === null && !task.needsPresence)) return null;
  const site = sites.find((s) => s.id === task.siteId);
  return (
    <span data-testid="task-row-site" className="flex-none text-xs text-muted">
      {site ? `+${site.captureCode ?? site.name}` : ''}
      {task.needsPresence ? (
        <span data-testid="task-row-presence" title={t('site.needsPresence')} className="ml-1 font-semibold text-fg">
          {t('site.presenceMark')}
        </span>
      ) : null}
    </span>
  );
}
