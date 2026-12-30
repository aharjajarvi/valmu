// The HTTP contract of meetings, meeting series, the agenda backlog and decisions (task T-017; spec
// UC5, § 5 `Meeting`, `MeetingSeries`, `AgendaTopic`, `AgendaTopicOutcome`, `Decision`, § 6 Meeting),
// shared by the server, the client and the tests. Meetings are the optional feature `meetings` (spec
// § 3.1 "Meetings and agenda backlog"): every route here is under `/api/w/:workspaceId/meetings/` and
// answers 403 `feature-disabled` while the feature is off. The task file docs/tasks/T-017.md lists them.
import { z } from 'zod';
import { EntityId, ItemName } from './container-api.ts';
import { CalendarDateSchema } from './core/dates.ts';
import { RANK_PATTERN } from './core/rank.ts';
import { NoteBody } from './note-api.ts';
import { PERSON_NAME_MAX } from './people-api.ts';

/** The path prefix of the meeting routes under `/api/w/:workspaceId`. */
export const MEETINGS_PATH = '/meetings';

export const AGENDA_TOPIC_STATES = ['queued', 'closed'] as const;
export type AgendaTopicState = (typeof AGENDA_TOPIC_STATES)[number];
/** What became of a topic in a meeting (spec UC5): discussed, or carried over to the next meeting. */
export const AGENDA_OUTCOMES = ['discussed', 'carried'] as const;
export type AgendaOutcome = (typeof AGENDA_OUTCOMES)[number];

export const TOPIC_TEXT_MAX = 500;
export const DECISION_TEXT_MAX = 1000;
export const MEETING_TITLE_MAX = 500;
export const CADENCE_MAX = 200;
export const ATTENDEES_MAX = 200;

/** One line of text: trimmed, 1 to `max` characters, no control characters. */
function oneLine(max: number) {
  return (
    z
      .string()
      .trim()
      .min(1)
      .max(max)
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters, line breaks included
      .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'one line without control characters')
  );
}

export const TopicText = oneLine(TOPIC_TEXT_MAX);
export const DecisionText = oneLine(DECISION_TEXT_MAX);
export const MeetingTitle = oneLine(MEETING_TITLE_MAX);
/** A cadence in words ("every second Monday"); the app does not compute dates from it. */
export const Cadence = oneLine(CADENCE_MAX);
/** People by ID, each once (spec § 5 `attendees (Person[])`). */
export const AttendeeIds = z
  .array(EntityId)
  .max(ATTENDEES_MAX)
  .refine((ids) => new Set(ids).size === ids.length, 'each person once');

export const MEETING_LOCATION_MAX = 200;
/** T-066 (`D-101`): where a meeting is held, one line of free text; null for none. */
export const MeetingLocation = oneLine(MEETING_LOCATION_MAX);

/** T-066 (`D-100`): the name of an attendee who is not in People; it can become a person's name as it is. */
export const GuestName = oneLine(PERSON_NAME_MAX);

/** Two free-text attendees of one meeting never have the same key: lower case in every script. */
export function guestNameKey(name: string): string {
  return name.trim().toLocaleLowerCase('fi');
}

export const GuestNames = z
  .array(GuestName)
  .max(ATTENDEES_MAX)
  .refine((names) => new Set(names.map(guestNameKey)).size === names.length, 'each name once');

/** A meeting series as the API returns it. */
export const MeetingSeries = z.object({
  id: EntityId,
  name: z.string(),
  cadence: z.string().nullable(),
  defaultAttendeeIds: z.array(EntityId),
  /** T-066: the location a new meeting of the series starts with. */
  defaultLocation: z.string().nullable(),
  version: z.number().int().positive(),
  deletedAt: z.string().nullable(),
});
export type MeetingSeries = z.infer<typeof MeetingSeries>;

/** A topic of a series' backlog. `carriedCount`: how many meetings carried it over (live outcomes). */
export const AgendaTopic = z.object({
  id: EntityId,
  seriesId: EntityId,
  text: z.string(),
  /** The project or area the topic is about; null for none. */
  containerId: EntityId.nullable(),
  state: z.enum(AGENDA_TOPIC_STATES),
  rank: z.string().regex(RANK_PATTERN),
  carriedCount: z.number().int().nonnegative(),
  version: z.number().int().positive(),
  deletedAt: z.string().nullable(),
});
export type AgendaTopic = z.infer<typeof AgendaTopic>;

/** A meeting as the API returns it. */
export const Meeting = z.object({
  id: EntityId,
  seriesId: EntityId.nullable(),
  /** The project or area the meeting is linked to: its action items become tasks there (else in the Inbox). */
  containerId: EntityId.nullable(),
  /** The folder of a standalone meeting (spec UC31, T-020); null at the top level and for a linked meeting. */
  folderId: EntityId.nullable(),
  date: z.string(),
  title: z.string(),
  bodyMd: z.string(),
  attendeeIds: z.array(EntityId),
  /** T-066: the attendees of this meeting who are not in People, by name. */
  guestNames: z.array(z.string()),
  location: z.string().nullable(),
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
  /** T-020 (spec UC31): `note` while the item has been switched to a note; the client opens the note of the same ID. */
  switchedTo: z.enum(['note']).nullable(),
  /** T-020: the item was a note once; its note fields (tags, custom field values of notes) are kept, hidden. */
  hasHiddenNote: z.boolean(),
});
export type Meeting = z.infer<typeof Meeting>;

