// The rules engine of spec § 7 (task T-021): "Next 5", the lists behind the Overview counters,
// staleness, the priority-1 limit, review dates, and the attention level of each project and area
// (UC18, UC30). Pure functions over a data snapshot and the workspace's "today"; nothing here reads
// a clock, the process time zone or a database. The server computes the Overview and the sidebar
// signals with them; the client uses the same functions where it needs a rule (the priority-1
// warning of a task list), so both give the same answer for the same snapshot.
//
// Every date rule works on calendar dates in the workspace time zone: "today" is
// `workspaceToday(now, timeZone)`, and an age is counted in whole calendar days between the date of
// a stored UTC timestamp in that zone and today. A daylight-saving change therefore never makes a
// day 23 or 25 hours long for these rules.
import { addDays, type CalendarDate, calendarDateIn, daysBetween } from './dates.ts';

// --- settings ------------------------------------------------------------------------------------

/** The thresholds of spec § 7 that are workspace settings (spec § 3.1 "Priority-1 limit, attention thresholds"). */
export interface AttentionSettings {
  /** At most this many open priority-1 tasks per project (spec § 7 "Limits: 3"). */
  priorityOneLimit: number;
  /** A waiting task older than this many days is to be nudged (spec § 7 "> 14 days"). */
  waitingNudgeDays: number;
  /** A to-do task without a due date older than this many days is stale (spec § 7 "30 days"). */
  staleDays: number;
  /** Next 5 takes the tasks due within this many days (spec § 7 "due ≤ 7 days"). */
  dueSoonDays: number;
  /** The length of the sidebar "Needs attention" list (spec UC30 "default six"). */
  attentionListSize: number;
}

export const DEFAULT_ATTENTION_SETTINGS: Readonly<AttentionSettings> = {
  priorityOneLimit: 3,
  waitingNudgeDays: 14,
  staleDays: 30,
  dueSoonDays: 7,
  attentionListSize: 6,
};

/** The allowed range of each setting, both ends included; the same in the migration's CHECKs. */
export const ATTENTION_SETTING_RANGES: Readonly<Record<keyof AttentionSettings, { min: number; max: number }>> = {
  priorityOneLimit: { min: 1, max: 99 },
  waitingNudgeDays: { min: 1, max: 365 },
  staleDays: { min: 1, max: 3650 },
  dueSoonDays: { min: 1, max: 365 },
  attentionListSize: { min: 1, max: 50 },
};

// --- the snapshot --------------------------------------------------------------------------------

export type RuleTaskStatus = 'todo' | 'doing' | 'waiting' | 'done' | 'dropped';

/** The fields of a task the rules read. The API's `Task` has them all, so lists can carry full tasks. */
export interface RuleTask {
  id: string;
  containerId: string;
  parentTaskId: string | null;
  status: RuleTaskStatus;
  priority: 1 | 2 | 3 | null;
  dueDate: string | null;
  /** UTC timestamp. */
  createdAt: string;
  /** UTC timestamp; set while the task is `waiting`. */
  waitingSince: string | null;
  ownerPersonId: string | null;
}

/** A live project, area or the Inbox. */
export interface RuleContainer {
  id: string;
  kind: 'inbox' | 'project' | 'area';
  name: string | null;
  folderId: string | null;
  status: 'next' | 'active' | 'waiting' | 'done' | 'dropped' | null;
  reviewDate: string | null;
}

/** A live folder. */
export interface RuleFolder {
  id: string;
  parentFolderId: string | null;
}

/**
 * What the rules see: the live tasks of live containers (the caller leaves out tasks in the trash and
 * tasks of a project in the trash), the live containers and folders, "me" (`T-014`), the time zone
 * and the settings.
 */
