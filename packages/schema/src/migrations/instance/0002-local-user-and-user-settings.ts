// Instance database: the local user and the per-user settings (task T-007, spec § 3, § 3.1, § 5).
// `instance_settings` is a single row (`id` = 1) that names the user a `VALMU_AUTH=none` install
// acts as; the server writes it at the first start. `user_setting` is `UserSetting` of spec § 5:
// one row per user, written when the user first changes a setting.
// Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

export const migration: Migration = {
  version: 2,
  name: 'local-user-and-user-settings',
  statements: [
    `CREATE TABLE instance_settings (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  local_user_id TEXT NOT NULL REFERENCES user (id),
  created_at TEXT NOT NULL
) STRICT`,
    `CREATE TABLE user_setting (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES user (id),
  language TEXT CHECK (language IN ('fi', 'en')),
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
  key_bindings_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(key_bindings_json) AND json_type(key_bindings_json) = 'object'),
  updated_at TEXT NOT NULL
) STRICT`,
  ],
};
