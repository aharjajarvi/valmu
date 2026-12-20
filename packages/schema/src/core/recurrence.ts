// Recurrence rules of recurring task templates (task T-022; spec § 7 "Recurrence: RRULE (RFC 5545)
// plus helpers: n-th weekday of month, first working day, ISO week N. Finnish public holidays are
// taken into account", UC11). Pure functions over calendar dates; nothing here reads a clock or the
// process time zone. The server's generator and the client's template editor use the same functions,
// so the dates the editor shows are the dates the generator creates.
//
// A rule is an RFC 5545 RRULE value (without the `RRULE:` prefix), a start date (the DTSTART, a
// date) and the flag `skipHolidays`. The subset of RFC 5545 § 3.3.10 that a rule of whole days needs:
//
// | Part | Values |
// |---|---|
// | `FREQ` | `DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY` (required) |
// | `INTERVAL` | 1–999, default 1 |
// | `COUNT` / `UNTIL` | at most one of them; `UNTIL` a date `YYYYMMDD` (a date-time `YYYYMMDDTHHMMSSZ` counts by its date) |
// | `BYDAY` | `MO`…`SU`; with an ordinal (`2TU`, `-1FR`) only with `MONTHLY` or `YEARLY` and without `BYWEEKNO` |
// | `BYMONTHDAY` | ±1–31, not with `WEEKLY` |
// | `BYMONTH` | 1–12 |
// | `BYWEEKNO` | ±1–53, only with `YEARLY`: the weeks of the ISO 8601 week-numbering year |
// | `BYSETPOS` | ±1–366, with another `BY` part |
// | `WKST` | `MO` only (ISO weeks, spec § 3.3) |
//
// Parts for times of day (`BYHOUR`, `BYMINUTE`, `BYSECOND`) and `BYYEARDAY` are refused: a template
// has one optional time of day of its own. Within a period (a day, an ISO week, a month or a year)
// the `BY` parts expand or limit the dates as in the table of RFC 5545 page 44; with `skipHolidays`
// the Finnish days off (core/holidays.ts) are removed from the period's dates before `BYSETPOS`
// picks among them, so "the first working day of the month" is
// `FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1` with `skipHolidays`. The occurrences are the dates
// on or after the start date; the start date is an occurrence only when the rule gives it (RFC 5545
// leaves a DTSTART that the rule does not give undefined). `COUNT` counts from the start date.
import { addDays, type CalendarDate, isoWeek, isoWeekday, zonedTimeToUtc } from './dates.ts';
import { isFinnishDayOff } from './holidays.ts';

export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

/** RRULE weekday codes in ISO order: `MO` is 1, `SU` is 7. */
export const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
export type WeekdayCode = (typeof WEEKDAY_CODES)[number];

export interface ByDay {
  /** ISO weekday 1–7. */
  weekday: number;
  /** The n-th of the period (negative from its end), or null for every one. */
  ordinal: number | null;
}

export interface ParsedRrule {
  freq: Frequency;
  interval: number;
  count: number | null;
  until: CalendarDate | null;
  byDay: ByDay[];
  byMonthDay: number[];
  byMonth: number[];
  byWeekNo: number[];
  bySetPos: number[];
}

export interface RecurrenceRule {
  /** The RRULE value, for example `FREQ=MONTHLY;BYDAY=2TU`. */
  rrule: string;
  /** DTSTART: the date the rule counts from. */
  startsOn: CalendarDate;
  /** Leave out the Finnish days off before `BYSETPOS` (spec § 7). */
  skipHolidays: boolean;
}

export const RRULE_MAX_LENGTH = 500;

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');
const dateOf = (year: number, month: number, day: number): CalendarDate => `${pad(year, 4)}-${pad(month)}-${pad(day)}` as CalendarDate;
const yearOf = (d: CalendarDate): number => Number(d.slice(0, 4));
const monthOf = (d: CalendarDate): number => Number(d.slice(5, 7));
const dayOf = (d: CalendarDate): number => Number(d.slice(8, 10));

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function intList(value: string, min: number, max: number, signed: boolean): number[] | null {
  const out: number[] = [];
  for (const part of value.split(',')) {
    if (!/^[+-]?\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!signed && n < 0) return null;
    if (n === 0 || Math.abs(n) < min || Math.abs(n) > max) return null;
    out.push(n);
  }
  return out;
}

