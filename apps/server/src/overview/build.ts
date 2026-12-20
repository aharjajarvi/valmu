// The Overview and the sidebar signals of a workspace (task T-021; spec UC18, UC30, § 7). One
// snapshot per request, read with a fixed set of queries whatever the number of projects and tasks:
// the settings row, "me", the live containers, the live folders, the rule columns of every open
// task, the live sites (feature `sites`), and at the end the full rows of only the tasks that the
// answer lists. The rules themselves are the pure functions of `@valmu/schema` (core/attention.ts).
import {
  type AttentionResponse,
  type AttentionSettings,
  byDue,
  containerSignals,
  type ContainerSignalRow,
  type FeatureKey,
  folderRollups,
  isFlagged,
  nextTasks,
  type OverviewResponse,
  type RuleContainer,
  type RuleSnapshot,
  type RuleTask,
  type SiteGroup,
  type Task,
  taskLists,
  workspaceToday,
} from '@valmu/schema';
import { ATTENTION_COLUMNS } from '../db/invariants.ts';
import { readDependencyStates } from '../dependencies/routes.ts';
import type { Db } from '../db/sqlite.ts';
import { type EntityRow, taskEntity } from '../entities/index.ts';
import { mePersonId } from '../people/waiting.ts';
import { toTask } from '../tasks/routes.ts';
import { parseFeatures } from '../workspaces/settings.ts';

interface SettingsRow {
  time_zone: string;
  enabled_features_json: string;
  version: number;
  priority_one_limit: number;
  waiting_nudge_days: number;
  stale_days: number;
  due_soon_days: number;
  attention_list_size: number;
}

export interface StoredAttentionSettings extends AttentionSettings {
  version: number;
}

function readSettingsRow(db: Db): SettingsRow {
  const row = db
    .prepare(`SELECT time_zone, enabled_features_json, version, ${Object.values(ATTENTION_COLUMNS).join(', ')} FROM workspace_settings WHERE id = 1`)
    .get() as SettingsRow | undefined;
  if (!row) throw new Error('the workspace database has no settings row');
  return row;
}

function toSettings(row: SettingsRow): StoredAttentionSettings {
  return {
    priorityOneLimit: row.priority_one_limit,
    waitingNudgeDays: row.waiting_nudge_days,
    staleDays: row.stale_days,
    dueSoonDays: row.due_soon_days,
    attentionListSize: row.attention_list_size,
    version: row.version,
  };
}

/** The thresholds of the workspace and the settings row's version. */
export function readAttentionSettings(db: Db): StoredAttentionSettings {
  return toSettings(readSettingsRow(db));
}

/** A task's rule columns, plus what the site widget needs. */
interface RuleRow extends RuleTask {
  siteId: string | null;
  needsPresence: boolean;
}

interface ContainerRow extends RuleContainer {
  captureCode: string | null;
}

interface Snapshot {
  snapshot: RuleSnapshot<RuleRow>;
  containers: ContainerRow[];
  timeZone: string;
  features: FeatureKey[];
}

/** Reads the snapshot: six queries (seven with the feature `task-dependencies`), none of them per project or per task. */
export function readSnapshot(db: Db, userId: string): Snapshot {
  const s = readSettingsRow(db);
  const containers = db
    .prepare(
      `SELECT id, kind, name, folder_id AS folderId, capture_code AS captureCode, status, review_date AS reviewDate
       FROM container WHERE deleted_at IS NULL ORDER BY rank IS NULL, rank, name, id`,
    )
    .all() as ContainerRow[];
  const folders = db.prepare('SELECT id, parent_folder_id AS parentFolderId FROM folder WHERE deleted_at IS NULL ORDER BY rank, name, id').all() as {
    id: string;
    parentFolderId: string | null;
  }[];
  // Every rule reads open tasks only (to do, doing, waiting): the live ones of live containers.
  const tasks = (
    db
      .prepare(
        `SELECT t.id, t.container_id AS containerId, t.parent_task_id AS parentTaskId, t.status, t.priority, t.due_date AS dueDate,
                t.created_at AS createdAt, t.waiting_since AS waitingSince, t.owner_person_id AS ownerPersonId,
                t.site_id AS siteId, t.needs_presence AS needsPresence
         FROM task t JOIN container c ON c.id = t.container_id
         WHERE t.deleted_at IS NULL AND c.deleted_at IS NULL AND t.status IN ('todo', 'doing', 'waiting')`,
      )
      .all() as (Omit<RuleRow, 'needsPresence'> & { needsPresence: number })[]
  ).map((t): RuleRow => ({ ...t, needsPresence: t.needsPresence === 1 }));
  // T-022: blocked and "now unblocked" tasks (one more query while the feature is on).
  const features = parseFeatures(s.enabled_features_json);
  const dependencies = readDependencyStates(db, features);
  return {
    snapshot: { tasks, containers, folders, mePersonId: mePersonId(db, userId), settings: toSettings(s), dependencies },
    containers,
    timeZone: s.time_zone,
    features,
  };
}

