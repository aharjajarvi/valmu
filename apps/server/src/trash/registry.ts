// The trash registry (task T-026; spec UC28). Every workspace table with a `deleted_at` column is
// either an entry of TRASH_REGISTRY, which says how its rows are listed on the Trash screen and how
// they come back, or a line of TRASH_NOT_LISTED with the reason it is not listed. The unit test
// apps/server/test/unit/trash-registry.test.ts fails for any other table, so a new entity table
// (notes of T-015, for example) cannot reach the trash without a rule.
//
// An entry declares, for one entity table:
// - which of its rows in the trash the screen lists, their type and title;
// - its origin (where it was) and its place (the row that must be live for it to be live);
// - what goes to the trash with it (`cascade`), each such row marked with the cause in its audit
//   row (`delete:with:<entity>:<id>`, see `deleteEntity`), so that a restore brings back exactly that;
// - where it goes when it comes back: `settle` (its place is live) or `detach` (its place stays in
//   the trash: the Inbox for a task, the top level for a project, an area or a folder).
import { type FeatureKey, placeRank, type TrashEntity, type TrashPlaceType, type TrashType } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { settleTopicState } from '../meetings/rules.ts';
import { assertTagNameFree } from '../tags/rules.ts';
import { assertFieldNameFree } from '../custom-fields/rules.ts';
import {
  agendaTopicEntity,
  agendaTopicOutcomeEntity,
  attachmentEntity,
  containerEntity,
  customFieldEntity,
  customFieldValueEntity,
  decisionEntity,
  type DeletedWith,
  deleteEntity,
  type EntityRow,
  folderEntity,
  getEntity,
  locationEntity,
  meetingEntity,
  meetingSeriesEntity,
  noteEntity,
  organizationEntity,
  personEntity,
  recurringTemplateEntity,
  resourceLinkEntity,
  restoreEntity,
  savedViewEntity,
  siteEntity,
  tagEntity,
  tagLinkEntity,
  taskEntity,
  updateEntity,
  type WriteContext,
} from '../entities/index.ts';

type ContainerRow = EntityRow<typeof containerEntity.table>;
type FolderRow = EntityRow<typeof folderEntity.table>;
type TaskRow = EntityRow<typeof taskEntity.table>;
type PersonRow = EntityRow<typeof personEntity.table>;
type OrganizationRow = EntityRow<typeof organizationEntity.table>;
type NoteRow = EntityRow<typeof noteEntity.table>;

/** A row of an entity table: the SQL table name and the ID. */
export interface Ref {
  entity: string;
  id: string;
}

/** What the trash reads of any row. */
export interface TrashState {
  id: string;
  version: number;
  deletedAt: string | null;
}

export interface TrashEntry {
  /** SQL table name, as in `audit_log.entity`. */
  readonly entity: TrashEntity;
  /** The types of its rows on the Trash screen. */
  readonly types: readonly TrashType[];
  /** The optional feature the rows belong to (T-013: sites): while it is off they are not listed and not restored (spec § 3.1). */
  readonly feature?: FeatureKey;
  /** The IDs of its rows in the trash that the screen lists. */
  trashedIds(db: Db): string[];
  read(db: Db, id: string): TrashState | undefined;
  /** Type of the row, as an item or as the place of another item. */
  typeOf(db: Db, id: string): TrashPlaceType | undefined;
  /** Title on the Trash screen; null for the Inbox. */
  titleOf(db: Db, id: string): string | null;
  /** Where the row was: its project, area or Inbox (a task), its folder (a project, an area, a folder). */
  origin(db: Db, id: string): Ref | null;
  /** The row that must be live for this one to be live: the parent of a subtask, else the origin. */
  place(db: Db, id: string): Ref | null;
  /** The write path's delete of the row (`deleteEntity`); returns its new version. */
  remove(ctx: WriteContext, id: string, expectedVersion: number): number;
  /** The write path's restore of the row (`restoreEntity`). */
  restore(ctx: WriteContext, id: string, expectedVersion: number): void;
  /** Deletes the rows that go to the trash with this one; called in the batch, right after its own delete. */
  cascade(ctx: WriteContext, id: string): void;
  /** After a restore whose place is live: puts the row where it belongs now. */
  settle(ctx: WriteContext, id: string): void;
  /** After a restore whose place stays in the trash: the Inbox (a task) or the top level. */
  detach(ctx: WriteContext, id: string): void;
}

const state = (row: { id: string; version: number; deletedAt: string | null } | undefined): TrashState | undefined =>
  row ? { id: row.id, version: row.version, deletedAt: row.deletedAt ?? null } : undefined;

function ids(db: Db, sql: string, ...params: unknown[]): string[] {
  return db
    .prepare(sql)
    .pluck()
    .all(...params) as string[];
}

/**
 * The rank of a row placed last among `siblings` (in order, the row itself left out). When no rank
 * fits, every sibling gets a new rank first through `rewrite` (the rule of T-011 O7); call in a batch.
 */
function lastRank<T extends { id: string; rank: string | null }>(siblings: readonly T[], rewrite: (s: T, rank: string) => void): string {
  const placed = placeRank(
    siblings.map((s) => s.rank),
    siblings.length,
  );
  placed.rewrite?.forEach((rank, i) => {
    const s = siblings[i];
    if (s && s.rank !== rank) rewrite(s, rank);
  });
  return placed.rank;
}

function inboxId(db: Db): string {
  const id = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string | undefined;
  // The invariant `one-inbox` guarantees it; a missing Inbox is a broken file, not a refusal.
  if (id === undefined) throw new Error('the workspace has no Inbox container');
  return id;
}