/** Parses an RRULE value of the supported subset; a refusal says why, in English (for the API and the logs). */
export function parseRrule(text: string): { ok: true; rule: ParsedRrule } | { ok: false; error: string } {
  if (typeof text !== 'string' || text.length === 0 || text.length > RRULE_MAX_LENGTH) return { ok: false, error: `an RRULE is 1-${RRULE_MAX_LENGTH} characters` };
  const parts = new Map<string, string>();
  for (const part of text.split(';')) {
    const m = /^([A-Z]+)=([A-Z0-9,+-]+)$/.exec(part);
    if (!m?.[1] || !m[2]) return { ok: false, error: `not a rule part NAME=VALUE: ${JSON.stringify(part)}` };
    if (parts.has(m[1])) return { ok: false, error: `the part ${m[1]} is given twice` };
    parts.set(m[1], m[2]);
  }
  const known = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYWEEKNO', 'BYSETPOS', 'WKST']);
  for (const name of parts.keys()) if (!known.has(name)) return { ok: false, error: `the part ${name} is not supported` };
  const freq = parts.get('FREQ');
  if (!freq || !(FREQUENCIES as readonly string[]).includes(freq)) return { ok: false, error: 'FREQ is DAILY, WEEKLY, MONTHLY or YEARLY' };
  const rule: ParsedRrule = { freq: freq as Frequency, interval: 1, count: null, until: null, byDay: [], byMonthDay: [], byMonth: [], byWeekNo: [], bySetPos: [] };
  const interval = parts.get('INTERVAL');
  if (interval !== undefined) {
    if (!/^\d{1,3}$/.test(interval) || Number(interval) < 1) return { ok: false, error: 'INTERVAL is 1-999' };
    rule.interval = Number(interval);
  }
  const count = parts.get('COUNT');
  const until = parts.get('UNTIL');
  if (count !== undefined && until !== undefined) return { ok: false, error: 'give COUNT or UNTIL, not both' };
  if (count !== undefined) {
    if (!/^\d{1,4}$/.test(count) || Number(count) < 1) return { ok: false, error: 'COUNT is 1-9999' };
    rule.count = Number(count);
  }
  if (until !== undefined) {
    const m = /^(\d{4})(\d{2})(\d{2})(T\d{6}Z?)?$/.exec(until);
    const y = Number(m?.[1]);
    const mo = Number(m?.[2]);
    const d = Number(m?.[3]);
    if (!m || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return { ok: false, error: 'UNTIL is a date YYYYMMDD' };
    rule.until = dateOf(y, mo, d);
  }
  const wkst = parts.get('WKST');
  if (wkst !== undefined && wkst !== 'MO') return { ok: false, error: 'WKST is MO (ISO weeks)' };
  const byDay = parts.get('BYDAY');
  if (byDay !== undefined) {
    for (const item of byDay.split(',')) {
      const m = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(item);
      if (!m?.[2]) return { ok: false, error: `not a BYDAY value: ${JSON.stringify(item)}` };
      const ordinal = m[1] === undefined ? null : Number(m[1]);
      if (ordinal !== null && (ordinal === 0 || Math.abs(ordinal) > 53)) return { ok: false, error: `not a BYDAY ordinal: ${JSON.stringify(item)}` };
      rule.byDay.push({ weekday: WEEKDAY_CODES.indexOf(m[2] as WeekdayCode) + 1, ordinal });
    }
  }
  const lists: [string, keyof ParsedRrule, number, boolean][] = [
    ['BYMONTHDAY', 'byMonthDay', 31, true],
    ['BYMONTH', 'byMonth', 12, false],
    ['BYWEEKNO', 'byWeekNo', 53, true],
    ['BYSETPOS', 'bySetPos', 366, true],
  ];
  for (const [name, key, max, signed] of lists) {
    const value = parts.get(name);
    if (value === undefined) continue;
    const list = intList(value, 1, max, signed);
    if (!list) return { ok: false, error: `${name} is a list of ${signed ? '±' : ''}1-${max}` };
    (rule[key] as number[]).push(...list);
  }
  const ordinals = rule.byDay.some((d) => d.ordinal !== null);
  if (ordinals && (rule.freq === 'DAILY' || rule.freq === 'WEEKLY')) return { ok: false, error: 'a BYDAY ordinal needs FREQ=MONTHLY or YEARLY' };
  if (ordinals && rule.byWeekNo.length > 0) return { ok: false, error: 'a BYDAY ordinal cannot go with BYWEEKNO' };
  if (ordinals && rule.freq === 'MONTHLY' && rule.byDay.some((d) => d.ordinal !== null && Math.abs(d.ordinal) > 5)) return { ok: false, error: 'a monthly BYDAY ordinal is ±1-5' };
  if (rule.freq === 'WEEKLY' && rule.byMonthDay.length > 0) return { ok: false, error: 'BYMONTHDAY cannot go with FREQ=WEEKLY' };
  if (rule.byWeekNo.length > 0 && rule.freq !== 'YEARLY') return { ok: false, error: 'BYWEEKNO needs FREQ=YEARLY' };
  if (rule.bySetPos.length > 0 && rule.byDay.length + rule.byMonthDay.length + rule.byMonth.length + rule.byWeekNo.length === 0) {
    return { ok: false, error: 'BYSETPOS needs another BY part' };
  }
  return { ok: true, rule };
}

export function isValidRrule(text: unknown): text is string {
  return typeof text === 'string' && parseRrule(text).ok;
}

// --- expansion ---------------------------------------------------------------------------

/** The dates of `weekday` in a range of dates, in order. */
function weekdaysIn(first: CalendarDate, last: CalendarDate, weekday: number): CalendarDate[] {
  const out: CalendarDate[] = [];
  let d = addDays(first, (weekday - isoWeekday(first) + 7) % 7);
  while (d <= last) {
    out.push(d);
    d = addDays(d, 7);
  }
  return out;
}

/** BYDAY within a range (a month or a year): every such weekday, or the n-th one (negative from the end). */
function expandByDay(first: CalendarDate, last: CalendarDate, byDay: readonly ByDay[]): CalendarDate[] {
  const out: CalendarDate[] = [];
  for (const d of byDay) {
    const all = weekdaysIn(first, last, d.weekday);
    if (d.ordinal === null) out.push(...all);
    else {
      const pick = d.ordinal > 0 ? all[d.ordinal - 1] : all[all.length + d.ordinal];
      if (pick) out.push(pick);
    }
  }
  return out;
}

/** BYMONTHDAY within one month (negative from its end); a day the month lacks is left out (RFC 5545). */
function monthDays(year: number, month: number, days: readonly number[]): CalendarDate[] {
  const length = daysInMonth(year, month);
  return days.flatMap((n) => {
    const day = n > 0 ? n : length + n + 1;
    return day >= 1 && day <= length ? [dateOf(year, month, day)] : [];
  });
}

const limitByDay = (dates: CalendarDate[], byDay: readonly ByDay[]): CalendarDate[] =>
  byDay.length === 0 ? dates : dates.filter((d) => byDay.some((b) => b.weekday === isoWeekday(d)));
const limitByMonth = (dates: CalendarDate[], byMonth: readonly number[]): CalendarDate[] =>
  byMonth.length === 0 ? dates : dates.filter((d) => byMonth.includes(monthOf(d)));

/** The Monday of ISO week `week` of the week-numbering year `year` (negative: from the year's last week). */
function isoWeekMonday(year: number, week: number): CalendarDate | null {
  const jan4 = dateOf(year, 1, 4);
  const firstMonday = addDays(jan4, 1 - isoWeekday(jan4));
  const weeks = isoWeek(dateOf(year, 12, 28)).week;
  const n = week > 0 ? week : weeks + week + 1;
  if (n < 1 || n > weeks) return null;
  return addDays(firstMonday, (n - 1) * 7);
}

/** The candidate dates of one period (the period starting at `start`), before BYSETPOS. */
function periodDates(rule: ParsedRrule, start: CalendarDate, dtstart: CalendarDate): CalendarDate[] {
  const year = yearOf(start);
  switch (rule.freq) {
    case 'DAILY': {
      let dates = [start];
      dates = limitByMonth(dates, rule.byMonth);
      if (rule.byMonthDay.length > 0) dates = dates.filter((d) => monthDays(yearOf(d), monthOf(d), rule.byMonthDay).includes(d));
      return limitByDay(dates, rule.byDay);
    }
    case 'WEEKLY': {
      const week = Array.from({ length: 7 }, (_, i) => addDays(start, i));
      const days = rule.byDay.length > 0 ? rule.byDay.map((b) => b.weekday) : [isoWeekday(dtstart)];
      return limitByMonth(
        week.filter((d) => days.includes(isoWeekday(d))),
        rule.byMonth,
      );
    }
    case 'MONTHLY': {
      const month = monthOf(start);
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(month)) return [];
      const last = dateOf(year, month, daysInMonth(year, month));
      if (rule.byMonthDay.length > 0) return limitByDay(monthDays(year, month, rule.byMonthDay), rule.byDay);
      if (rule.byDay.length > 0) return expandByDay(start, last, rule.byDay);
      return monthDays(year, month, [dayOf(dtstart)]);
    }
    case 'YEARLY': {
      if (rule.byWeekNo.length > 0) {
        const days = rule.byDay.length > 0 ? rule.byDay.map((b) => b.weekday) : [isoWeekday(dtstart)];
        const dates = rule.byWeekNo.flatMap((w) => {
          const monday = isoWeekMonday(year, w);
          return monday ? days.map((d) => addDays(monday, d - 1)) : [];
        });
        return limitByMonth(dates, rule.byMonth);
      }
      const months = rule.byMonth.length > 0 ? rule.byMonth : null;
      if (rule.byMonthDay.length > 0) {
        return limitByDay(
          (months ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).flatMap((m) => monthDays(year, m, rule.byMonthDay)),
          rule.byDay,
        );
      }
      if (rule.byDay.length > 0) {
        // With BYMONTH an ordinal counts within each month; without, within the year (RFC 5545).
        if (months) return months.flatMap((m) => expandByDay(dateOf(year, m, 1), dateOf(year, m, daysInMonth(year, m)), rule.byDay));
        return expandByDay(dateOf(year, 1, 1), dateOf(year, 12, 31), rule.byDay);
      }
      return (months ?? [monthOf(dtstart)]).flatMap((m) => monthDays(year, m, [dayOf(dtstart)]));
    }
  }
}

