// The quick-capture parser (task T-012; spec UC1, UC32, § 6 "Capture line", § 6.2 "Input is
// language-independent"). Pure functions, shared by the client (the chips before `Enter`) and the
// server (`POST /api/w/:id/capture`), so the chips and the saved task come from the same code
// (T-012 trap T2). Nothing here reads the system clock or the process time zone: the caller gives
// the instant and the workspace time zone.
//
// | Step | Function | Result |
// |---|---|---|
// | 1 | `splitCapturePrefix(text, prefixes)` | The workspace capture prefix at the start of the line (spec § 3.1), and the rest |
// | 2 | `parseCapture(text, { now, timeZone, sites })` | The tokens with their place in the text; dates as calendar dates |
// | 3 | `resolveCapture(parsed, data, context, choices)` | One chip per token, the task's fields, and whether the capture may be saved |
//
// Token rules:
// - A token is one whitespace-delimited word. A sigil (`#`, `+`, `%`, `@`, `>`) counts only at the
//   start of a word, so `C#`, `1+1`, `a@b.fi` and `https://x.fi/#a` are text. The rest of the word
//   is letters, digits, `_` and `-` (not first or last) and contains at least one letter, so
//   `#123`, `+358401234567` and `>5` are text too.
// - `!1`, `!2`, `!3` are the priority.
// - `+site` is a token only while the workspace has the feature `sites`; otherwise `+` is text
//   (spec § 3.1: a disabled feature's capture token disappears).
// - Dates are read only at the END of the line: in the run of words after the last word that is
//   not a token or a date. "Lähetä raportti to Timolle" keeps `to` (Thursday) as text; "Raportti
//   to" is due on Thursday. One date per line; a second date word before it ends the run.
// - Case does not matter. Finnish and English words are read whatever the UI language.
import { addDays, type CalendarDate, calendarDateIn, isoWeek, isoWeekday, parseCalendarDate } from './dates.ts';

export const CAPTURE_TOKEN_KINDS = ['project', 'site', 'priority', 'tag', 'owner', 'waiting', 'date'] as const;
export type CaptureTokenKind = (typeof CAPTURE_TOKEN_KINDS)[number];

/** The sigil of each word token kind. */
export const CAPTURE_SIGILS = { project: '#', site: '+', tag: '%', owner: '@', waiting: '>' } as const;
type SigilKind = keyof typeof CAPTURE_SIGILS;

export interface CaptureToken {
  kind: CaptureTokenKind;
  /** The token as typed, e.g. `#covec`, `!1`, `ens viikolla`. */
  raw: string;
  /** Offsets of `raw` in the parsed text: `text.slice(start, end) === raw`. */
  start: number;
  end: number;
  /** The word after the sigil (`covec` of `#covec`); for a date or a priority, `raw`. */
  value: string;
  /** Set for `priority`. */
  priority?: 1 | 2 | 3;
  /** Set for `date`: the calendar date in the workspace time zone. */
  date?: CalendarDate;
}

export interface ParsedCapture {
  /** The parsed text (without a capture prefix). */
  text: string;
  /** Every token, in the order of the text. */
  tokens: CaptureToken[];
}

export interface ParseOptions {
  /** The instant of the capture: "today" is its calendar date in `timeZone`. */
  now: Date;
  /** The workspace time zone (spec § 3.3), e.g. `Europe/Helsinki`. */
  timeZone: string;
  /** Whether the workspace has the optional feature `sites`; without it `+word` is text. */
  sites: boolean;
}

// --- the capture prefix (spec § 3.1) -------------------------------------------------------------

/**
 * The capture prefix at the start of `text` (spec § 3.1: "A workspace's capture prefix at the start
 * of the line overrides it for a single capture without switching"). A prefix counts when the line
 * starts with it (case does not matter) and it ends with `:` or is followed by a space. The longest
 * matching prefix wins. `rest` is the text after it, without the leading spaces.
 */
