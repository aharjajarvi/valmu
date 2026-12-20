// Workspace database: meeting series, meetings, the agenda backlog, the outcome of a topic in each
// meeting, and decisions (task T-017; spec UC5, § 5 `Meeting`, `MeetingSeries`, `AgendaTopic`,
// `AgendaTopicOutcome`, `Decision`). Immutable once released (AGENTS.md § 8).
//
// - `meeting_series`: a recurring meeting (UC5 "Meeting series with an agenda backlog"): its name,
//   an optional cadence in words, and its default attendees as a JSON array of person IDs.
// - `meeting`: one held meeting, dated, with a title, the notes (`body_md`, Markdown like a note's)
//   and its attendees as a JSON array of person IDs. `series_id` is its series; `container_id` the
//   project or area it is linked to (its action items become tasks there); `folder_id` the folder of
//   a standalone meeting (spec UC31, `T-020` uses it). A meeting is never in a container and a folder
//   at once (the rule of `note`).
// - `agenda_topic`: a topic queued in a series' backlog between meetings (`state` `queued`) until it
//   is discussed (`closed`); `rank` is the manual order of the backlog (UC25 "Agenda topics in a
//   meeting backlog are ordered the same way"); `container_id` the project or area it is about.
// - `agenda_topic_outcome`: one row per meeting a topic was on (spec § 5): `discussed` or `carried`.
//   One row per topic and meeting (UNIQUE); clearing a tick moves the row to the trash, and ticking
//   again restores it.
// - `decision`: a decision recorded in a meeting, optionally about a project or area.
// - `link` is rebuilt (SQLite table-rebuild procedure) so that a meeting's notes can hold entity links
//   like a note's and a task's text: `from_entity` also accepts `meeting`. Every row is copied as it
//   is, so the migration declares no change.
//
// Every table is new or keeps its rows, so the migration declares no change of existing content.
import type { Migration } from '../types.ts';

const COMMON = `id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT`;

export const migration: Migration = {
  version: 9,
  name: 'meetings-and-agenda',
  statements: [
    `CREATE TABLE meeting_series (
  ${COMMON},
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  cadence TEXT CHECK (cadence IS NULL OR length(cadence) BETWEEN 1 AND 200),
  default_attendee_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(default_attendee_ids_json) AND json_type(default_attendee_ids_json) = 'array')
) STRICT`,
    `CREATE TABLE meeting (
  ${COMMON},
  series_id TEXT REFERENCES meeting_series (id),
  container_id TEXT REFERENCES container (id),
  folder_id TEXT REFERENCES folder (id),
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  body_md TEXT NOT NULL CHECK (length(body_md) <= 1000000),
  attendee_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attendee_ids_json) AND json_type(attendee_ids_json) = 'array'),
  CHECK (container_id IS NULL OR folder_id IS NULL)
) STRICT`,
    'CREATE INDEX meeting_series_date ON meeting (series_id, date)',
    'CREATE INDEX meeting_container ON meeting (container_id)',
    'CREATE INDEX meeting_folder ON meeting (folder_id)',
    'CREATE INDEX meeting_date ON meeting (date)',
    `CREATE TABLE agenda_topic (
  ${COMMON},
  series_id TEXT NOT NULL REFERENCES meeting_series (id),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 500),
  container_id TEXT REFERENCES container (id),
  state TEXT NOT NULL CHECK (state IN ('queued', 'closed')),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128)
) STRICT`,
    'CREATE INDEX agenda_topic_series ON agenda_topic (series_id, state)',
    'CREATE INDEX agenda_topic_container ON agenda_topic (container_id)',
    `CREATE TABLE agenda_topic_outcome (
  ${COMMON},
  topic_id TEXT NOT NULL REFERENCES agenda_topic (id),
  meeting_id TEXT NOT NULL REFERENCES meeting (id),
  outcome TEXT NOT NULL CHECK (outcome IN ('discussed', 'carried')),
  UNIQUE (topic_id, meeting_id)
) STRICT`,
    'CREATE INDEX agenda_topic_outcome_meeting ON agenda_topic_outcome (meeting_id)',
    `CREATE TABLE decision (
  ${COMMON},
  meeting_id TEXT NOT NULL REFERENCES meeting (id),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 1000),
  container_id TEXT REFERENCES container (id)
) STRICT`,
    'CREATE INDEX decision_meeting ON decision (meeting_id)',
    'CREATE INDEX decision_container ON decision (container_id)',
    `CREATE TABLE link_new (
  ${COMMON},
  from_entity TEXT NOT NULL CHECK (from_entity IN ('note', 'task', 'meeting')),
  from_id TEXT NOT NULL,
  to_entity TEXT NOT NULL CHECK (to_entity IN ('container', 'task', 'note', 'person', 'organization')),
  to_id TEXT NOT NULL,
  UNIQUE (from_id, to_id)
) STRICT`,
    `INSERT INTO link_new (id, created_at, created_by, updated_at, updated_by, version, deleted_at, from_entity, from_id, to_entity, to_id)
SELECT id, created_at, created_by, updated_at, updated_by, version, deleted_at, from_entity, from_id, to_entity, to_id
FROM link`,
    'DROP TABLE link',
    'ALTER TABLE link_new RENAME TO link',
    'CREATE INDEX link_to ON link (to_id)',
  ],
};
