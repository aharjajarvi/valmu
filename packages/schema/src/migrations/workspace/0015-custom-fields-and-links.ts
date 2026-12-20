// Workspace database: custom fields, their values and the links of items (task T-023; spec UC33,
// § 5 `CustomField`, `CustomFieldValue`, `ResourceLink`). Immutable once released (AGENTS.md § 8).
//
// - `custom_field`: a free-text field the workspace defines itself (UC33: "Tavi-kortti", "Tuvo").
//   `applies_to_json` is the set of item types it appears on, a JSON array of 1-5 of `project`,
//   `area`, `task`, `note`, `meeting` (in that order, each once: invariant `custom-field-types`).
//   `url_template` is an optional `http(s)://…{value}…` text: the value, URL-encoded, replaces
//   `{value}` and the value renders as that link. `rank` is the manual order (Settings → Custom
//   fields); `archived_at` is set while the field is archived. Two live fields never share a name,
//   ignoring case (invariant `custom-field-names`).
// - `custom_field_value`: the value of one field on one item: a task, a note (any note type), a
//   project or area (`container`), or a meeting. One row per field and item (UNIQUE); clearing the
//   value moves the row to the trash, and giving a value again restores it (like `tag_link`).
// - `resource_link`: a link of a project or area (`container`), a note or a meeting (UC33 "Links"):
//   a label and a target, which is a URL (`kind = 'url'`, http or https only) or a file or folder
//   (`kind = 'file' | 'folder'`) given as a named file root plus a relative path, so a moved OneDrive
//   folder needs only the root's path changed on that machine. `rank` is the order on the item.
//
// The values of custom fields are indexed for search (D-053): `custom_field_value` is a source of
// the full-text index of migration 13, with its three triggers. Its table is new and empty, so no
// index row is written here. The trigger SQL comes from migration 13's generator, which is frozen
// with that migration.
//
// Every table is new, so the migration declares no change of existing content.
import type { Migration } from '../types.ts';
import { type SearchSourceV13, searchTriggerStatementsV13 } from './0013-search-index.ts';

const COMMON = `id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  deleted_at TEXT`;

/** The search source of the custom field values: no title, the value as the body. */
export const SEARCH_SOURCE_V15: SearchSourceV13 = { table: 'custom_field_value', title: 'NULL', body: '{r}.value', where: '1', columns: ['value'] };

export const migration: Migration = {
  version: 15,
  name: 'custom-fields-and-links',
  statements: [
    `CREATE TABLE custom_field (
  ${COMMON},
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND name = trim(name)),
  applies_to_json TEXT NOT NULL CHECK (json_valid(applies_to_json) AND json_type(applies_to_json) = 'array' AND json_array_length(applies_to_json) BETWEEN 1 AND 5),
  url_template TEXT CHECK (url_template IS NULL OR (length(url_template) BETWEEN 1 AND 1000 AND (url_template LIKE 'http://%' OR url_template LIKE 'https://%') AND instr(url_template, '{value}') > 0)),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128),
  archived_at TEXT
) STRICT`,
    `CREATE TABLE custom_field_value (
  ${COMMON},
  field_id TEXT NOT NULL REFERENCES custom_field (id),
  entity TEXT NOT NULL CHECK (entity IN ('task', 'note', 'container', 'meeting')),
  entity_id TEXT NOT NULL,
  value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 1000 AND value = trim(value)),
  UNIQUE (field_id, entity_id)
) STRICT`,
    'CREATE INDEX custom_field_value_entity ON custom_field_value (entity_id)',
    `CREATE TABLE resource_link (
  ${COMMON},
  owner_entity TEXT NOT NULL CHECK (owner_entity IN ('container', 'note', 'meeting')),
  owner_id TEXT NOT NULL,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 200 AND label = trim(label)),
  kind TEXT NOT NULL CHECK (kind IN ('url', 'file', 'folder')),
  url TEXT CHECK (url IS NULL OR (length(url) BETWEEN 1 AND 2000 AND (url LIKE 'http://%' OR url LIKE 'https://%'))),
  file_root TEXT CHECK (file_root IS NULL OR (length(file_root) BETWEEN 1 AND 40 AND file_root NOT GLOB '*[^a-z0-9_-]*')),
  path TEXT CHECK (path IS NULL OR length(path) BETWEEN 1 AND 1000),
  rank TEXT NOT NULL CHECK (length(rank) BETWEEN 1 AND 128),
  CHECK (
    (kind = 'url' AND url IS NOT NULL AND file_root IS NULL AND path IS NULL)
    OR (kind IN ('file', 'folder') AND url IS NULL AND file_root IS NOT NULL AND path IS NOT NULL)
  )
) STRICT`,
    'CREATE INDEX resource_link_owner ON resource_link (owner_id)',
    ...searchTriggerStatementsV13(SEARCH_SOURCE_V15),
  ],
};
