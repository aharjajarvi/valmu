// Upkeep of the search index (task T-028; spec § 12.1 step 5, § 12.3): the Finnish stems that the
// triggers cannot compute, the rebuild from the tables, and the check that the index equals the
// tables. The index is workspace migration 13 (packages/schema/src/migrations/workspace/0013-search-index.ts).
import { expectedSearchTriggers, SEARCH_DOC_TABLE, SEARCH_FTS_TABLES, type SearchSource, searchProjectionSql, searchSourcesWhere } from '@valmu/schema';
import type { Db } from '../db/sqlite.ts';
import { stemsOf } from './finnish.ts';

/** Whether the database has the search index (workspace schema 13 or later). */
/** The index sources whose table this database has (T-023: a database before workspace migration 15 has no custom field values). */
function sourcesOf(db: Db): readonly SearchSource[] {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all() as string[]);
  return searchSourcesWhere((t) => tables.has(t));
}

export function hasSearchIndex(db: Db): boolean {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(SEARCH_DOC_TABLE) !== undefined;
}

function isQueryOnly(db: Db): boolean {
  return db.pragma('query_only', { simple: true }) === 1;
}

interface TextRow {
  doc_id: number;
  title: string | null;
  body: string | null;
}

/**
 * Computes the stems of every index row that has none (new or changed text), in one transaction.
 * Does nothing on a read-only database or inside another transaction: the word and substring
 * matches still work there, and the stem matches of those rows wait. Returns the rows done.
 */
export function refreshSearchStems(db: Db): number {
  if (!hasSearchIndex(db) || isQueryOnly(db) || db.inTransaction) return 0;
  const pending = db
    .prepare('SELECT d.doc_id, d.title, d.body FROM search_doc d WHERE NOT EXISTS (SELECT 1 FROM search_doc_stem s WHERE s.doc_id = d.doc_id)')
    .all() as TextRow[];
  if (pending.length === 0) return 0;
  const insert = db.prepare('INSERT INTO search_doc_stem (doc_id, stems) VALUES (?, ?) ON CONFLICT (doc_id) DO NOTHING');
  db.transaction(() => {
    for (const row of pending) insert.run(row.doc_id, stemsOf(row.title, row.body));
  }).immediate();
  return pending.length;
}

/** The parts of a rebuild, in the order they run (T-063). */
export const REBUILD_PARTS = ['documents', 'stems', 'stem rows', ...SEARCH_FTS_TABLES.map((t) => t.fts), 'commit'] as const;
export type RebuildPart = (typeof REBUILD_PARTS)[number];

/**
 * The cost of one part of a rebuild (T-063: the rebuild took ten times longer on the Windows CI
 * runner than on Ubuntu, and these show which part and whether it waits or computes). `cpuMs` is
 * the CPU time of the whole process and `reads` and `writes` its file operations
 * (`process.resourceUsage`: system calls on Windows, blocks from or to the disk on Linux); the
 * rebuild is synchronous, so in practice they are its own.
 */
export interface RebuildPartCost {
  part: RebuildPart;
  ms: number;
  cpuMs: number;
  reads: number;
  writes: number;
}

export interface RebuildResult {
  documents: number;
  ms: number;
  /** Every part of `REBUILD_PARTS`, in order; inside a caller's transaction `commit` has nothing to do. */
  parts: RebuildPartCost[];
}

/** Measures the parts of a rebuild: `next(part)` ends `part` and starts the next one. */
function partClock() {
  const sample = () => {
    const u = process.resourceUsage();
    return { at: performance.now(), cpu: (u.userCPUTime + u.systemCPUTime) / 1000, reads: u.fsRead, writes: u.fsWrite };
  };
  let last = sample();
  const parts: RebuildPartCost[] = [];
  return {
    parts,
    next(part: RebuildPart): void {
      const now = sample();
      parts.push({ part, ms: now.at - last.at, cpuMs: now.cpu - last.cpu, reads: now.reads - last.reads, writes: now.writes - last.writes });
      last = now;
    },
  };
}