export function splitCapturePrefix(text: string, prefixes: readonly string[]): { prefix: string | null; rest: string } {
  const lower = text.toLowerCase();
  let best: string | null = null;
  for (const p of prefixes) {
    const prefix = p.toLowerCase();
    if (prefix === '' || !lower.startsWith(prefix)) continue;
    const next = text.charAt(prefix.length);
    if (!prefix.endsWith(':') && next !== '' && !/\s/.test(next)) continue;
    if (best === null || prefix.length > best.length) best = prefix;
  }
  if (best === null) return { prefix: null, rest: text };
  return { prefix: best, rest: text.slice(best.length).replace(/^\s+/, '') };
}

// --- words and tokens ----------------------------------------------------------------------------

interface Word {
  text: string;
  lower: string;
  start: number;
  end: number;
}

function words(text: string): Word[] {
  return [...text.matchAll(/\S+/gu)].map((m) => ({ text: m[0], lower: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
}

/** The word after a sigil: letters, digits, `_`, `-` (not first or last), at least one letter. */
const TOKEN_WORD = /^[\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}])?$/u;
const HAS_LETTER = /\p{L}/u;

/** Whether `value` can follow a sigil (`#`, `+`, `%`, `@`, `>`). */
export function isTokenWord(value: string): boolean {
  return TOKEN_WORD.test(value) && HAS_LETTER.test(value);
}

const SIGIL_KINDS: ReadonlyMap<string, SigilKind> = new Map(Object.entries(CAPTURE_SIGILS).map(([kind, sigil]) => [sigil, kind as SigilKind]));

function sigilToken(word: Word, sites: boolean): CaptureToken | null {
  const priority = /^!([123])$/.exec(word.text);
  if (priority) return { kind: 'priority', raw: word.text, start: word.start, end: word.end, value: word.text, priority: Number(priority[1]) as 1 | 2 | 3 };
  const kind = SIGIL_KINDS.get(word.text.charAt(0));
  if (!kind || (kind === 'site' && !sites)) return null;
  const value = word.text.slice(1);
  if (!isTokenWord(value)) return null;
  return { kind, raw: word.text, start: word.start, end: word.end, value };
}

// --- dates ---------------------------------------------------------------------------------------

/** Weekday words, Finnish and English, by ISO weekday (1 = Monday). */
const WEEKDAY_WORDS: ReadonlyMap<string, number> = new Map(
  (
    [
      [1, ['ma', 'maanantai', 'maanantaina', 'mon', 'monday']],
      [2, ['ti', 'tiistai', 'tiistaina', 'tue', 'tues', 'tuesday']],
      [3, ['ke', 'keskiviikko', 'keskiviikkona', 'wed', 'wednesday']],
      [4, ['to', 'torstai', 'torstaina', 'thu', 'thur', 'thurs', 'thursday']],
      [5, ['pe', 'perjantai', 'perjantaina', 'fri', 'friday']],
      [6, ['la', 'lauantai', 'lauantaina', 'sat', 'saturday']],
      [7, ['su', 'sunnuntai', 'sunnuntaina', 'sun', 'sunday']],
    ] as const
  ).flatMap(([day, list]) => list.map((w) => [w, day] as const)),
);

/** Days from today of the relative day words. */
const RELATIVE_DAYS: ReadonlyMap<string, number> = new Map([
  ['tänään', 0],
  ['tanaan', 0],
  ['today', 0],
  ['huomenna', 1],
  ['tomorrow', 1],
  ['ylihuomenna', 2],
]);

const NEXT_WORDS = new Set(['ens', 'ens.', 'ensi']);
const WEEK_WORDS_FI = new Set(['viikolla', 'viikko']);
const WEEK_NUMBER_WORDS = new Set(['vko', 'vk', 'viikko', 'viikolla', 'wk', 'week']);

/** Monday of ISO week `week` of ISO year `year`, or null when that year has no such week (week 53). */
export function mondayOfIsoWeek(year: number, week: number): CalendarDate | null {
  if (!Number.isInteger(week) || week < 1 || week > 53) return null;
  const jan4 = parseCalendarDate(`${String(year).padStart(4, '0')}-01-04`);
  if (jan4 === null) return null;
  const monday = addDays(addDays(jan4, 1 - isoWeekday(jan4)), (week - 1) * 7);
  const w = isoWeek(monday);
  return w.year === year && w.week === week ? monday : null;
}

/** The next date (today included) with the ISO weekday `day`. */
function nextWeekday(today: CalendarDate, day: number): CalendarDate {
  return addDays(today, (day - isoWeekday(today) + 7) % 7);
}

/**
 * Week `week`: its Monday in the current ISO year while that week has not ended, otherwise in the
 * next ISO year; null when neither year has the week (week 53).
 */
function weekDate(today: CalendarDate, week: number): CalendarDate | null {
  const { year } = isoWeek(today);
  for (const y of [year, year + 1]) {
    const monday = mondayOfIsoWeek(y, week);
    if (monday !== null && addDays(monday, 6) >= today) return monday;
  }
  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** `d.m.` (the next such date, today included) or `d.m.yyyy`; null when it is not a real date. */
function dottedDate(today: CalendarDate, word: string): CalendarDate | null {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})?$/.exec(word);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  if (m[3] !== undefined) return parseCalendarDate(`${m[3]}-${pad2(month)}-${pad2(day)}`);
  const year = Number(today.slice(0, 4));
  const thisYear = parseCalendarDate(`${year}-${pad2(month)}-${pad2(day)}`);
  if (thisYear !== null && thisYear >= today) return thisYear;
  for (const y of [year + 1, year + 2, year + 3, year + 4]) {
    // 29.2. after the leap day of this year: the next leap year (at most four years on).
    const next = parseCalendarDate(`${y}-${pad2(month)}-${pad2(day)}`);
    if (next !== null) return next;
  }
  return null;
}

