// Workspace database: sites and their locations, the site of a task, "needs presence at site", and
// the default site of a project (task T-013; spec UC6, UC32, § 5 `Site ─< Location`,
// `Task.site_id`, `Task.needs_presence`, `Project.site_id`). Immutable once released (AGENTS.md § 8).
//
// - `site`: name, an optional capture code (1-12 characters, stored lower case, unique among the
//   sites of the workspace, the trash included, like the codes of projects and areas), `rank` (the
//   manual order of Settings → Sites) and `archived_at` (an archived site is hidden from pickers and
//   capture and stays on the tasks that have it, UC32).
// - `location`: a department or hall of one site (UC32 "Locations under a site"), with its rank and
//   `archived_at`. No other table points to it yet: assets, investment lines and ideas arrive later.
// - `task` is rebuilt (SQLite table-rebuild procedure, as in migration 6) to add `site_id` (FK
//   `site`; at most one site per task, spec UC32 "a task has exactly one") and `needs_presence`
//   (0 or 1, default 0). Every existing column keeps its values; the new columns are not compared
//   by the verification, so the migration declares no change.
// - `container` gets `site_id`: the default site of a project's new tasks (spec § 5 Project
//   `site_id?`). The Inbox never has one (CHECK).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 8,
  name: 'sites-and-locations',
  statements: [
    `CREATE TABLE site (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  capture_code TEXT CHECK (capture_code IS NULL OR length(capture_code) BETWEEN 1 AND 12),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128),
  archived_at TEXT
) STRICT`,
    'CREATE UNIQUE INDEX site_capture_code ON site (capture_code)',
    `CREATE TABLE location (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  site_id TEXT NOT NULL REFERENCES site (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128),
  archived_at TEXT
) STRICT`,
    'CREATE INDEX location_site ON location (site_id)',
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
  site_id TEXT REFERENCES site (id),
  needs_presence INTEGER NOT NULL DEFAULT 0 CHECK (needs_presence IN (0, 1)),
  CHECK (waiting_person_id IS NULL OR waiting_organization_id IS NULL),
  CHECK (status = 'waiting' OR (waiting_person_id IS NULL AND waiting_organization_id IS NULL))
) STRICT`,
    `INSERT INTO task_new (id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, parent_task_id, rank, title, body_md, status, priority, due_date, start_date, done_at, source_ref, owner_person_id, waiting_person_id, waiting_organization_id, waiting_since, site_id, needs_presence)
SELECT id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, parent_task_id, rank, title, body_md, status, priority, due_date, start_date, done_at, source_ref, owner_person_id, waiting_person_id, waiting_organization_id, waiting_since, NULL, 0
FROM task`,
    'DROP TABLE task',
    'ALTER TABLE task_new RENAME TO task',
    'CREATE INDEX task_container ON task (container_id)',
    'CREATE INDEX task_parent ON task (parent_task_id)',
    'CREATE INDEX task_owner ON task (owner_person_id)',
    'CREATE INDEX task_waiting_person ON task (waiting_person_id)',
    'CREATE INDEX task_waiting_organization ON task (waiting_organization_id)',
    'CREATE INDEX task_site ON task (site_id)',
    `ALTER TABLE container ADD COLUMN site_id TEXT REFERENCES site (id) CHECK (site_id IS NULL OR kind <> 'inbox')`,
    'CREATE INDEX container_site ON container (site_id)',
  ],
};