/** The largest page cache a rebuild gives its connection (T-063), in bytes. */
export const REBUILD_CACHE_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The page cache of a rebuild, in pages (T-063): room for twice the pages of the database file,
 * at most `REBUILD_CACHE_MAX_BYTES`, and never less than the connection has. With the default
 * cache (16 MB) the FTS5 rebuilds of a large workspace write pages to the WAL before the commit
 * and write many of them again later: on the data of `search-size.test.ts` 40 082 write and 76 389
 * read calls, against 26 947 and 24 740 when the transaction fits in the cache (T-063 L9). The
 * cache size is a limit; the cache holds only the pages the rebuild reads or changes.
 */
export function rebuildCachePages(file: { pageSize: number; pageCount: number; cacheSize: number }): number {
  // A negative `cache_size` is in KiB, a positive one in pages.
  const currentPages = file.cacheSize >= 0 ? file.cacheSize : Math.floor((-file.cacheSize * 1024) / file.pageSize);
  return Math.max(currentPages, Math.min(2 * file.pageCount, Math.floor(REBUILD_CACHE_MAX_BYTES / file.pageSize)));
}

/**
 * Runs `work` with the page cache of `rebuildCachePages`, and gives the connection its own
 * `cache_size` back afterwards, also when `work` throws: every other write of the connection keeps
 * the cache it had. Only the cache size changes; `synchronous` and the journal mode of `openDatabase`
 * do not.
 * Inside a caller's transaction the pages the rebuild changed stay in memory until that transaction
 * ends, also after the smaller cache size is back (`search-index.test.ts`, T-063).
 */
function withRebuildCache<T>(db: Db, work: () => T): T {
  const own = db.pragma('cache_size', { simple: true }) as number;
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  const pageCount = db.pragma('page_count', { simple: true }) as number;
  db.pragma(`cache_size = ${rebuildCachePages({ pageSize, pageCount, cacheSize: own })}`);
  try {
    return work();
  } finally {
    db.pragma(`cache_size = ${own}`);
  }
}

/**
 * Rebuilds the index from the tables (the rebuild command, and spec § 12.1 step 5): `search_doc` is
 * made equal to what the tables give (rows added, removed or changed), the stems of every row are
 * computed again from its text, and each FTS5 table is rebuilt from its content table with FTS5's
 * own `rebuild`. One transaction, with a page cache large enough to hold it (`withRebuildCache`);
 * nothing outside the index changes.
 */
export function rebuildSearchIndex(db: Db): RebuildResult {
  return withRebuildCache(db, () => rebuildInCache(db));
}

function rebuildInCache(db: Db): RebuildResult {
  const started = performance.now();
  const clock = partClock();
  const run = () => {
    const projection = searchProjectionSql(sourcesOf(db));
    // Rows the tables no longer give, or give with other values (EXCEPT compares NULLs as equal).
    db.exec(
      `DELETE FROM search_doc WHERE (entity, entity_id) IN (SELECT entity, entity_id FROM (
         SELECT entity, entity_id, title, body, deleted FROM search_doc EXCEPT SELECT entity, entity_id, title, body, deleted FROM (${projection})))`,
    );
    db.exec(
      `INSERT INTO search_doc (entity, entity_id, title, body, deleted) SELECT entity, entity_id, title, body, deleted FROM (${projection})
       WHERE (entity, entity_id) NOT IN (SELECT entity, entity_id FROM search_doc)`,
    );
    // Stems from the text, never from what was stored.
    db.exec('DELETE FROM search_doc_stem WHERE doc_id NOT IN (SELECT doc_id FROM search_doc)');
    const stored = new Map((db.prepare('SELECT doc_id, stems FROM search_doc_stem').all() as { doc_id: number; stems: string }[]).map((r) => [r.doc_id, r.stems]));
    const rows = db.prepare('SELECT doc_id, title, body FROM search_doc').all() as TextRow[];
    clock.next('documents');
    const stems = rows.map((row) => stemsOf(row.title, row.body));
    clock.next('stems');
    const remove = db.prepare('DELETE FROM search_doc_stem WHERE doc_id = ?');
    const insert = db.prepare('INSERT INTO search_doc_stem (doc_id, stems) VALUES (?, ?)');
    rows.forEach((row, i) => {
      const was = stored.get(row.doc_id);
      if (was === stems[i]) return;
      if (was !== undefined) remove.run(row.doc_id);
      insert.run(row.doc_id, stems[i]);
    });
    clock.next('stem rows');
    for (const { fts } of SEARCH_FTS_TABLES) {
      db.prepare(`INSERT INTO ${fts} (${fts}) VALUES ('rebuild')`).run();
      clock.next(fts);
    }
    return rows.length;
  };
  const documents = db.inTransaction ? run() : db.transaction(run).immediate();
  clock.next('commit');
  return { documents, ms: performance.now() - started, parts: clock.parts };
}