/**
 * T-013: a task or a project that comes back from the trash while its site is in the trash loses
 * the site (one more history row), so that no live row points to a site in the trash (invariant
 * `site-references`). A site is deleted only while nothing live uses it (UC32), so this happens to
 * rows that were in the trash when their site was deleted.
 */
function dropTrashedSite(ctx: WriteContext, def: typeof taskEntity | typeof containerEntity, id: string): void {
  const entity = def as typeof taskEntity;
  const row = getEntity(ctx.db, entity, id);
  if (!row?.siteId || row.deletedAt !== null) return;
  if (getEntity(ctx.db, siteEntity, row.siteId)?.deletedAt == null) return;
  updateEntity(ctx, entity, id, { siteId: null }, { expectedVersion: row.version, merge: false });
}

// --- attachments (T-016) ------------------------------------------------------------------

type AttachmentRow = EntityRow<typeof attachmentEntity.table>;
type AttachmentOwnerEntity = AttachmentRow['ownerEntity'];

/**
 * Moves the live attachments of an owner to the trash with the owner as the cause, so that restoring
 * the owner brings them back. Their files stay on disk: a file is removed only by a purge (v0.2),
 * and only when no row, live or in the trash, refers to its hash.
 */
function trashAttachments(ctx: WriteContext, owner: AttachmentOwnerEntity, ownerId: string): void {
  const cause: DeletedWith = { entity: owner, id: ownerId };
  for (const a of ids(ctx.db, 'SELECT id FROM attachment WHERE owner_entity = ? AND owner_id = ? AND deleted_at IS NULL ORDER BY id', owner, ownerId)) {
    const row = getEntity(ctx.db, attachmentEntity, a);
    if (row) deleteEntity(ctx, attachmentEntity, a, { expectedVersion: row.version, deletedWith: cause });
  }
}

const attachmentRow = (db: Db, id: string): AttachmentRow | undefined => getEntity(db, attachmentEntity, id);

