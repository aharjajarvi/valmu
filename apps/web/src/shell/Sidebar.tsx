// The left sidebar (spec § 6 "Sidebar"; T-043, `D-074`): the product name; the main navigation of
// seven entries with icons (only the built screens whose features are on in the active workspace),
// Overview with the count of projects that need attention, Inbox with the count of its open tasks,
// and the pinned views under Tasks; "Needs attention" (T-021); pinned items; the section "Projects"
// (T-010); the tag list, closed until the user opens it; Trash at the foot. It scrolls on its own.
// T-044: the entry of the open page is marked, also on an item page (a meeting marks Meetings).
import { Link, useRouterState } from '@tanstack/react-router';
import { isOpenStatus } from '@valmu/schema';
import { CalendarDays, Inbox, LayoutDashboard, ListChecks, type LucideIcon, MessagesSquare, NotebookPen, Trash2, Users } from 'lucide-react';
import { FolderTree, PinnedSection } from '../containers/FolderTree.tsx';
import { useTree } from '../containers/data.ts';
import { PinnedViews } from '../grid/PinnedViews.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useAttention } from '../overview/data.ts';
import { NeedsAttention } from '../overview/NeedsAttention.tsx';
import { SidebarTags } from '../tags/SidebarTags.tsx';
import { useTasks } from '../tasks/data.ts';
import { useActiveWorkspace } from '../workspace/active.ts';
import { anyEnabled } from '../workspace/selection.ts';
import { cn } from '../lib/utils.ts';
import { NAV_SCREENS } from './screens.ts';
import { usePageInfo } from './breadcrumb.tsx';

const NAV_ICONS: Readonly<Record<string, LucideIcon>> = {
  overview: LayoutDashboard,
  inbox: Inbox,
  tasks: ListChecks,
  calendar: CalendarDays,
  meetings: MessagesSquare,
  journal: NotebookPen,
  people: Users,
};

const entryClass =
  'flex min-h-[34px] w-full items-center gap-2 rounded-[5px] px-2.5 hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** The counts of the navigation (spec § 6 "Sidebar"): projects that need attention, and the open tasks of the Inbox. */
function useNavCounts(): Readonly<Record<string, number | undefined>> {
  const attention = useAttention().data;
  const { tree } = useTree();
  const { tasks } = useTasks(tree?.inbox.id ?? null);
  return {
    overview: attention?.flagged.length,
    inbox: tasks?.filter((task) => isOpenStatus(task.status)).length,
  };
}

function NavCount({ id, count }: { id: string; count: number | undefined }) {
  const { t } = useI18n();
  // A count of zero is not shown (T-043 C3).
  if (!count) return null;
  const label = id === 'overview' ? t('shell.count.attention', { count }) : t('shell.count.inbox', { count });
  return (
    <span data-testid={`nav-count-${id}`} title={label} className="flex-none rounded-full bg-surface-2 px-1.5 font-mono text-xs text-fg">
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function Sidebar() {
  const { t } = useI18n();
  const enabled = useActiveWorkspace().settings.features;
  const counts = useNavCounts();
  const page = usePageInfo();
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  return (
    <aside
      aria-label={t('shell.sidebar')}
      data-testid="sidebar"
      className="sticky top-0 flex h-screen w-[276px] flex-none flex-col gap-3.5 overflow-y-auto border-r border-line bg-surface p-2.5"
    >
      <p data-testid="product-name" className="px-2.5 pt-1 text-base font-bold">
        {t('app.name')}
      </p>

      <nav aria-label={t('nav.label')}>
        <ul className="flex flex-col gap-px">
          {NAV_SCREENS.filter((screen) => anyEnabled(screen.features, enabled)).map((screen) => {
            const Icon = NAV_ICONS[screen.id];
            const marked = pathname === screen.path || page?.nav === screen.id;
            return (
              <li key={screen.id}>
                <Link
                  to={screen.path}
                  data-testid={`nav-${screen.id}`}
                  data-marked={marked}
                  activeOptions={{ exact: true }}
                  className={cn(entryClass, marked ? 'bg-surface-2 font-semibold text-accent' : 'text-fg')}
                >
                  {Icon ? <Icon aria-hidden="true" size={16} className="flex-none" /> : null}
                  <span className="min-w-0 flex-1 truncate">{t(screen.label)}</span>
                  <NavCount id={screen.id} count={counts[screen.id]} />
                </Link>
                {/* T-019: the saved views pinned to the sidebar (UC26), under Tasks (T-043). */}
                {screen.id === 'tasks' ? <PinnedViews /> : null}
              </li>
            );
          })}
        </ul>
      </nav>

      {/* T-021: the most urgent projects and areas with the main reason of each (UC30). */}
      <div data-testid="needs-attention" className="empty:hidden">
        <NeedsAttention />
      </div>
      <div data-testid="pinned" className="empty:hidden">
        <PinnedSection />
      </div>
      <div data-testid="folder-tree">
        <FolderTree />
      </div>
      {/* T-019: the tag list; each tag opens the Tasks screen filtered by it. Closed until the user opens it (T-043). */}
      <div data-testid="tags" className="empty:hidden">
        <SidebarTags />
      </div>

      <div className="mt-auto border-t border-line pt-1.5">
        <Link
          to="/trash"
          data-testid="nav-trash"
          className={entryClass}
          activeProps={{ className: 'bg-surface-2 font-semibold text-accent' }}
          inactiveProps={{ className: 'text-fg' }}
        >
          <Trash2 aria-hidden="true" size={16} className="flex-none" />
          <span className="min-w-0 flex-1 truncate">{t('nav.trash')}</span>
        </Link>
      </div>
    </aside>
  );
}
