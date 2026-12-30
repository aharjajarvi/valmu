// The note ↔ meeting switch (task T-020; spec UC31 "Changing type: note ↔ meeting is a switch on the
// item. Body, attachments, links and version history are kept under the same ID. Meeting-only fields
// (attendees, series, agenda outcomes) are kept but hidden while the item is a note").
//
// The item has a row in `note` and, once switched, one in `meeting` with the same ID (workspace
// migration 17). A switch, in one `writeBatch` through the write path:
//
// 1. the current row is hidden: `switched_away_at` is set, and its project, folder and text are
//    cleared (they move to the other row); its own fields stay (a meeting's series, attendees and
//    outcomes; a note's tags and custom field values);
// 2. the other row gets the title, date, project or folder and text, and `switched_away_at` is
//    cleared. The first switch creates it, hidden, with the item's ID and then shows it, so that an
//    undo of the switch hides it again rather than moving it to the trash (`preparedCreate`);
// 3. the live link rows of the text, the live attachments and the live resource links name the
//    other table as their owner.
//
// A note of a type other than `note` does not switch. A meeting cannot be in the Inbox, so a note in
// the Inbox becomes a meeting at the top level of the tree. A note has an optional title: a meeting
// made of a note without one is titled by the first line of its text, else by its date.
import { type CalendarDate, markdownFirstLine, toUtcTimestamp } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import {
  attachmentEntity,
  createEntity,
  getEntity,
  linkEntity,
  meetingEntity,
  meetingSeriesEntity,
  noteEntity,
  resourceLinkEntity,
  updateEntity,
  type WriteContext,
  writeBatch,
} from '../entities/index.ts';
import type { EntryTable } from './rules.ts';

export interface SwitchResult {
  entity: EntryTable;
  id: string;
  version: number;
  /** The `create` version of a half made by this switch: not part of the action's undo. */
  preparedCreate: { entity: EntryTable; id: string } | null;
}

const MEETING_TITLE_MAX = 500;

/** The title a meeting gets from a note: its title, else the first line of its text, else its date. */
function meetingTitle(title: string | null, bodyMd: string, date: string): string {
  const candidate = (title ?? '').trim() || markdownFirstLine(bodyMd).trim() || date;
  return candidate.slice(0, MEETING_TITLE_MAX);
}

/** Points the live rows that belong to the item's text and files at `to` (link rows, attachments, resource links). */
function moveOwnedRows(ctx: WriteContext, from: EntryTable, to: EntryTable, id: string): void {
  const db = ctx.db;
  const live = (sql: string) => db.prepare(sql).all(from, id) as { id: string; version: number }[];
  for (const r of live('SELECT id, version FROM link WHERE from_entity = ? AND from_id = ? AND deleted_at IS NULL ORDER BY id')) {
    updateEntity(ctx, linkEntity, r.id, { fromEntity: to }, { expectedVersion: r.version, merge: false });
  }
  for (const r of live('SELECT id, version FROM attachment WHERE owner_entity = ? AND owner_id = ? AND deleted_at IS NULL ORDER BY id')) {
    updateEntity(ctx, attachmentEntity, r.id, { ownerEntity: to }, { expectedVersion: r.version, merge: false });
  }
  for (const r of live('SELECT id, version FROM resource_link WHERE owner_entity = ? AND owner_id = ? AND deleted_at IS NULL ORDER BY id')) {
    updateEntity(ctx, resourceLinkEntity, r.id, { ownerEntity: to }, { expectedVersion: r.version, merge: false });
  }
}