/** A file of a project, area, note, task or meeting. Its place is its owner; it never lives without one, so it has no "detach". */
const attachmentEntry: TrashEntry = {
  entity: 'attachment',
  types: ['attachment'],
  trashedIds: (db) => ids(db, 'SELECT id FROM attachment WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(attachmentRow(db, id)),
  typeOf: (db, id) => (attachmentRow(db, id) ? 'attachment' : undefined),
  titleOf: (db, id) => attachmentRow(db, id)?.filename ?? null,
  origin: (db, id) => {
    const row = attachmentRow(db, id);
    return row ? { entity: row.ownerEntity, id: row.ownerId } : null;
  },
  place: (db, id) => attachmentEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, attachmentEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, attachmentEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => {
    throw new ApiError('parent-in-trash', 'an attachment belongs to its item; restore the item too');
  },
};

// --- task ---------------------------------------------------------------------------------

const TASK_ORDER = 'ORDER BY rank, id';

function task(db: Db, id: string): TaskRow | undefined {
  return getEntity(db, taskEntity, id);
}

function liveTasks(db: Db, sql: string, ...params: unknown[]): TaskRow[] {
  return ids(db, sql, ...params).flatMap((id) => {
    const row = task(db, id);
    return row ? [row] : [];
  });
}

const taskEntry: TrashEntry = {
  entity: 'task',
  types: ['task'],
  trashedIds: (db) => ids(db, 'SELECT id FROM task WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(task(db, id)),
  typeOf: (db, id) => (task(db, id) ? 'task' : undefined),
  titleOf: (db, id) => task(db, id)?.title ?? null,
  origin: (db, id) => {
    const row = task(db, id);
    return row ? { entity: 'container', id: row.containerId } : null;
  },
  place: (db, id) => {
    const row = task(db, id);
    if (!row) return null;
    // UC25: a subtask lives where its parent lives; its own container can be stale (D-033, O7).
    return row.parentTaskId ? { entity: 'task', id: row.parentTaskId } : { entity: 'container', id: row.containerId };
  },
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, taskEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, taskEntity, id, { expectedVersion }),
  cascade: (ctx, id) => {
    // T-016: its attachments go with it.
    trashAttachments(ctx, 'task', id);
    // UC25: the live subtasks go with their parent.
    const cause: DeletedWith = { entity: 'task', id };
    for (const s of liveTasks(ctx.db, `SELECT id FROM task WHERE parent_task_id = ? AND deleted_at IS NULL ${TASK_ORDER}`, id)) {
      deleteEntity(ctx, taskEntity, s.id, { expectedVersion: s.version, deletedWith: cause });
      trashAttachments(ctx, 'task', s.id);
    }
  },
  settle: (ctx, id) => {
    dropTrashedSite(ctx, taskEntity, id);
    // O7: a subtask whose parent moved while it was in the trash goes to the parent's current container.
    const row = task(ctx.db, id);
    if (!row?.parentTaskId) return;
    const parent = task(ctx.db, row.parentTaskId);
    if (parent && parent.deletedAt === null && parent.containerId !== row.containerId) {
      updateEntity(ctx, taskEntity, row.id, { containerId: parent.containerId }, { expectedVersion: row.version, merge: false });
    }
  },
  detach: (ctx, id) => {
    dropTrashedSite(ctx, taskEntity, id);
    // UC28 "restore into the Inbox": a top-level task there, last.
    const row = task(ctx.db, id);
    if (!row) return;
    const inbox = inboxId(ctx.db);
    const siblings = liveTasks(ctx.db, `SELECT id FROM task WHERE container_id = ? AND parent_task_id IS NULL AND deleted_at IS NULL AND id != ? ${TASK_ORDER}`, inbox, id);
    const rank = lastRank(siblings, (s, r) => updateEntity(ctx, taskEntity, s.id, { rank: r }, { expectedVersion: s.version, merge: false }));
    const current = task(ctx.db, id) ?? row;
    updateEntity(ctx, taskEntity, id, { containerId: inbox, parentTaskId: null, rank }, { expectedVersion: current.version, merge: false });
  },
};

// --- container: projects and areas ----------------------------------------------------------

const ITEM_ORDER = 'ORDER BY rank IS NULL, rank, name COLLATE NOCASE, id';

function container(db: Db, id: string): ContainerRow | undefined {
  return getEntity(db, containerEntity, id);
}

const containerEntry: TrashEntry = {
  entity: 'container',
  types: ['project', 'area'],
  trashedIds: (db) => ids(db, "SELECT id FROM container WHERE kind IN ('project', 'area') AND deleted_at IS NOT NULL ORDER BY id"),
  read: (db, id) => state(container(db, id)),
  typeOf: (db, id) => container(db, id)?.kind,
  titleOf: (db, id) => container(db, id)?.name ?? null,
  origin: (db, id) => {
    const row = container(db, id);
    return row?.folderId ? { entity: 'folder', id: row.folderId } : null;
  },
  place: (db, id) => containerEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, containerEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, containerEntity, id, { expectedVersion }),
  cascade: (ctx, id) => {
    // UC28 (O6): the live tasks of a project or area go to the trash with it. A subtask whose parent
    // goes too names its parent as the cause, so that restoring the parent alone brings it back.
    const cause: DeletedWith = { entity: 'container', id };
    // T-016: its own attachments (the Files tab); those of its tasks, notes and meetings go with each of them.
    trashAttachments(ctx, 'container', id);
    const top = liveTasks(ctx.db, `SELECT id FROM task WHERE container_id = ? AND parent_task_id IS NULL AND deleted_at IS NULL ${TASK_ORDER}`, id);
    for (const t of top) {
      deleteEntity(ctx, taskEntity, t.id, { expectedVersion: t.version, deletedWith: cause });
      taskEntry.cascade(ctx, t.id);
    }
    // Live subtasks whose parent was in the trash already.
    for (const s of liveTasks(ctx.db, `SELECT id FROM task WHERE container_id = ? AND deleted_at IS NULL ${TASK_ORDER}`, id)) {
      deleteEntity(ctx, taskEntity, s.id, { expectedVersion: s.version, deletedWith: cause });
      trashAttachments(ctx, 'task', s.id);
    }
    // T-015: its live notes, log entries and reference notes go with it too.
    for (const n of ids(ctx.db, 'SELECT id FROM note WHERE container_id = ? AND deleted_at IS NULL ORDER BY id', id)) {
      const row = getEntity(ctx.db, noteEntity, n);
      if (!row) continue;
      deleteEntity(ctx, noteEntity, n, { expectedVersion: row.version, deletedWith: cause });
      noteEntry.cascade(ctx, n);
    }
    // T-017: and its linked meetings, each with its outcomes and decisions (like its notes, spec UC31).
    for (const m of ids(ctx.db, 'SELECT id FROM meeting WHERE container_id = ? AND deleted_at IS NULL ORDER BY id', id)) {
      const row = getEntity(ctx.db, meetingEntity, m);
      if (!row) continue;
      deleteEntity(ctx, meetingEntity, m, { expectedVersion: row.version, deletedWith: cause });
      meetingEntry.cascade(ctx, m);
    }
    // T-022: and its recurring templates (no occurrence is created while they are in the trash).
    for (const r of ids(ctx.db, 'SELECT id FROM recurring_template WHERE container_id = ? AND deleted_at IS NULL ORDER BY id', id)) {
      const row = getEntity(ctx.db, recurringTemplateEntity, r);
      if (row) deleteEntity(ctx, recurringTemplateEntity, r, { expectedVersion: row.version, deletedWith: cause });
    }
  },
  settle: (ctx, id) => dropTrashedSite(ctx, containerEntity, id),
  detach: (ctx, id) => {
    dropTrashedSite(ctx, containerEntity, id);
    // A project or area whose folder stays in the trash (O5): the top level, last.
    const siblings = ids(ctx.db, `SELECT id FROM container WHERE kind IN ('project', 'area') AND folder_id IS NULL AND deleted_at IS NULL AND id != ? ${ITEM_ORDER}`, id).flatMap(
      (s) => container(ctx.db, s) ?? [],
    );
    const rank = lastRank(siblings, (s, r) => updateEntity(ctx, containerEntity, s.id, { rank: r }, { expectedVersion: s.version, merge: false }));
    const current = container(ctx.db, id);
    if (current) updateEntity(ctx, containerEntity, id, { folderId: null, rank }, { expectedVersion: current.version, merge: false });
  },
};

// --- folder ---------------------------------------------------------------------------------

function folderRow(db: Db, id: string): FolderRow | undefined {
  return getEntity(db, folderEntity, id);
}

const folderEntry: TrashEntry = {
  entity: 'folder',
  types: ['folder'],
  trashedIds: (db) => ids(db, 'SELECT id FROM folder WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(folderRow(db, id)),
  typeOf: (db, id) => (folderRow(db, id) ? 'folder' : undefined),
  titleOf: (db, id) => folderRow(db, id)?.name ?? null,
  origin: (db, id) => {
    const row = folderRow(db, id);
    return row?.parentFolderId ? { entity: 'folder', id: row.parentFolderId } : null;
  },
  place: (db, id) => folderEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, folderEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, folderEntity, id, { expectedVersion }),
  // A folder is deleted only when it holds nothing live (UC30), so nothing goes with it.
  cascade: () => undefined,
  settle: () => undefined,
  detach: (ctx, id) => {
    const siblings = ids(ctx.db, 'SELECT id FROM folder WHERE parent_folder_id IS NULL AND deleted_at IS NULL AND id != ? ORDER BY rank, name COLLATE NOCASE, id', id).flatMap(
      (s) => folderRow(ctx.db, s) ?? [],
    );
    const rank = lastRank(siblings, (s, r) => updateEntity(ctx, folderEntity, s.id, { rank: r }, { expectedVersion: s.version, merge: false }));
    const current = folderRow(ctx.db, id);
    if (current) updateEntity(ctx, folderEntity, id, { parentFolderId: null, rank }, { expectedVersion: current.version, merge: false });
  },
};

