// The capture parser (task T-012 C1, C2, C6; spec UC1, UC32, § 6.2 "Input is language-independent",
// § 12.5 "Unit": capture parser with a fixed clock, year change and week 53; "Property-based":
// parser never throws on arbitrary input). Trap T1: every date test fixes the clock, and the
// weekday words are checked on each day of a week, across a year end and in week 53.
// Reference day: Thursday 2026-01-15, ISO week 3 (the test kit's clock is 2026-01-15T09:00Z).
import { underEveryProcessTimeZone } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import {
  type CaptureData,
  type CaptureToken,
  isCalendarDate,
  mondayOfIsoWeek,
  parseCapture,
  projectCandidates,
  resolveCapture,
  sameCaptureFields,
  siteCandidates,
  splitCapturePrefix,
  suggestCaptureCode,
} from '../src/index.ts';

const HELSINKI = 'Europe/Helsinki';
const THURSDAY = '2026-01-15T09:00:00.000Z';

function parse(text: string, now = THURSDAY, timeZone = HELSINKI, sites = false) {
  return parseCapture(text, { now: new Date(now), timeZone, sites });
}

/** The tokens as `kind:value` (a date as `date:YYYY-MM-DD`, a priority as `priority:n`). */
function tokens(text: string, now = THURSDAY, timeZone = HELSINKI, sites = false): string[] {
  return parse(text, now, timeZone, sites).tokens.map((t: CaptureToken) =>
    t.kind === 'date' ? `date:${t.date}` : t.kind === 'priority' ? `priority:${t.priority}` : `${t.kind}:${t.value}`,
  );
}

/** The date of the line, or null. */
function dateOf(text: string, now = THURSDAY, timeZone = HELSINKI): string | null {
  return parse(text, now, timeZone).tokens.find((t) => t.kind === 'date')?.date ?? null;
}

const EMPTY: CaptureData = { inboxId: '01INBOX', containers: [], people: [], organizations: [] };

/** The title of the line with every token set (an empty workspace: only dates and priorities are set). */
function titleOf(text: string, now = THURSDAY): string {
  return resolveCapture(parse(text, now), EMPTY, { defaultContainerId: null }).fields.title;
}

describe('C1: Finnish and English date words with a fixed clock (Thursday 2026-01-15, Helsinki)', () => {
  it.each([
    // Weekdays: the next such day, today included.
    ['Tehtävä ma', '2026-01-19'],
    ['Tehtävä ti', '2026-01-20'],
    ['Tehtävä ke', '2026-01-21'],
    ['Tehtävä to', '2026-01-15'],
    ['Tehtävä pe', '2026-01-16'],
    ['Tehtävä la', '2026-01-17'],
    ['Tehtävä su', '2026-01-18'],
    ['Tehtävä maanantai', '2026-01-19'],
    ['Tehtävä perjantaina', '2026-01-16'],
    ['Tehtävä keskiviikkona', '2026-01-21'],
    ['Task mon', '2026-01-19'],
    ['Task tue', '2026-01-20'],
    ['Task wed', '2026-01-21'],
    ['Task thu', '2026-01-15'],
    ['Task fri', '2026-01-16'],
    ['Task sat', '2026-01-17'],
    ['Task sun', '2026-01-18'],
    ['Task Friday', '2026-01-16'],
    ['Task THURSDAY', '2026-01-15'],
    // Relative days.
    ['Tehtävä tänään', '2026-01-15'],
    ['Tehtävä huomenna', '2026-01-16'],
    ['Tehtävä ylihuomenna', '2026-01-17'],
    ['Task today', '2026-01-15'],
    ['Task tomorrow', '2026-01-16'],
    // Next week: its Monday.
    ['Tehtävä ens viikolla', '2026-01-19'],
    ['Tehtävä ensi viikolla', '2026-01-19'],
    ['Tehtävä ens. viikolla', '2026-01-19'],
    ['Tehtävä ensi viikko', '2026-01-19'],
    ['Task next week', '2026-01-19'],
    // Week numbers: the Monday of that ISO week, this year while the week has not ended.
    ['Koeajo vko 9', '2026-02-23'],
    ['Koeajo vko9', '2026-02-23'],
    ['Koeajo vk 9', '2026-02-23'],
    ['Koeajo viikko 9', '2026-02-23'],
    ['Koeajo viikolla 9', '2026-02-23'],
    ['Trial wk 9', '2026-02-23'],
    ['Trial wk9', '2026-02-23'],
    ['Trial week 9', '2026-02-23'],
    ['Koeajo vko 3', '2026-01-12'],
    ['Koeajo vko 2', '2027-01-11'],
    ['Koeajo vko 53', '2026-12-28'],
    // Numeric dates.
    ['Tehtävä 15.11.', '2026-11-15'],
    ['Tehtävä 15.1.', '2026-01-15'],
    ['Tehtävä 14.1.', '2027-01-14'],
    ['Tehtävä 1.3.2027', '2027-03-01'],
    ['Tehtävä 29.2.', '2028-02-29'],
    ['Tehtävä 2026-03-01', '2026-03-01'],
  ])('%s → %s', (text, date) => {
    expect(dateOf(text)).toBe(date);
  });

  it.each([
    ['Tehtävä 31.4.'],
    ['Tehtävä 30.2.2026'],
    ['Tehtävä vko 54'],
    ['Tehtävä vko 0'],
    ['Päivitä ohjelma 13.4.62'],
    ['Versio 1.2'],
    ['Tehtävä 2026-02-30'],
    ['Tehtävä 15.11'],
    ['Tehtävä 15/11'],
  ])('%s has no date and keeps its text', (text) => {
    expect(dateOf(text)).toBeNull();
    expect(titleOf(text)).toBe(text);
  });

  it('reads the same words whatever the UI language: the parser has no language input', () => {
    expect(parseCapture.length).toBe(2);
    expect(dateOf('Raportti pe')).toBe(dateOf('Report fri'));
    expect(dateOf('Raportti ens viikolla')).toBe(dateOf('Report next week'));
    expect(dateOf('Raportti vko 9')).toBe(dateOf('Report wk 9'));
  });
});

