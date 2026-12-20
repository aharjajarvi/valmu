// Workspace database: the full-text search index (task T-028; spec § 3.3 "Search in Finnish",
// § 9, § 12.1 step 5, § 12.3). Immutable once released (AGENTS.md § 8): the sources and the SQL
// generator below are part of this migration and are never edited. A later migration that changes
// an indexed table, or rebuilds one (which drops its triggers), writes its own trigger statements;
// the runtime definitions in `packages/schema/src/search.ts` then point to the newest ones.
//
// The index is derived data: every row can be rebuilt from the tables, and none is the only copy of
// anything.
//
// - `search_doc`: one row per indexed item: its entity (the SQL table), its ID, the text of its title
//   and body as the item has them, and whether it is in the trash.
// - `search_doc_stem`: the Finnish Snowball stems of the words of a `search_doc` row. SQLite has no
//   Finnish stemmer, so the server computes them; a row without stems (new or changed text) is
//   filled before the server answers a search, at a rebuild and at the verification of an update.
// - `search_trigram`: FTS5 with the trigram tokenizer over title and body (any substring of three
//   or more characters; case-insensitive; `ä` is not folded to `a`).
// - `search_word`: FTS5 with the unicode61 tokenizer (`remove_diacritics 0`) over title and body:
//   whole words and word prefixes.
// - `search_stem`: FTS5 (unicode61) over the stems.
// - Triggers on every indexed table keep `search_doc` equal to the tables on every insert, update
//   and delete, whatever code writes; triggers on `search_doc` and `search_doc_stem` keep the FTS5
//   tables equal to them (external content) and drop the stems of changed text. No JavaScript runs
//   in a trigger, so any connection can write.
//
// Every table is new, so the migration declares no change of existing content.
import type { Migration } from '../types.ts';

/** One indexed table: how its row becomes a search document. `{r}` is the row (`NEW`, `OLD` or the table). */
export interface SearchSourceV13 {
  /** The SQL table, also `search_doc.entity`. */
  readonly table: string;
  /** SQL expression of the title text. */
  readonly title: string;
  /** SQL expression of the body text. */
  readonly body: string;
  /** SQL condition: which rows are indexed. */
  readonly where: string;
  /** The columns the expressions read; an update of any other column does not touch the index. */
  readonly columns: readonly string[];
}

export const SEARCH_SOURCES_V13: readonly SearchSourceV13[] = [
  { table: 'task', title: '{r}.title', body: '{r}.body_md', where: '1', columns: ['title', 'body_md'] },
  { table: 'note', title: '{r}.title', body: '{r}.body_md', where: '1', columns: ['title', 'body_md'] },
  // Projects and areas; the Inbox has no name and is not indexed.
  { table: 'container', title: '{r}.name', body: '{r}.status_line', where: "{r}.kind IN ('project', 'area')", columns: ['name', 'status_line', 'kind'] },
  { table: 'meeting_series', title: '{r}.name', body: '{r}.cadence', where: '1', columns: ['name', 'cadence'] },
  { table: 'meeting', title: '{r}.title', body: '{r}.body_md', where: '1', columns: ['title', 'body_md'] },
  { table: 'agenda_topic', title: '{r}.text', body: 'NULL', where: '1', columns: ['text'] },
  { table: 'decision', title: '{r}.text', body: 'NULL', where: '1', columns: ['text'] },
  {
    table: 'person',
    title: '{r}.name',
    body: 'concat_ws(char(10), {r}.role, {r}.phone, {r}.email, {r}.notes)',
    where: '1',
    columns: ['name', 'role', 'phone', 'email', 'notes'],
  },
  { table: 'organization', title: '{r}.name', body: 'NULL', where: '1', columns: ['name'] },
  { table: 'site', title: '{r}.name', body: '{r}.capture_code', where: '1', columns: ['name', 'capture_code'] },
  { table: 'tag', title: '{r}.name', body: 'NULL', where: '1', columns: ['name'] },
  // File names only; the content of a file is never indexed (T-028 Goal).
  { table: 'attachment', title: '{r}.filename', body: 'NULL', where: '1', columns: ['filename'] },
];

const at = (expr: string, row: string): string => expr.replaceAll('{r}', row);

/** The upsert of one row into `search_doc`; nothing is written when nothing it holds changed. */
function upsertSql(s: SearchSourceV13, row: string, select: boolean): string {
  const values = `'${s.table}', ${row}.id, ${at(s.title, row)}, ${at(s.body, row)}, ${row}.deleted_at IS NOT NULL`;
  const source = select ? `SELECT ${values} WHERE ${at(s.where, row)}` : `VALUES (${values})`;
  return `INSERT INTO search_doc (entity, entity_id, title, body, deleted) ${source}
    ON CONFLICT (entity, entity_id) DO UPDATE SET title = excluded.title, body = excluded.body, deleted = excluded.deleted
    WHERE title IS NOT excluded.title OR body IS NOT excluded.body OR deleted IS NOT excluded.deleted`;
}