// --- person and organization (T-014) --------------------------------------------------------

function personRow(db: Db, id: string): PersonRow | undefined {
  return getEntity(db, personEntity, id);
}

function organizationRow(db: Db, id: string): OrganizationRow | undefined {
  return getEntity(db, organizationEntity, id);
}

const personEntry: TrashEntry = {
  entity: 'person',
  types: ['person'],
  trashedIds: (db) => ids(db, 'SELECT id FROM person WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(personRow(db, id)),
  typeOf: (db, id) => (personRow(db, id) ? 'person' : undefined),
  titleOf: (db, id) => personRow(db, id)?.name ?? null,
  origin: (db, id) => {
    const row = personRow(db, id);
    return row?.organizationId ? { entity: 'organization', id: row.organizationId } : null;
  },
  // D-035: a live person may be in an organization in the trash, so nothing blocks a restore.
  place: () => null,
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, personEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, personEntity, id, { expectedVersion }),
  // Tasks keep their owner and "waiting on" when a person goes to the trash (T-014).
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => undefined,
};

const organizationEntry: TrashEntry = {
  entity: 'organization',
  types: ['organization'],
  trashedIds: (db) => ids(db, 'SELECT id FROM organization WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(organizationRow(db, id)),
  typeOf: (db, id) => (organizationRow(db, id) ? 'organization' : undefined),
  titleOf: (db, id) => organizationRow(db, id)?.name ?? null,
  origin: () => null,
  place: () => null,
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, organizationEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, organizationEntity, id, { expectedVersion }),
  // D-035: an organization in the trash keeps its people; they stay live and linked.
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => undefined,
};

// --- note (T-015) ---------------------------------------------------------------------------

function noteRow(db: Db, id: string): NoteRow | undefined {
  return getEntity(db, noteEntity, id);
}

const noteEntry: TrashEntry = {
  entity: 'note',
  types: ['note', 'log', 'reference', 'journal'],
  // T-020: the hidden half of a note switched to a meeting is never in the trash on its own.
  trashedIds: (db) => ids(db, 'SELECT id FROM note WHERE deleted_at IS NOT NULL AND switched_away_at IS NULL ORDER BY id'),
  read: (db, id) => state(noteRow(db, id)),
  typeOf: (db, id) => noteRow(db, id)?.type,
  // A note without a title is named by its date (a log entry, a journal page), else by nothing.
  titleOf: (db, id) => {
    const row = noteRow(db, id);
    return row ? (row.title ?? row.date ?? '') : null;
  },
  // Its project, area or Inbox, or the folder of a standalone note (T-020); a journal page belongs to its date only.
  origin: (db, id) => {
    const row = noteRow(db, id);
    if (row?.containerId) return { entity: 'container', id: row.containerId };
    if (row?.folderId) return { entity: 'folder', id: row.folderId };
    return null;
  },
  place: (db, id) => noteEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, noteEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => {
    // A journal page comes back to its date only while that date has no live page (one per day, UC14).
    const row = noteRow(ctx.db, id);
    if (row?.type === 'journal') {
      const other = ctx.db.prepare("SELECT id FROM note WHERE type = 'journal' AND date = ? AND deleted_at IS NULL AND id != ?").pluck().get(row.date, id);
      if (other !== undefined) throw new ApiError('journal-date-taken', `${row.date} has a journal page again; copy the text from the page in the trash`);
    }
    restoreEntity(ctx, noteEntity, id, { expectedVersion });
  },
  // Its link rows stay as they are: they follow its text, which a delete does not change (invariant
  // `link-rows`). T-016: its attachments go with it.
  cascade: (ctx, id) => trashAttachments(ctx, 'note', id),
  settle: () => undefined,
  detach: (ctx, id) => {
    // Its project or area stays in the trash: into the Inbox, like a task (a log entry keeps its date).
    // T-020: a standalone note whose folder stays in the trash goes to the top level of the tree.
    const current = noteRow(ctx.db, id);
    if (!current) return;
    const place = current.containerId ? { containerId: inboxId(ctx.db), folderId: null } : { folderId: null };
    updateEntity(ctx, noteEntity, id, place, { expectedVersion: current.version, merge: false });
  },
};

// --- site and location (T-013) ----------------------------------------------------------------

type SiteRow = EntityRow<typeof siteEntity.table>;
type LocationRow = EntityRow<typeof locationEntity.table>;

function siteRow(db: Db, id: string): SiteRow | undefined {
  return getEntity(db, siteEntity, id);
}

function locationRow(db: Db, id: string): LocationRow | undefined {
  return getEntity(db, locationEntity, id);
}

/**
 * A site (UC32): deleted only while no live task or project uses it (the site routes refuse
 * otherwise), or by a merge. Its live locations go to the trash with it; a restore brings them back.
 * Listed and restored only while the feature `sites` is on.
 */
