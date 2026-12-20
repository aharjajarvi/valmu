// Search in Finnish (task T-028 C1, C2, C5; spec § 3.3 "Search in Finnish", § 12.5 row "Search": "a
// fixed list of Finnish word pairs (inflections, consonant gradation, compounds, part numbers) that
// must find each other, and pairs that must not"). Every pair runs through the real index of
// workspace migration 13: the text is a task title written to a fresh workspace database, the query
// goes through `search()`.
//
// The list of pairs that do NOT match is part of the result: the matching has no dictionary, and a
// change that makes one of them match (or stop matching) has to be noticed and written down.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Db, inflectionStems, search, searchIndexProblems, stem, stemsOf, upgradeDatabase } from '../../src/index.ts';

const NOW = '2026-01-15T09:00:00.000Z';
let dir: string;
let db: Db;
let n = 0;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-unit-search-'));
  db = upgradeDatabase(path.join(dir, 'data.db'), { kind: 'workspace', now: () => new Date(NOW) }).db;
  db.prepare(
    `INSERT INTO container (id, created_at, created_by, updated_at, updated_by, version, deleted_at, kind, name, rank, status)
     VALUES ('01KF0E44M0PR0000000000000P', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, 'project', 'Hanke', 'a', 'active')`,
  ).run();
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Writes a task with this title and returns its ID. */
function task(title: string, body: string | null = null): string {
  const id = `01KF0E44M0TA${String(++n).padStart(14, '0')}`;
  db.prepare(
    `INSERT INTO task (id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, rank, title, body_md, status)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, '01KF0E44M0PR0000000000000P', 'a', ?, ?, 'todo')`,
  ).run(id, title, body);
  return id;
}

/** Whether searching `query` finds the task titled `text` (a new task each time), and in which tier. */
function finds(query: string, text: string): string | null {
  const id = task(text);
  const found = search(db, { q: query, features: [], limit: 100 }).results.find((r) => r.id === id);
  db.prepare('DELETE FROM task WHERE id = ?').run(id);
  return found?.tier ?? null;
}

/** [query, text, why] */
type Pair = readonly [string, string, string];

const MUST_FIND: readonly Pair[] = [
  // Inflection without a change of stem.
  ['kompressori', 'kompressorin', 'genitive (spec § 3.3, C1)'],
  ['talo', 'talossa', 'inessive'],
  ['putki', 'putken', 'genitive, i → e'],
  ['kompressorin', 'kompressori', 'inflected query, basic form in the text: the same Snowball stem'],
  ['huollon', 'huollossa', 'two inflected forms: the same Snowball stem'],
  ['kompressori', 'kompressoreita', 'plural partitive, i → e'],
  // Consonant gradation.
  ['tehdas', 'tehtaan', 'hd → ht and as → aa (spec § 3.3, C2)'],
  ['tehdas', 'tehtaalla', 'adessive of the same'],
  ['katu', 'kadulla', 't → d'],
  ['kauppa', 'kaupan', 'pp → p'],
  ['pöytä', 'pöydällä', 't → d with ä'],
  ['kenkä', 'kengän', 'nk → ng'],
  ['ranta', 'rannalla', 'nt → nn'],
  ['huolto', 'huollon', 'lt → ll'],
  ['lahti', 'lahden', 'ht → hd and i → e'],
  ['rakas', 'rakkaan', 'k → kk and as → aa'],
  ['hammas', 'hampaan', 'mm → mp'],
  ['laite', 'laitteen', 't → tt and e → ee'],
  // A change of stem.
  ['sopimus', 'sopimuksen', 'us → uks'],
  ['mittaus', 'mittauksen', 'us → uks'],
  ['rakkaus', 'rakkauden', 'us → ude'],
  ['hevonen', 'hevosen', 'nen → se'],
  ['käsi', 'käden', 'si → de'],
  ['vesi', 'vedessä', 'si → de'],
  ['kaunis', 'kauniin', 'is → ii'],
  ['puhelin', 'puhelimen', 'in → ime'],
  ['lämmönvaihdin', 'lämmönvaihtimen', 'd → t and in → ime'],
  ['keitin', 'keittimen', 't → tt and in → ime'],
  ['kone', 'koneen', 'e → ee'],
  // Compounds: the query is the last part.
  ['mittaus', 'energianmittaus', 'compound (spec § 3.3, C1)'],
  ['kompressori', 'ilmakompressori', 'compound'],
  ['huolto', 'vuosihuolto', 'compound'],
  ['energia', 'energianmittaus', 'the first part of a compound: a word prefix'],
  // Part numbers and codes.
  ['SD25', 'SD2500', 'start of a part number (spec § 3.3, C1)'],
  ['2500', 'SD2500', 'end of a part number'],
  ['P9031', 'P903101', 'start of a P-number'],
  ['sd-25', 'SD-2500', 'with a hyphen'],
  // Case, and the letters å, ä, ö.
  ['äänekoski', 'ÄÄNEKOSKI', 'upper and lower case of ä'],
  ['Åbo', 'åbo', 'upper and lower case of å'],
];

