// Workspace database: the workspace settings of spec § 3.1 and § 5 that the MVP needs (task
// T-007). Each is a new column of the single `workspace_settings` row with a default, so an
// existing row keeps its values and gets the defaults. `version`, `updated_at` and `updated_by`
// give the settings optimistic locking; the row stays exempt from the seven common columns
// (D-025). Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 3,
  name: 'workspace-settings',
  statements: [
    `ALTER TABLE workspace_settings ADD COLUMN accent_colour TEXT NOT NULL DEFAULT '#3b6ea5'
  CHECK (accent_colour GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]')`,
    'ALTER TABLE workspace_settings ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE workspace_settings ADD COLUMN archived_at TEXT',
    'ALTER TABLE workspace_settings ADD COLUMN capture_prefix TEXT',
    `ALTER TABLE workspace_settings ADD COLUMN enabled_features_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(enabled_features_json) AND json_type(enabled_features_json) = 'array')`,
    `ALTER TABLE workspace_settings ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'Europe/Helsinki'`,
    `ALTER TABLE workspace_settings ADD COLUMN currency TEXT NOT NULL DEFAULT 'EUR' CHECK (currency GLOB '[A-Z][A-Z][A-Z]')`,
    'ALTER TABLE workspace_settings ADD COLUMN vat_basis_points INTEGER NOT NULL DEFAULT 2550 CHECK (vat_basis_points BETWEEN 0 AND 10000)',
    'ALTER TABLE workspace_settings ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)',
    'ALTER TABLE workspace_settings ADD COLUMN updated_at TEXT',
    'ALTER TABLE workspace_settings ADD COLUMN updated_by TEXT',
  ],
};
