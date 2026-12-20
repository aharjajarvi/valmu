// The search interface (task T-028; spec § 3.3 "Search in Finnish", § 6 "Search"): one function
// over the two FTS5 indexes of workspace migration 13.
//
// The query text is user input. It is never passed to SQLite as FTS5 syntax: it is cut into at
// most MAX_TERMS terms of at most MAX_TERM_LENGTH characters, control and format characters are
// dropped, and each term becomes double-quoted FTS5 strings of its words (letters and digits only)
// and of its text (quotes doubled). So operators (`AND`, `OR`, `NOT`, `NEAR`), column filters,
// `*`, `^`, parentheses and quotes in the query are plain text, and a query can neither fail nor
// grow without bound.
//
// Every term must match. A term matches a document in the best of three tiers (spec § 3.3):
//   exact      its words are words of the title or body (word index);
//   stem       a word starts with it, has its Finnish Snowball stem (`stems` column), or starts with
//              one of its Finnish inflection stems (finnish.ts);
//   substring  the title or body contains its text (trigram index; three characters or more).
// A term of one or two characters matches only the start of a word of a title (spec § 3.3), and
// ranks as a substring unless it is a whole word there. A document's tier is the worst tier of its
// terms. Order: tier, then the number of terms found in the title, then the shorter title, then the
// newer item.
import { type SearchOpen, type SearchResponse, type SearchResult, type SearchTier, type SearchType, SEARCH_LIMIT_DEFAULT } from '@valmu/schema';
import type { Db } from '../db/sqlite.ts';
import { inflectionStems, stem as stemOf, words } from './finnish.ts';
import { refreshSearchStems } from './maintenance.ts';
import { bodySnippet, titleSegments } from './snippet.ts';

/** At most this many terms of a query are used; the rest is ignored. */
export const MAX_TERMS = 8;
/** A term longer than this many characters is cut. */
export const MAX_TERM_LENGTH = 64;

export interface QueryTerm {
  /** The term as the user wrote it, lower case, without leading and trailing punctuation. */
  substring: string;
  /** Its words (letters and digits), lower case. */
  words: string[];
  /** One or two characters: matched as the start of a word of a title only. */
  short: boolean;
}

/** Control, format, surrogate and unassigned characters: never part of a term. */
const UNUSABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Cn}]/gu;
const EDGE_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** Splits the user's query into terms (see the file comment). Never throws. */
export function parseQuery(q: string): QueryTerm[] {
  const clean = q.normalize('NFC').replace(UNUSABLE, ' ');
  const out: QueryTerm[] = [];
  const seen = new Set<string>();
  for (const raw of clean.split(/\s+/u)) {
    if (out.length >= MAX_TERMS) break;
    const cut = [...raw].slice(0, MAX_TERM_LENGTH).join('');
    const substring = cut.toLowerCase().replace(EDGE_PUNCTUATION, '');
    const ws = words(substring).filter((w) => HAS_LETTER_OR_DIGIT.test(w));
    if (ws.length === 0 || seen.has(substring)) continue;
    seen.add(substring);
    const short = [...substring].length < 3;
    out.push({ substring: short ? '' : substring, words: ws, short });
  }
  return out;
}

/** An FTS5 string: the text in double quotes, quotes doubled. */
function quoted(text: string): string {
  return `"${text.replaceAll('"', '""')}"`;
}

const TIER_RANK: Record<SearchTier, number> = { exact: 0, stem: 1, substring: 2 };
const TIERS: readonly SearchTier[] = ['exact', 'stem', 'substring'];

type FtsTable = 'search_word' | 'search_trigram' | 'search_stem';

interface TermQueries {
  /** FTS5 expressions per tier, each on its table. */
  tiers: Record<SearchTier, [FtsTable, string][]>;
  /** The same on the title only, for "found in the title". */
  title: [FtsTable, string][];
}

