// Instance database: the custom colour themes of each user (task T-067, `D-102`; spec § 5
// `CustomTheme`, § 6.2) and the custom theme a user has chosen (`user_setting.custom_theme_id`).
// Only the five base colours are stored; the client derives the others. Choosing a custom theme
// also stores its base in `user_setting.theme`, so a deleted theme leaves the built-in one.
// Immutable once released (AGENTS.md § 8).
import type { Migration } from '../types.ts';

const colour = (column: string): string =>
  `${column} TEXT NOT NULL CHECK (length(${column}) = 7 AND substr(${column}, 1, 1) = '#' AND substr(${column}, 2) NOT GLOB '*[^0-9a-f]*')`;

export const migration: Migration = {
  version: 4,
  name: 'custom-themes',
  statements: [
    `CREATE TABLE custom_theme (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES user (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80 AND name = trim(name)),
  base TEXT NOT NULL CHECK (base IN ('light', 'dark')),
  ${colour('background')},
  ${colour('panel')},
  ${colour('line')},
  ${colour('text')},
  ${colour('secondary_text')},
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT`,
    'CREATE UNIQUE INDEX custom_theme_name ON custom_theme (user_id, name)',
    'ALTER TABLE user_setting ADD COLUMN custom_theme_id TEXT REFERENCES custom_theme (id) ON DELETE SET NULL',
  ],
};
