// Workspace database: the note ↔ meeting type switch (task T-020; spec UC31 "Changing type: note ↔
// meeting is a switch on the item. Body, attachments, links and version history are kept under the
// same ID. Meeting-only fields (attendees, series, agenda outcomes) are kept but hidden while the item
// is a note"; spec § 5 `Meeting` "Note ↔ meeting conversion keeps the id"). Immutable once released
// (AGENTS.md § 8).
//
// An item that has been switched has one row in `note` and one in `meeting`, with the same ID. One
// of the two is the item now; the other has `switched_away_at` set (the time of the switch) and keeps
// only the fields of its own type, hidden: the attendees, series and agenda outcomes of a meeting
// (the outcome and decision rows keep pointing at it), the tags and custom field values of a note.
// The shared fields (title, date, text, project or folder) live on the current row; the hidden row
// has no container, no folder and an empty text, so it is in no list, tree or link check. The CHECK
// constraints below hold that in the database itself; the invariant `note-meeting-switch` checks
// that each hidden row has a current twin.
//
// Only a note of type `note` switches (a log entry, reference note or journal page does not).
// `ALTER TABLE … ADD COLUMN` keeps every existing row as it is (the column is NULL: no item has been
// switched yet). The search triggers of both tables (migration 13) fire on the title, text and
// `deleted_at` only, so none is touched. The migration declares no change of existing content.
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 17,
  name: 'note-meeting-type-switch',
  statements: [
    `ALTER TABLE note ADD COLUMN switched_away_at TEXT CHECK (switched_away_at IS NULL OR (type = 'note' AND container_id IS NULL AND folder_id IS NULL AND body_md = ''))`,
    `ALTER TABLE meeting ADD COLUMN switched_away_at TEXT CHECK (switched_away_at IS NULL OR (container_id IS NULL AND folder_id IS NULL AND body_md = ''))`,
  ],
};