/** The first day of the period that contains `date`. */
function periodStart(freq: Frequency, date: CalendarDate): CalendarDate {
  switch (freq) {
    case 'DAILY':
      return date;
    case 'WEEKLY':
      return addDays(date, 1 - isoWeekday(date));
    case 'MONTHLY':
      return dateOf(yearOf(date), monthOf(date), 1);
    case 'YEARLY':
      // BYWEEKNO counts ISO week-numbering years; the others calendar years. Both are named by the year.
      return dateOf(yearOf(date), 1, 1);
  }
}

function nextPeriod(freq: Frequency, start: CalendarDate, interval: number): CalendarDate {
  switch (freq) {
    case 'DAILY':
      return addDays(start, interval);
    case 'WEEKLY':
      return addDays(start, 7 * interval);
    case 'MONTHLY': {
      const index = yearOf(start) * 12 + monthOf(start) - 1 + interval;
      return dateOf(Math.floor(index / 12), (index % 12) + 1, 1);
    }
    case 'YEARLY':
      return dateOf(yearOf(start) + interval, 1, 1);
  }
}

/** The latest date a period starting at `start` can give (a BYWEEKNO year reaches into the next calendar year). */
function periodReach(freq: Frequency, start: CalendarDate): CalendarDate {
  return freq === 'YEARLY' ? dateOf(yearOf(start) + 1, 1, 7) : nextPeriod(freq, start, 1);
}

