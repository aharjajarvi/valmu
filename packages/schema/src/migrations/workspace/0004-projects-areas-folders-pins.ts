// Workspace database: projects, areas, the Inbox, folders and pins (task T-010; spec UC30, UC11,
// UC15, § 5). Immutable once released (AGENTS.md § 8).
//
// - `folder`: the folder tree (any depth) that organises projects and areas in the sidebar.
// - `container` gets the columns of a project and an area. One row is one item: changing project ↔
//   area changes `kind` and keeps the row, its ID and everything linked to it (spec UC30). The
//   project-only `status` is kept, and hidden, while the item is an area.
// - `pin`: one user's pinned projects and areas (spec UC30 "per user").
// - The Inbox: every workspace that has its settings row and no Inbox gets one, with its create
//   row in the audit log, so the invariant `one-inbox` ("exactly one") holds on upgraded files too
//   (D-025). A new workspace file has no settings row while its migrations run; the server creates
//   its Inbox together with the settings row (apps/server/src/workspaces/service.ts).
//
// The Inbox ID is deterministic, so that the same file always upgrades to the same content: the
// ULID time part of the workspace's `created_at`, then the random part of the workspace ID (or 16
// zeros when the workspace ID is not a ULID). Its audit-log row ID is the same characters with the
// random part rotated by one.
import type { Migration } from '../types.ts';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** SQL for the 10-character ULID time part of the integer expression `ms` (milliseconds). */
function ulidTimeSql(ms: string): string {
  const parts: string[] = [];
  for (let shift = 45; shift >= 0; shift -= 5) parts.push(`substr('${CROCKFORD}', ((${ms} >> ${shift}) & 31) + 1, 1)`);
  return parts.join(' || ');
}

const MS = "CAST(strftime('%s', created_at) AS INTEGER) * 1000 + CAST(substr(created_at, 21, 3) AS INTEGER)";

/** `changes_json` of the Inbox's create row: every column of `container` other than the seven common ones. */
const INBOX_CHANGES =
  '{"capture_code":{"old":null,"new":null},"folder_id":{"old":null,"new":null},"kind":{"old":null,"new":"inbox"},"name":{"old":null,"new":null},"rank":{"old":null,"new":null},"review_date":{"old":null,"new":null},"status":{"old":null,"new":null},"status_line":{"old":null,"new":null}}';

export const migration: Migration = {
  version: 4,
  name: 'projects-areas-folders-pins',
  statements: [
    `CREATE TABLE folder (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  parent_folder_id TEXT REFERENCES folder (id) CHECK (parent_folder_id IS NULL OR parent_folder_id <> id),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128)
) STRICT`,
    'CREATE INDEX folder_parent ON folder (parent_folder_id)',
    `ALTER TABLE container ADD COLUMN name TEXT
  CHECK (CASE WHEN kind = 'inbox' THEN name IS NULL AND deleted_at IS NULL ELSE name IS NULL OR length(name) BETWEEN 1 AND 200 END)`,
    `ALTER TABLE container ADD COLUMN folder_id TEXT REFERENCES folder (id) CHECK (folder_id IS NULL OR kind <> 'inbox')`,
    'ALTER TABLE container ADD COLUMN rank TEXT CHECK (rank IS NULL OR length(rank) BETWEEN 1 AND 128)',
    `ALTER TABLE container ADD COLUMN capture_code TEXT CHECK (capture_code IS NULL OR (kind <> 'inbox' AND length(capture_code) BETWEEN 1 AND 12))`,
    `ALTER TABLE container ADD COLUMN status TEXT CHECK (status IS NULL OR status IN ('next', 'active', 'waiting', 'done', 'dropped'))`,
    'ALTER TABLE container ADD COLUMN status_line TEXT CHECK (status_line IS NULL OR length(status_line) <= 1000)',
    `ALTER TABLE container ADD COLUMN review_date TEXT CHECK (review_date IS NULL OR review_date GLOB '[0-9][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]')`,
    'CREATE UNIQUE INDEX container_capture_code ON container (capture_code)',
    'CREATE INDEX container_folder ON container (folder_id)',
    `CREATE TABLE pin (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT,
  user_id TEXT NOT NULL,
  container_id TEXT NOT NULL REFERENCES container (id),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128),
  UNIQUE (user_id, container_id)
) STRICT`,
    `INSERT INTO container (id, created_at, created_by, updated_at, updated_by, version, deleted_at, kind)
SELECT time_part || random_part, created_at, created_by, created_at, created_by, 1, NULL, 'inbox'
FROM (
  SELECT created_at, created_by,
    ${ulidTimeSql('ms')} AS time_part,
    CASE WHEN length(workspace_id) = 26 AND workspace_id NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'
      THEN substr(workspace_id, 11, 16) ELSE '0000000000000000' END AS random_part
  FROM (SELECT created_at, created_by, workspace_id, ${MS} AS ms FROM workspace_settings)
)
WHERE NOT EXISTS (SELECT 1 FROM container WHERE kind = 'inbox')`,
    `INSERT INTO audit_log (id, created_at, created_by, updated_at, updated_by, version, deleted_at, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
SELECT substr(c.id, 1, 10) || substr(c.id, 12, 15) || substr(c.id, 11, 1), c.created_at, c.created_by, c.created_at, c.created_by, 1, NULL,
  'container', c.id, c.id, 1, c.created_by, NULL, c.created_at, c.created_at, 'create', '${INBOX_CHANGES}', 'create'
FROM container c
WHERE c.kind = 'inbox' AND NOT EXISTS (SELECT 1 FROM audit_log a WHERE a.entity = 'container' AND a.entity_id = c.id)`,
  ],
  changes: { container: { rows: true }, audit_log: { rows: true } },
};