/** A date written as one word, or null. */
function oneWordDate(today: CalendarDate, word: string): CalendarDate | null {
  const weekday = WEEKDAY_WORDS.get(word);
  if (weekday !== undefined) return nextWeekday(today, weekday);
  const relative = RELATIVE_DAYS.get(word);
  if (relative !== undefined) return addDays(today, relative);
  const glued = /^(vko|vk|wk)(\d{1,2})$/.exec(word);
  if (glued) return weekDate(today, Number(glued[2]));
  if (/^\d{4}-\d{2}-\d{2}$/.test(word)) return parseCalendarDate(word);
  return dottedDate(today, word);
}

/** A date written as two words (`ens viikolla`, `next week`, `vko 9`), or null. */
function twoWordDate(today: CalendarDate, first: string, second: string): CalendarDate | null {
  if ((NEXT_WORDS.has(first) && WEEK_WORDS_FI.has(second)) || (first === 'next' && second === 'week')) {
    return addDays(today, 8 - isoWeekday(today));
  }
  if (WEEK_NUMBER_WORDS.has(first) && /^\d{1,2}$/.test(second)) return weekDate(today, Number(second));
  return null;
}

// --- parsing -------------------------------------------------------------------------------------

/**
 * Parses one capture line. Never throws on any text; an unknown time zone throws `RangeError` (it
 * is the caller's setting, not input).
 */
export function parseCapture(text: string, options: ParseOptions): ParsedCapture {
  const today = calendarDateIn(options.now, options.timeZone);
  const list = words(text);
  const tokens: CaptureToken[] = [];
  const sigil = list.map((w) => sigilToken(w, options.sites));
  for (const t of sigil) if (t) tokens.push(t);

  // Dates: from the end of the line, over tokens, until the first word that is neither.
  let date: CaptureToken | null = null;
  let i = list.length - 1;
  while (i >= 0) {
    if (sigil[i]) {
      i -= 1;
      continue;
    }
    const last = list[i] as Word;
    const prev = i > 0 && !sigil[i - 1] ? list[i - 1] : undefined;
    let found: { date: CalendarDate; first: Word } | null = null;
    if (prev) {
      const d = twoWordDate(today, prev.lower, last.lower);
      if (d) found = { date: d, first: prev };
    }
    if (!found) {
      const d = oneWordDate(today, last.lower);
      if (d) found = { date: d, first: last };
    }
    if (!found || date) break;
    const raw = text.slice(found.first.start, last.end);
    date = { kind: 'date', raw, start: found.first.start, end: last.end, value: raw, date: found.date };
    i = list.indexOf(found.first) - 1;
  }
  if (date) tokens.push(date);
  tokens.sort((a, b) => a.start - b.start);
  return { text, tokens };
}

