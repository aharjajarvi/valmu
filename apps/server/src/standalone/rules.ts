// Standalone and linked notes and meetings (task T-020; spec UC31, UC30): the rules the note,
// meeting and tree routes share.
//
// - A note (types note and reference) or a meeting is linked to a project or area (`container_id`;
//   a note also to the Inbox), or stands alone: no container, in a folder (`folder_id`) or at the top
//   level. A log entry always has a container; a journal page belongs to a date.
// - Linking takes the item out of its folder. Unlinking puts it in the folder of the project or area
//   it was linked to (while that folder is live), unless the request names another folder.
// - An item switched between note and meeting has a row in both tables (workspace migration 17); the
//   row with `switched_away_at` set is hidden: no list, tree, search result or write shows it.
import { type Entry, markdownFirstLine } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import { requireTargetFolder } from '../containers/routes.ts';
import type { Db } from '../db/sqlite.ts';
import { containerEntity, folderEntity, getEntity } from '../entities/index.ts';

export type EntryTable = 'note' | 'meeting';

export const OTHER_TABLE: Readonly<Record<EntryTable, EntryTable>> = { note: 'meeting', meeting: 'note' };

/** Whether the item `id` has a hidden half in `table` (it was that type once). */
export function hasHiddenHalf(db: Db, table: EntryTable, id: string): boolean {
  return db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND switched_away_at IS NOT NULL`).get(id) !== undefined;
}

/** Refuses a write to the hidden half of a switched item: the item is of the other type now. */
export function requireCurrentHalf(row: { switchedAwayAt?: string | null }, table: EntryTable): void {
  if (row.switchedAwayAt) throw new ApiError('not-found', `the item is a ${OTHER_TABLE[table]} now; open it as one`);
}

/** The folder an unlinked item goes to: that of the project or area it was linked to, while it is live. */
export function folderAfterUnlink(db: Db, containerId: string | null): string | null {
  if (containerId === null) return null;
  const container = getEntity(db, containerEntity, containerId);
  const folderId = container?.folderId ?? null;
  if (folderId === null) return null;
  const folder = getEntity(db, folderEntity, folderId);
  return folder && folder.deletedAt === null ? folder.id : null;
}

/**
 * The place of an item after a patch of `containerId` and `folderId` (either may be undefined: not
 * changed). Returns the values to write, or undefined when the place does not change.
 * `requireContainer` checks a new container and returns its ID.
 */
export function placeAfterPatch(
  db: Db,
  current: { containerId: string | null; folderId: string | null },
  patch: { containerId?: string | null | undefined; folderId?: string | null | undefined },
  requireContainer: (id: string) => string,
): { containerId: string | null; folderId: string | null } | undefined {
  if (patch.containerId === undefined && patch.folderId === undefined) return undefined;
  if (patch.containerId !== undefined && patch.containerId !== null) {
    // Linked: in the container, out of any folder.
    return { containerId: requireContainer(patch.containerId), folderId: null };
  }
  if (patch.containerId === null) {
    const folderId = patch.folderId !== undefined ? requireTargetFolder(db, patch.folderId) : folderAfterUnlink(db, current.containerId);
    return { containerId: null, folderId };
  }
  // Only the folder: the item must stand alone.
  if (current.containerId !== null) throw new ApiError('invalid-input', 'a linked item has no folder; unlink it first');
  return { containerId: null, folderId: requireTargetFolder(db, patch.folderId) };
}

/** Newest first: by date (else the creation day), then by creation; the ID breaks a tie. */
function newestFirst(a: Entry, b: Entry): number {
  const da = a.date ?? a.createdAt.slice(0, 10);
  const db = b.date ?? b.createdAt.slice(0, 10);
  if (da !== db) return da < db ? 1 : -1;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : -1;
}

/**
 * The live, current notes (types note and reference) and meetings: of one container, or (null) of
 * the whole workspace. Meetings only when `withMeetings` (the feature `meetings` is on).
 */
export function listEntries(db: Db, containerId: string | null, withMeetings: boolean): Entry[] {
  const where = containerId === null ? '' : 'AND container_id = ?';
  const args = containerId === null ? [] : [containerId];
  const notes = db
    .prepare(
      `SELECT id, type, title, date, container_id, folder_id, body_md, created_at FROM note
       WHERE type IN ('note', 'reference') AND deleted_at IS NULL AND switched_away_at IS NULL ${where}`,
    )
    .all(...args) as { id: string; type: 'note' | 'reference'; title: string | null; date: string | null; container_id: string | null; folder_id: string | null; body_md: string; created_at: string }[];
  const entries: Entry[] = notes.map((n) => ({
    entity: 'note',
    id: n.id,
    noteType: n.type,
    title: n.title,
    date: n.date,
    containerId: n.container_id,
    folderId: n.folder_id,
    seriesId: null,
    firstLine: markdownFirstLine(n.body_md),
    createdAt: n.created_at,
  }));
  if (withMeetings) {
    const meetings = db
      .prepare(
        `SELECT id, title, date, container_id, folder_id, series_id, body_md, created_at FROM meeting
         WHERE deleted_at IS NULL AND switched_away_at IS NULL ${where}`,
      )
      .all(...args) as { id: string; title: string; date: string; container_id: string | null; folder_id: string | null; series_id: string | null; body_md: string; created_at: string }[];
    for (const m of meetings) {
      entries.push({
        entity: 'meeting',
        id: m.id,
        noteType: null,
        title: m.title,
        date: m.date,
        containerId: m.container_id,
        folderId: m.folder_id,
        seriesId: m.series_id,
        firstLine: markdownFirstLine(m.body_md),
        createdAt: m.created_at,
      });
    }
  }
  return entries.sort(newestFirst);
}