/** The full rows of the given tasks, in one query. */
function fullTasks(db: Db, ids: ReadonlySet<string>): Map<string, Task> {
  if (ids.size === 0) return new Map();
  const raws = db.prepare('SELECT * FROM task WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...ids])) as Record<string, unknown>[];
  const columns = Object.entries(taskEntity.columns);
  return new Map(
    raws.map((raw) => {
      const row = Object.fromEntries(columns.map(([key, sql]) => [key, raw[sql]])) as EntityRow<typeof taskEntity.table>;
      return [row.id, toTask(row)];
    }),
  );
}

function signalRows(snap: Snapshot, today: ReturnType<typeof workspaceToday>): ContainerSignalRow[] {
  const byId = new Map(snap.containers.map((c) => [c.id, c]));
  const limits = snap.features.includes('weekly-review');
  return containerSignals(snap.snapshot, today, snap.timeZone).flatMap((signal) => {
    const c = byId.get(signal.containerId);
    if (!c || c.kind === 'inbox') return [];
    return [
      {
        ...signal,
        kind: c.kind,
        name: c.name ?? '',
        folderId: c.folderId,
        captureCode: c.captureCode,
        status: c.status,
        overLimit: limits && signal.overLimit,
      },
    ];
  });
}

/** `GET attention`: the flagged projects and areas, ranked, and the roll-up of every folder. */
export function buildAttention(db: Db, userId: string, now: Date): AttentionResponse {
  const snap = readSnapshot(db, userId);
  const today = workspaceToday(now, snap.timeZone);
  const rows = signalRows(snap, today);
  return {
    today,
    listSize: snap.snapshot.settings.attentionListSize,
    flagged: rows.filter(isFlagged),
    folders: folderRollups(snap.snapshot.folders, snap.containers, rows),
  };
}

/** `GET overview`: every part of the Overview screen. */
export function buildOverview(db: Db, userId: string, now: Date): OverviewResponse {
  const snap = readSnapshot(db, userId);
  const today = workspaceToday(now, snap.timeZone);
  const rows = signalRows(snap, today);
  const next = nextTasks(snap.snapshot, today, snap.timeZone);
  const lists = taskLists(snap.snapshot, today, snap.timeZone);
  const stale = snap.features.includes('weekly-review') ? lists.stale : null;

  let siteGroups: { siteId: string | null; name: string | null; archived: boolean; tasks: RuleRow[] }[] | null = null;
  if (snap.features.includes('sites')) {
    const sites = db.prepare('SELECT id, name, archived_at AS archivedAt FROM site WHERE deleted_at IS NULL ORDER BY rank, name, id').all() as {
      id: string;
      name: string;
      archivedAt: string | null;
    }[];
    // Open tasks that need presence at their site (UC6), by due date (none last), then creation.
    const present = snap.snapshot.tasks.filter((t) => t.needsPresence).sort(byDue);
    siteGroups = [
      ...sites.map((site) => ({ siteId: site.id, name: site.name, archived: site.archivedAt !== null, tasks: present.filter((t) => t.siteId === site.id) })),
      { siteId: null, name: null, archived: false, tasks: present.filter((t) => t.siteId === null || !sites.some((site) => site.id === t.siteId)) },
    ].filter((g) => g.tasks.length > 0);
  }

  const wanted = new Set<string>();
  for (const n of next) wanted.add(n.task.id);
  for (const list of [lists.overdue, lists.dueToday, lists.dueSoon, lists.waiting, lists.inbox, lists.mine, stale ?? []]) for (const t of list) wanted.add(t.id);
  for (const g of siteGroups ?? []) for (const t of g.tasks) wanted.add(t.id);
  const full = fullTasks(db, wanted);
  const tasks = (list: readonly RuleTask[]): Task[] => list.flatMap((t) => full.get(t.id) ?? []);

  return {
    today,
    settings: {
      priorityOneLimit: snap.snapshot.settings.priorityOneLimit,
      waitingNudgeDays: snap.snapshot.settings.waitingNudgeDays,
      staleDays: snap.snapshot.settings.staleDays,
      dueSoonDays: snap.snapshot.settings.dueSoonDays,
      attentionListSize: snap.snapshot.settings.attentionListSize,
    },
    next: next.flatMap(({ task, reason }) => {
      const t = full.get(task.id);
      return t ? [{ task: t, reason }] : [];
    }),
    lists: {
      overdue: tasks(lists.overdue),
      dueToday: tasks(lists.dueToday),
      dueSoon: tasks(lists.dueSoon),
      waiting: tasks(lists.waiting),
      inbox: tasks(lists.inbox),
      mine: tasks(lists.mine),
      stale: stale === null ? null : tasks(stale),
    },
    projects: rows,
    folders: folderRollups(snap.snapshot.folders, snap.containers, rows),
    sites: siteGroups === null ? null : siteGroups.map((g): SiteGroup => ({ ...g, tasks: tasks(g.tasks) })),
  };
}