/** A decision recorded in a meeting. */
export const Decision = z.object({
  id: EntityId,
  meetingId: EntityId,
  text: z.string(),
  containerId: EntityId.nullable(),
  version: z.number().int().positive(),
  createdAt: z.string(),
  deletedAt: z.string().nullable(),
});
export type Decision = z.infer<typeof Decision>;

/** One topic on a meeting's agenda, with its outcome in that meeting (null: not ticked yet). */
export const AgendaItem = z.object({ topic: AgendaTopic, outcome: z.enum(AGENDA_OUTCOMES).nullable() });
export type AgendaItem = z.infer<typeof AgendaItem>;

/** A meeting in a list: without its notes, with the count of each outcome (the record per date of UC5). */
export const MeetingSummary = z.object({
  id: EntityId,
  seriesId: EntityId.nullable(),
  containerId: EntityId.nullable(),
  date: z.string(),
  title: z.string(),
  discussed: z.number().int().nonnegative(),
  carried: z.number().int().nonnegative(),
});
export type MeetingSummary = z.infer<typeof MeetingSummary>;

/** A series in the list of the Meetings screen: its queued topics and its newest meeting. */
export const SeriesSummary = MeetingSeries.extend({
  queuedTopics: z.number().int().nonnegative(),
  meetingCount: z.number().int().nonnegative(),
  latestMeeting: MeetingSummary.nullable(),
});
export type SeriesSummary = z.infer<typeof SeriesSummary>;

/** `GET /api/w/:id/meetings/series`: the live series, by name. */
export const SeriesListResponse = z.object({ series: z.array(SeriesSummary) });
export type SeriesListResponse = z.infer<typeof SeriesListResponse>;

/**
 * `GET /api/w/:id/meetings/series/:seriesId`: the series (also one in the trash), its backlog (the
 * queued live topics in manual order) and its live meetings, newest first.
 */
export const SeriesDetailResponse = z.object({ series: MeetingSeries, topics: z.array(AgendaTopic), meetings: z.array(MeetingSummary) });
export type SeriesDetailResponse = z.infer<typeof SeriesDetailResponse>;

export const SeriesResponse = z.object({ series: MeetingSeries });
export type SeriesResponse = z.infer<typeof SeriesResponse>;

export const TopicResponse = z.object({ topic: AgendaTopic });
export type TopicResponse = z.infer<typeof TopicResponse>;

export const MeetingResponse = z.object({ meeting: Meeting });
export type MeetingResponse = z.infer<typeof MeetingResponse>;

export const DecisionResponse = z.object({ decision: Decision });
export type DecisionResponse = z.infer<typeof DecisionResponse>;

/**
 * `GET /api/w/:id/meetings/meetings/:meetingId` (also one in the trash), and the answer of an outcome
 * tick. The agenda is in backlog order: the topics ticked in this meeting, and, when this is the
 * newest live meeting of its series (`latest`), every queued topic not ticked yet. Decisions oldest first.
 */
export const MeetingDetailResponse = z.object({
  meeting: Meeting,
  series: MeetingSeries.nullable(),
  latest: z.boolean(),
  agenda: z.array(AgendaItem),
  decisions: z.array(Decision),
});
export type MeetingDetailResponse = z.infer<typeof MeetingDetailResponse>;

/** `GET /api/w/:id/meetings/on/:date`: the live meetings held on a date (the journal page, UC14). */
export const MeetingsOnDateResponse = z.object({ meetings: z.array(MeetingSummary) });
export type MeetingsOnDateResponse = z.infer<typeof MeetingsOnDateResponse>;

const ExpectedVersion = z.number().int().positive();
const AfterId = EntityId.nullable().optional();

/** `POST /api/w/:id/meetings/series`. */
export const CreateSeriesRequest = z.strictObject({
  name: ItemName,
  cadence: Cadence.nullable().optional(),
  defaultAttendeeIds: AttendeeIds.optional(),
  defaultLocation: MeetingLocation.nullable().optional(),
});
export type CreateSeriesRequest = z.infer<typeof CreateSeriesRequest>;

/** `PATCH /api/w/:id/meetings/series/:seriesId`: name, cadence and default location (`null` clears them), default attendees. */
export const UpdateSeriesRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    name: ItemName.optional(),
    cadence: Cadence.nullable().optional(),
    defaultAttendeeIds: AttendeeIds.optional(),
    defaultLocation: MeetingLocation.nullable().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one value to change');
export type UpdateSeriesRequest = z.infer<typeof UpdateSeriesRequest>;

