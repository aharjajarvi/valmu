// Workspace database: attachments (task T-016; spec § 3, § 3.2, § 5 `Attachment`, UC2). Immutable
// once released (AGENTS.md § 8).
//
// - `attachment`: a file kept as part of an item's content. Its owner is a project, an area or the
//   Inbox (`container`), a note (a log entry and a journal page are notes), a task or a meeting.
//   `filename` is the safe display name; the name the user gave never becomes a path. `mime` comes
//   from the server's fixed table and the file's first bytes, never from the client.
//   - `storage = 'copy'`: the file is in the attachment folder of the workspace, named by its
//     `sha256` (lower-case hex), so one file is stored once however often it is attached.
//     `file_root` and `path` are empty.
//   - `storage = 'reference'`: the file stays where it is (for example in OneDrive). `file_root` is
//     the name of a file root and `path` the path inside it, with `/` between its parts; the root's
//     location is a per-machine setting of the instance database (`file_root`). `sha256` is empty;
//     `size` is the size when it was attached.
//
// Every table is new, so the migration declares no change of existing content.
import type { Migration } from '../types.ts';

const COMMON = `id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT`;

export const migration: Migration = {
  version: 10,
  name: 'attachments',
  statements: [
    `CREATE TABLE attachment (
  ${COMMON},
  owner_entity TEXT NOT NULL CHECK (owner_entity IN ('container', 'note', 'task', 'meeting')),
  owner_id TEXT NOT NULL,
  filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  mime TEXT NOT NULL CHECK (length(mime) BETWEEN 1 AND 100),
  size INTEGER NOT NULL CHECK (size >= 0),
  sha256 TEXT CHECK (sha256 IS NULL OR (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*')),
  storage TEXT NOT NULL CHECK (storage IN ('copy', 'reference')),
  file_root TEXT CHECK (file_root IS NULL OR (length(file_root) BETWEEN 1 AND 40 AND file_root NOT GLOB '*[^a-z0-9_-]*')),
  path TEXT CHECK (path IS NULL OR length(path) BETWEEN 1 AND 1000),
  CHECK (
    (storage = 'copy' AND sha256 IS NOT NULL AND file_root IS NULL AND path IS NULL)
    OR (storage = 'reference' AND sha256 IS NULL AND file_root IS NOT NULL AND path IS NOT NULL)
  )
) STRICT`,
    'CREATE INDEX attachment_owner ON attachment (owner_id)',
    'CREATE INDEX attachment_sha256 ON attachment (sha256)',
  ],
};
