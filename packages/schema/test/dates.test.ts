// Dates and time zones (spec § 3.3, § 12.5 "Dates and money"; task T-006 C4, trap T1).
// Every result is computed under the process time zones UTC, Helsinki and Los Angeles and must be
// identical; `withProcessTimeZone` fails when a zone switch does not take effect.
import { PROCESS_TIME_ZONES, underEveryProcessTimeZone, withProcessTimeZone } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  calendarDate,
  calendarDateIn,
  CalendarDateSchema,
  daysBetween,
  DEFAULT_TIME_ZONE,
  isoWeek,
  isoWeekday,
  isUtcTimestamp,
  parseCalendarDate,
  timeZoneOffsetMinutes,
  toUtcTimestamp,
  wallClockIn,
  zonedTimeToUtc,
} from '../src/index.ts';

/** Asserts that `fn` gives the same result in every process time zone, and returns it. */
function sameInEveryZone<T>(fn: () => T): T {
  const results = underEveryProcessTimeZone(fn);
  const values = Object.values(results);
  expect(Object.keys(results)).toEqual(PROCESS_TIME_ZONES.map((z) => z.zone));
  for (const v of values) expect(v).toEqual(values[0]);
  return values[0] as T;
}

describe('process time zone switch (trap T1 guard)', () => {
  it('the local offset really changes between UTC, Helsinki and Los Angeles', () => {
    const offsets = underEveryProcessTimeZone(() => new Date('2026-01-15T12:00:00.000Z').getTimezoneOffset());
    expect(offsets).toEqual({ UTC: 0, 'Europe/Helsinki': -120, 'America/Los_Angeles': 480 });
    // A naive local-time computation does differ between the zones, so the checks below can fail.
    const naive = underEveryProcessTimeZone(() => new Date('2026-01-15T23:30:00.000Z').getDate());
    expect(new Set(Object.values(naive)).size).toBeGreaterThan(1);
    // The previous setting comes back afterwards.
    const before = process.env['TZ'];
    withProcessTimeZone('America/Los_Angeles', () => undefined);
    expect(process.env['TZ']).toBe(before);
  });
});

describe('calendar dates do not shift with the server time zone (T-006 C4)', () => {
  it('parse only real YYYY-MM-DD dates', () => {
    expect(parseCalendarDate('2026-02-28')).toBe('2026-02-28');
    expect(parseCalendarDate('2028-02-29')).toBe('2028-02-29');
    for (const bad of ['2026-02-29', '2026-13-01', '2026-1-5', '15.1.2026', '2026-01-15T00:00:00Z', '', '0099-01-01']) {
      expect(parseCalendarDate(bad), bad).toBeNull();
    }
    expect(CalendarDateSchema.safeParse('2026-04-31').success).toBe(false);
    expect(() => calendarDate('2026-02-30')).toThrow(/not a calendar date/);
  });

  it('arithmetic, weekdays and ISO weeks are identical under UTC, Helsinki and Los Angeles, also across daylight-saving days', () => {
    const result = sameInEveryZone(() => ({
      // Daylight-saving starts in Europe on 2026-03-29 and in the US on 2026-03-08; ends 2026-10-25 / 2026-11-01.
      dst: ['2026-03-07', '2026-03-28', '2026-10-24', '2026-10-31'].map((d) => addDays(calendarDate(d), 1)),
      span: daysBetween(calendarDate('2026-03-01'), calendarDate('2026-11-30')),
      yearEnd: addDays(calendarDate('2026-12-31'), 1),
      back: addDays(calendarDate('2026-03-01'), -1),
      weekday: isoWeekday(calendarDate('2026-01-15')),
      weeks: ['2026-01-01', '2026-12-31', '2027-01-03', '2027-01-04', '2020-12-31', '2021-01-03', '2024-12-30'].map((d) => isoWeek(calendarDate(d))),
    }));
    expect(result).toEqual({
      dst: ['2026-03-08', '2026-03-29', '2026-10-25', '2026-11-01'],
      span: 274,
      yearEnd: '2027-01-01',
      back: '2026-02-28',
      weekday: 4,
      weeks: [
        { year: 2026, week: 1 },
        { year: 2026, week: 53 },
        { year: 2026, week: 53 },
        { year: 2027, week: 1 },
        { year: 2020, week: 53 },
        { year: 2020, week: 53 },
        { year: 2025, week: 1 },
      ],
    });
  });
});

