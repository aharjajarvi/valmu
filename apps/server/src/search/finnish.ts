// Finnish word handling of search (task T-028; spec § 3.3 "Search in Finnish"): the words of a text,
// their Finnish Snowball stems, and the inflection stems of a query word.
//
// SQLite has no Finnish stemmer, so the stems are computed here and stored in `search_doc.stems`.
// The Snowball algorithm (package `snowball-stemmers` 0.6.0, ISC) removes case endings but does not
// undo consonant gradation or stem changes: it stems `tehdas` to `tehdas` and `tehtaan` to `teh`,
// `katu` to `katu` and `kadun` to `kadu`. `inflectionStems` covers the common noun types where the
// stem changes, with rules of Finnish declension applied to the query word (a nominative): their
// results are matched as word prefixes. The pairs that match, and the ones that do not, are the
// tests in apps/server/test/unit/search-finnish.test.ts.
/// <reference path="./snowball-stemmers.d.ts" />
import * as snowballModule from 'snowball-stemmers';

// The package is a UMD module that marks itself `__esModule`: depending on the loader its functions
// are named exports or properties of the default export.
type SnowballApi = typeof snowballModule;
const snowball: SnowballApi =
  typeof snowballModule.newStemmer === 'function' ? snowballModule : (snowballModule as unknown as { default: SnowballApi }).default;
const stemmer = snowball.newStemmer('finnish');

/** Characters of a word, as SQLite's unicode61 tokenizer reads them (its default `categories 'L* N* Co'`). */
export const WORD = /[\p{L}\p{N}\p{Co}]+/gu;
const LETTERS = /^\p{L}+$/u;

/** The words of a text, lower case, in order (repeats kept). */
export function words(text: string | null | undefined): string[] {
  if (!text) return [];
  return text.normalize('NFC').toLowerCase().match(WORD) ?? [];
}

const cache = new Map<string, string>();
const CACHE_MAX = 100_000;

/**
 * The Finnish Snowball stem of one lower-case word. A word with a digit, or of fewer than three
 * letters, has no stem (null): part numbers and codes are matched as words and substrings.
 */
export function stem(word: string): string | null {
  if (word.length < 3 || !LETTERS.test(word)) return null;
  let s = cache.get(word);
  if (s === undefined) {
    s = stemmer.stem(word);
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(word, s);
  }
  return s;
}

/** The value of `search_doc.stems`: the distinct stems of the words of the title and body, space-separated. */
export function stemsOf(title: string | null, body: string | null): string {
  const out = new Set<string>();
  for (const w of [...words(title), ...words(body)]) {
    const s = stem(w);
    if (s !== null) out.add(s);
  }
  return [...out].join(' ');
}

// --- inflection stems of a query word --------------------------------------------------------

const VOWEL = /[aeiouyäöå]/;

/**
 * Consonant gradation, strong grade → weak grade, for the last consonants of a stem (`katu` →
 * `kadu-n`, `kauppa` → `kaupa-n`, `kenkä` → `kengä-n`). Longest ending first.
 */
const STRONG_TO_WEAK: readonly (readonly [string, string])[] = [
  ['kk', 'k'],
  ['pp', 'p'],
  ['tt', 't'],
  ['nk', 'ng'],
  ['mp', 'mm'],
  ['lt', 'll'],
  ['nt', 'nn'],
  ['rt', 'rr'],
  ['ht', 'hd'],
  ['lk', 'l'],
  ['rk', 'r'],
  ['hk', 'h'],
  ['lp', 'lv'],
  ['rp', 'rv'],
];

/** Weak grade → strong grade (`tehdas` → `tehtaa-n`, `rakas` → `rakkaa-n`, `laite` → `laittee-n`). */
const WEAK_TO_STRONG: readonly (readonly [string, string])[] = [
  ['hd', 'ht'],
  ['ng', 'nk'],
  ['mm', 'mp'],
  ['ll', 'lt'],
  ['nn', 'nt'],
  ['rr', 'rt'],
];

function gradeStrongToWeak(base: string): string {
  for (const [from, to] of STRONG_TO_WEAK) if (base.endsWith(from)) return base.slice(0, -from.length) + to;
  const last = base.at(-1) ?? '';
  const before = base.at(-2) ?? '';
  if (!VOWEL.test(before)) return base;
  if (last === 't') return `${base.slice(0, -1)}d`;
  if (last === 'p') return `${base.slice(0, -1)}v`;
  if (last === 'k') return base.slice(0, -1);
  return base;
}