const siteEntry: TrashEntry = {
  entity: 'site',
  types: ['site'],
  feature: 'sites',
  trashedIds: (db) => ids(db, 'SELECT id FROM site WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(siteRow(db, id)),
  typeOf: (db, id) => (siteRow(db, id) ? 'site' : undefined),
  titleOf: (db, id) => siteRow(db, id)?.name ?? null,
  origin: () => null,
  place: () => null,
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, siteEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, siteEntity, id, { expectedVersion }),
  cascade: (ctx, id) => {
    const cause: DeletedWith = { entity: 'site', id };
    for (const l of ids(ctx.db, 'SELECT id FROM location WHERE site_id = ? AND deleted_at IS NULL ORDER BY rank, id', id)) {
      const row = locationRow(ctx.db, l);
      if (row) deleteEntity(ctx, locationEntity, l, { expectedVersion: row.version, deletedWith: cause });
    }
  },
  settle: () => undefined,
  detach: () => undefined,
};

/** A location of a site (UC32). Its place is its site: a location never lives without one, so it has no "detach". */
const locationEntry: TrashEntry = {
  entity: 'location',
  types: ['location'],
  feature: 'sites',
  trashedIds: (db) => ids(db, 'SELECT id FROM location WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(locationRow(db, id)),
  typeOf: (db, id) => (locationRow(db, id) ? 'location' : undefined),
  titleOf: (db, id) => locationRow(db, id)?.name ?? null,
  origin: (db, id) => {
    const row = locationRow(db, id);
    return row ? { entity: 'site', id: row.siteId } : null;
  },
  place: (db, id) => locationEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, locationEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, locationEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => {
    throw new ApiError('parent-in-trash', 'a location belongs to its site; restore the site too');
  },
};

// --- meetings (T-017) -----------------------------------------------------------------------------

type SeriesRow = EntityRow<typeof meetingSeriesEntity.table>;
type MeetingRow = EntityRow<typeof meetingEntity.table>;
type TopicRow = EntityRow<typeof agendaTopicEntity.table>;
type OutcomeRow = EntityRow<typeof agendaTopicOutcomeEntity.table>;
type DecisionRow = EntityRow<typeof decisionEntity.table>;

const seriesRow = (db: Db, id: string): SeriesRow | undefined => getEntity(db, meetingSeriesEntity, id);
const meetingRow = (db: Db, id: string): MeetingRow | undefined => getEntity(db, meetingEntity, id);
const topicRow = (db: Db, id: string): TopicRow | undefined => getEntity(db, agendaTopicEntity, id);
const outcomeRow = (db: Db, id: string): OutcomeRow | undefined => getEntity(db, agendaTopicOutcomeEntity, id);
const decisionRow = (db: Db, id: string): DecisionRow | undefined => getEntity(db, decisionEntity, id);

const inTrash = (row: { deletedAt: string | null } | undefined): boolean => row !== undefined && row.deletedAt !== null;

/** Moves the live outcome rows that `sql` selects to the trash with `cause`, and settles the state of their topics. */
function trashOutcomes(ctx: WriteContext, cause: DeletedWith, sql: string, id: string): void {
  const topics = new Set<string>();
  for (const o of ids(ctx.db, sql, id)) {
    const row = outcomeRow(ctx.db, o);
    if (!row || row.deletedAt !== null) continue;
    deleteEntity(ctx, agendaTopicOutcomeEntity, o, { expectedVersion: row.version, deletedWith: cause });
    topics.add(row.topicId);
  }
  // A topic whose `discussed` tick went to the trash with its meeting is queued again (one history
  // row), so that it is on the next agenda; restoring the meeting closes it again (invariant `agenda-topics`).
  for (const t of [...topics].sort()) settleTopicState(ctx, t);
}

/**
 * A meeting series (UC5). Its live meetings and its live topics go to the trash with it, and with
 * each meeting its outcomes and decisions; a restore brings them back. Listed and restored only
 * while the feature `meetings` is on.
 */
const seriesEntry: TrashEntry = {
  entity: 'meeting_series',
  types: ['series'],
  feature: 'meetings',
  trashedIds: (db) => ids(db, 'SELECT id FROM meeting_series WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(seriesRow(db, id)),
  typeOf: (db, id) => (seriesRow(db, id) ? 'series' : undefined),
  titleOf: (db, id) => seriesRow(db, id)?.name ?? null,
  origin: () => null,
  place: () => null,
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, meetingSeriesEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, meetingSeriesEntity, id, { expectedVersion }),
  cascade: (ctx, id) => {
    const cause: DeletedWith = { entity: 'meeting_series', id };
    for (const m of ids(ctx.db, 'SELECT id FROM meeting WHERE series_id = ? AND deleted_at IS NULL ORDER BY id', id)) {
      const row = meetingRow(ctx.db, m);
      if (!row) continue;
      deleteEntity(ctx, meetingEntity, m, { expectedVersion: row.version, deletedWith: cause });
      meetingEntry.cascade(ctx, m);
    }
    for (const t of ids(ctx.db, 'SELECT id FROM agenda_topic WHERE series_id = ? AND deleted_at IS NULL ORDER BY id', id)) {
      const row = topicRow(ctx.db, t);
      if (!row) continue;
      deleteEntity(ctx, agendaTopicEntity, t, { expectedVersion: row.version, deletedWith: cause });
      topicEntry.cascade(ctx, t);
    }
  },
  settle: () => undefined,
  detach: () => undefined,
};

/**
 * A meeting. It lives in its series and, when it is linked, in a project or area: its place is the
 * series while that is in the trash, else its project or area. It takes its outcomes and decisions
 * along. "Detach" unlinks it from a project in the trash; a meeting never lives without its series.
 */
const meetingEntry: TrashEntry = {
  entity: 'meeting',
  types: ['meeting'],
  feature: 'meetings',
  // T-020: the hidden half of a meeting switched to a note is listed only with its series (it went along with it).
  trashedIds: (db) => ids(db, 'SELECT id FROM meeting WHERE deleted_at IS NOT NULL AND switched_away_at IS NULL ORDER BY id'),
  read: (db, id) => state(meetingRow(db, id)),
  typeOf: (db, id) => (meetingRow(db, id) ? 'meeting' : undefined),
  titleOf: (db, id) => meetingRow(db, id)?.title ?? null,
  origin: (db, id) => {
    const row = meetingRow(db, id);
    if (row?.seriesId) return { entity: 'meeting_series', id: row.seriesId };
    if (row?.containerId) return { entity: 'container', id: row.containerId };
    // T-020: a standalone meeting in a folder.
    return row?.folderId ? { entity: 'folder', id: row.folderId } : null;
  },
  place: (db, id) => {
    const row = meetingRow(db, id);
    if (!row) return null;
    if (row.seriesId && inTrash(seriesRow(db, row.seriesId))) return { entity: 'meeting_series', id: row.seriesId };
    if (row.containerId) return { entity: 'container', id: row.containerId };
    if (row.folderId) return { entity: 'folder', id: row.folderId };
    return row.seriesId ? { entity: 'meeting_series', id: row.seriesId } : null;
  },
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, meetingEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, meetingEntity, id, { expectedVersion }),
  cascade: (ctx, id) => {
    const cause: DeletedWith = { entity: 'meeting', id };
    // T-016: the attachments of its notes.
    trashAttachments(ctx, 'meeting', id);
    trashOutcomes(ctx, cause, 'SELECT id FROM agenda_topic_outcome WHERE meeting_id = ? AND deleted_at IS NULL ORDER BY id', id);
    for (const d of ids(ctx.db, 'SELECT id FROM decision WHERE meeting_id = ? AND deleted_at IS NULL ORDER BY id', id)) {
      const row = decisionRow(ctx.db, d);
      if (row) deleteEntity(ctx, decisionEntity, d, { expectedVersion: row.version, deletedWith: cause });
    }
  },
  // Restored while its project stays in the trash (it came back with its series): unlinked, so no live meeting points into the trash.
  settle: (ctx, id) => {
    const row = meetingRow(ctx.db, id);
    if (row?.containerId && inTrash(container(ctx.db, row.containerId))) {
      updateEntity(ctx, meetingEntity, id, { containerId: null }, { expectedVersion: row.version, merge: false });
    }
  },
  detach: (ctx, id) => {
    const row = meetingRow(ctx.db, id);
    if (!row) return;
    if (row.seriesId && inTrash(seriesRow(ctx.db, row.seriesId))) throw new ApiError('parent-in-trash', 'a meeting belongs to its series; restore the series too');
    // T-020: unlinked from its project, or out of its folder: at the top level of the tree.
    if (row.containerId || row.folderId) updateEntity(ctx, meetingEntity, id, { containerId: null, folderId: null }, { expectedVersion: row.version, merge: false });
  },
};