function termQueries(t: QueryTerm): TermQueries {
  const phrase = quoted(t.words.join(' '));
  if (t.short) {
    return {
      tiers: { exact: [['search_word', `{title} : ${phrase}`]], stem: [], substring: [['search_word', `{title} : ${phrase} *`]] },
      title: [['search_word', `{title} : ${phrase} *`]],
    };
  }
  // A word that starts with the term, or with one of its inflection stems.
  const forms = [`${phrase} *`];
  if (t.words.length === 1) forms.push(...inflectionStems(t.words[0] ?? '').map((v) => `${quoted(v)} *`));
  const stem: [FtsTable, string][] = [['search_word', `{title body} : (${forms.join(' OR ')})`]];
  const stems = t.words.map(stemOf);
  if (stems.every((s) => s !== null)) stem.push(['search_stem', stems.map((s) => quoted(s as string)).join(' AND ')]);
  return {
    tiers: { exact: [['search_word', `{title body} : ${phrase}`]], stem, substring: [['search_trigram', quoted(t.substring)]] },
    title: [
      ['search_word', `{title} : (${forms.join(' OR ')})`],
      ['search_trigram', `{title} : ${quoted(t.substring)}`],
    ],
  };
}

interface Candidate {
  docId: number;
  tier: SearchTier;
  inTitle: number;
}

function rowids(db: Db, table: FtsTable, match: string): number[] {
  return db.prepare(`SELECT rowid FROM ${table} WHERE ${table} MATCH ?`).pluck().all(match) as number[];
}

/** The documents every term matches, with their tier and how many terms are in the title. */
function match(db: Db, terms: readonly QueryTerm[]): Candidate[] {
  let found: Map<number, Candidate> | null = null;
  for (const t of terms) {
    const q = termQueries(t);
    const tiers = new Map<number, SearchTier>();
    for (const tier of TIERS) {
      for (const [table, expr] of q.tiers[tier]) for (const id of rowids(db, table, expr)) if (!tiers.has(id)) tiers.set(id, tier);
    }
    const title = new Set<number>();
    for (const [table, expr] of q.title) for (const id of rowids(db, table, expr)) title.add(id);
    const next = new Map<number, Candidate>();
    if (found === null) {
      for (const [docId, tier] of tiers) next.set(docId, { docId, tier, inTitle: title.has(docId) ? 1 : 0 });
    } else {
      for (const c of found.values()) {
        const tier = tiers.get(c.docId);
        if (tier === undefined) continue;
        next.set(c.docId, { docId: c.docId, tier: TIER_RANK[tier] > TIER_RANK[c.tier] ? tier : c.tier, inTitle: c.inTitle + (title.has(c.docId) ? 1 : 0) });
      }
    }
    found = next;
    if (found.size === 0) break;
  }
  return [...(found?.values() ?? [])];
}

interface DocRow {
  doc_id: number;
  entity: string;
  entity_id: string;
  title_length: number;
  deleted: number;
}

/** The entities of an optional feature: found only while it is on (spec § 3.1). */
const ENTITY_FEATURE: Readonly<Record<string, string>> = {
  meeting_series: 'meetings',
  meeting: 'meetings',
  agenda_topic: 'meetings',
  decision: 'meetings',
  site: 'sites',
  custom_field_value: 'custom-fields',
};

/** The entity of each type, so that a type filter is applied before the items are read. */
const TYPE_ENTITY: Readonly<Record<SearchType, string>> = {
  task: 'task',
  project: 'container',
  area: 'container',
  note: 'note',
  log: 'note',
  reference: 'note',
  journal: 'note',
  series: 'meeting_series',
  meeting: 'meeting',
  topic: 'agenda_topic',
  decision: 'decision',
  person: 'person',
  organization: 'organization',
  site: 'site',
  tag: 'tag',
  attachment: 'attachment',
};

interface Described {
  type: SearchType;
  title: string;
  place: string | null;
  open: SearchOpen;
  feature?: string;
  /** T-023: a custom field value is shown as its item: the item's entity and ID, and whether it is in the trash. */
  item?: { entity: string; id: string; deleted: boolean };
}

