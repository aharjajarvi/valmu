// Dates, timestamps and time zones (spec § 3.3 "Dates and time zones").
//
// | Kind | Stored as | Rule |
// |---|---|---|
// | Timestamp (`created_at`, audit log, timer start) | `YYYY-MM-DDTHH:MM:SS.mmmZ`, UTC | `toUtcTimestamp` |
// | Calendar date (due, start, schedule, time-entry date) | `YYYY-MM-DD`, no time zone | `CalendarDate`; never shifts |
// | Time of day (reminders, "due today") | `HH:MM` | interpreted in the workspace time zone, never the server's |
//
// Nothing here reads the process time zone: there is no call to a local-time getter of `Date`
// (`getHours`, `getDate`, `toLocaleString` without a zone…). Calendar arithmetic uses UTC
// midnights; zone conversion uses `Intl.DateTimeFormat` with an explicit `timeZone`.
import { z } from 'zod';

const DAY_MS = 86_400_000;

/** The workspace time zone when its setting is empty (spec § 3.1). */
export const DEFAULT_TIME_ZONE = 'Europe/Helsinki';

// --- timestamps -----------------------------------------------------------------------------

export const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** A stored timestamp: ISO 8601 in UTC with milliseconds, e.g. `2026-01-15T09:00:00.000Z`. Sorts as text. */
export function toUtcTimestamp(instant: Date): string {
  const t = instant.getTime();
  if (!Number.isFinite(t)) throw new RangeError('invalid date');
  return instant.toISOString();
}

export function isUtcTimestamp(value: unknown): value is string {
  return typeof value === 'string' && UTC_TIMESTAMP_PATTERN.test(value) && new Date(value).toISOString() === value;
}

export const UtcTimestamp = z.string().refine(isUtcTimestamp, 'expected a UTC timestamp YYYY-MM-DDTHH:MM:SS.mmmZ');

// --- calendar dates -------------------------------------------------------------------------

declare const calendarDateBrand: unique symbol;
/** A plain calendar date `YYYY-MM-DD` with no time zone (spec § 3.3). */
export type CalendarDate = string & { readonly [calendarDateBrand]: true };

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The date as a calendar date, or null when it is not a real `YYYY-MM-DD` date (no 2026-02-30). */
export function parseCalendarDate(text: string): CalendarDate | null {
  const m = DATE_PATTERN.exec(text);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  // Date.UTC maps years 0–99 to 1900–1999; such years are rejected by the check below as well.
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return text as CalendarDate;
}

export function isCalendarDate(value: unknown): value is CalendarDate {
  return typeof value === 'string' && parseCalendarDate(value) !== null;
}

/** Like `parseCalendarDate`, but throws on an invalid date. */
export function calendarDate(text: string): CalendarDate {
  const d = parseCalendarDate(text);
  if (d === null) throw new RangeError(`not a calendar date: ${JSON.stringify(text)}`);
  return d;
}

export const CalendarDateSchema = z.string().refine(isCalendarDate, 'expected a calendar date YYYY-MM-DD');

function utcMidnight(date: CalendarDate): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
}

function fromUtcMidnight(t: number): CalendarDate {
  return new Date(t).toISOString().slice(0, 10) as CalendarDate;
}

export function addDays(date: CalendarDate, days: number): CalendarDate {
  if (!Number.isInteger(days)) throw new RangeError(`days must be an integer: ${days}`);
  return fromUtcMidnight(utcMidnight(date) + days * DAY_MS);
}

/** Whole days from `a` to `b` (positive when `b` is later). */
export function daysBetween(a: CalendarDate, b: CalendarDate): number {
  return Math.round((utcMidnight(b) - utcMidnight(a)) / DAY_MS);
}

/** ISO day of the week: 1 = Monday … 7 = Sunday. */
export function isoWeekday(date: CalendarDate): number {
  return ((new Date(utcMidnight(date)).getUTCDay() + 6) % 7) + 1;
}

/** ISO 8601 week: the week-numbering year and the week 1–53 (spec § 3.3). */
export function isoWeek(date: CalendarDate): { year: number; week: number } {
  const thursday = utcMidnight(date) + (4 - isoWeekday(date)) * DAY_MS;
  const year = new Date(thursday).getUTCFullYear();
  const week = Math.floor((thursday - Date.UTC(year, 0, 1)) / DAY_MS / 7) + 1;
  return { year, week };
}

// --- time zones -----------------------------------------------------------------------------

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    if (!isValidTimeZone(timeZone)) throw new RangeError(`unknown time zone: ${timeZone}`);
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** The wall-clock reading of `instant` in `timeZone`, as milliseconds of a UTC date with the same reading. */
function wallClockMs(instant: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(instant))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const ms = ((instant % 1000) + 1000) % 1000;
  return Date.UTC(parts['year'] ?? 0, (parts['month'] ?? 1) - 1, parts['day'] ?? 1, parts['hour'] ?? 0, parts['minute'] ?? 0, parts['second'] ?? 0, ms);
}

/** The offset of `timeZone` from UTC at `instant`, in minutes (Helsinki in winter: 120). */
export function timeZoneOffsetMinutes(instant: Date, timeZone: string): number {
  return Math.round((wallClockMs(instant.getTime(), timeZone) - instant.getTime()) / 60_000);
}

/** The calendar date of `instant` in `timeZone`: "today" for the workspace is `calendarDateIn(clock.now(), tz)`. */
export function calendarDateIn(instant: Date, timeZone: string): CalendarDate {
  return fromUtcMidnight(wallClockMs(instant.getTime(), timeZone));
}

/** The wall-clock date and `HH:MM` of `instant` in `timeZone`. */
export function wallClockIn(instant: Date, timeZone: string): { date: CalendarDate; time: string } {
  const iso = new Date(wallClockMs(instant.getTime(), timeZone)).toISOString();
  return { date: iso.slice(0, 10) as CalendarDate, time: iso.slice(11, 16) };
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTimeOfDay(value: unknown): value is string {
  return typeof value === 'string' && TIME_PATTERN.test(value);
}

/**
 * The UTC instant at which the wall clock in `timeZone` reads `date` `time` (`HH:MM`).
 * Daylight-saving rules:
 * - a time that does not exist (the hour skipped in spring) moves forward by the length of the gap
 *   (Helsinki 2026-03-29 03:30 → 04:30 local);
 * - a time that exists twice (the hour repeated in autumn) is the earlier of the two.
 */
export function zonedTimeToUtc(date: CalendarDate, time: string, timeZone: string): Date {
  const m = TIME_PATTERN.exec(time);
  if (!m) throw new RangeError(`not a time of day HH:MM: ${JSON.stringify(time)}`);
  const local = utcMidnight(date) + Number(m[1]) * 3_600_000 + Number(m[2]) * 60_000;
  const before = wallClockMs(local - 12 * 3_600_000, timeZone) - (local - 12 * 3_600_000);
  const after = wallClockMs(local + 12 * 3_600_000, timeZone) - (local + 12 * 3_600_000);
  const candidates = [local - before, local - after].filter((t) => wallClockMs(t, timeZone) === local).sort((a, b) => a - b);
  return new Date(candidates[0] ?? local - before);
}
