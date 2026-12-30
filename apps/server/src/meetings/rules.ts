// The rules of meetings that other routes share, and the reading of meeting rows (task T-017; spec
// UC5, § 5 `Meeting`, `MeetingSeries`, `AgendaTopic`, `AgendaTopicOutcome`, `Decision`):
// whether the feature is on, what a row looks like in the API, which meeting of a series is the
// newest, the agenda of a meeting, and the state of a topic after a tick.
//
// The agenda rule (UC5 "Carried-over topics move to the next meeting, and each meeting keeps its own
// record"): a meeting's agenda is every topic with a live outcome in that meeting, and, for the newest
// live meeting of the series only, every queued topic that has no outcome there yet. A topic ticked
// `carried` stays queued, so it is on the agenda of the next meeting once that meeting exists; a topic
// ticked `discussed` is closed. A topic is closed exactly while it has a live `discussed` outcome.
import type { AgendaItem, AgendaOutcome, AgendaTopic, Decision, Meeting, MeetingSeries, MeetingSummary } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import {
  agendaTopicEntity,
  agendaTopicOutcomeEntity,
  containerEntity,
  createEntity,
  decisionEntity,
  deleteEntity,
  type EntityRow,
  getEntity,
  meetingEntity,
  meetingSeriesEntity,
  restoreEntity,
  updateEntity,
  type WriteContext,
} from '../entities/index.ts';
import { enabledFeatures } from '../workspaces/settings.ts';

export type SeriesRow = EntityRow<typeof meetingSeriesEntity.table>;
export type MeetingRow = EntityRow<typeof meetingEntity.table>;
export type TopicRow = EntityRow<typeof agendaTopicEntity.table>;
export type OutcomeRow = EntityRow<typeof agendaTopicOutcomeEntity.table>;
export type DecisionRow = EntityRow<typeof decisionEntity.table>;

/** Whether the optional feature `meetings` is on in this workspace (spec § 3.1). */
export function meetingsEnabled(db: Db): boolean {
  return enabledFeatures(db).includes('meetings');
}

/** Refuses (403 `feature-disabled`) a request of a core route that touches a meeting while the feature is off. */
export function requireMeetingsFeature(db: Db): void {
  if (!meetingsEnabled(db)) throw new ApiError('feature-disabled', 'the feature meetings is disabled in this workspace', { feature: 'meetings' });
}

function rows<T>(ids: readonly string[], read: (id: string) => T | undefined): T[] {
  return ids.flatMap((id) => {
    const row = read(id);
    return row ? [row] : [];
  });
}

function ids(db: Db, sql: string, ...params: unknown[]): string[] {
  return db
    .prepare(sql)
    .pluck()
    .all(...params) as string[];
}