// --- resolution (spec UC32 "Capture codes") ------------------------------------------------------

/** A project or an area that a `#` token can name (live, not in the trash). */
export interface CaptureContainer {
  id: string;
  kind: 'project' | 'area';
  name: string;
  captureCode: string | null;
  /** T-013: the default site of the project's new tasks; it applies only while that site is in `sites`. */
  siteId?: string | null;
}

/** A site that a `+` token can name (T-013): live and not archived (spec UC32 "Archive hides a site from … capture"). */
export interface CaptureSite {
  id: string;
  name: string;
  captureCode: string | null;
}

/** A tag that a `%` token can name (T-019): a live tag of the workspace. */
export interface CaptureTag {
  id: string;
  name: string;
}

/** A person or an organization that `@` and `>` can name (live). */
export interface CaptureNamed {
  id: string;
  name: string;
}

export interface CaptureData {
  inboxId: string;
  containers: readonly CaptureContainer[];
  people: readonly CaptureNamed[];
  organizations: readonly CaptureNamed[];
  /** T-013: the sites `+` resolves against; empty or left out while the feature `sites` is off. */
  sites?: readonly CaptureSite[];
  /** T-019: the live tags `%` resolves against (tags are core, spec § 3.1). */
  tags?: readonly CaptureTag[];
}

export type CaptureWaiting = { personId: string } | { organizationId: string };

/** What the user picked for an ambiguous token. A choice that is not one of the candidates is ignored. */
export interface CaptureChoices {
  project?: string | undefined;
  owner?: string | undefined;
  waiting?: CaptureWaiting | undefined;
  /** T-013: the site picked for an ambiguous `+` token. */
  site?: string | undefined;
  /**
   * T-019: the tag picked for an ambiguous `%` token, by the token's value in lower case (several
   * `%` tokens are allowed, so one choice per value).
   */
  tags?: Readonly<Record<string, string>> | undefined;
}

export type CaptureTargetKind = 'project' | 'area' | 'person' | 'organization' | 'site' | 'tag';

export interface CaptureTarget {
  kind: CaptureTargetKind;
  id: string;
}

/**
 * - `set`: the token gives the task this value; its text leaves the title.
 * - `unknown`: nothing matches; the text stays in the title and the field keeps its default
 *   (an unknown `#x` puts the task into the Inbox with a warning, spec UC32; an unknown `+x` leaves
 *   the task without a site, and its chip offers "create site x", T-013; an unknown `%x` adds no
 *   tag, and its chip offers "create tag x", T-019).
 * - `ambiguous`: several match; nothing is saved until the user chooses (spec UC32).
 * - `duplicate`: a second token of a kind that takes one value; nothing is saved until one is removed.
 */
export type CaptureChipState = 'set' | 'unknown' | 'ambiguous' | 'duplicate';

export interface CaptureChip {
  token: CaptureToken;
  state: CaptureChipState;
  /** `set` for `project`, `owner`, `waiting`, `site`, `tag`. */
  target?: CaptureTarget;
  /** `ambiguous`: every match, in the order of the data. */
  candidates?: CaptureTarget[];
  /** `set` for `project` and `site`: it matched the capture code exactly (not a name prefix). */
  byCode?: boolean;
}

/** The fields of the task a capture creates: what the chips show and what the server saves. */
export interface CaptureFields {
  containerId: string;
  title: string;
  priority: 1 | 2 | 3 | null;
  dueDate: CalendarDate | null;
  /** Null: the line names no owner, and the task gets the default owner ("me", `T-014`). */
  owner: string | null;
  waitingOn: CaptureWaiting | null;
  /**
   * T-013: the site of the task: a `+` token's, else the default site of the project or area the
   * task goes to (when that site can be picked); null for none. A `+` token that is not set leaves
   * the task without a site rather than with the default, so a typo never lands on a guessed site.
   */
  siteId: string | null;
  /**
   * T-019: the tags of the `%` tokens that are set, each once, in the order of the text. An unknown
   * or ambiguous `%x` adds nothing (an ambiguous one blocks the save until the user chooses).
   */
  tagIds: string[];
}

export type CaptureProblem = 'title-empty' | 'title-too-long' | 'ambiguous' | 'duplicate';

