// Workspace database, first schema (spec § 3.1): the workspace's own settings, a single row.
// Feature tasks add the settings columns and the content tables in later migrations.
// Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 1,
  name: 'initial',
  statements: [
    `CREATE TABLE workspace_settings (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
) STRICT`,
  ],
};
