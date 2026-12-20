// Workspace database: the entity base (task T-006, spec § 5). `container` holds one row per
// project and area plus the Inbox; `audit_log` holds one row per version of every item (UC23).
// Both have the seven common columns of spec § 5 (packages/schema/src/columns.ts).
// Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 2,
  name: 'entity-base',
  statements: [
    `CREATE TABLE container (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('project', 'area', 'inbox'))
) STRICT`,
    `CREATE UNIQUE INDEX container_one_inbox ON container (kind) WHERE kind = 'inbox'`,
    `CREATE TABLE audit_log (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  container_id TEXT,
  version_no INTEGER NOT NULL CHECK (version_no >= 1),
  user_id TEXT NOT NULL,
  token_id TEXT,
  started_at TEXT NOT NULL,
  at TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'delete', 'restore', 'purge')),
  changes_json TEXT NOT NULL CHECK (json_valid(changes_json) AND json_type(changes_json) = 'object'),
  summary_code TEXT NOT NULL,
  UNIQUE (entity, entity_id, version_no)
) STRICT`,
    'CREATE INDEX audit_log_container_at ON audit_log (container_id, at)',
    'CREATE INDEX audit_log_at ON audit_log (at)',
  ],
};