/**
 * The problems of the index against the tables (invariant `search-index`, spec § 12.3 "full-text
 * index row count equals the indexed tables"); empty when it is correct:
 *
 * 1. every trigger of the index exists with the SQL of the current definitions (a table rebuilt by a
 *    migration loses its triggers, and the index would then miss its writes);
 * 2. `search_doc` holds exactly the rows the tables give, with the same title, body and trash state;
 * 3. each FTS5 table indexes exactly one document per row of its content table;
 * 4. every stored stem list belongs to a row and equals the stems of its text (a row without one is
 *    waiting for the next search).
 */
export function searchIndexProblems(db: Db): string[] {
  const problems: string[] = [];
  const triggers = new Map(
    (db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'search\\_%' ESCAPE '\\'").all() as { name: string; sql: string }[]).map((t) => [
      t.name,
      t.sql.replace(/\r\n/g, '\n'),
    ]),
  );
  const sources = sourcesOf(db);
  for (const [name, sql] of expectedSearchTriggers(sources)) {
    const found = triggers.get(name);
    if (found === undefined) problems.push(`trigger ${name} is missing: writes to its table do not reach the index`);
    else if (found !== sql) problems.push(`trigger ${name} differs from the definition of the index`);
    triggers.delete(name);
  }
  for (const name of triggers.keys()) problems.push(`trigger ${name} is not part of the index definition`);

  const projection = searchProjectionSql(sources);
  const differ = (from: string, except: string) =>
    db
      .prepare(`SELECT entity, entity_id FROM (SELECT entity, entity_id, title, body, deleted FROM ${from} EXCEPT SELECT entity, entity_id, title, body, deleted FROM ${except}) ORDER BY 1, 2 LIMIT 5`)
      .all() as { entity: string; entity_id: string }[];
  for (const r of differ(`(${projection})`, 'search_doc')) problems.push(`${r.entity} ${r.entity_id}: not in the index as the table has it`);
  for (const r of differ('search_doc', `(${projection})`)) problems.push(`${r.entity} ${r.entity_id}: in the index but not, or not so, in the table`);

  const count = (sql: string) => db.prepare(sql).pluck().get() as number;
  const docs = count('SELECT count(*) FROM search_doc');
  const sourceRows = count(`SELECT count(*) FROM (${projection})`);
  if (docs !== sourceRows) problems.push(`search_doc has ${docs} rows; the indexed tables have ${sourceRows}`);
  for (const { fts, content } of SEARCH_FTS_TABLES) {
    const indexed = count(`SELECT count(*) FROM ${fts}_docsize`);
    const rows = count(`SELECT count(*) FROM ${content}`);
    if (indexed !== rows) problems.push(`${fts} indexes ${indexed} documents; ${content} has ${rows} rows`);
  }

  const orphans = count('SELECT count(*) FROM search_doc_stem WHERE doc_id NOT IN (SELECT doc_id FROM search_doc)');
  if (orphans > 0) problems.push(`${orphans} stem list(s) of no index row`);
  const stemRows = db.prepare('SELECT d.entity, d.entity_id, d.title, d.body, s.stems FROM search_doc_stem s JOIN search_doc d ON d.doc_id = s.doc_id').all() as {
    entity: string;
    entity_id: string;
    title: string | null;
    body: string | null;
    stems: string;
  }[];
  let wrongStems = 0;
  for (const r of stemRows) {
    if (stemsOf(r.title, r.body) === r.stems) continue;
    if (wrongStems++ < 5) problems.push(`${r.entity} ${r.entity_id}: its stems differ from the stems of its text`);
  }
  if (wrongStems > 5) problems.push(`${wrongStems - 5} more rows with wrong stems`);
  return problems;
}
