// Workspace database: the thresholds of the rules engine (spec § 3.1 "Priority-1 limit, attention
// thresholds"; § 7) (task T-021). Five new columns of the single `workspace_settings` row, each with
// the default of spec § 7 and its range: the priority-1 limit (3), the age of a waiting task to nudge
// (14 days), the age of a stale task (30 days), the days of "due soon" in Next 5 (7) and the length of
// the sidebar "Needs attention" list (6). An existing row keeps its values and gets the defaults.
// `workspace_settings` is not a table of the full-text index, so no search trigger is touched.
// Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 14,
  name: 'attention-settings',
  statements: [
    'ALTER TABLE workspace_settings ADD COLUMN priority_one_limit INTEGER NOT NULL DEFAULT 3 CHECK (priority_one_limit BETWEEN 1 AND 99)',
    'ALTER TABLE workspace_settings ADD COLUMN waiting_nudge_days INTEGER NOT NULL DEFAULT 14 CHECK (waiting_nudge_days BETWEEN 1 AND 365)',
    'ALTER TABLE workspace_settings ADD COLUMN stale_days INTEGER NOT NULL DEFAULT 30 CHECK (stale_days BETWEEN 1 AND 3650)',
    'ALTER TABLE workspace_settings ADD COLUMN due_soon_days INTEGER NOT NULL DEFAULT 7 CHECK (due_soon_days BETWEEN 1 AND 365)',
    'ALTER TABLE workspace_settings ADD COLUMN attention_list_size INTEGER NOT NULL DEFAULT 6 CHECK (attention_list_size BETWEEN 1 AND 50)',
  ],
};
