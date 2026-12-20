// Notes, log entries, reference notes, journal pages and links (task T-015; spec § 5 `Note`,
// `Link`, § 9, UC2, UC12, UC14, UC17). Every route is workspace-scoped (`/api/w/:workspaceId/…`,
// T-007). Notes, the log and the journal are core features (spec § 3.1, "Always on": "notes and
// logs, journal"), so there is no feature toggle. Every write goes through the write path (T-006);
// a write that changes a text also stores its links in the same `writeBatch`. The contract is
// packages/schema/src/note-api.ts.
import {
  addDays,
  type BacklinksResponse,
  type CalendarDate,
  calendarDateIn,
  CreateNoteRequest,
  DeleteNoteRequest,
  ENTITY_LINK_TYPES,
  type EntityLinkType,
  isCalendarDate,
  isUlid,
  type JournalResponse,
  LINK_REFS_MAX,
  type LinkTarget,
  type LinkTargetsResponse,
  type Note,
  type NoteListResponse,
  type NoteResponse,
  SaveJournalRequest,
  toUtcTimestamp,
  UpdateNoteRequest,
  zonedTimeToUtc,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import {
  containerEntity,
  createEntity,
  type EntityRow,
  getEntity,
  meetingEntity,
  noteEntity,
  taskEntity,
  updateEntity,
  writeBatch,
} from '../entities/index.ts';
import { toTask } from '../tasks/routes.ts';
import { requireTargetFolder } from '../containers/routes.ts';
import { hasHiddenHalf, placeAfterPatch, requireCurrentHalf } from '../standalone/rules.ts';
import { trashItem } from '../trash/trash.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import { enabledFeatures, readSettings } from '../workspaces/settings.ts';
import { liveTargets, readTarget, storedMarkdown, syncLinks } from './links.ts';

type NoteRow = EntityRow<typeof noteEntity.table>;

const P = WORKSPACE_ROUTE_PREFIX;

/** Newest first: by date (a note without one by its creation day), then by creation; the ID breaks a tie. */
const NEWEST_FIRST = 'ORDER BY coalesce(date, substr(created_at, 1, 10)) DESC, created_at DESC, id DESC';

export function toNote(db: Db, row: NoteRow): Note {
  return {
    id: row.id,
    containerId: row.containerId ?? null,
    folderId: row.folderId ?? null,
    type: row.type,
    date: row.date ?? null,
    title: row.title ?? null,
    bodyMd: row.bodyMd,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
    // T-020: the item switched to a meeting, or a meeting once (its meeting fields kept, hidden).
    switchedTo: row.switchedAwayAt ? 'meeting' : null,
    hasHiddenMeeting: !row.switchedAwayAt && hasHiddenHalf(db, 'meeting', row.id),
  };
}

function readNotes(db: Db, ids: readonly string[]): NoteRow[] {
  return ids.flatMap((id) => {
    const row = getEntity(db, noteEntity, id);
    return row ? [row] : [];
  });
}

function requireNote(db: Db, id: string): NoteRow {
  const row = getEntity(db, noteEntity, id);
  if (!row) throw new ApiError('not-found', 'no such note in this workspace');
  return row;
}

/** A project, an area or the Inbox that is not in the trash. */
function requireLiveContainer(db: Db, id: string): string {
  const row = getEntity(db, containerEntity, id);
  if (!row) throw new ApiError('not-found', 'no such project, area or Inbox in this workspace');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the project or area is in the trash');
  return row.id;
}

function timeZoneOf(c: Context): string {
  return readSettings(c.get('workspace').db).timeZone;
}

function todayIn(c: Context): CalendarDate {
  const { clock } = c.get('writeDeps');
  return calendarDateIn(clock.now(), timeZoneOf(c));
}

function emptyToNull(value: string | null | undefined): string | null | undefined {
  return value === '' ? null : value;
}

function written(c: Context, row: NoteRow, status: 200 | 201 = 200) {
  const body: NoteResponse = { note: toNote(c.get('workspace').db, row) };
  return c.json(body, status);
}

function requireDate(value: string): CalendarDate {
  if (!isCalendarDate(value)) throw new ApiError('invalid-input', 'the date must be a calendar date YYYY-MM-DD');
  return value;
}

/** The live journal page of a date, if there is one. */
function journalPage(db: Db, date: string): NoteRow | undefined {
  const id = db.prepare("SELECT id FROM note WHERE type = 'journal' AND date = ? AND deleted_at IS NULL").pluck().get(date) as string | undefined;
  return id ? getEntity(db, noteEntity, id) : undefined;
}

/** Parses `refs=project:<id>,person:<id>`; a malformed ref is refused. */
function parseRefs(value: string | undefined): { type: EntityLinkType; id: string }[] {
  if (!value) return [];
  const refs = value.split(',').filter((r) => r !== '');
  if (refs.length > LINK_REFS_MAX) throw new ApiError('invalid-input', `at most ${LINK_REFS_MAX} refs`);
  return refs.map((r) => {
    const [type, id] = r.split(':');
    if (!ENTITY_LINK_TYPES.includes(type as EntityLinkType) || !isUlid(id)) throw new ApiError('invalid-input', 'a ref is <type>:<id>');
    return { type: type as EntityLinkType, id: id as string };
  });
}

const FINNISH = new Intl.Collator('fi');
const TYPE_ORDER: Readonly<Record<EntityLinkType, number>> = { project: 0, area: 0, person: 1, organization: 2, note: 3, task: 4 };

export function registerNoteRoutes(app: Hono): void {
  app.get(`${P}/notes`, (c) => {
    const db = c.get('workspace').db;
    const containerId = c.req.query('containerId');
    if (!containerId) throw new ApiError('invalid-input', 'give the containerId query parameter');
    if (!getEntity(db, containerEntity, containerId)) throw new ApiError('not-found', 'no such project, area or Inbox in this workspace');
    const type = c.req.query('type');
    if (type !== undefined && type !== 'log') throw new ApiError('invalid-input', 'type is log or left out');
    const typeFilter = type === 'log' ? "type = 'log'" : "type IN ('note', 'reference')";
    const ids = db
      .prepare(`SELECT id FROM note WHERE container_id = ? AND ${typeFilter} AND deleted_at IS NULL ${NEWEST_FIRST}`)
      .pluck()
      .all(containerId) as string[];
    const body: NoteListResponse = { notes: readNotes(db, ids).map((n) => toNote(db, n)) };
    return c.json(body);
  });

  app.get(`${P}/notes/:noteId`, (c) => written(c, requireNote(c.get('workspace').db, c.req.param('noteId'))));

  app.post(`${P}/notes`, async (c) => {
    const request = await parseBody(c, CreateNoteRequest);
    const db = c.get('workspace').db;
    // T-020 (spec UC31): without a container the note stands alone, in a folder or at the top level.
    const containerId = request.containerId ? requireLiveContainer(db, request.containerId) : null;
    const folderId = containerId === null ? requireTargetFolder(db, request.folderId) : null;
    const ctx = writeContext(c);
    // UC2: a log entry is dated; without a date it gets today in the workspace time zone.
    const date = request.date ?? (request.type === 'log' ? todayIn(c) : null);
    const row = writeBatch(ctx, () => {
      const bodyMd = storedMarkdown(db, request.bodyMd ?? '');
      const created = createEntity(ctx, noteEntity, {
        containerId,
        folderId,
        type: request.type,
        date,
        title: emptyToNull(request.title) ?? null,
        bodyMd,
      }).row;
      syncLinks(ctx, 'note', created.id, bodyMd);
      return created;
    });
    return written(c, row, 201);
  });

  app.patch(`${P}/notes/:noteId`, async (c) => {
    const { expectedVersion, merge, containerId, folderId, ...patch } = await parseBody(c, UpdateNoteRequest);
    const db = c.get('workspace').db;
    const row = requireNote(db, c.req.param('noteId'));
    requireCurrentHalf(row, 'note');
    if (row.type === 'journal' && (patch.type !== undefined || patch.date !== undefined || patch.title !== undefined || containerId !== undefined || folderId !== undefined)) {
      throw new ApiError('invalid-input', 'a journal page keeps its type and date, and has no title, project or folder');
    }
    const type = patch.type ?? row.type;
    // T-020 (spec UC31): link to a project or area, unlink, or move between folders.
    const place = placeAfterPatch(db, { containerId: row.containerId ?? null, folderId: row.folderId ?? null }, { containerId, folderId }, (id) => requireLiveContainer(db, id));
    if (type === 'log' && (place ? place.containerId : row.containerId) === null) throw new ApiError('invalid-input', 'a log entry belongs to a project, an area or the Inbox');
    if (type !== 'note' && row.switchedAwayAt === null && hasHiddenHalf(db, 'meeting', row.id) && patch.type !== undefined) {
      throw new ApiError('invalid-input', 'a note that was a meeting keeps the type "note"');
    }
    let date = patch.date === undefined ? undefined : patch.date;
    if (type === 'log' && (date === null || (date === undefined && row.date === null))) {
      if (date === null) throw new ApiError('invalid-input', 'a log entry has a date');
      date = todayIn(c);
    }
    const ctx = writeContext(c);
    const updated = writeBatch(ctx, () => {
      const bodyMd = patch.bodyMd === undefined ? undefined : storedMarkdown(db, patch.bodyMd);
      const values = {
        type: patch.type,
        date,
        title: patch.title === undefined ? undefined : (emptyToNull(patch.title) ?? null),
        bodyMd,
        containerId: place?.containerId,
        folderId: place?.folderId,
      };
      const result = updateEntity(
        ctx,
        noteEntity,
        row.id,
        Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined)),
        { expectedVersion, merge: merge ?? false },
      );
      if (bodyMd !== undefined && result.changed) syncLinks(ctx, 'note', row.id, bodyMd);
      return result.row;
    });
    return written(c, updated);
  });

  app.delete(`${P}/notes/:noteId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeleteNoteRequest);
    const db = c.get('workspace').db;
    const row = requireNote(db, c.req.param('noteId'));
    requireCurrentHalf(row, 'note');
    // T-026: through the trash, like every delete (a note takes nothing along).
    trashItem(writeContext(c), { entity: 'note', id: row.id }, expectedVersion);
    return written(c, requireNote(db, row.id));
  });

  // --- the journal (UC14) ---------------------------------------------------------------------

  app.get(`${P}/journal/:date`, (c) => {
    const db = c.get('workspace').db;
    const date = requireDate(c.req.param('date'));
    const timeZone = timeZoneOf(c);
    // C5: the day of the workspace time zone, never the server's.
    const from = toUtcTimestamp(zonedTimeToUtc(date, '00:00', timeZone));
    const to = toUtcTimestamp(zonedTimeToUtc(addDays(date, 1), '00:00', timeZone));
    const taskIds = db
      .prepare("SELECT id FROM task WHERE status = 'done' AND deleted_at IS NULL AND done_at >= ? AND done_at < ? ORDER BY done_at, id")
      .pluck()
      .all(from, to) as string[];
    const page = journalPage(db, date);
    const body: JournalResponse = {
      date,
      timeZone,
      note: page ? toNote(db, page) : null,
      completedTasks: taskIds.flatMap((id) => {
        const t = getEntity(db, taskEntity, id);
        return t ? [toTask(t)] : [];
      }),
    };
    return c.json(body);
  });

  app.put(`${P}/journal/:date`, async (c) => {
    const date = requireDate(c.req.param('date'));
    const request = await parseBody(c, SaveJournalRequest);
    const db = c.get('workspace').db;
    const ctx = writeContext(c);
    const existing = journalPage(db, date);
    if (request.expectedVersion === null && existing) {
      throw new ApiError('version-conflict', 'the date has a journal page already', { current: existing });
    }
    if (request.expectedVersion !== null && !existing) throw new ApiError('not-found', 'the date has no journal page');
    const row = writeBatch(ctx, () => {
      const bodyMd = storedMarkdown(db, request.bodyMd);
      if (!existing) {
        const created = createEntity(ctx, noteEntity, { containerId: null, folderId: null, type: 'journal', date, title: null, bodyMd }).row;
        syncLinks(ctx, 'note', created.id, bodyMd);
        return created;
      }
      const result = updateEntity(ctx, noteEntity, existing.id, { bodyMd }, { expectedVersion: request.expectedVersion as number, merge: request.merge ?? false });
      if (result.changed) syncLinks(ctx, 'note', existing.id, bodyMd);
      return result.row;
    });
    return written(c, row, existing ? 200 : 201);
  });

  // --- links (spec § 9) -----------------------------------------------------------------------

  app.get(`${P}/link-targets`, (c) => {
    const db = c.get('workspace').db;
    const targets = parseRefs(c.req.query('refs')).flatMap((ref) => {
      const t = readTarget(db, ref);
      return t ? [t] : [];
    });
    const body: LinkTargetsResponse = { targets };
    return c.json(body);
  });

  app.get(`${P}/link-search`, (c) => {
    const db = c.get('workspace').db;
    const q = (c.req.query('q') ?? '').trim().toLocaleLowerCase('fi');
    const asked = (c.req.query('types') ?? '').split(',').filter((t) => t !== '');
    if (asked.some((t) => !ENTITY_LINK_TYPES.includes(t as EntityLinkType))) throw new ApiError('invalid-input', 'unknown type in types');
    const types = new Set<LinkTarget['type']>(asked.length > 0 ? (asked as EntityLinkType[]) : ENTITY_LINK_TYPES);
    const matches = liveTargets(db, types)
      .filter((t) => t.title?.toLocaleLowerCase('fi').includes(q))
      .sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || FINNISH.compare(a.title ?? '', b.title ?? '') || (a.id < b.id ? -1 : 1));
    const body: LinkTargetsResponse = { targets: matches.slice(0, 20) };
    return c.json(body);
  });

  app.get(`${P}/backlinks/:itemId`, (c) => {
    const db = c.get('workspace').db;
    const rows = db
      .prepare('SELECT from_entity, from_id FROM link WHERE to_id = ? AND deleted_at IS NULL ORDER BY id')
      .all(c.req.param('itemId')) as { from_entity: 'note' | 'task' | 'meeting'; from_id: string }[];
    const backlinks: (BacklinksResponse['backlinks'][number] & { updatedAt: string })[] = [];
    // T-017: a meeting's notes link like a note's; while the feature is off, meetings are not shown (spec § 3.1).
    const meetingsOn = enabledFeatures(db).includes('meetings');
    for (const r of rows) {
      if (r.from_entity === 'meeting') {
        const m = meetingsOn ? getEntity(db, meetingEntity, r.from_id) : undefined;
        if (m && m.deletedAt === null) {
          backlinks.push({ entity: 'meeting', id: m.id, title: m.title, noteType: null, date: m.date, containerId: m.containerId ?? null, updatedAt: m.updatedAt });
        }
      } else if (r.from_entity === 'note') {
        const n = getEntity(db, noteEntity, r.from_id);
        if (n && n.deletedAt === null) {
          backlinks.push({ entity: 'note', id: n.id, title: n.title ?? null, noteType: n.type, date: n.date ?? null, containerId: n.containerId ?? null, updatedAt: n.updatedAt });
        }
      } else {
        const t = getEntity(db, taskEntity, r.from_id);
        if (t && t.deletedAt === null) {
          backlinks.push({ entity: 'task', id: t.id, title: t.title, noteType: null, date: null, containerId: t.containerId, updatedAt: t.updatedAt });
        }
      }
    }
    backlinks.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    const body: BacklinksResponse = { backlinks: backlinks.map(({ updatedAt: _, ...b }) => b) };
    return c.json(body);
  });
}