describe('T1: the clock is fixed and every weekday, midnight, a year change and week 53 are covered', () => {
  // Monday 2026-01-12 … Sunday 2026-01-18, at 10:00 Helsinki.
  const week = ['2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16', '2026-01-17', '2026-01-18'];
  const at = (day: string) => `${day}T08:00:00.000Z`;

  it.each([
    ['pe', ['2026-01-16', '2026-01-16', '2026-01-16', '2026-01-16', '2026-01-16', '2026-01-23', '2026-01-23']],
    ['ma', ['2026-01-12', '2026-01-19', '2026-01-19', '2026-01-19', '2026-01-19', '2026-01-19', '2026-01-19']],
    ['su', ['2026-01-18', '2026-01-18', '2026-01-18', '2026-01-18', '2026-01-18', '2026-01-18', '2026-01-18']],
    ['ens viikolla', ['2026-01-19', '2026-01-19', '2026-01-19', '2026-01-19', '2026-01-19', '2026-01-19', '2026-01-19']],
    ['huomenna', ['2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16', '2026-01-17', '2026-01-18', '2026-01-19']],
  ])('"%s" on each day Monday to Sunday', (word, expected) => {
    expect(week.map((day) => dateOf(`Tehtävä ${word}`, at(day)))).toEqual(expected);
  });

  it('around midnight in the workspace time zone, not UTC or the process zone', () => {
    // 23:59:59 Thursday in Helsinki (UTC+2), then 00:00 Friday.
    expect(dateOf('x huomenna', '2026-01-15T21:59:59.999Z')).toBe('2026-01-16');
    expect(dateOf('x huomenna', '2026-01-15T22:00:00.000Z')).toBe('2026-01-17');
    expect(dateOf('x pe', '2026-01-15T22:00:00.000Z')).toBe('2026-01-16');
    expect(dateOf('x tänään', '2026-01-15T22:00:00.000Z')).toBe('2026-01-16');
    // The same instant is Thursday afternoon in Los Angeles.
    expect(dateOf('x tänään', '2026-01-15T22:00:00.000Z', 'America/Los_Angeles')).toBe('2026-01-15');
    // Summer time: Helsinki is UTC+3.
    expect(dateOf('x tänään', '2026-07-01T20:59:00.000Z')).toBe('2026-07-01');
    expect(dateOf('x tänään', '2026-07-01T21:00:00.000Z')).toBe('2026-07-02');
  });

  it('across the year end (Thursday 2026-12-31, ISO week 53 of 2026)', () => {
    const eve = '2026-12-31T10:00:00.000Z';
    expect(dateOf('x pe', eve)).toBe('2027-01-01');
    expect(dateOf('x huomenna', eve)).toBe('2027-01-01');
    expect(dateOf('x ens viikolla', eve)).toBe('2027-01-04');
    expect(dateOf('x vko 53', eve)).toBe('2026-12-28');
    expect(dateOf('x vko 1', eve)).toBe('2027-01-04');
    expect(dateOf('x 1.1.', eve)).toBe('2027-01-01');
    expect(dateOf('x 31.12.', eve)).toBe('2026-12-31');
    // New Year's Eve 23:30 in Helsinki is still 2026; 00:30 is 2027.
    expect(dateOf('x tänään', '2026-12-31T21:30:00.000Z')).toBe('2026-12-31');
    expect(dateOf('x tänään', '2026-12-31T22:30:00.000Z')).toBe('2027-01-01');
  });

  it('week 53 exists only in some years', () => {
    expect(mondayOfIsoWeek(2026, 53)).toBe('2026-12-28');
    expect(mondayOfIsoWeek(2027, 53)).toBeNull();
    expect(mondayOfIsoWeek(2020, 53)).toBe('2020-12-28');
    // In 2027 neither 2027 nor 2028 has week 53: not a date, the text stays.
    expect(dateOf('x vko 53', '2027-01-05T10:00:00.000Z')).toBeNull();
    expect(titleOf('x vko 53', '2027-01-05T10:00:00.000Z')).toBe('x vko 53');
  });

  it('gives the same result in every process time zone', () => {
    const results = underEveryProcessTimeZone(() =>
      ['x pe', 'x huomenna', 'x vko 9', 'x 15.11.', 'x ens viikolla'].map((t) => dateOf(t, '2026-01-15T22:30:00.000Z')),
    );
    const values = Object.values(results);
    expect(values.length).toBeGreaterThan(1);
    for (const v of values) expect(v).toEqual(values[0]);
  });
});

