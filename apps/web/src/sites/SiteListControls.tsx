// The site controls of a task list (task T-013; spec UC32 "A project's task list can be grouped by
// site with a per-group open count"; § 6 Tasks "site filter chips"): a toggle that groups the rows
// by site, and one chip per site that the list's tasks have, plus "No site". The list renders them
// only while the feature `sites` is on.
import type { Site, Task } from '@valmu/schema';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { type SiteFilter, sitesOfTasks } from './logic.ts';

const chipClass = 'min-h-7 rounded-full border px-2.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

function Chip({ pressed, onClick, children, testId, siteId }: { pressed: boolean; onClick(): void; children: string; testId: string; siteId?: string }) {
  return (
    <button
      type="button"
      data-testid={testId}
      data-site-id={siteId}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(chipClass, pressed ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-line bg-surface text-fg hover:bg-surface-2')}
    >
      {children}
    </button>
  );
}

export function SiteListControls({
  tasks,
  sites,
  bySite,
  onBySite,
  filter,
  onFilter,
}: {
  tasks: readonly Task[];
  sites: readonly Site[];
  bySite: boolean;
  onBySite(on: boolean): void;
  filter: SiteFilter;
  onFilter(filter: SiteFilter): void;
}) {
  const { t } = useI18n();
  const used = sitesOfTasks(tasks, sites);
  return (
    <div data-testid="task-site-controls" className="flex flex-wrap items-center gap-2">
      <Button size="sm" data-testid="task-group-by-site" aria-pressed={bySite} onClick={() => onBySite(!bySite)} className={cn(bySite && 'border-accent font-semibold')}>
        {t('site.group.toggle')}
      </Button>
      <fieldset aria-label={t('site.filter.label')} className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
        <Chip testId="task-site-filter-all" pressed={filter.kind === 'all'} onClick={() => onFilter({ kind: 'all' })}>
          {t('site.filter.all')}
        </Chip>
        {used.map((s) => (
          <Chip
            key={s.id}
            testId="task-site-filter"
            siteId={s.id}
            pressed={filter.kind === 'site' && filter.siteId === s.id}
            onClick={() => onFilter({ kind: 'site', siteId: s.id })}
          >
            {s.name}
          </Chip>
        ))}
        <Chip testId="task-site-filter-none" pressed={filter.kind === 'none'} onClick={() => onFilter({ kind: 'none' })}>
          {t('site.group.none')}
        </Chip>
      </fieldset>
    </div>
  );
}
