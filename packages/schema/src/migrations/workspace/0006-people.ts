// Workspace database: people and organizations, the owner of a task and who a waiting task waits on
// (task T-014; spec UC13, § 5 `Organization ─< Person`, `Task.owner_person_id`, `WaitingOn`).
// Immutable once released (AGENTS.md § 8).
//
// - `organization`: a supplier, a contractor or an internal team (UC13); `kind` is optional.
// - `person`: name, organization, role, phone, email, notes (UC13). `user_id` links the person to
//   an instance user (spec § 3.1: "Person.user_id"); "me" is the person whose `user_id` is the
//   current user, so no two people share one user. SQLite cannot check a user ID across files; the
//   invariant `user-references` does.
// - `task` is rebuilt (SQLite table-rebuild procedure) to add four columns with rules that an
//   `ALTER TABLE ADD COLUMN` cannot check against the existing rows:
//   `owner_person_id` (FK `person`), and the `WaitingOn` of spec § 5 as `waiting_person_id` (FK
//   `person`) or `waiting_organization_id` (FK `organization`), and `waiting_since` (UTC
//   timestamp), set exactly while the status is `waiting`. A task waits on at most one of them.
//   An existing `waiting` task gets `waiting_since` = its `updated_at`, the last moment it changed.
//   Every existing column keeps its values; the new columns are not compared by the verification,
//   so the migration declares no change.
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 6,
  name: 'people',
  statements: [
    `CREATE TABLE organization (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind TEXT CHECK (kind IS NULL OR kind IN ('supplier', 'contractor', 'internal-team'))
) STRICT`,
    `CREATE TABLE person (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  organization_id TEXT REFERENCES organization (id),
  role TEXT CHECK (role IS NULL OR length(role) BETWEEN 1 AND 200),
  phone TEXT CHECK (phone IS NULL OR length(phone) BETWEEN 1 AND 50),
  email TEXT CHECK (email IS NULL OR length(email) BETWEEN 3 AND 254),
  notes TEXT CHECK (notes IS NULL OR length(notes) <= 100000),
  user_id TEXT CHECK (user_id IS NULL OR length(user_id) BETWEEN 1 AND 64)
) STRICT`,
    'CREATE INDEX person_organization ON person (organization_id)',
    'CREATE UNIQUE INDEX person_user ON person (user_id)',
    `CREATE TABLE task_new (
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
  source_ref TEXT CHECK (source_ref IS NULL OR length(source_ref) BETWEEN 1 AND 200),
  owner_person_id TEXT REFERENCES person (id),
  waiting_person_id TEXT REFERENCES person (id),
  waiting_organization_id TEXT REFERENCES organization (id),
  waiting_since TEXT CHECK ((status = 'waiting') = (waiting_since IS NOT NULL)),
  CHECK (waiting_person_id IS NULL OR waiting_organization_id IS NULL),
  CHECK (status = 'waiting' OR (waiting_person_id IS NULL AND waiting_organization_id IS NULL))
) STRICT`,
    `INSERT INTO task_new (id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, parent_task_id, rank, title, body_md, status, priority, due_date, start_date, done_at, source_ref, owner_person_id, waiting_person_id, waiting_organization_id, waiting_since)
SELECT id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, parent_task_id, rank, title, body_md, status, priority, due_date, start_date, done_at, source_ref, NULL, NULL, NULL, CASE WHEN status = 'waiting' THEN updated_at END
FROM task`,
    'DROP TABLE task',
    'ALTER TABLE task_new RENAME TO task',
    'CREATE INDEX task_container ON task (container_id)',
    'CREATE INDEX task_parent ON task (parent_task_id)',
    'CREATE INDEX task_owner ON task (owner_person_id)',
    'CREATE INDEX task_waiting_person ON task (waiting_person_id)',
    'CREATE INDEX task_waiting_organization ON task (waiting_organization_id)',
  ],
};
