// Workspace database: task dependencies and recurring task templates (task T-022; spec § 7, UC11,
// § 5 `TaskDependency`, `RecurringTemplate`, `Task.recurring_template_id`). Immutable once released
// (AGENTS.md § 8).
//
// - `task_dependency`: `blocker_task_id` blocks `task_id` (spec § 5 "task_id → blocks → task_id").
//   One row per pair (UNIQUE): removing a blocker moves the row to the trash, and adding it again
//   restores it (like `tag_link`). A task never blocks itself (CHECK); no cycle among the live rows
//   (invariant `task-dependencies`).
// - `recurring_template`: a project's or an area's template (spec UC11): the title, Markdown text,
//   owner and instruction note that each occurrence gets, and its rule: `rrule` (an RFC 5545 RRULE
//   value of the subset of packages/schema/src/core/recurrence.ts), `starts_on` (the DTSTART date),
//   `skip_holidays` (0 or 1: Finnish days off are not dates of the rule), `time_of_day` (`HH:MM` in
//   the workspace time zone, or none) and `lead_days` (an occurrence is created this many days
//   before its date, 0-365). `generate_from` is the first date the generator creates an occurrence
//   for: the later of `starts_on` and the day the rule was set, so a new or changed rule never
//   creates occurrences in the past; occurrences missed while the server was stopped are made up.
// - `task` gets `recurring_template_id` (FK `recurring_template`) and `occurrence_date`: the
//   occurrence an ordinary task was created for. The unique index `task_occurrence` makes each
//   occurrence of a template exist at most once, in the trash or not (T-022 C4 "exactly once").
//   `ALTER TABLE … ADD COLUMN` keeps every existing row as it is (both columns NULL). The search
//   triggers of `task` (migration 13) fire on its title, text and `deleted_at` only, so none is touched.
//
// The two new tables are new and empty, and the new task columns are NULL on every existing row, so
// the migration declares no change of existing content.
import type { Migration } from '../types.ts';

const COMMON = `id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT`;

const DATE = "GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'";

export const migration: Migration = {
  version: 16,
  name: 'task-dependencies-and-recurring-tasks',
  statements: [
    `CREATE TABLE task_dependency (
  ${COMMON},
  task_id TEXT NOT NULL REFERENCES task (id),
  blocker_task_id TEXT NOT NULL REFERENCES task (id),
  CHECK (task_id <> blocker_task_id),
  UNIQUE (task_id, blocker_task_id)
) STRICT`,
    'CREATE INDEX task_dependency_blocker ON task_dependency (blocker_task_id)',
    `CREATE TABLE recurring_template (
  ${COMMON},
  container_id TEXT NOT NULL REFERENCES container (id),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  body_md TEXT CHECK (body_md IS NULL OR length(body_md) <= 1000000),
  rrule TEXT NOT NULL CHECK (length(rrule) BETWEEN 1 AND 500),
  starts_on TEXT NOT NULL CHECK (starts_on ${DATE}),
  skip_holidays INTEGER NOT NULL DEFAULT 0 CHECK (skip_holidays IN (0, 1)),
  time_of_day TEXT CHECK (time_of_day IS NULL OR time_of_day GLOB '[0-2][0-9]:[0-5][0-9]'),
  lead_days INTEGER NOT NULL CHECK (lead_days BETWEEN 0 AND 365),
  generate_from TEXT NOT NULL CHECK (generate_from ${DATE} AND generate_from >= starts_on),
  owner_person_id TEXT REFERENCES person (id),
  instruction_note_id TEXT REFERENCES note (id)
) STRICT`,
    'CREATE INDEX recurring_template_container ON recurring_template (container_id)',
    'ALTER TABLE task ADD COLUMN recurring_template_id TEXT REFERENCES recurring_template (id)',
    `ALTER TABLE task ADD COLUMN occurrence_date TEXT CHECK (occurrence_date IS NULL OR (recurring_template_id IS NOT NULL AND occurrence_date ${DATE}))`,
    'CREATE UNIQUE INDEX task_occurrence ON task (recurring_template_id, occurrence_date)',
  ],
};