describe('C1: tokens, in any order, and what is not a token', () => {
  it.each([
    ['Korjaa pumppu #covec !1 pe', ['project:covec', 'priority:1', 'date:2026-01-16']],
    ['#covec !1 Korjaa pumppu pe', ['project:covec', 'priority:1', 'date:2026-01-16']],
    ['!2 Korjaa @matti pumppu #covec-linja', ['priority:2', 'owner:matti', 'project:covec-linja']],
    ['Tarjous >matti %kiire huomenna', ['waiting:matti', 'tag:kiire', 'date:2026-01-16']],
    ['Tarjous huomenna >matti', ['date:2026-01-16', 'waiting:matti']],
    ['Kysy @Tomppa >Liisa', ['owner:Tomppa', 'waiting:Liisa']],
    ['Koivujärvi #ÄÖ_1 !3', ['project:ÄÖ_1', 'priority:3']],
    ['Koeajo vko 9 #covec', ['date:2026-02-23', 'project:covec']],
  ])('%s', (text, expected) => {
    expect(tokens(text)).toEqual(expected);
  });

  it.each([
    ['Mail a@b.fi'],
    ['C# koodi'],
    ['Laske 1+1'],
    ['Lue https://valmu.example/#osa'],
    ['Bugi #123'],
    ['Soita +358401234567'],
    ['Lämpö >5'],
    ['Huuto !'],
    ['Prioriteetti !4'],
    ['Merkki # yksin'],
    ['a#b c%d e>f'],
    ['#-x'],
    ['#x-'],
    ['Lähetä raportti to Timolle'],
    ['pe Korjaa pumppu'],
    ['Next week plan review x'],
  ])('%s has no token and keeps its text', (text) => {
    expect(tokens(text)).toEqual([]);
    expect(titleOf(text)).toBe(text);
  });

  it('reads dates only at the end of the line, one date per line', () => {
    expect(tokens('Raportti to')).toEqual(['date:2026-01-15']);
    expect(tokens('Kokous pe ma')).toEqual(['date:2026-01-19']);
    expect(titleOf('Kokous pe ma')).toBe('Kokous pe');
    expect(tokens('Kokous to 15.11.')).toEqual(['date:2026-11-15']);
  });

  it('reads +site only while the workspace has the feature sites', () => {
    expect(tokens('Mittaus +kj')).toEqual([]);
    expect(tokens('Mittaus +kj', THURSDAY, HELSINKI, true)).toEqual(['site:kj']);
  });

  it('gives each token its place in the text', () => {
    const p = parse('Korjaa  #covec !1 ens viikolla');
    for (const t of p.tokens) expect(p.text.slice(t.start, t.end)).toBe(t.raw);
    expect(p.tokens.map((t) => t.raw)).toEqual(['#covec', '!1', 'ens viikolla']);
  });

  it('builds the title from the rest, spaces collapsed', () => {
    expect(titleOf('  Korjaa   pumppu   !1   pe  ')).toBe('Korjaa pumppu');
    expect(titleOf('!1 pe')).toBe('');
  });
});

