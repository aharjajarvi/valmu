// Workspace database: tasks (task T-011; spec § 5 `Task`, UC25). Immutable once released
// (AGENTS.md § 8).
//
// - `container_id` is NOT NULL and a foreign key to `container (id)`: no task can exist without a
//   project, an area or the Inbox (spec § 5 "no orphans is a database constraint").
// - `parent_task_id`: subtasks one level deep (UC25). The database refuses a task as its own
//   parent; the invariant `subtasks` checks the rest (same container, the parent is not a subtask).
// - `rank`: the manual order among the siblings (`rankBetween` of `@valmu/schema`).
// - `done_at` is set exactly while the status is `done`.
// The columns of spec § 5 that later tasks need (section, owner, due time, site, presence, asset,
// recurrence) are added by those tasks. A new table changes no existing content.
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 5,
  name: 'tasks',
  statements: [
    `CREATE TABLE task (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  container_id TEXT NOT NULL REFERENCES container (id),
  parent_task_id TEXT REFERENCES task (id) CHECK (parent_task_id IS NULL OR parent_task_id <> id),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  body_md TEXT CHECK (body_md IS NULL OR length(body_md) <= 1000000),
  status TEXT NOT NULL CHECK (status IN ('todo', 'doing', 'waiting', 'done', 'dropped')),
  priority INTEGER CHECK (priority IS NULL OR priority IN (1, 2, 3)),
  due_date TEXT CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  start_date TEXT CHECK (start_date IS NULL OR start_date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'),
  done_at TEXT CHECK ((status = 'done') = (done_at IS NOT NULL)),
  source_ref TEXT CHECK (source_ref IS NULL OR length(source_ref) BETWEEN 1 AND 200)
) STRICT`,
    'CREATE INDEX task_container ON task (container_id)',
    'CREATE INDEX task_parent ON task (parent_task_id)',
  ],
};