/** A topic of a series' backlog. Its place is its series; it takes its outcomes along. A project it is about is a reference, like a task's owner. */
const topicEntry: TrashEntry = {
  entity: 'agenda_topic',
  types: ['topic'],
  feature: 'meetings',
  trashedIds: (db) => ids(db, 'SELECT id FROM agenda_topic WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(topicRow(db, id)),
  typeOf: (db, id) => (topicRow(db, id) ? 'topic' : undefined),
  titleOf: (db, id) => topicRow(db, id)?.text ?? null,
  origin: (db, id) => {
    const row = topicRow(db, id);
    return row ? { entity: 'meeting_series', id: row.seriesId } : null;
  },
  place: (db, id) => topicEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, agendaTopicEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, agendaTopicEntity, id, { expectedVersion }),
  cascade: (ctx, id) => trashOutcomes(ctx, { entity: 'agenda_topic', id }, 'SELECT id FROM agenda_topic_outcome WHERE topic_id = ? AND deleted_at IS NULL ORDER BY id', id),
  // Its state is settled by its ticks as they come back (`outcomeEntry.settle`): a closed topic took its `discussed` tick along.
  settle: () => undefined,
  detach: () => {
    throw new ApiError('parent-in-trash', 'a topic belongs to its series; restore the series too');
  },
};

/**
 * A tick of a topic in a meeting. Never listed (a cleared tick is in the trash too, and ticking again
 * restores it); it comes back with its topic or its meeting. Restored while the other one stays in
 * the trash, it goes back to the trash with that one as the cause, so no live tick points into the trash.
 */
const outcomeEntry: TrashEntry = {
  entity: 'agenda_topic_outcome',
  types: [],
  feature: 'meetings',
  trashedIds: () => [],
  read: (db, id) => state(outcomeRow(db, id)),
  typeOf: () => undefined,
  titleOf: () => null,
  origin: () => null,
  place: () => null,
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, agendaTopicOutcomeEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, agendaTopicOutcomeEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: (ctx, id) => {
    const row = outcomeRow(ctx.db, id);
    if (!row || row.deletedAt !== null) return;
    const cause: DeletedWith | null = inTrash(topicRow(ctx.db, row.topicId))
      ? { entity: 'agenda_topic', id: row.topicId }
      : inTrash(meetingRow(ctx.db, row.meetingId))
        ? { entity: 'meeting', id: row.meetingId }
        : null;
    if (cause) deleteEntity(ctx, agendaTopicOutcomeEntity, id, { expectedVersion: row.version, deletedWith: cause });
    settleTopicState(ctx, row.topicId);
  },
  detach: () => undefined,
};

