// Workspace database: tags, the links of tags to items, and saved views (task T-019; spec UC24,
// UC26, § 5 `Tag`, `TagLink`, `SavedView`). Immutable once released (AGENTS.md § 8).
//
// - `tag`: a free label of the workspace (UC24): a name (1-80 characters, no space at either end)
//   and a colour (`#rrggbb`, lower case, the light variant; the client derives the dark one like a
//   workspace accent). Two live tags never share a name, ignoring case: the API refuses it and the
//   invariant `tag-names` checks it (SQLite's `lower` and `NOCASE` know ASCII only, so no index).
// - `tag_link`: one tag on one item: a task, a note, or a project or area (`container`). Ideas and
//   issue items join with their tables. One row per tag and item (UNIQUE); removing a tag from an
//   item moves the row to the trash, and adding it again restores the row (like `pin`, D-030).
// - `saved_view`: a named setup of one screen (UC26): its filters, sort, grouping, columns and mode
//   as JSON (`definition_json`), who made it (`owner_user_id`, an instance user ID), whether it is
//   shared with the workspace, pinned to the sidebar or on the Overview, and its place among the
//   views (`rank`). A built-in view has a `builtin_key` and no name of its own until the user
//   renames it: its name is rendered in the viewer's language (spec § 6.2). At most one view per key.
//
// Every table is new, so the migration declares no change of existing content.
import type { Migration } from '../types.ts';

const COMMON = `id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT`;

export const migration: Migration = {
  version: 11,
  name: 'tags-and-saved-views',
  statements: [
    `CREATE TABLE tag (
  ${COMMON},
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND name = trim(name)),
  colour TEXT NOT NULL CHECK (length(colour) = 7 AND colour GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')
) STRICT`,
    `CREATE TABLE tag_link (
  ${COMMON},
  tag_id TEXT NOT NULL REFERENCES tag (id),
  entity TEXT NOT NULL CHECK (entity IN ('task', 'note', 'container')),
  entity_id TEXT NOT NULL,
  UNIQUE (tag_id, entity_id)
) STRICT`,
    'CREATE INDEX tag_link_entity ON tag_link (entity_id)',
    `CREATE TABLE saved_view (
  ${COMMON},
  name TEXT CHECK (name IS NULL OR (length(name) BETWEEN 1 AND 80 AND name = trim(name))),
  screen TEXT NOT NULL CHECK (screen IN ('tasks', 'calendar', 'time-journal', 'issue-list', 'people')),
  owner_user_id TEXT NOT NULL,
  shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  on_overview INTEGER NOT NULL DEFAULT 0 CHECK (on_overview IN (0, 1)),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128),
  definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
  builtin_key TEXT CHECK (builtin_key IS NULL OR builtin_key IN ('my-tasks', 'waiting', 'overdue', 'inbox', 'this-week')),
  CHECK (builtin_key IS NOT NULL OR name IS NOT NULL)
) STRICT`,
    'CREATE UNIQUE INDEX saved_view_builtin ON saved_view (builtin_key) WHERE builtin_key IS NOT NULL',
    'CREATE INDEX saved_view_owner ON saved_view (owner_user_id)',
  ],
};