/** `DELETE …/series/:id`, `…/topics/:id`, `…/meetings/:id`, `…/decisions/:id`: to the trash, with what goes along. */
export const DeleteMeetingItemRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeleteMeetingItemRequest = z.infer<typeof DeleteMeetingItemRequest>;

/** `POST /api/w/:id/meetings/topics` ("add to next meeting", UC5): last in the backlog of the series. */
export const CreateTopicRequest = z.strictObject({
  seriesId: EntityId,
  text: TopicText,
  /** The project or area the topic is about. */
  containerId: EntityId.nullable().optional(),
});
export type CreateTopicRequest = z.infer<typeof CreateTopicRequest>;

/** `PATCH /api/w/:id/meetings/topics/:topicId`. */
export const UpdateTopicRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    text: TopicText.optional(),
    containerId: EntityId.nullable().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one value to change');
export type UpdateTopicRequest = z.infer<typeof UpdateTopicRequest>;

/** `POST /api/w/:id/meetings/topics/:topicId/move`: another place in the backlog (`afterId` null: first). */
export const MoveTopicRequest = z.strictObject({ expectedVersion: ExpectedVersion, afterId: AfterId });
export type MoveTopicRequest = z.infer<typeof MoveTopicRequest>;

/**
 * `POST /api/w/:id/meetings/meetings`: the next meeting of a series. Left out: the date is today in
 * the workspace time zone, the title the series' name, the attendees and the location the series' defaults (never the free-text attendees of an earlier meeting, T-066).
 * T-020 (spec UC31): without a series it is a single meeting with a title, linked to a project or
 * area (`containerId`) or standing alone in a folder (`folderId`, null: the top level).
 */
export const CreateMeetingRequest = z
  .strictObject({
    seriesId: EntityId.optional(),
    date: CalendarDateSchema.optional(),
    title: MeetingTitle.optional(),
    containerId: EntityId.nullable().optional(),
    folderId: EntityId.nullable().optional(),
  })
  .refine((r) => r.seriesId !== undefined || r.title !== undefined, 'a meeting without a series needs a title')
  .refine((r) => !(r.containerId && r.folderId), 'a meeting is linked to a project or area, or in a folder, not both');
export type CreateMeetingRequest = z.infer<typeof CreateMeetingRequest>;

/** `PATCH /api/w/:id/meetings/meetings/:meetingId`. `merge: true` is an autosave of the notes (UC23). */
export const UpdateMeetingRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    merge: z.boolean().optional(),
    title: MeetingTitle.optional(),
    date: CalendarDateSchema.optional(),
    containerId: EntityId.nullable().optional(),
    attendeeIds: AttendeeIds.optional(),
    guestNames: GuestNames.optional(),
    /** `null` clears it. */
    location: MeetingLocation.nullable().optional(),
    bodyMd: NoteBody.optional(),
    /** T-020: the folder of a standalone meeting (null: the top level). A linked meeting has no folder; unlinked, it goes to the folder of its project unless this names another. */
    folderId: EntityId.nullable().optional(),
  })
  .refine((r) => Object.keys(r).some((k) => !['expectedVersion', 'merge'].includes(k)), 'give at least one value to change')
  .refine((r) => !(r.containerId && r.folderId), 'a meeting is linked to a project or area, or in a folder, not both');
export type UpdateMeetingRequest = z.infer<typeof UpdateMeetingRequest>;

/**
 * `POST /api/w/:id/meetings/meetings/:meetingId/guest-to-person` ("Add to People", T-066): creates a
 * person with the name of a free-text attendee and puts them in its place, as one action (one undo).
 */
export const GuestToPersonRequest = z.strictObject({ expectedVersion: ExpectedVersion, name: GuestName });
export type GuestToPersonRequest = z.infer<typeof GuestToPersonRequest>;

/**
 * `PUT /api/w/:id/meetings/meetings/:meetingId/outcomes/:topicId` (UC5, spec § 6.1 `d` / `c`): the
 * topic was discussed, or carried over; `null` clears the tick. A discussed topic is closed; a
 * carried one stays queued for the next meeting. Answers the meeting's `MeetingDetailResponse`.
 */
export const SetOutcomeRequest = z.strictObject({ outcome: z.enum(AGENDA_OUTCOMES).nullable() });
export type SetOutcomeRequest = z.infer<typeof SetOutcomeRequest>;

/** `POST /api/w/:id/meetings/decisions`. Left out, `containerId` is the meeting's project or area. */
export const CreateDecisionRequest = z.strictObject({
  meetingId: EntityId,
  text: DecisionText,
  containerId: EntityId.nullable().optional(),
});
export type CreateDecisionRequest = z.infer<typeof CreateDecisionRequest>;

/** `PATCH /api/w/:id/meetings/decisions/:decisionId`. */
export const UpdateDecisionRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    text: DecisionText.optional(),
    containerId: EntityId.nullable().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one value to change');
export type UpdateDecisionRequest = z.infer<typeof UpdateDecisionRequest>;