export interface ResolvedCapture {
  chips: CaptureChip[];
  fields: CaptureFields;
  /** Where the container came from: a `#` token, the open page, or the Inbox. */
  containerFrom: 'token' | 'page' | 'inbox';
  /** T-037 O6: where the site came from: a `+` token, the open site page, the project's default, or none. */
  siteFrom: 'token' | 'page' | 'project' | null;
  /** Why the capture cannot be saved; empty when it can. */
  problems: CaptureProblem[];
}

/** The longest title a task may have (`TASK_TITLE_MAX` of the task API). */
const TITLE_MAX = 500;

function lower(s: string): string {
  return s.toLowerCase();
}

/**
 * The rows a `#` or `+` value names: the row whose capture code is the value (ignoring case), and
 * otherwise every row whose capture code or name starts with it, each once, in the order of the
 * data (T-037 O3, finding F1 of T-032: codes are what one types, so a prefix of a code lists its
 * row like a prefix of the name). The exact code wins over every prefix (spec UC32 "exact code
 * match, then a unique … prefix"); several prefix matches are for the user to choose (D-037).
 */
function codeOrPrefix<T extends { captureCode: string | null; name: string }>(rows: readonly T[], value: string): { byCode: T | null; byPrefix: T[] } {
  const v = lower(value);
  const byCode = rows.find((r) => r.captureCode !== null && lower(r.captureCode) === v) ?? null;
  return { byCode, byPrefix: rows.filter((r) => (r.captureCode !== null && lower(r.captureCode).startsWith(v)) || lower(r.name).startsWith(v)) };
}

function projectMatches(data: CaptureData, value: string): { byCode: CaptureContainer | null; byName: CaptureContainer[] } {
  const m = codeOrPrefix(data.containers, value);
  return { byCode: m.byCode, byName: m.byPrefix };
}

function containerTarget(c: CaptureContainer): CaptureTarget {
  return { kind: c.kind, id: c.id };
}

/** The live people (and, for `>`, organizations) whose name starts with `value`. */
export function namedMatches(data: CaptureData, value: string, withOrganizations: boolean): CaptureTarget[] {
  const v = lower(value);
  const people = data.people.filter((p) => lower(p.name).startsWith(v)).map((p): CaptureTarget => ({ kind: 'person', id: p.id }));
  if (!withOrganizations) return people;
  return [...people, ...data.organizations.filter((o) => lower(o.name).startsWith(v)).map((o): CaptureTarget => ({ kind: 'organization', id: o.id }))];
}

/**
 * The sites a `+` token matches (T-013, spec UC32 "exact code match, then a unique name prefix"):
 * the exact code alone, otherwise every site whose code or name starts with the value (T-037 O3).
 */
export function siteCandidates(data: CaptureData, value: string): CaptureTarget[] {
  const m = codeOrPrefix(data.sites ?? [], value);
  if (m.byCode) return [{ kind: 'site', id: m.byCode.id }];
  return m.byPrefix.map((s): CaptureTarget => ({ kind: 'site', id: s.id }));
}

/**
 * The tags a `%` token matches (T-019, spec UC24: "chosen from a picker … so a typo can't create a
 * near-duplicate"): the tag whose whole name is the value (ignoring case) alone, otherwise every tag
 * whose name starts with it.
 */
export function tagCandidates(data: CaptureData, value: string): CaptureTarget[] {
  const v = lower(value);
  const tags = data.tags ?? [];
  const exact = tags.find((t) => lower(t.name) === v);
  if (exact) return [{ kind: 'tag', id: exact.id }];
  return tags.filter((t) => lower(t.name).startsWith(v)).map((t): CaptureTarget => ({ kind: 'tag', id: t.id }));
}

/** The projects and areas a `#` token matches: the exact code alone, otherwise every code or name prefix match (T-037 O3). */
export function projectCandidates(data: CaptureData, value: string): CaptureTarget[] {
  const m = projectMatches(data, value);
  return m.byCode ? [containerTarget(m.byCode)] : m.byName.map(containerTarget);
}

function sameTarget(a: CaptureTarget, b: CaptureTarget): boolean {
  return a.kind === b.kind && a.id === b.id;
}

