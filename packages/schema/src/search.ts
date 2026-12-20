// The full-text search index as the current schema has it (task T-028; spec § 3.3, § 12.3). The
// definitions come from the newest migration that wrote them (workspace migration 13, and 15 for the
// custom field values of T-023); a later
// migration that rebuilds an indexed table, or changes what is indexed, writes its own trigger
// statements and this file then points to them. The server's rebuild and the invariant
// `search-index` read these definitions, so a database whose triggers differ from them fails the
// invariant.
import {
  SEARCH_INDEX_STATEMENTS_V13,
  SEARCH_SOURCES_V13,
  type SearchSourceV13,
  searchProjectionSqlV13,
  searchTriggerStatementsV13,
} from './migrations/workspace/0013-search-index.ts';
import { SEARCH_SOURCE_V15 } from './migrations/workspace/0015-custom-fields-and-links.ts';

export type SearchSource = SearchSourceV13;

/** The indexed tables, in the order of their triggers. */
export const SEARCH_SOURCES: readonly SearchSource[] = [...SEARCH_SOURCES_V13, SEARCH_SOURCE_V15];

/**
 * The sources whose table exists in a database (`has`): a database of an older schema (before
 * migration 15 there is no `custom_field_value`) is checked and rebuilt against the sources it has.
 */
export function searchSourcesWhere(has: (table: string) => boolean): readonly SearchSource[] {
  return SEARCH_SOURCES.filter((s) => has(s.table));
}

/** The entities (SQL tables) the index holds. */
export const SEARCH_ENTITIES = [
  'task',
  'note',
  'container',
  'meeting_series',
  'meeting',
  'agenda_topic',
  'decision',
  'person',
  'organization',
  'site',
  'tag',
  'attachment',
  // T-023: the value of a custom field; a result names the item that has the value.
  'custom_field_value',
] as const;
export type SearchEntity = (typeof SEARCH_ENTITIES)[number];

/** The derived tables of the index: `search_doc`, `search_doc_stem` and the three FTS5 tables with their shadow tables. */
export const SEARCH_DOC_TABLE = 'search_doc';
export const SEARCH_STEM_TABLE = 'search_doc_stem';
/** Each FTS5 table and the table whose rows it indexes (external content). */
export const SEARCH_FTS_TABLES = [
  { fts: 'search_trigram', content: 'search_doc' },
  { fts: 'search_word', content: 'search_doc' },
  { fts: 'search_stem', content: 'search_doc_stem' },
] as const;

const SEARCH_TABLE = /^search_(doc|doc_stem|trigram|word|stem)(_(data|idx|docsize|config|content))?$/;

/**
 * Whether a table is part of the search index. Such a table is derived data: it is left out of the
 * table list of the content comparison, the canonical dump and the backup row counts, so that two
 * dumps of the same content stay equal however the index was built.
 */
export function isSearchIndexTable(name: string): boolean {
  return SEARCH_TABLE.test(name);
}

/** The triggers one indexed table must have (a migration that rebuilds the table appends these). */
export function searchTriggerStatements(table: string): string[] {
  const source = SEARCH_SOURCES.find((s) => s.table === table);
  if (!source) throw new Error(`${table} is not an indexed table`);
  return searchTriggerStatementsV13(source);
}

/** Every trigger of the index, by name, as `CREATE TRIGGER` text. */
export function expectedSearchTriggers(sources: readonly SearchSource[] = SEARCH_SOURCES): Map<string, string> {
  const out = new Map<string, string>();
  for (const sql of [...SEARCH_INDEX_STATEMENTS_V13, ...sources.flatMap(searchTriggerStatementsV13)]) {
    const m = /^CREATE TRIGGER (\w+) /.exec(sql);
    if (m?.[1]) out.set(m[1], sql);
  }
  return out;
}

/** `SELECT entity, entity_id, title, body, deleted` of every row the index must hold. */
export function searchProjectionSql(sources: readonly SearchSource[] = SEARCH_SOURCES): string {
  return searchProjectionSqlV13(sources);
}
