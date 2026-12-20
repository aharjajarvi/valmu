// Pure rules of the site screens and fields (task T-013; spec UC32). No React here, so the unit
// suite tests them directly.
import { OPEN_TASK_STATUSES, type Site, type Task } from '@valmu/schema';

/**
 * Whether a capture code is digits only (T-012 O10, D-037): a sigil followed by digits only is text
 * in capture, so such a code could never be typed; the server refuses it, and the forms say why first. The same
 * rule holds for the codes of projects, areas and sites.
 */
export function isDigitsOnlyCode(code: string): boolean {
  const c = code.trim();
  return c !== '' && !/\p{L}/u.test(c);
}

/** The sites a task or a project can be given: not archived (spec UC32 "Archive hides a site from pickers"), in manual order. */
export function pickableSites(sites: readonly Site[]): Site[] {
  return sites.filter((s) => s.archivedAt === null);
}

/**
 * The choices of a site field: the pickable sites, and the current site too when it is archived
 * (UC32: an archived site "stays on the tasks that already have it"), so that the field shows it.
 */
export function siteChoices(sites: readonly Site[], current: string | null): Site[] {
  const list = pickableSites(sites);
  const own = current === null ? undefined : sites.find((s) => s.id === current);
  return own && own.archivedAt !== null ? [...list, own] : list;
}

/** The filter of a task list by site: every task, the tasks of one site, or the tasks without a site. */
export type SiteFilter = { kind: 'all' } | { kind: 'site'; siteId: string } | { kind: 'none' };

export function filterBySite(tasks: readonly Task[], filter: SiteFilter): Task[] {
  if (filter.kind === 'all') return [...tasks];
  if (filter.kind === 'none') return tasks.filter((t) => t.siteId === null);
  return tasks.filter((t) => t.siteId === filter.siteId);
}

export interface SiteGroup {
  /** Null: the tasks without a site. */
  siteId: string | null;
  /** The site's name; null for "no site" and for a site the list does not know (the client shows a placeholder). */
  name: string | null;
  archived: boolean;
  /** The open tasks of the group (to do, doing, waiting): the count of UC32 "per-group open count". */
  open: number;
  tasks: Task[];
}

/**
 * A project's tasks grouped by site (spec UC32 "A project's task list can be grouped by site with a
 * per-group open count"): one group per site that has a task, in the sites' manual order, then the
 * tasks without a site. A task has one site, so it is in exactly one group; a subtask is in the
 * group of its own site. Within a group the tasks keep the order they came in.
 */
export function groupBySite(tasks: readonly Task[], sites: readonly Site[]): SiteGroup[] {
  const order = new Map(sites.map((s, i) => [s.id, i]));
  const bySite = new Map<string | null, Task[]>();
  for (const t of tasks) bySite.set(t.siteId, [...(bySite.get(t.siteId) ?? []), t]);
  const keys = [...bySite.keys()].sort((a, b) => {
    if (a === null) return 1;
    if (b === null) return -1;
    return (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER) || (a < b ? -1 : 1);
  });
  return keys.map((siteId) => {
    const list = bySite.get(siteId) ?? [];
    const site = siteId === null ? undefined : sites.find((s) => s.id === siteId);
    return {
      siteId,
      name: site?.name ?? null,
      archived: site?.archivedAt != null,
      open: list.filter((t) => OPEN_TASK_STATUSES.includes(t.status)).length,
      tasks: list,
    };
  });
}

/**
 * The sites that the filter chips of a list offer: those its tasks have, in manual order, without
 * the archived ones (spec UC32 "Archive hides a site from pickers, capture and filters").
 */
export function sitesOfTasks(tasks: readonly Task[], sites: readonly Site[]): Site[] {
  const used = new Set(tasks.map((t) => t.siteId));
  return pickableSites(sites).filter((s) => used.has(s.id));
}
