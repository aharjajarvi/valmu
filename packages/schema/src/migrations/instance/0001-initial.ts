// Instance database, first schema (spec § 3.1): the workspace registry, users and memberships.
// Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 1,
  name: 'initial',
  statements: [
    `CREATE TABLE user (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT`,
    `CREATE TABLE workspace (
  id TEXT PRIMARY KEY NOT NULL,
  dir TEXT NOT NULL UNIQUE,
  registered_at TEXT NOT NULL
) STRICT`,
    `CREATE TABLE membership (
  user_id TEXT NOT NULL REFERENCES user (id),
  workspace_id TEXT NOT NULL REFERENCES workspace (id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  PRIMARY KEY (user_id, workspace_id)
) STRICT`,
    'CREATE INDEX membership_workspace ON membership (workspace_id)',
  ],
};
