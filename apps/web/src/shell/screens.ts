// The screens of the shell: one row per screen of spec § 6. Each row is a route, maybe a navigation
// entry (T-043: seven entries) and maybe a "go to" shortcut.
// Item pages (project, note, meeting, area) are routes with an id, added by their feature tasks
// in `router.tsx`; panels and overlays (task editor, history, command palette) are not routes.
//
// `features` ties a screen to optional features of spec § 3.1 (T-033): while none of them is on
// in the active workspace, the navigation entry and the "go to" shortcut are gone and the route
// shows that the feature is off. A screen without `features` belongs to the core.
import type { RouteComponent } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import type { FeatureKey } from '@valmu/schema';

export interface ScreenDef {
  /** Stable id: the test id of the navigation entry (or other link to the screen) is `nav-<id>`. */
  id: string;
  path: string;
  label: MessageKey;
  /**
   * Whether the screen is built in this version (T-043, `D-074`). A screen that is not built keeps
   * its route, which says that the feature is not in this version; it has no navigation entry, no
   * palette entry and no active "go to" shortcut. The task that builds a screen sets this to true.
   */
  built: boolean;
  /** Whether the screen has an entry in the main navigation; a built screen without one is reached from elsewhere (see the table of T-043). */
  nav: boolean;
  /** Id of the "go to" action in the shortcut table, if the screen has one. */
  shortcut?: string;
  /**
   * Ids of other actions in the shortcut table that only the screen's feature does (T-051: the timer
   * of the time journal). Like `shortcut`, they are not active while the screen is not built.
   */
  actions?: readonly string[];
  /** The optional features the screen belongs to; it is shown while at least one is on. */
  features?: readonly FeatureKey[];
  /**
   * The screen's component. A component in a `.tsx` file is set in `SCREEN_COMPONENTS` of
   * router.tsx instead, because the end-to-end tests import this file and their type check has no JSX.
   */
  component?: RouteComponent;
}

/**
 * Every screen, in the order of the main navigation (spec § 6 "Sidebar"). Reached from: the
 * navigation (`nav: true`); Projects from the heading of the sidebar's "Projects" section; Search
 * and Settings from the top bar; Trash from the foot of the sidebar; Site visit from the Overview
 * widget "On site, per site"; a screen that is not built from its address only.
 */
export const SCREENS: readonly ScreenDef[] = [
  { id: 'overview', path: '/', label: msg('nav.overview'), built: true, nav: true, shortcut: 'goto.overview' },
  { id: 'inbox', path: '/inbox', label: msg('nav.inbox'), built: true, nav: true, shortcut: 'goto.inbox' },
  { id: 'tasks', path: '/tasks', label: msg('nav.tasks'), built: true, nav: true, shortcut: 'goto.tasks' },
  { id: 'calendar', path: '/calendar', label: msg('nav.calendar'), built: true, nav: true, shortcut: 'goto.calendar' },
  { id: 'meetings', path: '/meetings', label: msg('nav.meetings'), built: true, nav: true, shortcut: 'goto.meetings', features: ['meetings'] },
  { id: 'journal', path: '/journal', label: msg('nav.journal'), built: true, nav: true, shortcut: 'goto.journal' },
  { id: 'people', path: '/people', label: msg('nav.people'), built: true, nav: true },
  { id: 'projects', path: '/projects', label: msg('nav.projects'), built: true, nav: false, shortcut: 'goto.projects' },
  { id: 'site-visit', path: '/site-visit', label: msg('nav.siteVisit'), built: true, nav: false, features: ['sites'] },
  { id: 'search', path: '/search', label: msg('nav.search'), built: true, nav: false },
  { id: 'trash', path: '/trash', label: msg('nav.trash'), built: true, nav: false, shortcut: 'goto.trash' },
  { id: 'settings', path: '/settings', label: msg('nav.settings'), built: true, nav: false },
  { id: 'gantt', path: '/gantt', label: msg('nav.gantt'), built: false, nav: false, features: ['schedule'] },
  { id: 'time', path: '/time', label: msg('nav.time'), built: false, nav: false, shortcut: 'goto.time', actions: ['global.timer'], features: ['time-journal'] },
  { id: 'ideas', path: '/ideas', label: msg('nav.ideas'), built: false, nav: false, features: ['ideas', 'investment-plan'] },
  { id: 'proposals', path: '/proposals', label: msg('nav.proposals'), built: false, nav: false },
  { id: 'summary', path: '/summary', label: msg('nav.summary'), built: false, nav: false, shortcut: 'goto.summary', features: ['reminders'] },
];

/** The screens of the main navigation, in order. */
export const NAV_SCREENS: readonly ScreenDef[] = SCREENS.filter((s) => s.built && s.nav);

/**
 * The "go to" shortcuts and the other actions of screens that are not built: not active, not in the
 * help overlay and not in Settings → Shortcuts (T-043 C5, T-051 C1).
 */
export const INACTIVE_SHORTCUTS: ReadonlySet<string> = new Set(SCREENS.flatMap((s) => (s.built ? [] : [...(s.shortcut ? [s.shortcut] : []), ...(s.actions ?? [])])));