function noteToMeeting(ctx: WriteContext, id: string, expectedVersion: number, today: CalendarDate): SwitchResult {
  const db = ctx.db;
  const note = getEntity(db, noteEntity, id);
  if (!note || note.switchedAwayAt) throw new ApiError('not-found', 'no such note in this workspace');
  if (note.deletedAt !== null) throw new ApiError('deleted', 'the note is in the trash');
  if (note.type !== 'note') throw new ApiError('invalid-input', 'only a note of the type "note" can become a meeting');
  const twin = getEntity(db, meetingEntity, id);
  if (twin && twin.deletedAt !== null) throw new ApiError('deleted', 'the meeting this item was is in the trash with its series');
  // A meeting is linked to a project or area, never to the Inbox (invariant `meeting-containers`).
  const container = note.containerId ? db.prepare('SELECT kind FROM container WHERE id = ?').pluck().get(note.containerId) : null;
  const containerId = container === 'project' || container === 'area' ? note.containerId : null;
  const date = note.date ?? twin?.date ?? today;
  const shown = {
    title: meetingTitle(note.title, note.bodyMd, date),
    date,
    containerId: containerId ?? null,
    folderId: containerId ? null : (note.folderId ?? null),
    bodyMd: note.bodyMd,
    switchedAwayAt: null,
  };
  const now = toUtcTimestamp(ctx.clock.now());
  // 1. The note is hidden (version check first: nothing is written when it is outdated).
  updateEntity(ctx, noteEntity, id, { switchedAwayAt: now, containerId: null, folderId: null, bodyMd: '' }, { expectedVersion, merge: false });
  // 2. The meeting shows the item.
  let preparedCreate: SwitchResult['preparedCreate'] = null;
  let base = twin;
  if (!base) {
    base = createEntity(
      ctx,
      meetingEntity,
      { seriesId: null, containerId: null, folderId: null, date, title: shown.title, bodyMd: '', attendeeIdsJson: '[]', guestNamesJson: '[]', location: null, switchedAwayAt: now },
      { id },
    ).row;
    preparedCreate = { entity: 'meeting', id };
  } else if (base.seriesId) {
    const series = getEntity(db, meetingSeriesEntity, base.seriesId);
    if (series?.deletedAt) throw new ApiError('deleted', 'the series of the meeting this item was is in the trash');
  }
  const meeting = updateEntity(ctx, meetingEntity, id, shown, { expectedVersion: base.version, merge: false }).row;
  // 3. Its text's links, its files and its resource links go along.
  moveOwnedRows(ctx, 'note', 'meeting', id);
  return { entity: 'meeting', id, version: meeting.version, preparedCreate };
}

function meetingToNote(ctx: WriteContext, id: string, expectedVersion: number): SwitchResult {
  const db = ctx.db;
  const meeting = getEntity(db, meetingEntity, id);
  if (!meeting || meeting.switchedAwayAt) throw new ApiError('not-found', 'no such meeting in this workspace');
  if (meeting.deletedAt !== null) throw new ApiError('deleted', 'the meeting is in the trash');
  const twin = getEntity(db, noteEntity, id);
  if (twin && twin.deletedAt !== null) throw new ApiError('deleted', 'the note this item was is in the trash');
  const shown = {
    title: meeting.title,
    date: meeting.date,
    containerId: meeting.containerId ?? null,
    folderId: meeting.folderId ?? null,
    bodyMd: meeting.bodyMd,
    switchedAwayAt: null,
  };
  const now = toUtcTimestamp(ctx.clock.now());
  updateEntity(ctx, meetingEntity, id, { switchedAwayAt: now, containerId: null, folderId: null, bodyMd: '' }, { expectedVersion, merge: false });
  let preparedCreate: SwitchResult['preparedCreate'] = null;
  let base = twin;
  if (!base) {
    base = createEntity(ctx, noteEntity, { containerId: null, folderId: null, type: 'note', date: null, title: meeting.title, bodyMd: '', switchedAwayAt: now }, { id }).row;
    preparedCreate = { entity: 'note', id };
  }
  const note = updateEntity(ctx, noteEntity, id, shown, { expectedVersion: base.version, merge: false }).row;
  moveOwnedRows(ctx, 'meeting', 'note', id);
  return { entity: 'note', id, version: note.version, preparedCreate };
}

/** Switches the item `id`, now of type `from`, to the other type (spec UC31). */
export function switchType(ctx: WriteContext, from: EntryTable, id: string, expectedVersion: number, today: CalendarDate): SwitchResult {
  return writeBatch(ctx, () => (from === 'note' ? noteToMeeting(ctx, id, expectedVersion, today) : meetingToNote(ctx, id, expectedVersion)));
}
