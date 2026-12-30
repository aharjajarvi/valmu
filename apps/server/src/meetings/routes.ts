// Meetings, meeting series, the agenda backlog and decisions (task T-017; spec UC5, § 5, § 6 Meeting).
// Meetings are the optional feature `meetings`: every route is registered with `featureRoutes`, so
// it answers 403 `feature-disabled` while the feature is off and the rows stay (spec § 3.1). Every
// write goes through the write path (T-006) with the request's `writeContext`, so it has its
// audit-log row, its version check and its change event (entities `meeting_series`, `meeting`,
// `agenda_topic`, `agenda_topic_outcome`, `decision`, `link`). Writes of several rows are one
// `writeBatch`. The contract is packages/schema/src/meeting-api.ts; the agenda rule is in rules.ts.
//
// | UC5 action | Route |
// |---|---|
// | Queue a topic between meetings ("add to next meeting") | `POST topics`: last in the series' backlog (`placeRank`) |
// | Reorder the backlog | `POST topics/:id/move` (`placeRank` with the rank rewrite of D-033) |
// | Hold the next meeting | `POST meetings`: today, the series' name and default attendees |
// | Tick a topic discussed or carried over | `PUT meetings/:id/outcomes/:topicId` |
// | Record a decision | `POST decisions` |
// | "Add to People" on a free-text attendee (T-066) | `POST meetings/:id/guest-to-person`: the person and the attendee list in one batch |
// | Notes and action items | `PATCH meetings/:id` (`bodyMd`, with its link rows); an action item is `POST tasks` with `sourceRef` |
import {
  ATTENDEES_MAX,
  type CalendarDate,
  CreateDecisionRequest,
  CreateMeetingRequest,
  CreateSeriesRequest,
  CreateTopicRequest,
  calendarDateIn,
  DeleteMeetingItemRequest,
  type DecisionResponse,
  GuestToPersonRequest,
  guestNameKey,
  isCalendarDate,
  type MeetingDetailResponse,
  type MeetingResponse,
  type MeetingsOnDateResponse,
  MoveTopicRequest,
  placeRank,
  type SeriesDetailResponse,
  type SeriesListResponse,
  type SeriesResponse,
  SetOutcomeRequest,
  type TopicResponse,
  UpdateDecisionRequest,
  UpdateMeetingRequest,
  UpdateSeriesRequest,
  UpdateTopicRequest,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import {
  agendaTopicEntity,
  createEntity,
  decisionEntity,
  getEntity,
  meetingEntity,
  meetingSeriesEntity,
  personEntity,
  updateEntity,
  type WriteContext,
  writeBatch,
} from '../entities/index.ts';
import { storedMarkdown, syncLinks } from '../notes/links.ts';
import { requireTargetFolder } from '../containers/routes.ts';
import { placeAfterPatch } from '../standalone/rules.ts';
import { trashItem } from '../trash/trash.ts';
import { registerFeatureRowCounter } from '../workspaces/feature-rows.ts';
import { featureRoutes } from '../workspaces/features.ts';
import { writeContext } from '../workspaces/routing.ts';
import { readSettings } from '../workspaces/settings.ts';
import {
  agendaOf,
  decisionsOf,
  latestMeetingId,
  liveMeetingsOf,
  type MeetingRow,
  NEWEST_MEETING_FIRST,
  parseIds,
  queuedTopics,
  requireCurrentMeeting,
  requireDecision,
  requireItemContainer,
  requireLive,
  requireMeeting,
  requirePeople,
  requireSeries,
  requireTopic,
  type SeriesRow,
  setOutcome,
  type TopicRow,
  toDecision,
  toMeeting,
  toSeries,
  toSummary,
  toTopic,
} from './rules.ts';

function withoutUndefined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

function todayIn(c: Context): CalendarDate {
  const { clock } = c.get('writeDeps');
  return calendarDateIn(clock.now(), readSettings(c.get('workspace').db).timeZone);
}

/**
 * The rank of a topic placed after `afterId` among `siblings` (the series' queued topics in order, the
 * topic itself left out): first for null, last for undefined. When no rank fits, the siblings get new
 * ranks first (the rank rewrite of D-033); call inside `writeBatch`.
 */
function placeTopic(ctx: WriteContext, siblings: readonly TopicRow[], afterId: string | null | undefined): string {
  let index = siblings.length;
  if (afterId === null) index = 0;
  else if (afterId !== undefined) {
    const i = siblings.findIndex((s) => s.id === afterId);
    if (i < 0) throw new ApiError('invalid-input', 'afterId must be a queued topic of the same series');
    index = i + 1;
  }
  const placed = placeRank(
    siblings.map((s) => s.rank),
    index,
  );
  placed.rewrite?.forEach((rank, i) => {
    const s = siblings[i];
    if (s && s.rank !== rank) updateEntity(ctx, agendaTopicEntity, s.id, { rank }, { expectedVersion: s.version, merge: false });
  });
  return placed.rank;
}

function seriesWritten(c: Context, row: SeriesRow, status: 200 | 201 = 200) {
  const body: SeriesResponse = { series: toSeries(row) };
  return c.json(body, status);
}

function topicWritten(c: Context, row: TopicRow, status: 200 | 201 = 200) {
  const body: TopicResponse = { topic: toTopic(c.get('workspace').db, row) };
  return c.json(body, status);
}

function meetingWritten(c: Context, row: MeetingRow, status: 200 | 201 = 200) {
  const body: MeetingResponse = { meeting: toMeeting(c.get('workspace').db, row) };
  return c.json(body, status);
}

function meetingDetail(db: Db, row: MeetingRow): MeetingDetailResponse {
  const series = row.seriesId ? getEntity(db, meetingSeriesEntity, row.seriesId) : undefined;
  return {
    meeting: toMeeting(db, row),
    series: series ? toSeries(series) : null,
    latest: row.seriesId !== null && row.deletedAt === null && latestMeetingId(db, row.seriesId) === row.id,
    agenda: agendaOf(db, row),
    decisions: decisionsOf(db, row.id).map(toDecision),
  };
}

// T-020: a meeting switched to a note is not counted; it stays hidden whatever the feature.
const count = (table: string) => (db: Db) =>
  db.prepare(`SELECT count(*) FROM ${table} WHERE deleted_at IS NULL${table === 'meeting' ? ' AND switched_away_at IS NULL' : ''}`).pluck().get() as number;

export function registerMeetingRoutes(app: Hono): void {
  // The "switch off" question of spec § 3.1 counts the live series, meetings, topics and decisions (T-033).
  for (const table of ['meeting_series', 'meeting', 'agenda_topic', 'decision']) registerFeatureRowCounter('meetings', table, count(table));

  featureRoutes(app, 'meetings', (r) => {
    // --- series ---------------------------------------------------------------------------------

    r.get('/series', (c) => {
      const db = c.get('workspace').db;
      const ids = db.prepare('SELECT id FROM meeting_series WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id').pluck().all() as string[];
      const body: SeriesListResponse = {
        series: ids.flatMap((id) => {
          const row = getEntity(db, meetingSeriesEntity, id);
          if (!row) return [];
          const meetings = liveMeetingsOf(db, row.id);
          const latest = meetings[0];
          return [{ ...toSeries(row), queuedTopics: queuedTopics(db, row.id).length, meetingCount: meetings.length, latestMeeting: latest ? toSummary(db, latest) : null }];
        }),
      };
      return c.json(body);
    });

    r.post('/series', async (c) => {
      const request = await parseBody(c, CreateSeriesRequest);
      const db = c.get('workspace').db;
      const attendees = requirePeople(db, request.defaultAttendeeIds ?? []);
      const row = createEntity(writeContext(c), meetingSeriesEntity, {
        name: request.name,
        cadence: request.cadence ?? null,
        defaultAttendeeIdsJson: JSON.stringify(attendees),
        defaultLocation: request.defaultLocation ?? null,
      }).row;
      return seriesWritten(c, row, 201);
    });

    r.get('/series/:seriesId', (c) => {
      const db = c.get('workspace').db;
      const series = requireSeries(db, c.req.param('seriesId'));
      const body: SeriesDetailResponse = {
        series: toSeries(series),
        topics: queuedTopics(db, series.id).map((t) => toTopic(db, t)),
        meetings: liveMeetingsOf(db, series.id).map((m) => toSummary(db, m)),
      };
      return c.json(body);
    });

    r.patch('/series/:seriesId', async (c) => {
      const { expectedVersion, defaultAttendeeIds, ...patch } = await parseBody(c, UpdateSeriesRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireSeries(db, c.req.param('seriesId')), 'meeting series');
      const attendees = defaultAttendeeIds === undefined ? undefined : JSON.stringify(requirePeople(db, defaultAttendeeIds));
      const { row: updated } = updateEntity(
        writeContext(c),
        meetingSeriesEntity,
        row.id,
        withoutUndefined({ name: patch.name, cadence: patch.cadence, defaultLocation: patch.defaultLocation, defaultAttendeeIdsJson: attendees }),
        { expectedVersion, merge: false },
      );
      return seriesWritten(c, updated);
    });

    r.delete('/series/:seriesId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteMeetingItemRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireSeries(db, c.req.param('seriesId')), 'meeting series');
      // Its meetings and topics go to the trash with it (T-026 "deleted with it").
      trashItem(writeContext(c), { entity: 'meeting_series', id: row.id }, expectedVersion);
      return seriesWritten(c, requireSeries(db, row.id));
    });

    // --- the agenda backlog -----------------------------------------------------------------------

    r.post('/topics', async (c) => {
      const request = await parseBody(c, CreateTopicRequest);
      const db = c.get('workspace').db;
      const series = requireLive(requireSeries(db, request.seriesId), 'meeting series');
      const containerId = requireItemContainer(db, request.containerId ?? null);
      const ctx = writeContext(c);
      const row = writeBatch(ctx, () => {
        const rank = placeTopic(ctx, queuedTopics(db, series.id), undefined);
        return createEntity(ctx, agendaTopicEntity, { seriesId: series.id, text: request.text, containerId, state: 'queued', rank }).row;
      });
      return topicWritten(c, row, 201);
    });

    r.patch('/topics/:topicId', async (c) => {
      const { expectedVersion, text, containerId } = await parseBody(c, UpdateTopicRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireTopic(db, c.req.param('topicId')), 'topic');
      const container = containerId === undefined ? undefined : requireItemContainer(db, containerId, row.containerId ?? null);
      const { row: updated } = updateEntity(writeContext(c), agendaTopicEntity, row.id, withoutUndefined({ text, containerId: container }), { expectedVersion, merge: false });
      return topicWritten(c, updated);
    });

    r.post('/topics/:topicId/move', async (c) => {
      const { expectedVersion, afterId } = await parseBody(c, MoveTopicRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireTopic(db, c.req.param('topicId')), 'topic');
      if (row.state !== 'queued') throw new ApiError('invalid-input', 'only a queued topic has a place in the backlog');
      const ctx = writeContext(c);
      const updated = writeBatch(ctx, () => {
        const rank = placeTopic(
          ctx,
          queuedTopics(db, row.seriesId).filter((t) => t.id !== row.id),
          afterId,
        );
        return updateEntity(ctx, agendaTopicEntity, row.id, { rank }, { expectedVersion, merge: false }).row;
      });
      return topicWritten(c, updated);
    });

    r.delete('/topics/:topicId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteMeetingItemRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireTopic(db, c.req.param('topicId')), 'topic');
      // Its outcomes go to the trash with it.
      trashItem(writeContext(c), { entity: 'agenda_topic', id: row.id }, expectedVersion);
      return topicWritten(c, requireTopic(db, row.id));
    });

    // --- meetings -----------------------------------------------------------------------------------

    r.post('/meetings', async (c) => {
      const request = await parseBody(c, CreateMeetingRequest);
      const db = c.get('workspace').db;
      // T-020 (spec UC31): a single meeting has no series; it is linked, or stands alone in a folder.
      const series = request.seriesId === undefined ? null : requireLive(requireSeries(db, request.seriesId), 'meeting series');
      const containerId = requireItemContainer(db, request.containerId ?? null);
      const folderId = containerId === null ? requireTargetFolder(db, request.folderId) : null;
      // The default attendees that still exist (a person is never removed from the table, only moved to the trash).
      const attendees = series ? parseIds(series.defaultAttendeeIdsJson).filter((id) => db.prepare('SELECT 1 FROM person WHERE id = ?').get(id) !== undefined) : [];
      const row = createEntity(writeContext(c), meetingEntity, {
        seriesId: series?.id ?? null,
        containerId,
        folderId,
        date: request.date ?? todayIn(c),
        title: request.title ?? series?.name ?? '',
        bodyMd: '',
        attendeeIdsJson: JSON.stringify(attendees),
        guestNamesJson: '[]',
        location: series?.defaultLocation ?? null,
      }).row;
      return meetingWritten(c, row, 201);
    });

    r.get('/meetings/:meetingId', (c) => {
      const db = c.get('workspace').db;
      return c.json(meetingDetail(db, requireMeeting(db, c.req.param('meetingId'))));
    });

    r.patch('/meetings/:meetingId', async (c) => {
      const { expectedVersion, merge, attendeeIds, guestNames, containerId, folderId, bodyMd, ...patch } = await parseBody(c, UpdateMeetingRequest);
      const db = c.get('workspace').db;
      const row = requireCurrentMeeting(requireLive(requireMeeting(db, c.req.param('meetingId')), 'meeting'));
      // T-020 (spec UC31): link to a project or area, unlink (into the project's folder), or move between folders.
      const place = placeAfterPatch(db, { containerId: row.containerId ?? null, folderId: row.folderId ?? null }, { containerId, folderId }, (id) =>
        String(requireItemContainer(db, id, row.containerId ?? null)),
      );
      const attendees = attendeeIds === undefined ? undefined : JSON.stringify(requirePeople(db, attendeeIds));
      const ctx = writeContext(c);
      const updated = writeBatch(ctx, () => {
        // T-015: the notes are stored with their links (spec § 9); a link to nothing becomes text.
        const body = bodyMd === undefined ? undefined : storedMarkdown(db, bodyMd);
        const result = updateEntity(
          ctx,
          meetingEntity,
          row.id,
          withoutUndefined({
            title: patch.title,
            date: patch.date,
            containerId: place?.containerId,
            folderId: place?.folderId,
            attendeeIdsJson: attendees,
            guestNamesJson: guestNames === undefined ? undefined : JSON.stringify(guestNames),
            location: patch.location,
            bodyMd: body,
          }),
          { expectedVersion, merge: merge ?? false },
        );
        if (body !== undefined && result.changed) syncLinks(ctx, 'meeting', row.id, body);
        return result.row;
      });
      return meetingWritten(c, updated);
    });

    r.post('/meetings/:meetingId/guest-to-person', async (c) => {
      const { expectedVersion, name } = await parseBody(c, GuestToPersonRequest);
      const db = c.get('workspace').db;
      const row = requireCurrentMeeting(requireLive(requireMeeting(db, c.req.param('meetingId')), 'meeting'));
      const ctx = writeContext(c);
      const updated = writeBatch(ctx, () => {
        const guests = parseIds(row.guestNamesJson);
        const guest = guests.find((g) => guestNameKey(g) === guestNameKey(name));
        // An outdated version is a conflict (updateEntity below), also when the name is gone since.
        if (guest === undefined && row.version === expectedVersion) throw new ApiError('not-found', 'no such free-text attendee in this meeting');
        const attendees = parseIds(row.attendeeIdsJson);
        if (attendees.length >= ATTENDEES_MAX) throw new ApiError('invalid-input', `a meeting has at most ${ATTENDEES_MAX} people as attendees`);
        const person = createEntity(ctx, personEntity, {
          name: guest ?? name,
          organizationId: null,
          role: null,
          phone: null,
          email: null,
          notes: null,
          userId: null,
        }).row;
        return updateEntity(
          ctx,
          meetingEntity,
          row.id,
          { attendeeIdsJson: JSON.stringify([...attendees, person.id]), guestNamesJson: JSON.stringify(guests.filter((g) => g !== guest)) },
          { expectedVersion, merge: false },
        ).row;
      });
      return meetingWritten(c, updated);
    });

    r.delete('/meetings/:meetingId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteMeetingItemRequest);
      const db = c.get('workspace').db;
      const row = requireCurrentMeeting(requireLive(requireMeeting(db, c.req.param('meetingId')), 'meeting'));
      // Its outcomes and decisions go to the trash with it; a topic it discussed is queued again.
      trashItem(writeContext(c), { entity: 'meeting', id: row.id }, expectedVersion);
      return meetingWritten(c, requireMeeting(db, row.id));
    });

    r.put('/meetings/:meetingId/outcomes/:topicId', async (c) => {
      const { outcome } = await parseBody(c, SetOutcomeRequest);
      const db = c.get('workspace').db;
      const meeting = requireCurrentMeeting(requireLive(requireMeeting(db, c.req.param('meetingId')), 'meeting'));
      const topic = requireLive(requireTopic(db, c.req.param('topicId')), 'topic');
      // Only a topic on the agenda of this meeting can be ticked (the rule in rules.ts).
      if (!agendaOf(db, meeting).some((item) => item.topic.id === topic.id)) {
        throw new ApiError('invalid-input', 'the topic is not on the agenda of this meeting');
      }
      const ctx = writeContext(c);
      writeBatch(ctx, () => setOutcome(ctx, meeting, topic, outcome));
      return c.json(meetingDetail(db, requireMeeting(db, meeting.id)));
    });

    r.get('/on/:date', (c) => {
      const db = c.get('workspace').db;
      const date = c.req.param('date');
      if (!isCalendarDate(date)) throw new ApiError('invalid-input', 'the date must be a calendar date YYYY-MM-DD');
      const ids = db.prepare(`SELECT id FROM meeting WHERE date = ? AND deleted_at IS NULL AND switched_away_at IS NULL ${NEWEST_MEETING_FIRST}`).pluck().all(date) as string[];
      const body: MeetingsOnDateResponse = {
        meetings: ids.flatMap((id) => {
          const m = getEntity(db, meetingEntity, id);
          return m ? [toSummary(db, m)] : [];
        }),
      };
      return c.json(body);
    });

    // --- decisions ----------------------------------------------------------------------------------

    r.post('/decisions', async (c) => {
      const request = await parseBody(c, CreateDecisionRequest);
      const db = c.get('workspace').db;
      const meeting = requireCurrentMeeting(requireLive(requireMeeting(db, request.meetingId), 'meeting'));
      const containerId = request.containerId === undefined ? (meeting.containerId ?? null) : requireItemContainer(db, request.containerId);
      const row = createEntity(writeContext(c), decisionEntity, { meetingId: meeting.id, text: request.text, containerId }).row;
      const body: DecisionResponse = { decision: toDecision(row) };
      return c.json(body, 201);
    });

    r.patch('/decisions/:decisionId', async (c) => {
      const { expectedVersion, text, containerId } = await parseBody(c, UpdateDecisionRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireDecision(db, c.req.param('decisionId')), 'decision');
      const container = containerId === undefined ? undefined : requireItemContainer(db, containerId, row.containerId ?? null);
      const { row: updated } = updateEntity(writeContext(c), decisionEntity, row.id, withoutUndefined({ text, containerId: container }), { expectedVersion, merge: false });
      const body: DecisionResponse = { decision: toDecision(updated) };
      return c.json(body);
    });

    r.delete('/decisions/:decisionId', async (c) => {
      const { expectedVersion } = await parseBody(c, DeleteMeetingItemRequest);
      const db = c.get('workspace').db;
      const row = requireLive(requireDecision(db, c.req.param('decisionId')), 'decision');
      trashItem(writeContext(c), { entity: 'decision', id: row.id }, expectedVersion);
      const body: DecisionResponse = { decision: toDecision(requireDecision(db, row.id)) };
      return c.json(body);
    });
  });
}