describe('the capture prefix of a workspace (spec § 3.1)', () => {
  it.each([
    ['tn: osta maitoa', ['tn:'], 'tn:', 'osta maitoa'],
    ['TN:osta maitoa', ['tn:'], 'tn:', 'osta maitoa'],
    ['tnx: osta', ['tn:'], null, 'tnx: osta'],
    ['tn: osta', ['tn:', 't:'], 'tn:', 'osta'],
    ['osta tn: maitoa', ['tn:'], null, 'osta tn: maitoa'],
    ['tn:', ['tn:'], 'tn:', ''],
  ])('%s with %j', (text, prefixes, prefix, rest) => {
    expect(splitCapturePrefix(text, prefixes)).toEqual({ prefix, rest });
  });
});

describe('C2: resolution against the workspace data (spec UC32)', () => {
  const data: CaptureData = {
    inboxId: '01INBOX',
    containers: [
      { id: 'P-COVEC', kind: 'project', name: 'Covec-linja', captureCode: 'covec' },
      { id: 'P-PARTS', kind: 'project', name: 'Covec varaosat', captureCode: null },
      { id: 'A-IT', kind: 'area', name: 'Tehdas IT', captureCode: 'it' },
      { id: 'P-TA', kind: 'project', name: 'Testi A', captureCode: null },
      { id: 'P-TB', kind: 'project', name: 'Testi B', captureCode: null },
    ],
    people: [
      { id: 'H-MATTI', name: 'Matti Meikäläinen' },
      { id: 'H-TESTI', name: 'Testi Käyttäjä' },
    ],
    organizations: [{ id: 'O-SAHKO', name: 'Testi-Sähkö Ky' }],
  };
  const resolve = (text: string, page: string | null = null, choices = {}) => resolveCapture(parse(text), data, { defaultContainerId: page }, choices);

  it('an exact capture code wins over a name prefix', () => {
    const r = resolve('Korjaa #covec');
    expect(r.chips[0]).toMatchObject({ state: 'set', target: { kind: 'project', id: 'P-COVEC' }, byCode: true });
    expect(r.fields).toMatchObject({ containerId: 'P-COVEC', title: 'Korjaa' });
    expect(r.problems).toEqual([]);
  });

  it('a unique name prefix sets the project; case does not matter', () => {
    expect(resolve('Korjaa #COVEC-L').fields.containerId).toBe('P-COVEC');
    // A token has no space, so `#covec-v` does not match "Covec varaosat": unknown, to the Inbox.
    expect(resolve('Korjaa #covec-v').fields.containerId).toBe('01INBOX');
    expect(resolve('Korjaa #tehdas').fields.containerId).toBe('A-IT');
  });

  it('an ambiguous prefix creates nothing until the user chooses, and nothing is guessed', () => {
    const r = resolve('Korjaa #testi');
    expect(r.chips[0]).toMatchObject({ state: 'ambiguous', candidates: [{ id: 'P-TA' }, { id: 'P-TB' }] });
    expect(r.problems).toEqual(['ambiguous']);
    const chosen = resolve('Korjaa #testi', null, { project: 'P-TB' });
    expect(chosen.problems).toEqual([]);
    expect(chosen.fields.containerId).toBe('P-TB');
    // A choice that is not a candidate is ignored.
    expect(resolve('Korjaa #testi', null, { project: 'P-COVEC' }).problems).toEqual(['ambiguous']);
  });

  it('an unknown project sends the task to the Inbox with a warning, also from a project page, and keeps the text', () => {
    const r = resolve('Korjaa #xyz', 'P-COVEC');
    expect(r.chips[0]?.state).toBe('unknown');
    expect(r.fields).toMatchObject({ containerId: '01INBOX', title: 'Korjaa #xyz' });
    expect(r.containerFrom).toBe('inbox');
    expect(r.problems).toEqual([]);
  });

  it('the default project is the open page; otherwise the Inbox', () => {
    expect(resolve('Korjaa', 'A-IT')).toMatchObject({ fields: { containerId: 'A-IT' }, containerFrom: 'page' });
    expect(resolve('Korjaa', null)).toMatchObject({ fields: { containerId: '01INBOX' }, containerFrom: 'inbox' });
    expect(resolve('Korjaa', 'P-GONE')).toMatchObject({ fields: { containerId: '01INBOX' }, containerFrom: 'inbox' });
    expect(resolve('Korjaa #it', 'P-COVEC').fields.containerId).toBe('A-IT');
  });

  it('@owner names a person by name prefix; >waiting a person or an organization', () => {
    expect(resolve('Soita @matti').fields).toMatchObject({ owner: 'H-MATTI', waitingOn: null, title: 'Soita' });
    expect(resolve('Soita @testi').fields.owner).toBe('H-TESTI');
    expect(resolve('Tarjous >testi-s').fields.waitingOn).toEqual({ organizationId: 'O-SAHKO' });
    const both = resolve('Tarjous >testi');
    expect(both.chips[0]).toMatchObject({ state: 'ambiguous', candidates: [{ kind: 'person' }, { kind: 'organization' }] });
    expect(resolve('Tarjous >testi', null, { waiting: { organizationId: 'O-SAHKO' } }).fields.waitingOn).toEqual({ organizationId: 'O-SAHKO' });
    expect(resolve('Kysy @nobody').fields).toMatchObject({ owner: null, title: 'Kysy @nobody' });
    expect(resolve('Soita').fields.owner).toBeNull();
  });

  it('two tokens of one kind create nothing until one is removed', () => {
    expect(resolve('x !1 !2').problems).toEqual(['duplicate']);
    expect(resolve('x #covec #it').problems).toEqual(['duplicate']);
    expect(resolve('x %a %b').problems).toEqual([]);
  });

  it('an unknown %tag and an unknown +site stay in the title and set nothing (T-019, T-013)', () => {
    // T-019: `%` resolves against the workspace's tags; this data has none, so `%kiire` is unknown.
    const r = resolveCapture(parse('Mittaus +kj %kiire', THURSDAY, HELSINKI, true), data, { defaultContainerId: null });
    expect(r.chips.map((c) => [c.token.kind, c.state])).toEqual([
      ['site', 'unknown'],
      ['tag', 'unknown'],
    ]);
    expect(r.fields).toMatchObject({ title: 'Mittaus +kj %kiire', siteId: null, tagIds: [] });
    expect(r.problems).toEqual([]);
  });

  it('an empty title creates nothing', () => {
    expect(resolve('#covec !1 pe').problems).toEqual(['title-empty']);
    expect(resolve(`${'x'.repeat(501)}`).problems).toEqual(['title-too-long']);
  });

  it('compares two results field by field', () => {
    const a = resolve('Korjaa #covec !1 pe').fields;
    expect(sameCaptureFields(a, { ...a })).toBe(true);
    expect(sameCaptureFields(a, { ...a, dueDate: null })).toBe(false);
    expect(sameCaptureFields(a, { ...a, waitingOn: { personId: 'x' } })).toBe(false);
  });
});