function waitingChoice(choice: CaptureWaiting | undefined): CaptureTarget | undefined {
  if (!choice) return undefined;
  return 'personId' in choice ? { kind: 'person', id: choice.personId } : { kind: 'organization', id: choice.organizationId };
}

/** One chip from its candidates: one is set, none is unknown, several need a choice. */
function chipFrom(token: CaptureToken, candidates: CaptureTarget[], choice: CaptureTarget | undefined): CaptureChip {
  const [only] = candidates;
  if (candidates.length === 1 && only) return { token, state: 'set', target: only };
  if (candidates.length === 0) return { token, state: 'unknown' };
  const chosen = choice ? candidates.find((c) => sameTarget(c, choice)) : undefined;
  return chosen ? { token, state: 'set', target: chosen } : { token, state: 'ambiguous', candidates };
}

/** The text without the given ranges, spaces collapsed and trimmed. */
function titleWithout(text: string, ranges: readonly { start: number; end: number }[]): string {
  let out = '';
  let at = 0;
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    out += `${text.slice(at, r.start)} `;
    at = r.end;
  }
  out += text.slice(at);
  return out.replace(/\s+/gu, ' ').trim();
}

/** The kinds that take one value: a second token of one of them is a duplicate. */
const SINGLE_KINDS: ReadonlySet<CaptureTokenKind> = new Set(['project', 'site', 'priority', 'owner', 'waiting', 'date']);

/**
 * Resolves the tokens against the workspace's data (spec UC32: "exact code match, then a unique
 * name prefix. If a prefix matches several, capture shows them as suggestions and does not
 * guess"). `defaultContainerId` is the project or area of the open page (spec UC1); when it is not
 * a live project, area or the Inbox, the Inbox is the default. `defaultSiteId` (T-037 O6) is the site
 * of the open site page: the task gets it unless a `+` token is given; it applies only when it is
 * one of `data.sites` (so never while the feature `sites` is off), and it comes before the default
 * site of the project.
 */