/** The type, display title, place and page of an indexed item, from its own table. */
function describe(db: Db, entity: string, id: string): Described | null {
  const one = <T>(sql: string): T | undefined => db.prepare(sql).get(id) as T | undefined;
  const containerName = (cid: string | null): string | null =>
    cid === null ? null : ((db.prepare("SELECT name FROM container WHERE id = ? AND kind <> 'inbox'").pluck().get(cid) as string | null | undefined) ?? null);
  switch (entity) {
    case 'task': {
      const r = one<{ title: string; container_id: string; kind: 'project' | 'area' | 'inbox'; name: string | null }>(
        'SELECT t.title, t.container_id, c.kind, c.name FROM task t JOIN container c ON c.id = t.container_id WHERE t.id = ?',
      );
      return r ? { type: 'task', title: r.title, place: r.name, open: { page: 'task', taskId: id, containerId: r.container_id, containerKind: r.kind } } : null;
    }
    case 'container': {
      const r = one<{ kind: string; name: string | null }>('SELECT kind, name FROM container WHERE id = ?');
      if (!r || (r.kind !== 'project' && r.kind !== 'area')) return null;
      return { type: r.kind, title: r.name ?? '', place: null, open: { page: 'container', id, kind: r.kind } };
    }
    case 'note': {
      const r = one<{ type: 'note' | 'log' | 'reference' | 'journal'; date: string | null; title: string | null; container_id: string | null; switched_away_at?: string | null }>(
        'SELECT * FROM note WHERE id = ?',
      );
      // T-020: the hidden half of a note switched to a meeting is not a result (the column exists from workspace schema 17).
      if (!r || r.switched_away_at) return null;
      const open: SearchOpen = r.type === 'journal' && r.date !== null ? { page: 'journal', date: r.date } : { page: 'note', id };
      return { type: r.type, title: r.title ?? r.date ?? '', place: containerName(r.container_id), open };
    }
    case 'meeting_series': {
      const r = one<{ name: string }>('SELECT name FROM meeting_series WHERE id = ?');
      return r ? { type: 'series', title: r.name, place: null, open: { page: 'series', id } } : null;
    }
    case 'meeting': {
      const r = one<{ title: string; series: string | null; container_id: string | null; switched_away_at?: string | null }>(
        'SELECT m.*, s.name AS series FROM meeting m LEFT JOIN meeting_series s ON s.id = m.series_id WHERE m.id = ?',
      );
      return r && !r.switched_away_at ? { type: 'meeting', title: r.title, place: r.series ?? containerName(r.container_id), open: { page: 'meeting', id } } : null;
    }
    case 'agenda_topic': {
      const r = one<{ text: string; series_id: string; series: string }>(
        'SELECT a.text, a.series_id, s.name AS series FROM agenda_topic a JOIN meeting_series s ON s.id = a.series_id WHERE a.id = ?',
      );
      return r ? { type: 'topic', title: r.text, place: r.series, open: { page: 'series', id: r.series_id } } : null;
    }
    case 'decision': {
      const r = one<{ text: string; meeting_id: string; meeting: string }>(
        'SELECT d.text, d.meeting_id, m.title AS meeting FROM decision d JOIN meeting m ON m.id = d.meeting_id WHERE d.id = ?',
      );
      return r ? { type: 'decision', title: r.text, place: r.meeting, open: { page: 'meeting', id: r.meeting_id } } : null;
    }
    case 'person': {
      const r = one<{ name: string; organization: string | null }>(
        'SELECT p.name, o.name AS organization FROM person p LEFT JOIN organization o ON o.id = p.organization_id WHERE p.id = ?',
      );
      return r ? { type: 'person', title: r.name, place: r.organization, open: { page: 'person', id } } : null;
    }
    case 'organization': {
      const r = one<{ name: string }>('SELECT name FROM organization WHERE id = ?');
      return r ? { type: 'organization', title: r.name, place: null, open: { page: 'organization', id } } : null;
    }
    case 'site': {
      const r = one<{ name: string }>('SELECT name FROM site WHERE id = ?');
      return r ? { type: 'site', title: r.name, place: null, open: { page: 'site', id } } : null;
    }
    case 'tag': {
      const r = one<{ name: string }>('SELECT name FROM tag WHERE id = ?');
      return r ? { type: 'tag', title: r.name, place: null, open: { page: 'tag', id } } : null;
    }
    case 'attachment': {
      const r = one<{ filename: string; owner_entity: string; owner_id: string }>('SELECT filename, owner_entity, owner_id FROM attachment WHERE id = ?');
      if (!r) return null;
      const owner = describe(db, r.owner_entity, r.owner_id);
      const feature = r.owner_entity === 'meeting' ? 'meetings' : undefined;
      return {
        type: 'attachment',
        title: r.filename,
        place: owner ? owner.title : null,
        open: owner ? owner.open : { page: 'none' },
        ...(feature ? { feature } : {}),
      };
    }
    case 'custom_field_value': {
      // T-023: a value matches as the item that has it, while its field is live and shows on the item's type.
      const r = one<{ entity: string; entity_id: string; applies_to_json: string; field_deleted: string | null }>(
        'SELECT v.entity, v.entity_id, f.applies_to_json, f.deleted_at AS field_deleted FROM custom_field_value v JOIN custom_field f ON f.id = v.field_id WHERE v.id = ?',
      );
      if (!r || r.field_deleted !== null || !['task', 'note', 'container', 'meeting'].includes(r.entity)) return null;
      const owner = describe(db, r.entity, r.entity_id);
      if (!owner) return null;
      const types = JSON.parse(r.applies_to_json) as unknown;
      const ownerType = r.entity === 'note' ? 'note' : owner.type;
      if (!Array.isArray(types) || !types.includes(ownerType)) return null;
      const deleted = db.prepare(`SELECT deleted_at IS NOT NULL FROM ${r.entity} WHERE id = ?`).pluck().get(r.entity_id) === 1;
      return { ...owner, ...(r.entity === 'meeting' ? { feature: 'meetings' } : {}), item: { entity: r.entity, id: r.entity_id, deleted } };
    }
    default:
      return null;
  }
}