/** Applies BYSETPOS to the sorted dates of a period. */
function setPositions(dates: CalendarDate[], positions: readonly number[]): CalendarDate[] {
  if (positions.length === 0) return dates;
  const picked = positions.flatMap((p) => {
    const d = p > 0 ? dates[p - 1] : dates[dates.length + p];
    return d ? [d] : [];
  });
  return [...new Set(picked)].sort();
}

/** No rule looks further than this for its dates (a rule that never matches ends here). */
export const RECURRENCE_HORIZON_YEARS = 50;

/**
 * The occurrences of a rule from `from` to `to`, both included, in order. Throws a RangeError for a
 * rule that does not parse (a stored rule always parses: invariant `recurring-templates`).
 */
export function occurrencesBetween(rule: RecurrenceRule, from: CalendarDate, to: CalendarDate): CalendarDate[] {
  const parsed = parseRrule(rule.rrule);
  if (!parsed.ok) throw new RangeError(`not a supported RRULE: ${parsed.error}`);
  const r = parsed.rule;
  const out: CalendarDate[] = [];
  const horizon = dateOf(Math.min(yearOf(rule.startsOn) + RECURRENCE_HORIZON_YEARS, 9998), 12, 31);
  const end = to < horizon ? to : horizon;
  let count = 0;
  // A BYWEEKNO year starts up to three days before its calendar year.
  const earliest = (start: CalendarDate): CalendarDate => (r.freq === 'YEARLY' ? addDays(start, -3) : start);
  for (let start = periodStart(r.freq, rule.startsOn); earliest(start) <= end; start = nextPeriod(r.freq, start, r.interval)) {
    if (periodReach(r.freq, start) < from && r.count === null) continue;
    let dates = [...new Set(periodDates(r, start, rule.startsOn))].sort();
    if (rule.skipHolidays) dates = dates.filter((d) => !isFinnishDayOff(d));
    dates = setPositions(dates, r.bySetPos);
    for (const d of dates) {
      if (d < rule.startsOn) continue;
      if (r.until !== null && d > r.until) return out;
      count++;
      if (r.count !== null && count > r.count) return out;
      if (d >= from && d <= to) out.push(d);
    }
  }
  return out;
}

