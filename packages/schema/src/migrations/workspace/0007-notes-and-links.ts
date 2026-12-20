// Workspace database: notes, log entries, reference notes and journal pages, and the links between
// items (task T-015; spec § 5 `Note`, `Link`, § 9, UC2, UC12, UC14, UC17). Immutable once released
// (AGENTS.md § 8).
//
// - `note`: `type` is `note`, `log`, `reference` or `journal`. A note, log entry or reference note
//   belongs to a project, an area or the Inbox (`container_id`); a log entry always has a container
//   and a date; a journal page belongs to a date only (spec § 5 "journal pages belong to a date"),
//   one live page per date, without a title. `folder_id` is the folder of a standalone note
//   (spec UC31; `T-020` uses it); a note is never in a container and a folder at once. `body_md` is
//   the stored Markdown, at most 1 000 000 characters like a task's text.
// - `link`: one row per item that a note or a task links to or mentions in its Markdown
//   (`[[type:id|…]]`, `@[person:id|…]`, spec § 9): `from_entity`/`from_id` the note or task,
//   `to_entity`/`to_id` the target table and row. The rows are what back-links read; they are
//   resolved by ID, so they survive renames. The invariants `entity-links` and `link-rows` keep them
//   equal to the Markdown, since SQLite cannot check a reference into one of several tables.
//
// Both tables are new, so the migration declares no change of existing content.
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 7,
  name: 'notes-and-links',
  statements: [
    `CREATE TABLE note (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  container_id TEXT REFERENCES container (id),
  folder_id TEXT REFERENCES folder (id),
  type TEXT NOT NULL CHECK (type IN ('note', 'log', 'reference', 'journal')),
  date TEXT CHECK (date IS NULL OR date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  title TEXT CHECK (title IS NULL OR length(title) BETWEEN 1 AND 500),
  body_md TEXT NOT NULL CHECK (length(body_md) <= 1000000),
  CHECK (container_id IS NULL OR folder_id IS NULL),
  CHECK (type <> 'log' OR (container_id IS NOT NULL AND date IS NOT NULL)),
  CHECK (type <> 'journal' OR (container_id IS NULL AND folder_id IS NULL AND date IS NOT NULL AND title IS NULL))
) STRICT`,
    'CREATE INDEX note_container ON note (container_id, type, date)',
    'CREATE INDEX note_folder ON note (folder_id)',
    "CREATE UNIQUE INDEX note_journal_date ON note (date) WHERE type = 'journal' AND deleted_at IS NULL",
    `CREATE TABLE link (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  from_entity TEXT NOT NULL CHECK (from_entity IN ('note', 'task')),
  from_id TEXT NOT NULL,
  to_entity TEXT NOT NULL CHECK (to_entity IN ('container', 'task', 'note', 'person', 'organization')),
  to_id TEXT NOT NULL,
  UNIQUE (from_id, to_id)
) STRICT`,
    'CREATE INDEX link_to ON link (to_id)',
  ],
};