describe('T-012 O7 (T-013): +site against the sites (spec UC32 "exact code match, then a unique name prefix")', () => {
  const data: CaptureData = {
    inboxId: '01INBOX',
    containers: [
      { id: 'P-ENERGY', kind: 'project', name: 'Energiamittaus', captureCode: 'em', siteId: 'S-POHJALA' },
      { id: 'P-ARCH', kind: 'project', name: 'Vanha', captureCode: null, siteId: 'S-ARCHIVED' },
      { id: 'A-IT', kind: 'area', name: 'Tehdas IT', captureCode: 'it', siteId: null },
    ],
    people: [],
    organizations: [],
    // Live sites that are not archived: `S-ARCHIVED` is not among them (the caller leaves it out).
    sites: [
      { id: 'S-POHJALA', name: 'Pohjala', captureCode: 'pj' },
      { id: 'S-KIVILAHTI', name: 'Kivilahti', captureCode: 'kl' },
      { id: 'S-KIVIKOSKI', name: 'Kivikoski', captureCode: null },
      { id: 'S-CODE', name: 'Kolmas', captureCode: 'kivi' },
    ],
  };
  const resolve = (text: string, page: string | null = null, choices = {}) => resolveCapture(parse(text, THURSDAY, HELSINKI, true), data, { defaultContainerId: page }, choices);

  it('an exact code wins over a name prefix; a unique prefix sets the site; case does not matter', () => {
    // `kivi` is the code of `Kolmas` and a prefix of two names: the code wins.
    expect(resolve('Mittaa +kivi').chips[0]).toMatchObject({ state: 'set', target: { kind: 'site', id: 'S-CODE' }, byCode: true });
    expect(resolve('Mittaa +PJ').fields).toMatchObject({ siteId: 'S-POHJALA', title: 'Mittaa' });
    expect(resolve('Mittaa +kivil').fields).toMatchObject({ siteId: 'S-KIVILAHTI', title: 'Mittaa' });
    expect(siteCandidates(data, 'kivik')).toEqual([{ kind: 'site', id: 'S-KIVIKOSKI' }]);
  });

  it('an ambiguous prefix creates nothing until the user chooses', () => {
    const r = resolve('Mittaa +kiv');
    // `kiv` is no code; two names start with it, and (T-037 O3) so does the code `kivi` of `Kolmas`.
    expect(r.chips[0]).toMatchObject({ state: 'ambiguous', candidates: [{ id: 'S-KIVILAHTI' }, { id: 'S-KIVIKOSKI' }, { id: 'S-CODE' }] });
    expect(r.problems).toEqual(['ambiguous']);
    expect(resolve('Mittaa +kiv', null, { site: 'S-KIVIKOSKI' })).toMatchObject({ problems: [], fields: { siteId: 'S-KIVIKOSKI', title: 'Mittaa' } });
    expect(resolve('Mittaa +kiv', null, { site: 'S-POHJALA' }).problems).toEqual(['ambiguous']);
  });

  it('C4: an unknown +xyz sets no site, keeps its text and blocks nothing (its chip offers "create site")', () => {
    const r = resolve('Mittaa +xyz #em');
    expect(r.chips[0]).toMatchObject({ state: 'unknown', token: { kind: 'site', value: 'xyz' } });
    // Not the project's default site either: a typo never lands on a guessed site.
    expect(r.fields).toMatchObject({ siteId: null, title: 'Mittaa +xyz', containerId: 'P-ENERGY' });
    expect(r.problems).toEqual([]);
  });

  it('C1: without a +token the task takes the default site of its project, not of an area, and not an archived one', () => {
    expect(resolve('Mittaa #em').fields.siteId).toBe('S-POHJALA');
    expect(resolve('Mittaa', 'P-ENERGY').fields.siteId).toBe('S-POHJALA');
    expect(resolve('Mittaa +kl #em').fields.siteId).toBe('S-KIVILAHTI');
    expect(resolve('Mittaa', 'P-ARCH').fields.siteId).toBeNull();
    expect(resolve('Mittaa #it').fields.siteId).toBeNull();
    expect(resolve('Mittaa').fields.siteId).toBeNull();
  });

  it('two +tokens are a duplicate; the site takes part in the comparison of the chips and the server', () => {
    expect(resolve('x +pj +kl').problems).toEqual(['duplicate']);
    const a = resolve('Mittaa +pj').fields;
    expect(sameCaptureFields(a, { ...a, siteId: 'S-KIVILAHTI' })).toBe(false);
    expect(sameCaptureFields({ ...a, siteId: null }, { ...a, siteId: undefined as unknown as null })).toBe(true);
  });

  it('without the feature sites, +pj is plain text: no token, no site', () => {
    const r = resolveCapture(parse('Mittaa +pj'), data, { defaultContainerId: null });
    expect(r.chips).toEqual([]);
    expect(r.fields).toMatchObject({ title: 'Mittaa +pj', siteId: null });
  });
});