export interface RuleSnapshot<T extends RuleTask = RuleTask> {
  tasks: readonly T[];
  containers: readonly RuleContainer[];
  folders: readonly RuleFolder[];
  /** The person of the viewing user, or null when the workspace has none for them. */
  mePersonId: string | null;
  settings: AttentionSettings;
  /**
   * T-022: the dependency state of each task that has one (core/dependencies.ts); left out or empty
   * while the feature `task-dependencies` is off.
   */
  dependencies?: ReadonlyMap<string, 'blocked' | 'unblocked'>;
}

// --- dates ---------------------------------------------------------------------------------------

/** "Today" of the workspace: the calendar date of `now` in its time zone. */
export function workspaceToday(now: Date, timeZone: string): CalendarDate {
  return calendarDateIn(now, timeZone);
}

/** Whole calendar days from the date of `timestamp` in `timeZone` to `today` (0 on the same day). */
export function ageInDays(timestamp: string, today: CalendarDate, timeZone: string): number {
  return daysBetween(calendarDateIn(new Date(timestamp), timeZone), today);
}

/** Open = to do, doing or waiting (`D-033`). */
export function isOpenStatus(status: RuleTaskStatus): boolean {
  return status === 'todo' || status === 'doing' || status === 'waiting';
}

// --- orders --------------------------------------------------------------------------------------

const text = (a: string | null, b: string | null): number => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);
const priority = (a: number | null, b: number | null): number => (a ?? 4) - (b ?? 4);
const byId = (a: RuleTask, b: RuleTask): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** By due date (none last), priority (none last), creation, ID. */
export function byDue(a: RuleTask, b: RuleTask): number {
  return text(a.dueDate, b.dueDate) || priority(a.priority, b.priority) || text(a.createdAt, b.createdAt) || byId(a, b);
}

/** The task that has waited longest first. */
export function byWaiting(a: RuleTask, b: RuleTask): number {
  return text(a.waitingSince, b.waitingSince) || byId(a, b);
}

/** Oldest first. */
export function byCreated(a: RuleTask, b: RuleTask): number {
  return text(a.createdAt, b.createdAt) || byId(a, b);
}

// --- Next 5 --------------------------------------------------------------------------------------

/** Why a task is in Next 5, in the order of the tiers of spec § 7. Rendered as text by the client. */
export type NextReason =
  | { kind: 'overdue'; days: number }
  | { kind: 'due-soon'; days: number }
  | { kind: 'priority-1' }
  | { kind: 'now-unblocked' }
  | { kind: 'waiting-nudge'; days: number }
  | { kind: 'oldest-priority-2'; days: number };

export const NEXT_LIMIT = 5;

/**
 * Next 5 (spec § 7): overdue → due within `dueSoonDays` → priority 1 in an active project or an
 * area → now unblocked (T-022, spec § 7 "Unblock … is surfaced in Next") → waiting longer than
 * `waitingNudgeDays` → the oldest priority 2. Each task is in the first tier it matches. The
 * candidates are the tasks of "me" or of nobody, not in a project that is done or dropped, not a
 * parent with open subtasks (UC25), and not blocked by an open dependency (T-022); waiting tasks
 * only in their own tier.
 */
