// Workspace database: free-text attendees and the location of a meeting (task T-066, `D-100`, `D-101`;
// spec UC5, UC13, § 5 `Meeting`, `MeetingSeries`). Immutable once released (AGENTS.md § 8).
//
// - `meeting.guest_names_json`: the attendees who are not in People, a JSON array of names. They
//   belong to this one meeting. `attendee_ids_json` stays a list of person IDs only.
// - `meeting.location`: one line of free text, NULL for none; not a site or location of UC32.
// - `meeting_series.default_location`: copied to each new meeting of the series.
//
// `ALTER TABLE … ADD COLUMN` keeps every existing row as it is: no free-text attendee, no location.
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 18,
  name: 'meeting-guests-and-location',
  statements: [
    `ALTER TABLE meeting ADD COLUMN guest_names_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(guest_names_json) AND json_type(guest_names_json) = 'array')`,
    'ALTER TABLE meeting ADD COLUMN location TEXT CHECK (location IS NULL OR length(location) BETWEEN 1 AND 200)',
    'ALTER TABLE meeting_series ADD COLUMN default_location TEXT CHECK (default_location IS NULL OR length(default_location) BETWEEN 1 AND 200)',
  ],
};