describe('T-037 O3 (T-032 F1): a prefix of a capture code lists its project or site; nothing is guessed (D-037)', () => {
  const data: CaptureData = {
    inboxId: '01INBOX',
    containers: [
      { id: 'P-KT', kind: 'project', name: 'Käyttöönotto', captureCode: 'ktabcd', siteId: null },
      { id: 'P-KTX', kind: 'project', name: 'Kalibrointi', captureCode: 'ktx', siteId: null },
      { id: 'P-KTXY', kind: 'project', name: 'Muu', captureCode: 'ktxy', siteId: null },
      { id: 'P-OSAT', kind: 'project', name: 'Osat', captureCode: 'os', siteId: null },
      { id: 'P-OSA2', kind: 'project', name: 'Osakas', captureCode: null, siteId: null },
    ],
    people: [],
    organizations: [],
    sites: [
      { id: 'S-KJ', name: 'Koivujärvi', captureCode: 'kjabcd' },
      { id: 'S-HK', name: 'Kolmas', captureCode: 'hkab' },
      { id: 'S-HK2', name: 'Neljäs', captureCode: 'hkcd' },
    ],
  };
  const resolve = (text: string, choices = {}) => resolveCapture(parse(text, THURSDAY, HELSINKI, true), data, { defaultContainerId: null }, choices);

  it('a unique prefix of a code sets the project or the site, by prefix, not as an exact code', () => {
    expect(resolve('Kalibroi #ktab').chips[0]).toMatchObject({ state: 'set', target: { kind: 'project', id: 'P-KT' } });
    expect(resolve('Kalibroi #ktab').chips[0]?.byCode).toBeUndefined();
    expect(resolve('Kalibroi #KTAB').fields).toMatchObject({ containerId: 'P-KT', title: 'Kalibroi' });
    expect(resolve('Mittaa +kja').chips[0]).toMatchObject({ state: 'set', target: { kind: 'site', id: 'S-KJ' } });
    expect(resolve('Mittaa +kja').fields).toMatchObject({ siteId: 'S-KJ', title: 'Mittaa' });
    expect(projectCandidates(data, 'kta')).toEqual([{ kind: 'project', id: 'P-KT' }]);
    expect(siteCandidates(data, 'kj')).toEqual([{ kind: 'site', id: 'S-KJ' }]);
  });

  it('trap T2: two codes that share the prefix block the save until the user picks; a choice outside them is ignored', () => {
    const p = resolve('Kalibroi #kt');
    expect(p.chips[0]).toMatchObject({ state: 'ambiguous', candidates: [{ id: 'P-KT' }, { id: 'P-KTX' }, { id: 'P-KTXY' }] });
    expect(p.problems).toEqual(['ambiguous']);
    expect(p.fields.containerId).toBe('01INBOX');
    expect(resolve('Kalibroi #kt', { project: 'P-OSAT' }).problems).toEqual(['ambiguous']);
    expect(resolve('Kalibroi #kt', { project: 'P-KTX' })).toMatchObject({ problems: [], fields: { containerId: 'P-KTX' } });
    const s = resolve('Mittaa +hk');
    expect(s.chips[0]).toMatchObject({ state: 'ambiguous', candidates: [{ id: 'S-HK' }, { id: 'S-HK2' }] });
    expect(s.problems).toEqual(['ambiguous']);
    expect(s.fields.siteId).toBeNull();
    expect(resolve('Mittaa +hk', { site: 'S-HK2' })).toMatchObject({ problems: [], fields: { siteId: 'S-HK2' } });
  });

  it('an exact code still wins over a name prefix and over a longer code with that prefix (D-037)', () => {
    // `ktx` is the code of Kalibrointi and a prefix of the code `ktxy`.
    expect(resolve('Kalibroi #ktx').chips[0]).toMatchObject({ state: 'set', target: { id: 'P-KTX' }, byCode: true });
    // `os` is the code of Osat and a prefix of the name Osakas.
    expect(resolve('Tilaa #os').chips[0]).toMatchObject({ state: 'set', target: { id: 'P-OSAT' }, byCode: true });
    expect(projectCandidates(data, 'os')).toEqual([{ kind: 'project', id: 'P-OSAT' }]);
    // Without the exact code, the code prefix and the name prefix are both candidates.
    expect(projectCandidates(data, 'o')).toEqual([
      { kind: 'project', id: 'P-OSAT' },
      { kind: 'project', id: 'P-OSA2' },
    ]);
  });
});