export function nextTasks<T extends RuleTask>(snapshot: RuleSnapshot<T>, today: CalendarDate, timeZone: string, limit = NEXT_LIMIT): { task: T; reason: NextReason }[] {
  const containers = new Map(snapshot.containers.map((c) => [c.id, c]));
  const openParents = new Set(snapshot.tasks.filter((t) => t.parentTaskId !== null && isOpenStatus(t.status)).map((t) => t.parentTaskId));
  const soon = addDays(today, snapshot.settings.dueSoonDays);
  const candidates = snapshot.tasks.filter((t) => {
    const c = containers.get(t.containerId);
    if (!c) return false;
    if (c.kind === 'project' && (c.status === 'done' || c.status === 'dropped')) return false;
    if (t.ownerPersonId !== null && t.ownerPersonId !== snapshot.mePersonId) return false;
    if (snapshot.dependencies?.get(t.id) === 'blocked') return false;
    return !openParents.has(t.id);
  });
  const active = candidates.filter((t) => t.status === 'todo' || t.status === 'doing');
  const out: { task: T; reason: NextReason }[] = [];
  const taken = new Set<string>();
  const take = (tasks: T[], reason: (t: T) => NextReason) => {
    for (const t of tasks) {
      if (out.length >= limit) return;
      if (taken.has(t.id)) continue;
      taken.add(t.id);
      out.push({ task: t, reason: reason(t) });
    }
  };
  take(
    active.filter((t) => t.dueDate !== null && t.dueDate < today).sort(byDue),
    (t) => ({ kind: 'overdue', days: daysBetween(t.dueDate as CalendarDate, today) }),
  );
  take(
    active.filter((t) => t.dueDate !== null && t.dueDate >= today && t.dueDate <= soon).sort(byDue),
    (t) => ({ kind: 'due-soon', days: daysBetween(today, t.dueDate as CalendarDate) }),
  );
  take(
    active
      .filter((t) => {
        const c = containers.get(t.containerId);
        return t.priority === 1 && (c?.kind === 'area' || (c?.kind === 'project' && c.status === 'active'));
      })
      .sort(byDue),
    () => ({ kind: 'priority-1' }),
  );
  take(
    active.filter((t) => snapshot.dependencies?.get(t.id) === 'unblocked').sort(byDue),
    () => ({ kind: 'now-unblocked' }),
  );
  take(
    candidates
      .filter((t) => t.status === 'waiting' && t.waitingSince !== null && ageInDays(t.waitingSince, today, timeZone) > snapshot.settings.waitingNudgeDays)
      .sort(byWaiting),
    (t) => ({ kind: 'waiting-nudge', days: ageInDays(t.waitingSince as string, today, timeZone) }),
  );
  take(
    active.filter((t) => t.priority === 2).sort(byCreated),
    (t) => ({ kind: 'oldest-priority-2', days: ageInDays(t.createdAt, today, timeZone) }),
  );
  return out;
}

// --- lists behind the counters (spec UC30 "counters (overdue, due today, waiting, Inbox, …)") -------

export interface TaskLists<T extends RuleTask> {
  /** Open, due before today; by due date. The built-in view "Overdue" (`T-019`) shows the same rows. */
  overdue: T[];
  /** Open, due today. */
  dueToday: T[];
  /** Open, due from today to today + `dueSoonDays`. */
  dueSoon: T[];
  /** Every waiting task, longest first ("waiting on others", `D-035`). */
  waiting: T[];
  /** Open tasks of the Inbox, oldest first (the built-in view "Inbox"). */
  inbox: T[];
  /** Owned by "me", to do or doing ("my tasks", `D-035`); by due date. */
  mine: T[];
  /** To do, no due date, older than `staleDays` (spec § 7 "Staleness"); oldest first. */
  stale: T[];
}

export function taskLists<T extends RuleTask>(snapshot: RuleSnapshot<T>, today: CalendarDate, timeZone: string): TaskLists<T> {
  const inbox = snapshot.containers.find((c) => c.kind === 'inbox')?.id;
  const soon = addDays(today, snapshot.settings.dueSoonDays);
  const open = snapshot.tasks.filter((t) => isOpenStatus(t.status));
  return {
    overdue: open.filter((t) => t.dueDate !== null && t.dueDate < today).sort(byDue),
    dueToday: open.filter((t) => t.dueDate === today).sort(byDue),
    dueSoon: open.filter((t) => t.dueDate !== null && t.dueDate >= today && t.dueDate <= soon).sort(byDue),
    waiting: snapshot.tasks.filter((t) => t.status === 'waiting').sort(byWaiting),
    inbox: open.filter((t) => t.containerId === inbox).sort(byCreated),
    mine:
      snapshot.mePersonId === null
        ? []
        : snapshot.tasks.filter((t) => t.ownerPersonId === snapshot.mePersonId && (t.status === 'todo' || t.status === 'doing')).sort(byDue),
    stale: snapshot.tasks
      .filter((t) => t.status === 'todo' && t.dueDate === null && ageInDays(t.createdAt, today, timeZone) > snapshot.settings.staleDays)
      .sort(byCreated),
  };
}