export interface SearchOptions {
  q: string;
  /** Only these types; all when empty or missing. */
  types?: readonly SearchType[];
  limit?: number;
  /** Also items in the trash (UC28: the trash is searched only when asked). */
  includeTrash?: boolean;
  /** The workspace's enabled optional features. */
  features: readonly string[];
}

/**
 * Searches one workspace database (each workspace is its own file, so another workspace's rows can
 * never be found). Fills the stems of changed rows first (unless the database is read-only).
 */
export function search(db: Db, options: SearchOptions): SearchResponse {
  const terms = parseQuery(options.q);
  if (terms.length === 0) return { terms: [], results: [], truncated: false };
  refreshSearchStems(db);
  const limit = options.limit ?? SEARCH_LIMIT_DEFAULT;
  const types = options.types && options.types.length > 0 ? new Set(options.types) : null;
  const entities = types ? new Set([...types].map((t) => TYPE_ENTITY[t])) : null;
  const candidates = match(db, terms);
  const docs = new Map(
    (
      db
        .prepare('SELECT doc_id, entity, entity_id, length(title) AS title_length, deleted FROM search_doc WHERE doc_id IN (SELECT value FROM json_each(?))')
        .all(JSON.stringify(candidates.map((c) => c.docId))) as DocRow[]
    ).map((d) => [d.doc_id, d]),
  );
  const ordered = candidates
    .flatMap((c) => {
      const doc = docs.get(c.docId);
      if (!doc) return [];
      if (doc.deleted === 1 && !options.includeTrash) return [];
      // A custom field value is filtered by the type of its item, below.
      if (entities && !entities.has(doc.entity) && doc.entity !== 'custom_field_value') return [];
      const feature = ENTITY_FEATURE[doc.entity];
      if (feature && !options.features.includes(feature)) return [];
      return [{ c, doc }];
    })
    .sort(
      (a, b) =>
        TIER_RANK[a.c.tier] - TIER_RANK[b.c.tier] ||
        b.c.inTitle - a.c.inTitle ||
        (a.doc.title_length ?? 0) - (b.doc.title_length ?? 0) ||
        (a.doc.entity_id < b.doc.entity_id ? 1 : a.doc.entity_id > b.doc.entity_id ? -1 : 0),
    );
  const results: SearchResult[] = [];
  const bodyOf = db.prepare('SELECT body FROM search_doc WHERE doc_id = ?').pluck();
  let more = false;
  // Each item once: an item found by its own text and by a custom field value is listed at its best match.
  const listed = new Set<string>();
  for (const { c, doc } of ordered) {
    const d = describe(db, doc.entity, doc.entity_id);
    if (!d) continue;
    if (types && !types.has(d.type)) continue;
    if (d.feature && !options.features.includes(d.feature)) continue;
    if (d.item?.deleted && !options.includeTrash) continue;
    const entity = d.item?.entity ?? doc.entity;
    const id = d.item?.id ?? doc.entity_id;
    if (listed.has(`${entity}:${id}`)) continue;
    listed.add(`${entity}:${id}`);
    if (results.length >= limit) {
      more = true;
      break;
    }
    results.push({
      entity,
      id,
      type: d.type,
      title: d.title,
      titleSegments: titleSegments(d.title, terms),
      place: d.place,
      tier: c.tier,
      inTitle: c.inTitle > 0,
      snippet: bodySnippet(bodyOf.get(doc.doc_id) as string | null, terms),
      deleted: doc.deleted === 1 || d.item?.deleted === true,
      open: d.open,
    });
  }
  return { terms: terms.map((t) => t.substring || t.words.join(' ')), results, truncated: more };
}