describe('T-037 O6 (T-032 F12): the site of the open site page', () => {
  const data: CaptureData = {
    inboxId: '01INBOX',
    containers: [{ id: 'P-ENERGY', kind: 'project', name: 'Energiamittaus', captureCode: 'em', siteId: 'S-POHJALA' }],
    people: [],
    organizations: [],
    sites: [
      { id: 'S-POHJALA', name: 'Pohjala', captureCode: 'pj' },
      { id: 'S-KIVILAHTI', name: 'Kivilahti', captureCode: 'kl' },
    ],
  };
  const resolve = (text: string, defaultSiteId: string | null, sites = true) =>
    resolveCapture(parse(text, THURSDAY, HELSINKI, sites), sites ? data : { ...data, sites: [] }, { defaultContainerId: null, defaultSiteId });

  it('a line without a + token gets the page site, before the project default; the chip source says so', () => {
    expect(resolve('Mittaa', 'S-KIVILAHTI')).toMatchObject({ fields: { siteId: 'S-KIVILAHTI', containerId: '01INBOX' }, siteFrom: 'page' });
    expect(resolve('Mittaa #em', 'S-KIVILAHTI')).toMatchObject({ fields: { siteId: 'S-KIVILAHTI', containerId: 'P-ENERGY' }, siteFrom: 'page' });
    expect(resolve('Mittaa #em', null)).toMatchObject({ fields: { siteId: 'S-POHJALA' }, siteFrom: 'project' });
    expect(resolve('Mittaa', null)).toMatchObject({ fields: { siteId: null }, siteFrom: null });
  });

  it('an explicit +other wins; an unresolved + token gives no site at all', () => {
    expect(resolve('Mittaa +pj', 'S-KIVILAHTI')).toMatchObject({ fields: { siteId: 'S-POHJALA', title: 'Mittaa' }, siteFrom: 'token' });
    expect(resolve('Mittaa +xyz', 'S-KIVILAHTI')).toMatchObject({ fields: { siteId: null, title: 'Mittaa +xyz' }, siteFrom: null });
  });

  it('a page site that cannot be picked (not live, archived, or the feature sites off) is ignored', () => {
    expect(resolve('Mittaa', 'S-ARCHIVED').fields.siteId).toBeNull();
    expect(resolve('Mittaa #em', 'S-ARCHIVED').fields.siteId).toBe('S-POHJALA');
    // Feature off: the parser reads no + token and the data has no sites.
    expect(resolve('Mittaa +pj', 'S-KIVILAHTI', false)).toMatchObject({ fields: { siteId: null, title: 'Mittaa +pj' }, siteFrom: null });
  });
});