const MUST_NOT_FIND: readonly Pair[] = [
  ['tehdas', 'tehdä', 'another word with the same start'],
  ['talo', 'tali', 'one letter differs'],
  ['kauppa', 'kaupunki', 'another word with the same start'],
  ['katu', 'kattila', 'another word with the same start'],
  ['mittaus', 'mittari', 'another word with the same start'],
  ['SD25', 'SD2', 'the text is shorter than the query'],
  ['SD2500', 'SD25', 'the query is longer than the text'],
  ['sää', 'saa', 'ä is not a'],
  ['aanekoski', 'Äänekoski', 'a is not ä: no folding of åäö'],
  ['kone', 'kana', 'unrelated'],
];

/**
 * Finnish forms that the index does NOT find (no dictionary). Each is asserted, so that a change
 * of the matching is noticed and this list is corrected.
 */
const KNOWN_MISSES: readonly Pair[] = [
  ['joki', 'joen', 'k → nothing and i → e: the stem "joe" is shorter than four letters'],
  ['aika', 'ajan', 'k → j: irregular gradation'],
  ['tehtaan', 'tehdas', 'an inflected query does not find the basic form when the stem changes'],
  ['käden', 'käsi', 'the same, for si → de'],
  ['huolto', 'vuosihuollon', 'an inflected compound whose last part changes its stem'],
  ['mies', 'miehen', 'es → ehe: not a rule'],
];

describe('C1, C5: Finnish word pairs that must find each other (spec § 12.5 "Search")', () => {
  for (const [query, text, why] of MUST_FIND) {
    it(`"${query}" finds "${text}" (${why})`, () => {
      expect(finds(query, text)).not.toBeNull();
    });
  }
});

describe('C5: Finnish word pairs that must not find each other (spec § 12.5 "Search")', () => {
  for (const [query, text, why] of MUST_NOT_FIND) {
    it(`"${query}" does not find "${text}" (${why})`, () => {
      expect(finds(query, text)).toBeNull();
    });
  }
});

describe('C5: Finnish forms the index does not find (stated, not hidden)', () => {
  for (const [query, text, why] of KNOWN_MISSES) {
    it(`"${query}" does not find "${text}" (${why})`, () => {
      expect(finds(query, text)).toBeNull();
    });
  }
});

describe('C2: an exact word ranks above a stem match, and a stem match above a substring', () => {
  it('tehdas: "Tehdas ja sen piha-alue" (exact), then "Tehtaan katto" (stem), then "Kokotehdas" (substring), although the shorter title comes first within a tier', () => {
    const substring = task('Kokotehdas');
    const stemMatch = task('Tehtaan katto');
    const exact = task('Tehdas ja sen piha-alue');
    const results = search(db, { q: 'tehdas', features: [] }).results.filter((r) => [exact, stemMatch, substring].includes(r.id));
    expect(results.map((r) => [r.id, r.tier])).toEqual([
      [exact, 'exact'],
      [stemMatch, 'stem'],
      [substring, 'substring'],
    ]);
    for (const id of [exact, stemMatch, substring]) db.prepare('DELETE FROM task WHERE id = ?').run(id);
  });

  it('within a tier, a match in the title comes before a match in the body only', () => {
    const inBody = task('Muistio', 'kompressori vaihdettu');
    const inTitle = task('Kompressori');
    const ids = search(db, { q: 'kompressori', features: [] }).results.map((r) => r.id).filter((id) => id === inBody || id === inTitle);
    expect(ids).toEqual([inTitle, inBody]);
    for (const id of [inBody, inTitle]) db.prepare('DELETE FROM task WHERE id = ?').run(id);
  });

  it('one- and two-character queries match the start of a word of a title only (spec § 3.3)', () => {
    const title = task('Ilmanvaihto');
    const body = task('Muistio', 'ilmanvaihto');
    const ids = search(db, { q: 'il', features: [] }).results.map((r) => r.id);
    expect(ids).toContain(title);
    expect(ids).not.toContain(body);
    expect(search(db, { q: 'va', features: [] }).results.map((r) => r.id)).not.toContain(title);
    for (const id of [title, body]) db.prepare('DELETE FROM task WHERE id = ?').run(id);
  });

  it('every word of the query must match', () => {
    const both = task('Tehtaan kompressori');
    const one = task('Tehtaan katto');
    const ids = search(db, { q: 'tehdas kompressori', features: [] }).results.map((r) => r.id);
    expect(ids).toContain(both);
    expect(ids).not.toContain(one);
    for (const id of [both, one]) db.prepare('DELETE FROM task WHERE id = ?').run(id);
  });

  it('after these writes and deletes the index still equals the tables', () => {
    expect(searchIndexProblems(db)).toEqual([]);
  });
});

describe('the Finnish word functions', () => {
  it('stem: the Snowball stem of a word of letters; none for a word with a digit or under three letters', () => {
    expect(stem('kompressorin')).toBe('kompressor');
    expect(stem('kompressori')).toBe('kompressor');
    expect(stem('sd2500')).toBeNull();
    expect(stem('ja')).toBeNull();
    expect(stemsOf('Tehtaan kompressorin SD2500', 'ja kompressori')).toBe('teh kompressor');
  });

  it('inflectionStems: the inflection stems of a basic form, four letters or more', () => {
    expect(inflectionStems('tehdas')).toEqual(['tehtaa']);
    expect(inflectionStems('sopimus')).toEqual(['sopimuks', 'sopimude']);
    expect(inflectionStems('katu')).toEqual(['kadu']);
    expect(inflectionStems('talo')).toEqual([]);
    expect(inflectionStems('sd25')).toEqual([]);
    expect(inflectionStems('joki')).toEqual(['joke']);
  });
});