function gradeWeakToStrong(base: string): string {
  for (const [from, to] of WEAK_TO_STRONG) if (base.endsWith(from)) return base.slice(0, -from.length) + to;
  const last = base.at(-1) ?? '';
  const before = base.at(-2) ?? '';
  if (!VOWEL.test(before)) return base;
  if (last === 'k' || last === 'p' || last === 't') return base + last;
  if (last === 'd') return `${base.slice(0, -1)}t`;
  if (last === 'v') return `${base.slice(0, -1)}p`;
  return base;
}

/** The shortest inflection stem used (shorter ones would match too many words). */
const MIN_STEM = 4;

/**
 * The stems the inflected forms of a Finnish noun or adjective start with, for a query word in its
 * basic form: `tehdas` → `tehtaa` (tehtaan, tehtaalla), `sopimus` → `sopimuks` (sopimuksen),
 * `hevonen` → `hevose` (hevosen), `katu` → `kadu` (kadulla), `käsi` → `käde` (käden). A rule of
 * thumb without a dictionary: it also makes stems that no real word has, and those match nothing
 * or, rarely, an unrelated word that starts the same way. Only words of letters, four or more.
 */
export function inflectionStems(word: string): string[] {
  const w = word.toLowerCase();
  if (w.length < MIN_STEM || !LETTERS.test(w)) return [];
  const out: string[] = [];
  const add = (s: string) => out.push(s);
  const harmony = /[aou]/.test(w) ? 'a' : 'ä';
  const last = w.at(-1) ?? '';

  if (w.endsWith('nen')) {
    add(`${w.slice(0, -3)}se`); // hevonen → hevosen
    add(`${w.slice(0, -3)}si`); // hevonen → hevosia
  } else if (w.endsWith('us') || w.endsWith('ys')) {
    add(`${w.slice(0, -1)}ks`); // sopimus → sopimuksen, lämmitys → lämmityksen
    add(`${w.slice(0, -1)}de`); // rakkaus → rakkauden
  } else if (w.endsWith('as') || w.endsWith('äs')) {
    add(`${gradeWeakToStrong(w.slice(0, -2))}${w.at(-2)}${w.at(-2)}`); // tehdas → tehtaan, rakas → rakkaan
  } else if (w.endsWith('es')) {
    add(`${gradeWeakToStrong(w.slice(0, -2))}ee`); // kirves → kirveen
  } else if (w.endsWith('is')) {
    add(`${w.slice(0, -2)}ii`); // kaunis → kauniin
    add(`${w.slice(0, -2)}iks`); // roskis → roskiksen
  } else if (w.endsWith('in')) {
    add(`${gradeWeakToStrong(w.slice(0, -2))}ime`); // lämmönvaihdin → lämmönvaihtimen, keitin → keittimen
    add(`${w.slice(0, -2)}ime`); // puhelin → puhelimen
  } else if (w.endsWith('ton') || w.endsWith('tön')) {
    add(`${w.slice(0, -3)}${harmony === 'a' ? 'ttoma' : 'ttömä'}`); // rahaton → rahattoman
  }

  if (last === 'e' && !w.endsWith('ee') && !w.endsWith('ie')) {
    add(`${gradeWeakToStrong(w.slice(0, -1))}ee`); // laite → laitteen, sade → sateen, kone → koneen
  }
  if (w.endsWith('si')) {
    add(`${w.slice(0, -2)}de`); // käsi → käden, vesi → veden
    add(`${w.slice(0, -1)}e`); // kuusi → kuusen
  }
  if (VOWEL.test(last) && last !== 'e') {
    const base = w.slice(0, -1);
    add(`${gradeStrongToWeak(base)}${last}`); // katu → kadun, kauppa → kaupan, kenkä → kengän
    if (last === 'i') {
      add(`${gradeStrongToWeak(base)}e`); // lahti → lahden
      add(`${base}e`); // putki → putken, kompressori → kompressoreita
    }
  }
  return [...new Set(out)].filter((s) => s.length >= MIN_STEM && s !== w);
}