describe('suggested capture codes (spec UC32)', () => {
  it.each([
    ['Covec-linja', [], 'covec'],
    ['Covec-linja', ['covec'], 'covec2'],
    ['Covec-linja', ['COVEC', 'covec2'], 'covec3'],
    ['Energiamittaus "Ö" 🔌', [], 'energiam'],
    ['2025 Koivujärvi', [], 'koivujär'],
    ['Ö', [], 'ö'],
    ['🔌 2025', [], ''],
  ])('%s with %j taken → %s', (name, taken, code) => {
    expect(suggestCaptureCode(name, taken)).toBe(code);
  });
});

describe('C1, C6: the parser never throws on arbitrary input (spec § 12.5 "Property-based")', () => {
  /** A small deterministic generator (mulberry32), so a failure can be reproduced from its seed. */
  function random(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const PIECES = [
    '#', '+', '%', '@', '>', '!', '!1', '!3', ' ', '  ', '\t', '\n', '.', '-', '_', ':', '/', 'pe', 'to', 'vko', 'wk', '9', '53',
    '15.11.', '29.2.', '2026-02-30', 'ens', 'viikolla', 'next', 'week', 'huomenna', 'covec', 'Ö', 'ä', '🔌', '\u0000', '\ud800',
    'tn:', 'a@b', 'C#', '1+1', 'x', '#covec', '>matti', '@testi', '%kiire', '+kj', 'ma', 'sun', '0', '12', '.1.', '99.99.',
  ];
  const ZONES = ['Europe/Helsinki', 'UTC', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Kolkata'];
  const data: CaptureData = {
    inboxId: 'I',
    containers: [{ id: 'C', kind: 'project', name: 'Covec', captureCode: 'covec', siteId: 'S' }],
    people: [{ id: 'P', name: 'Matti' }],
    organizations: [{ id: 'O', name: 'Testi Oy' }],
    // T-013: `+kj` resolves to it.
    sites: [{ id: 'S', name: 'Koivu', captureCode: 'kj' }],
  };

  it('2 000 generated lines, instants and zones: no throw, tokens in place and in order, valid dates, a title without set tokens', () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const rnd = random(seed);
      const n = Math.floor(rnd() * 14);
      let text = '';
      for (let i = 0; i < n; i++) text += PIECES[Math.floor(rnd() * PIECES.length)] ?? '';
      if (rnd() < 0.2) text += String.fromCharCode(Math.floor(rnd() * 0xffff));
      const now = new Date(Date.UTC(1990, 0, 1) + Math.floor(rnd() * 80 * 365 * 86_400_000));
      const timeZone = ZONES[Math.floor(rnd() * ZONES.length)] ?? 'UTC';
      const sites = rnd() < 0.5;
      let parsed: ReturnType<typeof parseCapture> | undefined;
      expect(() => {
        parsed = parseCapture(text, { now, timeZone, sites });
      }, `seed ${seed}: ${JSON.stringify(text)}`).not.toThrow();
      if (!parsed) continue;
      let end = 0;
      for (const t of parsed.tokens) {
        expect(text.slice(t.start, t.end), `seed ${seed}`).toBe(t.raw);
        expect(t.start, `seed ${seed}: tokens overlap or are out of order`).toBeGreaterThanOrEqual(end);
        end = t.end;
        if (t.kind === 'date') expect(isCalendarDate(t.date), `seed ${seed}`).toBe(true);
        if (t.kind === 'site') expect(sites).toBe(true);
      }
      expect(parsed.tokens.filter((t) => t.kind === 'date').length).toBeLessThanOrEqual(1);
      const resolved = resolveCapture(parsed, data, { defaultContainerId: rnd() < 0.5 ? 'C' : null }, { project: 'C' });
      expect(resolved.fields.title.length).toBeLessThanOrEqual(text.length);
      expect(resolved.fields.title).toBe(resolved.fields.title.trim());
      expect(['I', 'C']).toContain(resolved.fields.containerId);
      expect([null, 'S']).toContain(resolved.fields.siteId);
    }
  });
});
