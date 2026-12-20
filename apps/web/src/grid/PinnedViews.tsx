// The saved views pinned to the sidebar (task T-019; spec UC26 "Views are named, can be pinned to
// the sidebar"). Each opens the Tasks screen with the view. They are listed under the navigation
// entry Tasks (T-043).
import { Link } from '@tanstack/react-router';
import { useI18n } from '../i18n/context.tsx';
import { useViews } from './data.ts';
import { useViewName, viewPath } from './ViewBar.tsx';

export function PinnedViews() {
  const { t } = useI18n();
  const { views } = useViews();
  const nameOf = useViewName();
  const pinned = (views ?? []).filter((v) => v.pinned);
  if (pinned.length === 0) return null;
  return (
    <nav aria-label={t('view.pinned.label')} data-testid="pinned-views" className="flex flex-col gap-px">
      <h2 className="sr-only">{t('view.pinned.label')}</h2>
      <ul className="flex flex-col gap-px">
        {pinned.map((v) => (
          <li key={v.id}>
            <Link
              to={viewPath(v)}
              data-testid="pinned-view"
              data-view-id={v.id}
              className="flex min-h-[30px] w-full items-center rounded-[5px] pl-[34px] pr-2.5 text-[13px] hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              activeProps={{ className: 'bg-surface-2 font-semibold text-accent' }}
              inactiveProps={{ className: 'text-fg' }}
            >
              <span className="min-w-0 flex-1 truncate">{nameOf(v)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
