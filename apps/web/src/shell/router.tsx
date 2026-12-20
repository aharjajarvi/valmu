// TanStack Router, code-based routes: the shell is the root route, every screen of `screens.ts`
// is a child route. A feature task adds an item route (for example `/projects/$projectId`) to
// ITEM_ROUTES. A screen of an optional feature that is off in the active workspace shows that
// instead of its content (T-033); a screen that is not built says that it is not in this version (T-043).
import { createRootRoute, createRoute, createRouter, type RouteComponent } from '@tanstack/react-router';
import { useActiveWorkspace } from '../workspace/active.ts';
import { anyEnabled } from '../workspace/selection.ts';
import { SettingsScreen } from '../workspace/SettingsScreen.tsx';
import { FeatureOff, NotFound, NotInVersion } from './EmptyScreen.tsx';
import { SCREENS, type ScreenDef } from './screens.ts';
import { ItemPage } from '../containers/ItemPage.tsx';
import { ProjectsScreen } from '../containers/ProjectsScreen.tsx';
import { InboxScreen } from '../tasks/InboxScreen.tsx';
import { PeopleScreen } from '../people/PeopleScreen.tsx';
import { OrganizationPage, PersonPage } from '../people/PersonPage.tsx';
import { OverviewScreen } from '../overview/OverviewScreen.tsx';
import { TrashScreen } from '../trash/TrashScreen.tsx';
import { JournalScreen } from '../notes/JournalScreen.tsx';
import { NotePage } from '../notes/NotePage.tsx';
import { SitePage, SiteVisitScreen } from '../sites/SitePage.tsx';
import { MeetingPage } from '../meetings/MeetingPage.tsx';
import { MeetingsScreen } from '../meetings/MeetingsScreen.tsx';
import { SeriesPage } from '../meetings/SeriesPage.tsx';
import { CalendarScreen } from '../calendar/CalendarScreen.tsx';
import { TasksScreen } from '../grid/TasksScreen.tsx';
import { SearchScreen } from '../search/SearchScreen.tsx';
import { Shell } from './Shell.tsx';
import { PagePath } from './breadcrumb.tsx';
import { useI18n } from '../i18n/context.tsx';

export const rootRoute = createRootRoute({ component: Shell, notFoundComponent: NotFound });

/** Screen components from `.tsx` files, by screen id (see `ScreenDef.component`). */
const SCREEN_COMPONENTS: Readonly<Record<string, RouteComponent>> = {
  settings: SettingsScreen,
  projects: ProjectsScreen, // T-010
  inbox: InboxScreen, // T-011
  people: PeopleScreen, // T-014
  overview: OverviewScreen, // T-021: counters, Next 5, widgets and the project table
  trash: TrashScreen, // T-026
  journal: JournalScreen, // T-015: the page of today
  'site-visit': SiteVisitScreen, // T-013: the sites with their open counts, each linking to its list
  meetings: MeetingsScreen, // T-017: the meeting series
  calendar: CalendarScreen, // T-030: the due dates of tasks in a month and a week view
  tasks: TasksScreen, // T-019: the task grid with saved views, bulk edit and tags
  search: SearchScreen, // T-028: full-text search with type filters
};

/** Screens whose component gives its own path (T-044): a folder, a date, a saved view or a tag; Settings › section (T-047). */
const OWN_PATH: ReadonlySet<string> = new Set(['projects', 'journal', 'tasks', 'settings']);

function ScreenRoute({ screen }: { screen: ScreenDef }) {
  const { t } = useI18n();
  const workspace = useActiveWorkspace();
  // T-044: the path of a screen is its name (spec § 6 "Breadcrumb").
  const path = <PagePath parts={[{ label: t(screen.label) }]} nav={screen.id} />;
  // T-043 C5: a screen that is not built says so, whether its feature is on or off.
  const Component = screen.built ? (SCREEN_COMPONENTS[screen.id] ?? screen.component) : undefined;
  if (!Component) {
    return (
      <>
        {path}
        <NotInVersion label={screen.label} />
      </>
    );
  }
  if (!anyEnabled(screen.features, workspace.settings.features)) {
    return (
      <>
        {path}
        <FeatureOff label={screen.label} />
      </>
    );
  }
  return (
    <>
      {OWN_PATH.has(screen.id) ? null : path}
      <Component />
    </>
  );
}

const screenRoutes = SCREENS.map((screen) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: screen.path,
    component: () => <ScreenRoute screen={screen} />,
  }),
);

/** Routes of single items, added by feature tasks. */
const ITEM_ROUTES = [
  // T-010: the project page and the area page; T-044: the open tab is the last part of the address.
  createRoute({ getParentRoute: () => rootRoute, path: '/projects/$itemId', component: ItemPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/projects/$itemId/$tab', component: ItemPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/areas/$itemId', component: ItemPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/areas/$itemId/$tab', component: ItemPage }),
  // T-014: the page of a person and of an organization.
  createRoute({ getParentRoute: () => rootRoute, path: '/people/$personId', component: PersonPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/organizations/$organizationId', component: OrganizationPage }),
  // T-015: the page of a note or log entry, and the journal of another day.
  createRoute({ getParentRoute: () => rootRoute, path: '/notes/$noteId', component: NotePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/journal/$date', component: JournalScreen }),
  // T-013: the open tasks of one site across every project.
  createRoute({ getParentRoute: () => rootRoute, path: '/sites/$siteId', component: SitePage }),
  // T-017: the page of a meeting series (backlog, meetings) and of a meeting (agenda, notes, decisions).
  createRoute({ getParentRoute: () => rootRoute, path: '/meetings/series/$seriesId', component: SeriesPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/meetings/$meetingId', component: MeetingPage }),
  // T-019: a saved view of the Tasks screen, and the tasks of one tag (the tag list of the sidebar).
  createRoute({ getParentRoute: () => rootRoute, path: '/tasks/views/$viewId', component: TasksScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: '/tasks/tags/$tagId', component: TasksScreen }),
  // T-047: a section of Settings (`settings/sections.ts`), and the settings of another workspace.
  createRoute({ getParentRoute: () => rootRoute, path: '/settings/$section', component: SettingsScreen }),
  createRoute({ getParentRoute: () => rootRoute, path: '/settings/workspaces/$workspaceId', component: SettingsScreen }),
];

export const router = createRouter({ routeTree: rootRoute.addChildren([...screenRoutes, ...ITEM_ROUTES]) });

/**
 * Whether `pathname` is one of the screens (not an item page). A section of Settings counts as a
 * screen (T-047): after a switch it shows the same section of the other workspace.
 */
export function isScreenPath(pathname: string): boolean {
  return SCREENS.some((s) => s.path === pathname) || pathname.startsWith('/settings/');
}