export function resolveCapture(
  parsed: ParsedCapture,
  data: CaptureData,
  context: { defaultContainerId: string | null; defaultSiteId?: string | null | undefined },
  choices: CaptureChoices = {},
): ResolvedCapture {
  const counts = new Map<CaptureTokenKind, number>();
  for (const t of parsed.tokens) counts.set(t.kind, (counts.get(t.kind) ?? 0) + 1);

  const chips = parsed.tokens.map((token): CaptureChip => {
    if (SINGLE_KINDS.has(token.kind) && (counts.get(token.kind) ?? 0) > 1) return { token, state: 'duplicate' };
    switch (token.kind) {
      case 'project': {
        const m = projectMatches(data, token.value);
        if (m.byCode) return { token, state: 'set', target: containerTarget(m.byCode), byCode: true };
        const candidates = m.byName.map(containerTarget);
        return chipFrom(token, candidates, candidates.find((c) => c.id === choices.project));
      }
      case 'owner': {
        const chosen = choices.owner;
        return chipFrom(token, namedMatches(data, token.value, false), chosen ? { kind: 'person', id: chosen } : undefined);
      }
      case 'waiting':
        return chipFrom(token, namedMatches(data, token.value, true), waitingChoice(choices.waiting));
      case 'site': {
        // T-013: the parser makes `+x` a token only while the feature `sites` is on.
        const candidates = siteCandidates(data, token.value);
        const byCode = (data.sites ?? []).some((s) => s.captureCode !== null && lower(s.captureCode) === lower(token.value));
        const chip = chipFrom(token, candidates, candidates.find((c) => c.id === choices.site));
        return byCode && chip.state === 'set' ? { ...chip, byCode: true } : chip;
      }
      case 'tag': {
        // T-019: resolved like `+site`; several `%` tokens are allowed, each with its own choice.
        const candidates = tagCandidates(data, token.value);
        const chosen = choices.tags?.[lower(token.value)];
        return chipFrom(token, candidates, chosen ? { kind: 'tag', id: chosen } : undefined);
      }
      default:
        // `priority` and `date`: the parser has already read their value.
        return { token, state: 'set' };
    }
  });

  const setChip = (kind: CaptureTokenKind) => chips.find((c) => c.token.kind === kind && c.state === 'set');
  const project = setChip('project')?.target;
  const live = new Set([data.inboxId, ...data.containers.map((c) => c.id)]);
  // An unknown `#x` sends the task to the Inbox, not to the open page's project (spec UC32).
  const unknownProject = chips.some((c) => c.token.kind === 'project' && c.state === 'unknown');
  const fromPage = !unknownProject && context.defaultContainerId !== null && live.has(context.defaultContainerId) ? context.defaultContainerId : null;
  const containerId = project?.id ?? fromPage ?? data.inboxId;
  const containerFrom = project ? 'token' : fromPage !== null && fromPage !== data.inboxId ? 'page' : 'inbox';
  const waiting = setChip('waiting')?.target;
  // T-013: the `+` token's site; without a `+` token, the site of the open site page (T-037 O6),
  // else the default site of the target project. A default applies only while it can be picked.
  const siteToken = chips.some((c) => c.token.kind === 'site');
  const pickable = (id: string | null | undefined): id is string => id != null && (data.sites ?? []).some((s) => s.id === id);
  const projectSite = data.containers.find((c) => c.id === containerId)?.siteId ?? null;
  const defaultSite = pickable(context.defaultSiteId) ? context.defaultSiteId : pickable(projectSite) ? projectSite : null;
  const tokenSite = setChip('site')?.target?.id;
  const siteId = tokenSite ?? (siteToken ? null : defaultSite);
  const siteFrom = tokenSite ? 'token' : siteId === null ? null : siteId === context.defaultSiteId ? 'page' : 'project';
  const fields: CaptureFields = {
    containerId,
    title: titleWithout(
      parsed.text,
      chips.filter((c) => c.state === 'set').map((c) => c.token),
    ),
    priority: setChip('priority')?.token.priority ?? null,
    dueDate: setChip('date')?.token.date ?? null,
    owner: setChip('owner')?.target?.id ?? null,
    waitingOn: waiting ? (waiting.kind === 'person' ? { personId: waiting.id } : { organizationId: waiting.id }) : null,
    siteId,
    tagIds: [...new Set(chips.filter((c) => c.token.kind === 'tag' && c.state === 'set' && c.target).map((c) => (c.target as CaptureTarget).id))],
  };

  const problems: CaptureProblem[] = [];
  if (fields.title === '') problems.push('title-empty');
  if (fields.title.length > TITLE_MAX) problems.push('title-too-long');
  if (chips.some((c) => c.state === 'ambiguous')) problems.push('ambiguous');
  if (chips.some((c) => c.state === 'duplicate')) problems.push('duplicate');
  return { chips, fields, containerFrom, siteFrom, problems };
}

/** Whether two captures would create the same task (the server's check of the client's chips, C3). */
export function sameCaptureFields(a: CaptureFields, b: CaptureFields): boolean {
  return canonicalFields(a) === canonicalFields(b);
}

function canonicalFields(f: CaptureFields): string {
  const w = f.waitingOn;
  return JSON.stringify([
    f.containerId,
    f.title,
    f.priority,
    f.dueDate,
    f.owner,
    w ? ('personId' in w ? ['p', w.personId] : ['o', w.organizationId]) : null,
    f.siteId ?? null,
    f.tagIds ?? [],
  ]);
}

// --- suggested capture codes (spec UC32: "New projects get a suggested code from their name") ----

/** The longest capture code (spec UC32: 1–12 letters or digits). */
export const CAPTURE_CODE_MAX = 12;
const SUGGESTED_CODE_LENGTH = 8;

/**
 * A suggested capture code for a new project or area: the first run of letters and digits in the
 * name that has a letter (a code without a letter cannot be typed as a token), lower case, at most
 * 8 characters; when that code is taken, a number is added (`covec2`). Empty when the name has no
 * letter.
 */
export function suggestCaptureCode(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(lower));
  const first = lower(name)
    .split(/[^\p{L}\p{N}]+/u)
    .find((w) => HAS_LETTER.test(w));
  if (!first) return '';
  const base = [...first].slice(0, SUGGESTED_CODE_LENGTH).join('');
  if (!used.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const code = `${base}${n}`;
    if (!used.has(code)) return code;
  }
  return '';
}