// --- the priority-1 limit (spec § 7 "Limits") ----------------------------------------------------

/** The open priority-1 tasks of one container, subtasks included. */
export function priorityOneCount(tasks: readonly RuleTask[], containerId: string): number {
  return tasks.filter((t) => t.containerId === containerId && t.priority === 1 && isOpenStatus(t.status)).length;
}

/** True when a project has more open priority-1 tasks than the limit: its fourth with the default 3. */
export function overPriorityOneLimit(count: number, settings: Pick<AttentionSettings, 'priorityOneLimit'>): boolean {
  return count > settings.priorityOneLimit;
}

// --- attention per project and area (spec § 7, UC30) ---------------------------------------------

export type AttentionLevel = 'red' | 'amber' | 'quiet';

/** One reason of a level, most severe first. Rendered as text by the client (never colour only). */
export type AttentionReason =
  | { kind: 'overdue'; count: number }
  | { kind: 'due-today'; count: number }
  | { kind: 'waiting-nudge'; count: number; days: number }
  | { kind: 'review-passed'; date: string }
  | { kind: 'no-next-step' };

export interface ContainerSignal {
  containerId: string;
  level: AttentionLevel;
  reasons: AttentionReason[];
  /** Open tasks (to do, doing, waiting), subtasks included. */
  open: number;
  /** Open tasks due before today. */
  overdue: number;
  /** Waiting tasks. */
  waiting: number;
  /** The earliest due date of an open task, overdue ones included. */
  nextDue: string | null;
  /** Open priority-1 tasks, and whether they are over the limit (spec § 7 "Limits"). Not a level. */
  priorityOne: number;
  overLimit: boolean;
}

const LEVEL_RANK: Readonly<Record<AttentionLevel, number>> = { red: 2, amber: 1, quiet: 0 };

/** Whether the signals of spec § 7 apply: an area, or a project that is not done or dropped. */
function watched(c: RuleContainer): boolean {
  return c.kind === 'area' || (c.kind === 'project' && c.status !== 'done' && c.status !== 'dropped');
}

/**
 * The attention level of every live project and area (spec § 7): *red* with an overdue task;
 * *amber* with a task due today, a waiting task older than `waitingNudgeDays`, a review date before
 * today, or (active projects only) no open task; otherwise quiet. A blocking issue item (v0.2) and
 * budget use (v0.3) join with their features. A project that is done or dropped is quiet. Ranked by
 * level, then the number of overdue tasks, then the nearest due date, then name (Finnish order), then ID.
 */