/** The next `n` occurrences on or after `from` (fewer when the rule ends). */
export function nextOccurrences(rule: RecurrenceRule, from: CalendarDate, n: number): CalendarDate[] {
  const out: CalendarDate[] = [];
  // Look ahead in growing windows, so a daily rule does not expand fifty years.
  for (let span = 62; out.length < n && span <= 366 * (RECURRENCE_HORIZON_YEARS + 1); span *= 4) {
    out.splice(0, out.length, ...occurrencesBetween(rule, from, addDays(from, span)).slice(0, n));
  }
  return out;
}

/** The UTC instant of an occurrence at `time` (`HH:MM`) in `timeZone`; a daylight-saving gap moves it forward (core/dates.ts). */
export function occurrenceInstant(date: CalendarDate, time: string, timeZone: string): Date {
  return zonedTimeToUtc(date, time, timeZone);
}

// --- the helpers of spec § 7 -------------------------------------------------------------------

/** "The n-th weekday of the month" (UC11 "2nd Tuesday"): `n` 1–5 or -1 (the last), every `months` months. */
export function nthWeekdayRrule(n: number, weekday: WeekdayCode, months = 1): string {
  return `FREQ=MONTHLY${months > 1 ? `;INTERVAL=${months}` : ''};BYDAY=${n}${weekday}`;
}

/** "The first working day of the month" (UC11): with `skipHolidays`, Finnish days off are not working days. */
export const FIRST_WORKING_DAY_RRULE = 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1';

/** "ISO week N": the given weekday of ISO week `week` every year. */
export function isoWeekRrule(week: number, weekday: WeekdayCode): string {
  return `FREQ=YEARLY;BYWEEKNO=${week};BYDAY=${weekday}`;
}

/** Which helper wrote an RRULE, so the editor can show it in the helper's own form. */
export type RruleHelper =
  | { kind: 'nth-weekday'; n: number; weekday: WeekdayCode; months: number }
  | { kind: 'first-working-day' }
  | { kind: 'iso-week'; week: number; weekday: WeekdayCode }
  | { kind: 'rrule' };

export function rruleHelper(rrule: string): RruleHelper {
  if (rrule === FIRST_WORKING_DAY_RRULE) return { kind: 'first-working-day' };
  const nth = /^FREQ=MONTHLY(?:;INTERVAL=(\d{1,3}))?;BYDAY=(-1|[1-5])(MO|TU|WE|TH|FR|SA|SU)$/.exec(rrule);
  if (nth?.[2] && nth[3] && nth[1] !== '1') return { kind: 'nth-weekday', n: Number(nth[2]), weekday: nth[3] as WeekdayCode, months: nth[1] ? Number(nth[1]) : 1 };
  const week = /^FREQ=YEARLY;BYWEEKNO=(\d{1,2});BYDAY=(MO|TU|WE|TH|FR|SA|SU)$/.exec(rrule);
  if (week?.[1] && week[2] && Number(week[1]) >= 1 && Number(week[1]) <= 53) return { kind: 'iso-week', week: Number(week[1]), weekday: week[2] as WeekdayCode };
  return { kind: 'rrule' };
}