describe('timestamps are UTC; times of day use the workspace time zone, never the server one', () => {
  it('timestamps are stored as ISO 8601 UTC with milliseconds', () => {
    const t = sameInEveryZone(() => toUtcTimestamp(new Date(Date.UTC(2026, 0, 15, 9, 0, 0))));
    expect(t).toBe('2026-01-15T09:00:00.000Z');
    expect(isUtcTimestamp(t)).toBe(true);
    for (const bad of ['2026-01-15T09:00:00Z', '2026-01-15 09:00:00.000', '2026-01-15T11:00:00.000+02:00', '2026-02-30T00:00:00.000Z']) {
      expect(isUtcTimestamp(bad), bad).toBe(false);
    }
  });

  it('"today" of the workspace depends on the workspace time zone and the instant only', () => {
    // 23:30 UTC on 15 January is already 16 January in Helsinki and still 15 January in Los Angeles.
    const instant = new Date('2026-01-15T23:30:00.000Z');
    const today = sameInEveryZone(() => ({
      helsinki: calendarDateIn(instant, DEFAULT_TIME_ZONE),
      la: calendarDateIn(instant, 'America/Los_Angeles'),
      utc: calendarDateIn(instant, 'UTC'),
      wall: wallClockIn(instant, DEFAULT_TIME_ZONE),
    }));
    expect(today).toEqual({ helsinki: '2026-01-16', la: '2026-01-15', utc: '2026-01-15', wall: { date: '2026-01-16', time: '01:30' } });
  });

  it('a time of day in the workspace time zone maps to the same UTC instant in every server zone, across daylight-saving days', () => {
    const z = (d: string, t: string, tz = DEFAULT_TIME_ZONE) => zonedTimeToUtc(calendarDate(d), t, tz).toISOString();
    const result = sameInEveryZone(() => ({
      winter: z('2026-01-15', '08:00'),
      summer: z('2026-07-15', '08:00'),
      // Helsinki 2026-03-29: 03:00 EET jumps to 04:00 EEST; 03:30 does not exist and moves forward to 04:30.
      springGap: z('2026-03-29', '03:30'),
      springAfter: z('2026-03-29', '04:00'),
      // Helsinki 2026-10-25: 04:00 EEST falls back to 03:00 EET; 03:30 exists twice, the earlier one is used.
      autumnTwice: z('2026-10-25', '03:30'),
      autumnAfter: z('2026-10-25', '04:00'),
      la: z('2026-03-08', '10:00', 'America/Los_Angeles'),
      offsets: [timeZoneOffsetMinutes(new Date('2026-01-15T12:00:00Z'), DEFAULT_TIME_ZONE), timeZoneOffsetMinutes(new Date('2026-07-15T12:00:00Z'), DEFAULT_TIME_ZONE)],
    }));
    expect(result).toEqual({
      winter: '2026-01-15T06:00:00.000Z',
      summer: '2026-07-15T05:00:00.000Z',
      springGap: '2026-03-29T01:30:00.000Z',
      springAfter: '2026-03-29T01:00:00.000Z',
      autumnTwice: '2026-10-25T00:30:00.000Z',
      autumnAfter: '2026-10-25T02:00:00.000Z',
      la: '2026-03-08T17:00:00.000Z',
      offsets: [120, 180],
    });
    expect(() => z('2026-01-15', '24:00')).toThrow(/not a time of day/);
    expect(() => z('2026-01-15', '08:00', 'Mars/Olympus')).toThrow(/unknown time zone/);
  });
});
