// Workspace database: the backup and export settings of spec § 3.1 ("Data, attachment, backup and
// export paths") and § 3.3 ("The Markdown/JSON export ... is a per-workspace switch") (task T-029).
// Three new columns of the single `workspace_settings` row: the backup target (null = the default
// folder of the install), the export folder, and the export switch (off). An existing row keeps its
// values and gets the defaults. Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 12,
  name: 'backup-and-export-settings',
  statements: [
    'ALTER TABLE workspace_settings ADD COLUMN backup_dir TEXT CHECK (backup_dir IS NULL OR length(backup_dir) BETWEEN 1 AND 1000)',
    'ALTER TABLE workspace_settings ADD COLUMN export_dir TEXT CHECK (export_dir IS NULL OR length(export_dir) BETWEEN 1 AND 1000)',
    'ALTER TABLE workspace_settings ADD COLUMN export_enabled INTEGER NOT NULL DEFAULT 0 CHECK (export_enabled IN (0, 1))',
  ],
};