export function containerSignals(snapshot: RuleSnapshot, today: CalendarDate, timeZone: string): ContainerSignal[] {
  const byContainer = new Map<string, RuleTask[]>();
  for (const t of snapshot.tasks) {
    if (!isOpenStatus(t.status)) continue;
    const list = byContainer.get(t.containerId);
    if (list) list.push(t);
    else byContainer.set(t.containerId, [t]);
  }
  const names = new Map(snapshot.containers.map((c) => [c.id, c.name ?? '']));
  const signals = snapshot.containers
    .filter((c) => c.kind !== 'inbox')
    .map((c): ContainerSignal => {
      const open = byContainer.get(c.id) ?? [];
      const overdue = open.filter((t) => t.dueDate !== null && t.dueDate < today).length;
      const dueToday = open.filter((t) => t.dueDate === today).length;
      const waitingAges = open.filter((t) => t.status === 'waiting' && t.waitingSince !== null).map((t) => ageInDays(t.waitingSince as string, today, timeZone));
      const nudge = waitingAges.filter((d) => d > snapshot.settings.waitingNudgeDays);
      const dues = open.flatMap((t) => (t.dueDate === null ? [] : [t.dueDate])).sort();
      const p1 = open.filter((t) => t.priority === 1).length;
      const reasons: AttentionReason[] = [];
      if (watched(c)) {
        if (overdue > 0) reasons.push({ kind: 'overdue', count: overdue });
        if (dueToday > 0) reasons.push({ kind: 'due-today', count: dueToday });
        if (nudge.length > 0) reasons.push({ kind: 'waiting-nudge', count: nudge.length, days: Math.max(...nudge) });
        if (c.reviewDate !== null && c.reviewDate < today) reasons.push({ kind: 'review-passed', date: c.reviewDate });
        if (c.kind === 'project' && c.status === 'active' && open.length === 0) reasons.push({ kind: 'no-next-step' });
      }
      return {
        containerId: c.id,
        level: overdue > 0 && watched(c) ? 'red' : reasons.length > 0 ? 'amber' : 'quiet',
        reasons,
        open: open.length,
        overdue,
        waiting: waitingAges.length,
        nextDue: dues[0] ?? null,
        priorityOne: p1,
        overLimit: overPriorityOneLimit(p1, snapshot.settings),
      };
    });
  return signals.sort(
    (a, b) =>
      LEVEL_RANK[b.level] - LEVEL_RANK[a.level] ||
      b.overdue - a.overdue ||
      text(a.nextDue, b.nextDue) ||
      (names.get(a.containerId) ?? '').localeCompare(names.get(b.containerId) ?? '', 'fi') ||
      (a.containerId < b.containerId ? -1 : a.containerId > b.containerId ? 1 : 0),
  );
}

export function isFlagged(signal: Pick<ContainerSignal, 'level'>): boolean {
  return signal.level !== 'quiet';
}

// --- roll-up of folders (spec UC30 "a folder shows a roll-up badge ("3 late", "2 flagged")") -----

export interface FolderRollup {
  folderId: string;
  /** Flagged projects and areas in the folder and its subfolders. */
  flagged: number;
  /** Overdue tasks of the watched projects and areas in the folder and its subfolders. */
  late: number;
}

/** The roll-up of every live folder: what a collapsed folder reports about its whole subtree. */
export function folderRollups(folders: readonly RuleFolder[], containers: readonly RuleContainer[], signals: readonly ContainerSignal[]): FolderRollup[] {
  const signalOf = new Map(signals.map((s) => [s.containerId, s]));
  const own = new Map<string, { flagged: number; late: number }>();
  for (const c of containers) {
    const s = signalOf.get(c.id);
    if (!s || c.folderId === null) continue;
    const r = own.get(c.folderId) ?? { flagged: 0, late: 0 };
    if (isFlagged(s)) r.flagged += 1;
    if (s.level !== 'quiet') r.late += s.overdue;
    own.set(c.folderId, r);
  }
  const children = new Map<string | null, RuleFolder[]>();
  for (const f of folders) children.set(f.parentFolderId, [...(children.get(f.parentFolderId) ?? []), f]);
  const total = new Map<string, { flagged: number; late: number }>();
  const visit = (f: RuleFolder, path: ReadonlySet<string>): { flagged: number; late: number } => {
    const done = total.get(f.id);
    if (done) return done;
    const sum = { ...(own.get(f.id) ?? { flagged: 0, late: 0 }) };
    for (const child of children.get(f.id) ?? []) {
      if (path.has(child.id)) continue; // a cycle (the invariant `folder-tree` reports it) is counted once
      const r = visit(child, new Set([...path, child.id]));
      sum.flagged += r.flagged;
      sum.late += r.late;
    }
    total.set(f.id, sum);
    return sum;
  };
  return folders.map((f) => ({ folderId: f.id, ...visit(f, new Set([f.id])) }));
}
