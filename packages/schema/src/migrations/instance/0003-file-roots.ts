// Instance database: the named file roots of each workspace on this machine (task T-016; spec § 3.1
// "per-machine settings: file roots", § 3.2 "Attachments stored by reference keep a named root (e.g.
// `onedrive`) plus a relative path; the root's actual location is set per machine", § 5 `Workspace`
// `file_roots (name → path, per machine)`). A workspace file moved to another machine keeps its
// references; only these rows differ. `path` is absolute, or relative to the data directory.
// Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 3,
  name: 'file-roots',
  statements: [
    `CREATE TABLE file_root (
  workspace_id TEXT NOT NULL REFERENCES workspace (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40 AND name NOT GLOB '*[^a-z0-9_-]*'),
  path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 1000),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, name)
) STRICT`,
  ],
};