/** A JSON array of person IDs, or of the names of free-text attendees (T-066), as stored; a value that is not one reads as none (the invariant `meeting-attendees` reports it). */
export function parseIds(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

// --- reading ----------------------------------------------------------------------------------

export function toSeries(row: SeriesRow): MeetingSeries {
  return {
    id: row.id,
    name: row.name,
    cadence: row.cadence ?? null,
    defaultAttendeeIds: parseIds(row.defaultAttendeeIdsJson),
    defaultLocation: row.defaultLocation ?? null,
    version: row.version,
    deletedAt: row.deletedAt ?? null,
  };
}

export function toMeeting(db: Db, row: MeetingRow): Meeting {
  return {
    id: row.id,
    seriesId: row.seriesId ?? null,
    containerId: row.containerId ?? null,
    folderId: row.folderId ?? null,
    date: row.date,
    title: row.title,
    bodyMd: row.bodyMd,
    attendeeIds: parseIds(row.attendeeIdsJson),
    guestNames: parseIds(row.guestNamesJson),
    location: row.location ?? null,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
    // T-020: the item switched to a note, or a note once (its note fields kept, hidden).
    switchedTo: row.switchedAwayAt ? 'note' : null,
    hasHiddenNote: !row.switchedAwayAt && db.prepare('SELECT 1 FROM note WHERE id = ? AND switched_away_at IS NOT NULL').get(row.id) !== undefined,
  };
}

export function toTopic(db: Db, row: TopicRow): AgendaTopic {
  const carried = db
    .prepare(
      "SELECT count(*) FROM agenda_topic_outcome o JOIN meeting m ON m.id = o.meeting_id WHERE o.topic_id = ? AND o.outcome = 'carried' AND o.deleted_at IS NULL AND m.deleted_at IS NULL",
    )
    .pluck()
    .get(row.id) as number;
  return {
    id: row.id,
    seriesId: row.seriesId,
    text: row.text,
    containerId: row.containerId ?? null,
    state: row.state,
    rank: row.rank,
    carriedCount: carried,
    version: row.version,
    deletedAt: row.deletedAt ?? null,
  };
}

export function toDecision(row: DecisionRow): Decision {
  return {
    id: row.id,
    meetingId: row.meetingId,
    text: row.text,
    containerId: row.containerId ?? null,
    version: row.version,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt ?? null,
  };
}

/** A meeting without its notes, with the number of topics discussed and carried over in it. */
export function toSummary(db: Db, row: MeetingRow): MeetingSummary {
  const counts = db
    .prepare(
      `SELECT o.outcome, count(*) AS n FROM agenda_topic_outcome o JOIN agenda_topic t ON t.id = o.topic_id
       WHERE o.meeting_id = ? AND o.deleted_at IS NULL AND t.deleted_at IS NULL GROUP BY o.outcome`,
    )
    .all(row.id) as { outcome: AgendaOutcome; n: number }[];
  const count = (o: AgendaOutcome) => counts.find((c) => c.outcome === o)?.n ?? 0;
  return {
    id: row.id,
    seriesId: row.seriesId ?? null,
    containerId: row.containerId ?? null,
    date: row.date,
    title: row.title,
    discussed: count('discussed'),
    carried: count('carried'),
  };
}

export function requireSeries(db: Db, id: string): SeriesRow {
  const row = getEntity(db, meetingSeriesEntity, id);
  if (!row) throw new ApiError('not-found', 'no such meeting series in this workspace');
  return row;
}

export function requireMeeting(db: Db, id: string): MeetingRow {
  const row = getEntity(db, meetingEntity, id);
  if (!row) throw new ApiError('not-found', 'no such meeting in this workspace');
  return row;
}

export function requireTopic(db: Db, id: string): TopicRow {
  const row = getEntity(db, agendaTopicEntity, id);
  if (!row) throw new ApiError('not-found', 'no such agenda topic in this workspace');
  return row;
}

export function requireDecision(db: Db, id: string): DecisionRow {
  const row = getEntity(db, decisionEntity, id);
  if (!row) throw new ApiError('not-found', 'no such decision in this workspace');
  return row;
}

export function requireLive<T extends { deletedAt: string | null }>(row: T, what: string): T {
  if (row.deletedAt !== null) throw new ApiError('deleted', `the ${what} is in the trash`);
  return row;
}

/**
 * The project or area a meeting, a topic or a decision is linked to: live, and not the Inbox (spec
 * UC31 "linked to a project or area"). `null` clears it; the row's own value stays allowed.
 */
export function requireItemContainer(db: Db, id: string | null, current: string | null = null): string | null {
  if (id === null || id === current) return id;
  const row = getEntity(db, containerEntity, id);
  if (!row) throw new ApiError('not-found', 'no such project or area in this workspace');
  if (row.kind === 'inbox') throw new ApiError('invalid-input', 'a meeting, topic or decision is linked to a project or an area, not the Inbox');
  if (row.deletedAt !== null) throw new ApiError('deleted', 'the project or area is in the trash');
  return row.id;
}

/** Every person ID exists in this workspace (live or in the trash: a person in the trash stays an attendee, like a task owner). */
export function requirePeople(db: Db, personIds: readonly string[]): string[] {
  for (const id of personIds) {
    if (db.prepare('SELECT 1 FROM person WHERE id = ?').get(id) === undefined) throw new ApiError('not-found', `no person ${id} in this workspace`);
  }
  return [...personIds];
}

/** Newest first: by date, then by creation; the order of insertion (rowid) breaks a tie of one instant. */
export const NEWEST_MEETING_FIRST = 'ORDER BY date DESC, created_at DESC, rowid DESC';

/** The live meetings of a series, newest first. T-020: a meeting switched to a note is not one of them (hidden). */
export function liveMeetingsOf(db: Db, seriesId: string): MeetingRow[] {
  return rows(ids(db, `SELECT id FROM meeting WHERE series_id = ? AND deleted_at IS NULL AND switched_away_at IS NULL ${NEWEST_MEETING_FIRST}`, seriesId), (id) =>
    getEntity(db, meetingEntity, id),
  );
}

/** The newest live meeting of a series: the one whose agenda shows the queued topics. */
export function latestMeetingId(db: Db, seriesId: string): string | null {
  return (
    (db.prepare(`SELECT id FROM meeting WHERE series_id = ? AND deleted_at IS NULL AND switched_away_at IS NULL ${NEWEST_MEETING_FIRST} LIMIT 1`).pluck().get(seriesId) as
      | string
      | undefined) ?? null
  );
}

/** T-020: refuses a write to a meeting that has been switched to a note (its hidden half). */
export function requireCurrentMeeting(row: MeetingRow): MeetingRow {
  if (row.switchedAwayAt) throw new ApiError('not-found', 'the item is a note now; open it as one');
  return row;
}

const TOPIC_ORDER = 'ORDER BY rank, id';

/** The backlog of a series: its live queued topics in manual order. */
export function queuedTopics(db: Db, seriesId: string): TopicRow[] {
  return rows(ids(db, `SELECT id FROM agenda_topic WHERE series_id = ? AND state = 'queued' AND deleted_at IS NULL ${TOPIC_ORDER}`, seriesId), (id) =>
    getEntity(db, agendaTopicEntity, id),
  );
}

/** The agenda of a meeting (see the rule at the top of this file), in backlog order. */
export function agendaOf(db: Db, meeting: MeetingRow): AgendaItem[] {
  if (!meeting.seriesId) return [];
  const ticked = db
    .prepare(
      `SELECT o.topic_id, o.outcome FROM agenda_topic_outcome o JOIN agenda_topic t ON t.id = o.topic_id
       WHERE o.meeting_id = ? AND o.deleted_at IS NULL AND t.deleted_at IS NULL`,
    )
    .all(meeting.id) as { topic_id: string; outcome: AgendaOutcome }[];
  const outcomes = new Map(ticked.map((r) => [r.topic_id, r.outcome]));
  const topicIds = new Set(outcomes.keys());
  if (meeting.deletedAt === null && latestMeetingId(db, meeting.seriesId) === meeting.id) {
    for (const t of queuedTopics(db, meeting.seriesId)) topicIds.add(t.id);
  }
  const topics = rows([...topicIds], (id) => getEntity(db, agendaTopicEntity, id)).sort((a, b) => (a.rank === b.rank ? (a.id < b.id ? -1 : 1) : a.rank < b.rank ? -1 : 1));
  return topics.map((t) => ({ topic: toTopic(db, t), outcome: outcomes.get(t.id) ?? null }));
}

/** The live decisions of a meeting, oldest first (the order of insertion breaks a tie of one instant). */
export function decisionsOf(db: Db, meetingId: string): DecisionRow[] {
  return rows(ids(db, 'SELECT id FROM decision WHERE meeting_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid', meetingId), (id) => getEntity(db, decisionEntity, id));
}

// --- the outcome of a topic in a meeting (UC5) --------------------------------------------------

/** The outcome row of a topic in a meeting, live or in the trash. */
function outcomeRow(db: Db, topicId: string, meetingId: string): OutcomeRow | undefined {
  const id = db.prepare('SELECT id FROM agenda_topic_outcome WHERE topic_id = ? AND meeting_id = ?').pluck().get(topicId, meetingId) as string | undefined;
  return id ? getEntity(db, agendaTopicOutcomeEntity, id) : undefined;
}

/** Closed while the topic has a live `discussed` outcome, else queued. One history row when it changes. */
export function settleTopicState(ctx: WriteContext, topicId: string): void {
  const topic = getEntity(ctx.db, agendaTopicEntity, topicId);
  if (!topic || topic.deletedAt !== null) return;
  const discussed = ctx.db.prepare("SELECT 1 FROM agenda_topic_outcome WHERE topic_id = ? AND outcome = 'discussed' AND deleted_at IS NULL").get(topicId) !== undefined;
  const state = discussed ? 'closed' : 'queued';
  if (topic.state !== state) updateEntity(ctx, agendaTopicEntity, topicId, { state }, { expectedVersion: topic.version, merge: false });
}

/**
 * Ticks a topic in a meeting (spec § 6.1 `d` / `c`), or clears the tick (`null`). Call inside
 * `writeBatch`. A topic discussed in another meeting is refused (409 `topic-discussed`): it is closed
 * there, and is not on any other agenda. A tick is one outcome row per topic and meeting: a cleared
 * tick is moved to the trash, and ticking again restores the same row.
 */
export function setOutcome(ctx: WriteContext, meeting: MeetingRow, topic: TopicRow, outcome: AgendaOutcome | null): void {
  const db = ctx.db;
  if (topic.seriesId !== meeting.seriesId) throw new ApiError('invalid-input', 'the topic is not in the series of the meeting');
  const elsewhere = db
    .prepare(
      `SELECT o.meeting_id FROM agenda_topic_outcome o JOIN meeting m ON m.id = o.meeting_id
       WHERE o.topic_id = ? AND o.meeting_id <> ? AND o.outcome = 'discussed' AND o.deleted_at IS NULL`,
    )
    .pluck()
    .get(topic.id, meeting.id) as string | undefined;
  if (elsewhere !== undefined && outcome !== null) {
    throw new ApiError('topic-discussed', 'the topic was discussed in another meeting; clear that tick first');
  }
  const current = outcomeRow(db, topic.id, meeting.id);
  if (outcome === null) {
    if (current && current.deletedAt === null) deleteEntity(ctx, agendaTopicOutcomeEntity, current.id, { expectedVersion: current.version });
  } else if (!current) {
    createEntity(ctx, agendaTopicOutcomeEntity, { topicId: topic.id, meetingId: meeting.id, outcome });
  } else {
    const version = current.deletedAt === null ? current.version : restoreEntity(ctx, agendaTopicOutcomeEntity, current.id, { expectedVersion: current.version }).row.version;
    if (current.outcome !== outcome) updateEntity(ctx, agendaTopicOutcomeEntity, current.id, { outcome }, { expectedVersion: version, merge: false });
  }
  settleTopicState(ctx, topic.id);
}