/** The three triggers of one indexed table: after insert, after an update of a read column, after delete. */
export function searchTriggerStatementsV13(s: SearchSourceV13): string[] {
  const filtered = s.where !== '1';
  return [
    `CREATE TRIGGER search_${s.table}_ai AFTER INSERT ON ${s.table}${filtered ? ` WHEN ${at(s.where, 'NEW')}` : ''} BEGIN
  ${upsertSql(s, 'NEW', false)};
END`,
    `CREATE TRIGGER search_${s.table}_au AFTER UPDATE OF ${[...s.columns, 'deleted_at'].join(', ')} ON ${s.table} BEGIN
${filtered ? `  DELETE FROM search_doc WHERE entity = '${s.table}' AND entity_id = NEW.id AND NOT (${at(s.where, 'NEW')});\n` : ''}  ${upsertSql(s, 'NEW', filtered)};
END`,
    `CREATE TRIGGER search_${s.table}_ad AFTER DELETE ON ${s.table} BEGIN
  DELETE FROM search_doc WHERE entity = '${s.table}' AND entity_id = OLD.id;
END`,
  ];
}

/** `SELECT entity, entity_id, title, body, deleted` of every indexed row: what `search_doc` must hold. */
export function searchProjectionSqlV13(sources: readonly SearchSourceV13[] = SEARCH_SOURCES_V13): string {
  return sources
    .map(
      (s) =>
        `SELECT '${s.table}' AS entity, r.id AS entity_id, ${at(s.title, 'r')} AS title, ${at(s.body, 'r')} AS body, r.deleted_at IS NOT NULL AS deleted FROM ${s.table} AS r WHERE ${at(s.where, 'r')}`,
    )
    .join('\nUNION ALL\n');
}

/** The tables of the index and the triggers of its own tables (everything except the triggers of the indexed tables). */
export const SEARCH_INDEX_STATEMENTS_V13: readonly string[] = [
  `CREATE TABLE search_doc (
  doc_id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  title TEXT,
  body TEXT,
  deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
  UNIQUE (entity, entity_id)
) STRICT`,
  `CREATE TABLE search_doc_stem (
  doc_id INTEGER PRIMARY KEY,
  stems TEXT NOT NULL
) STRICT`,
  "CREATE VIRTUAL TABLE search_trigram USING fts5(title, body, content='search_doc', content_rowid='doc_id', tokenize='trigram')",
  "CREATE VIRTUAL TABLE search_word USING fts5(title, body, content='search_doc', content_rowid='doc_id', tokenize='unicode61 remove_diacritics 0')",
  "CREATE VIRTUAL TABLE search_stem USING fts5(stems, content='search_doc_stem', content_rowid='doc_id', tokenize='unicode61 remove_diacritics 0')",
  `CREATE TRIGGER search_doc_ai AFTER INSERT ON search_doc BEGIN
  INSERT INTO search_trigram (rowid, title, body) VALUES (NEW.doc_id, NEW.title, NEW.body);
  INSERT INTO search_word (rowid, title, body) VALUES (NEW.doc_id, NEW.title, NEW.body);
END`,
  `CREATE TRIGGER search_doc_ad AFTER DELETE ON search_doc BEGIN
  INSERT INTO search_trigram (search_trigram, rowid, title, body) VALUES ('delete', OLD.doc_id, OLD.title, OLD.body);
  INSERT INTO search_word (search_word, rowid, title, body) VALUES ('delete', OLD.doc_id, OLD.title, OLD.body);
  DELETE FROM search_doc_stem WHERE doc_id = OLD.doc_id;
END`,
  `CREATE TRIGGER search_doc_au AFTER UPDATE OF title, body ON search_doc WHEN OLD.title IS NOT NEW.title OR OLD.body IS NOT NEW.body BEGIN
  INSERT INTO search_trigram (search_trigram, rowid, title, body) VALUES ('delete', OLD.doc_id, OLD.title, OLD.body);
  INSERT INTO search_trigram (rowid, title, body) VALUES (NEW.doc_id, NEW.title, NEW.body);
  INSERT INTO search_word (search_word, rowid, title, body) VALUES ('delete', OLD.doc_id, OLD.title, OLD.body);
  INSERT INTO search_word (rowid, title, body) VALUES (NEW.doc_id, NEW.title, NEW.body);
  DELETE FROM search_doc_stem WHERE doc_id = OLD.doc_id;
END`,
  `CREATE TRIGGER search_doc_stem_ai AFTER INSERT ON search_doc_stem BEGIN
  INSERT INTO search_stem (rowid, stems) VALUES (NEW.doc_id, NEW.stems);
END`,
  `CREATE TRIGGER search_doc_stem_ad AFTER DELETE ON search_doc_stem BEGIN
  INSERT INTO search_stem (search_stem, rowid, stems) VALUES ('delete', OLD.doc_id, OLD.stems);
END`,
];

/**
 * `search_doc` is filled from the tables before its triggers exist, so the FTS5 tables are created
 * empty: the verification of the update (spec § 12.1 step 5) rebuilds them, with the stems, before
 * the database accepts a write (`rebuildSearchIndex` in apps/server/src/search/maintenance.ts). Until
 * then the invariant `search-index` reports the empty FTS5 tables. Building them here as well would
 * double the time of the update of a large workspace.
 */
export const migration: Migration = {
  version: 13,
  name: 'search-index',
  statements: [
    ...SEARCH_INDEX_STATEMENTS_V13.slice(0, 2),
    `INSERT INTO search_doc (entity, entity_id, title, body, deleted)\n${searchProjectionSqlV13()}`,
    ...SEARCH_INDEX_STATEMENTS_V13.slice(2),
    ...SEARCH_SOURCES_V13.flatMap(searchTriggerStatementsV13),
  ],
};