/** A decision of a meeting. Its place is its meeting; a project it is about is a reference. */
const decisionEntry: TrashEntry = {
  entity: 'decision',
  types: ['decision'],
  feature: 'meetings',
  trashedIds: (db) => ids(db, 'SELECT id FROM decision WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(decisionRow(db, id)),
  typeOf: (db, id) => (decisionRow(db, id) ? 'decision' : undefined),
  titleOf: (db, id) => decisionRow(db, id)?.text ?? null,
  origin: (db, id) => {
    const row = decisionRow(db, id);
    return row ? { entity: 'meeting', id: row.meetingId } : null;
  },
  place: (db, id) => decisionEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, decisionEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, decisionEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => {
    throw new ApiError('parent-in-trash', 'a decision belongs to its meeting; restore the meeting too');
  },
};

// --- tags and saved views (T-019) -----------------------------------------------------------

type TagRow = EntityRow<typeof tagEntity.table>;
type TagLinkRow = EntityRow<typeof tagLinkEntity.table>;
type ViewRow = EntityRow<typeof savedViewEntity.table>;

const tagRow = (db: Db, id: string): TagRow | undefined => getEntity(db, tagEntity, id);
const tagLinkRow = (db: Db, id: string): TagLinkRow | undefined => getEntity(db, tagLinkEntity, id);
const viewRow = (db: Db, id: string): ViewRow | undefined => getEntity(db, savedViewEntity, id);

/**
 * A tag (UC24: "delete removes the label, not the items"). Its live links go to the trash with it and
 * come back with its restore; the items keep their place. A tag comes back only while no live tag has
 * its name (409 `tag-name-taken`).
 */
const tagEntry: TrashEntry = {
  entity: 'tag',
  types: ['tag'],
  trashedIds: (db) => ids(db, 'SELECT id FROM tag WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(tagRow(db, id)),
  typeOf: (db, id) => (tagRow(db, id) ? 'tag' : undefined),
  titleOf: (db, id) => tagRow(db, id)?.name ?? null,
  origin: () => null,
  place: () => null,
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, tagEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => {
    const row = tagRow(ctx.db, id);
    if (row) assertTagNameFree(ctx.db, row.name, id);
    restoreEntity(ctx, tagEntity, id, { expectedVersion });
  },
  cascade: (ctx, id) => {
    const cause: DeletedWith = { entity: 'tag', id };
    for (const l of ids(ctx.db, 'SELECT id FROM tag_link WHERE tag_id = ? AND deleted_at IS NULL ORDER BY id', id)) {
      const row = tagLinkRow(ctx.db, l);
      if (row) deleteEntity(ctx, tagLinkEntity, l, { expectedVersion: row.version, deletedWith: cause });
    }
  },
  settle: () => undefined,
  detach: () => undefined,
};

/**
 * A tag on an item. Never listed: removing a tag from an item puts the link in the trash, and adding
 * it again restores it (like a pin). It comes back with its tag.
 */
const tagLinkEntry: TrashEntry = {
  entity: 'tag_link',
  types: [],
  trashedIds: () => [],
  read: (db, id) => state(tagLinkRow(db, id)),
  typeOf: () => undefined,
  titleOf: () => null,
  origin: () => null,
  place: (db, id) => {
    const row = tagLinkRow(db, id);
    return row ? { entity: 'tag', id: row.tagId } : null;
  },
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, tagLinkEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, tagLinkEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => {
    throw new ApiError('parent-in-trash', 'a tag on an item belongs to its tag; restore the tag');
  },
};

/** A saved view of the user (UC26). A built-in view is never deleted (it is reset), so every view in the trash has a name. */
const viewEntry: TrashEntry = {
  entity: 'saved_view',
  types: ['view'],
  trashedIds: (db) => ids(db, 'SELECT id FROM saved_view WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(viewRow(db, id)),
  typeOf: (db, id) => (viewRow(db, id) ? 'view' : undefined),
  titleOf: (db, id) => {
    const row = viewRow(db, id);
    return row ? (row.name ?? row.builtinKey ?? '') : null;
  },
  origin: () => null,
  place: () => null,
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, savedViewEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, savedViewEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => undefined,
};

// --- custom fields and links (T-023) ----------------------------------------------------------

type CustomFieldRow = EntityRow<typeof customFieldEntity.table>;
type CustomFieldValueRow = EntityRow<typeof customFieldValueEntity.table>;
type ResourceLinkRow = EntityRow<typeof resourceLinkEntity.table>;

const customFieldRow = (db: Db, id: string): CustomFieldRow | undefined => getEntity(db, customFieldEntity, id);
const customFieldValueRow = (db: Db, id: string): CustomFieldValueRow | undefined => getEntity(db, customFieldValueEntity, id);
const resourceLinkRow = (db: Db, id: string): ResourceLinkRow | undefined => getEntity(db, resourceLinkEntity, id);

/**
 * A custom field (UC33 "delete"). Its live values go to the trash with it and come back with its
 * restore; the items keep everything else. It comes back only while no live field has its name (409
 * `custom-field-name-taken`). Listed and restored only while the feature `custom-fields` is on.
 */
const customFieldEntry: TrashEntry = {
  entity: 'custom_field',
  types: ['custom-field'],
  feature: 'custom-fields',
  trashedIds: (db) => ids(db, 'SELECT id FROM custom_field WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(customFieldRow(db, id)),
  typeOf: (db, id) => (customFieldRow(db, id) ? 'custom-field' : undefined),
  titleOf: (db, id) => customFieldRow(db, id)?.name ?? null,
  origin: () => null,
  place: () => null,
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, customFieldEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => {
    const row = customFieldRow(ctx.db, id);
    if (row) assertFieldNameFree(ctx.db, row.name, id);
    restoreEntity(ctx, customFieldEntity, id, { expectedVersion });
  },
  cascade: (ctx, id) => {
    const cause: DeletedWith = { entity: 'custom_field', id };
    for (const v of ids(ctx.db, 'SELECT id FROM custom_field_value WHERE field_id = ? AND deleted_at IS NULL ORDER BY id', id)) {
      const row = customFieldValueRow(ctx.db, v);
      if (row) deleteEntity(ctx, customFieldValueEntity, v, { expectedVersion: row.version, deletedWith: cause });
    }
  },
  settle: () => undefined,
  detach: () => undefined,
};

/**
 * A value of a custom field on an item. Never listed: clearing a value puts it in the trash, and giving
 * a value again restores it (like a tag on an item). It comes back with its field.
 */
const customFieldValueEntry: TrashEntry = {
  entity: 'custom_field_value',
  types: [],
  feature: 'custom-fields',
  trashedIds: () => [],
  read: (db, id) => state(customFieldValueRow(db, id)),
  typeOf: () => undefined,
  titleOf: () => null,
  origin: () => null,
  place: (db, id) => {
    const row = customFieldValueRow(db, id);
    return row ? { entity: 'custom_field', id: row.fieldId } : null;
  },
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, customFieldValueEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, customFieldValueEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => {
    throw new ApiError('parent-in-trash', 'a value belongs to its custom field; restore the field');
  },
};

/**
 * A link of a project, area, note or meeting (UC33). Its place is its owner: a link never lives
 * without one, so it has no "detach". A link stays live while its owner is in the trash (like a tag
 * on an item) and shows again with it. Listed and restored only while the feature `custom-fields` is on.
 */
const resourceLinkEntry: TrashEntry = {
  entity: 'resource_link',
  types: ['link'],
  feature: 'custom-fields',
  trashedIds: (db) => ids(db, 'SELECT id FROM resource_link WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(resourceLinkRow(db, id)),
  typeOf: (db, id) => (resourceLinkRow(db, id) ? 'link' : undefined),
  titleOf: (db, id) => resourceLinkRow(db, id)?.label ?? null,
  origin: (db, id) => {
    const row = resourceLinkRow(db, id);
    return row ? { entity: row.ownerEntity, id: row.ownerId } : null;
  },
  place: (db, id) => resourceLinkEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, resourceLinkEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, resourceLinkEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => {
    throw new ApiError('parent-in-trash', 'a link belongs to its item; restore the item too');
  },
};

// --- recurring task templates (T-022) -------------------------------------------------------

type RecurringTemplateRow = EntityRow<typeof recurringTemplateEntity.table>;
const templateRow = (db: Db, id: string): RecurringTemplateRow | undefined => getEntity(db, recurringTemplateEntity, id);

/**
 * A recurring task template of a project or area (UC11). Its place is its project or area: a
 * template never lives without one, so it has no "detach". The tasks it created stay where they are
 * when it is deleted. Listed and restored only while the feature `recurring-tasks` is on.
 */
const recurringTemplateEntry: TrashEntry = {
  entity: 'recurring_template',
  types: ['recurring-template'],
  feature: 'recurring-tasks',
  trashedIds: (db) => ids(db, 'SELECT id FROM recurring_template WHERE deleted_at IS NOT NULL ORDER BY id'),
  read: (db, id) => state(templateRow(db, id)),
  typeOf: (db, id) => (templateRow(db, id) ? 'recurring-template' : undefined),
  titleOf: (db, id) => templateRow(db, id)?.title ?? null,
  origin: (db, id) => {
    const row = templateRow(db, id);
    return row ? { entity: 'container', id: row.containerId } : null;
  },
  place: (db, id) => recurringTemplateEntry.origin(db, id),
  remove: (ctx, id, expectedVersion) => deleteEntity(ctx, recurringTemplateEntity, id, { expectedVersion }).row.version,
  restore: (ctx, id, expectedVersion) => void restoreEntity(ctx, recurringTemplateEntity, id, { expectedVersion }),
  cascade: () => undefined,
  settle: () => undefined,
  detach: () => {
    throw new ApiError('parent-in-trash', 'a recurring template belongs to its project or area; restore that too');
  },
};

/** The entity tables whose rows the Trash screen lists, with their rules. */
export const TRASH_REGISTRY: Readonly<Record<TrashEntity, TrashEntry>> = {
  task: taskEntry,
  container: containerEntry,
  folder: folderEntry,
  person: personEntry,
  organization: organizationEntry,
  note: noteEntry,
  site: siteEntry,
  location: locationEntry,
  meeting_series: seriesEntry,
  meeting: meetingEntry,
  agenda_topic: topicEntry,
  agenda_topic_outcome: outcomeEntry,
  decision: decisionEntry,
  attachment: attachmentEntry,
  tag: tagEntry,
  tag_link: tagLinkEntry,
  saved_view: viewEntry,
  custom_field: customFieldEntry,
  custom_field_value: customFieldValueEntry,
  resource_link: resourceLinkEntry,
  recurring_template: recurringTemplateEntry,
};

/** Workspace tables with `deleted_at` whose rows the Trash screen does not list, with the reason. */
export const TRASH_NOT_LISTED: Readonly<Record<string, string>> = {
  audit_log: 'history rows: never deleted by a user; a purge (v0.2) leaves a tombstone, not a row in the trash',
  pin: 'unpinning puts the pin row in the trash and pinning again restores it (D-030); a pin of a project in the trash stays live and comes back with it (D-032)',
  link: 'derived rows of the links in a note or task text (T-015): moved to the trash and restored by the saves of that text, never by a user',
  task_dependency:
    'removing a blocker puts the dependency in the trash and adding it again restores it (T-022, like a tag on an item); a dependency of a task in the trash stays live and counts again when the task comes back',
};

/** The registry entry of a table, or undefined when its rows are not listed. */
export function trashEntry(entity: string): TrashEntry | undefined {
  return Object.hasOwn(TRASH_REGISTRY, entity) ? TRASH_REGISTRY[entity as TrashEntity] : undefined;
}
