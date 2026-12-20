// Recurrence rules and Finnish public holidays (task T-022 C3, C7; spec § 7 "Recurrence", § 12.5
// "Unit: Recurrence (n-th weekday, first working day, public holidays, daylight-saving changes)",
// "Dates and money: … recurrences … identical" under the process time zones UTC, Helsinki and Los
// Angeles).
//
// The expected holidays come from the University of Helsinki Almanac Office, fetched on 2026-11-14
// (sources in packages/schema/src/core/holidays.ts): "Arkivapaat 2026" (Good Friday 3.4., Easter
// Monday 6.4., Ascension Day 14.5., Midsummer Eve 19.6., nine weekday days off), "Arkivapaat 2027"
// (Good Friday 26.3., Easter Monday 29.3., Ascension Day 6.5., Midsummer Eve 25.6., eight), the flag
// days of 2026 and 2027 (Midsummer Day 20.6.2026 and 26.6.2027), and the counts of weekday days off
// it gives for 2022 (7), 2025 (10), 2028 (9), 2029-2031 (10 each), 2032 (8) and 2033 (7).
// Trap T1: the table covers the Easter-based holidays in two years and Midsummer at both ends of its
// window (20.6. and 26.6.).
import { underEveryProcessTimeZone } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  type CalendarDate,
  calendarDate,
  easterDay,
  FIRST_WORKING_DAY_RRULE,
  finnishHolidays,
  isFinnishDayOff,
  isFinnishWorkingDay,
  isoWeekday,
  isoWeekRrule,
  nextOccurrences,
  nthWeekdayRrule,
  occurrenceInstant,
  occurrencesBetween,
  parseRrule,
  type RecurrenceRule,
  rruleHelper,
} from '../src/index.ts';

const d = (s: string): CalendarDate => calendarDate(s);

function holidayDates(year: number): Record<string, string> {
  return Object.fromEntries(finnishHolidays(year).map((h) => [h.key, h.date]));
}

/** The days off that fall on Monday to Friday: the Almanac Office's "arkivapaapäivät". */
function weekdayDaysOff(year: number): string[] {
  return finnishHolidays(year)
    .filter((h) => isoWeekday(h.date) <= 5)
    .map((h) => h.date);
}

describe('Finnish public holidays (T-022 O2, trap T1)', () => {
  it('2026 as the Almanac Office gives it: the Easter-based days, Midsummer on 20.6., nine weekday days off', () => {
    expect(holidayDates(2026)).toEqual({
      'new-years-day': '2026-01-01',
      epiphany: '2026-01-06',
      'good-friday': '2026-04-03',
      'easter-day': '2026-04-05',
      'easter-monday': '2026-04-06',
      'may-day': '2026-05-01',
      'ascension-day': '2026-05-14',
      'whit-sunday': '2026-05-24',
      'midsummer-eve': '2026-06-19',
      'midsummer-day': '2026-06-20',
      'all-saints-day': '2026-10-31',
      'independence-day': '2026-12-06',
      'christmas-eve': '2026-12-24',
      'christmas-day': '2026-12-25',
      'boxing-day': '2026-12-26',
    });
    expect(weekdayDaysOff(2026)).toEqual(['2026-01-01', '2026-01-06', '2026-04-03', '2026-04-06', '2026-05-01', '2026-05-14', '2026-06-19', '2026-12-24', '2026-12-25']);
  });

  it('2027 as the Almanac Office gives it: Easter in March, Midsummer on 26.6., eight weekday days off', () => {
    const h = holidayDates(2027);
    expect([h['good-friday'], h['easter-day'], h['easter-monday'], h['ascension-day'], h['whit-sunday']]).toEqual(['2027-03-26', '2027-03-28', '2027-03-29', '2027-05-06', '2027-05-16']);
    expect([h['midsummer-eve'], h['midsummer-day'], h['all-saints-day']]).toEqual(['2027-06-25', '2027-06-26', '2027-11-06']);
    expect(weekdayDaysOff(2027)).toEqual(['2027-01-01', '2027-01-06', '2027-03-26', '2027-03-29', '2027-05-06', '2027-06-25', '2027-12-06', '2027-12-24']);
  });

  it('the number of weekday days off of other years equals the Almanac Office counts', () => {
    const counts: Record<number, number> = { 2022: 7, 2025: 10, 2026: 9, 2027: 8, 2028: 9, 2029: 10, 2030: 10, 2031: 10, 2032: 8, 2033: 7 };
    expect(Object.fromEntries(Object.keys(counts).map((y) => [y, weekdayDaysOff(Number(y)).length]))).toEqual(counts);
  });

  it('for 1900-2200 Easter is a Sunday 22.3.-25.4., Midsummer Day the Saturday 20.6.-26.6., All Saints a Saturday 31.10.-6.11.', () => {
    for (let year = 1900; year <= 2200; year++) {
      const h = holidayDates(year);
      const md = (k: string) => (h[k] ?? '').slice(5);
      expect([year, isoWeekday(d(h['easter-day'] ?? '')), md('easter-day') >= '03-22' && md('easter-day') <= '04-25']).toEqual([year, 7, true]);
      expect([year, isoWeekday(d(h['midsummer-day'] ?? '')), md('midsummer-day') >= '06-20' && md('midsummer-day') <= '06-26']).toEqual([year, 6, true]);
      expect([year, isoWeekday(d(h['all-saints-day'] ?? '')), md('all-saints-day') >= '10-31' && md('all-saints-day') <= '11-06']).toEqual([year, 6, true]);
      expect(h['midsummer-eve']).toBe(addDays(d(h['midsummer-day'] ?? ''), -1));
    }
  });

  it('a day off is not a working day, a weekend never is, an ordinary weekday is', () => {
    expect([isFinnishDayOff(d('2026-04-06')), isFinnishWorkingDay(d('2026-04-06'))]).toEqual([true, false]);
    expect([isFinnishDayOff(d('2026-04-04')), isFinnishWorkingDay(d('2026-04-04'))]).toEqual([false, false]);
    expect([isFinnishDayOff(d('2026-04-07')), isFinnishWorkingDay(d('2026-04-07'))]).toEqual([false, true]);
    expect(easterDay(2026)).toBe('2026-04-05');
    expect(() => easterDay(1500)).toThrow(RangeError);
  });
});

const rule = (rrule: string, startsOn: string, skipHolidays = false): RecurrenceRule => ({ rrule, startsOn: d(startsOn), skipHolidays });

describe('recurrence rules: a table of rules and years (T-022 C3)', () => {
  const table: { name: string; rule: RecurrenceRule; from: string; to: string; dates: string[] }[] = [
    {
      name: 'the 2nd Tuesday (UC11), helper n-th weekday',
      rule: rule(nthWeekdayRrule(2, 'TU'), '2026-01-01'),
      from: '2026-01-01',
      to: '2026-04-30',
      dates: ['2026-01-13', '2026-02-10', '2026-03-10', '2026-04-14'],
    },
    { name: 'the 3rd Thursday', rule: rule('FREQ=MONTHLY;BYDAY=3TH', '2026-10-01'), from: '2026-10-01', to: '2027-01-31', dates: ['2026-10-15', '2026-11-19', '2026-12-17', '2027-01-21'] },
    { name: 'the last Friday every 3 months', rule: rule(nthWeekdayRrule(-1, 'FR', 3), '2026-01-01'), from: '2026-01-01', to: '2026-12-31', dates: ['2026-01-30', '2026-04-24', '2026-07-31', '2026-10-30'] },
    {
      name: 'the first working day: after New Year 2026 (Thursday), May Day 2026 (Friday), New Year 2027 (Friday) and Epiphany',
      rule: rule(FIRST_WORKING_DAY_RRULE, '2026-01-01', true),
      from: '2026-01-01',
      to: '2027-01-31',
      dates: [
        '2026-01-02',
        '2026-02-02',
        '2026-03-02',
        '2026-04-01',
        '2026-05-04',
        '2026-06-01',
        '2026-07-01',
        '2026-08-03',
        '2026-09-01',
        '2026-10-01',
        '2026-11-02',
        '2026-12-01',
        '2027-01-04',
      ],
    },
    {
      name: 'the first weekday without holidays falls on the holidays',
      rule: rule(FIRST_WORKING_DAY_RRULE, '2026-01-01'),
      from: '2026-01-01',
      to: '2026-05-31',
      dates: ['2026-01-01', '2026-02-02', '2026-03-02', '2026-04-01', '2026-05-01'],
    },
    {
      name: 'the last working day of the month: 31.12.2026 is one (New Year’s Eve is no day off), then weekends',
      rule: rule('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '2026-12-01', true),
      from: '2026-12-01',
      to: '2027-03-31',
      dates: ['2026-12-31', '2027-01-29', '2027-02-26', '2027-03-31'],
    },
    {
      name: 'every Monday with holidays left out: Easter Monday 2026 and 2027',
      rule: rule('FREQ=WEEKLY;BYDAY=MO', '2026-03-23', true),
      from: '2026-03-23',
      to: '2026-04-20',
      dates: ['2026-03-23', '2026-03-30', '2026-04-13', '2026-04-20'],
    },
    { name: 'Easter Monday 2027 too', rule: rule('FREQ=WEEKLY;BYDAY=MO', '2027-03-22', true), from: '2027-03-22', to: '2027-04-05', dates: ['2027-03-22', '2027-04-05'] },
    {
      name: 'ISO week 1 on Monday: the week starts in December of 2025 and in January of 2027',
      rule: rule(isoWeekRrule(1, 'MO'), '2025-06-01'),
      from: '2025-06-01',
      to: '2027-12-31',
      dates: ['2025-12-29', '2027-01-04'],
    },
    { name: 'ISO week 53 exists in 2026 only', rule: rule(isoWeekRrule(53, 'MO'), '2025-01-01'), from: '2025-01-01', to: '2027-12-31', dates: ['2026-12-28'] },
    { name: 'ISO week 9 on Friday (capture `vko 9`)', rule: rule(isoWeekRrule(9, 'FR'), '2026-01-01'), from: '2026-01-01', to: '2027-12-31', dates: ['2026-02-27', '2027-03-05'] },
    {
      name: 'daily over both daylight-saving changes of 2026 (29.3. and 25.10.): no day lost, none twice',
      rule: rule('FREQ=DAILY', '2026-03-28'),
      from: '2026-03-28',
      to: '2026-03-30',
      dates: ['2026-03-28', '2026-03-29', '2026-03-30'],
    },
    { name: 'daily in October', rule: rule('FREQ=DAILY', '2026-01-01'), from: '2026-10-24', to: '2026-10-26', dates: ['2026-10-24', '2026-10-25', '2026-10-26'] },
    { name: 'every 2 weeks on Sunday from DST day', rule: rule('FREQ=WEEKLY;INTERVAL=2;BYDAY=SU', '2026-03-29'), from: '2026-03-01', to: '2026-04-30', dates: ['2026-03-29', '2026-04-12', '2026-04-26'] },
    { name: 'the 31st skips short months', rule: rule('FREQ=MONTHLY;BYMONTHDAY=31', '2026-01-01'), from: '2026-01-01', to: '2026-05-31', dates: ['2026-01-31', '2026-03-31', '2026-05-31'] },
    { name: 'the last day of February, leap year 2028', rule: rule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1', '2026-01-01'), from: '2026-01-01', to: '2028-12-31', dates: ['2026-02-28', '2027-02-28', '2028-02-29'] },
    { name: 'COUNT counts from the start date', rule: rule('FREQ=WEEKLY;COUNT=3', '2026-01-05'), from: '2026-01-12', to: '2026-12-31', dates: ['2026-01-12', '2026-01-19'] },
    { name: 'UNTIL includes its date', rule: rule('FREQ=DAILY;INTERVAL=3;UNTIL=20260110', '2026-01-01'), from: '2026-01-01', to: '2026-12-31', dates: ['2026-01-01', '2026-01-04', '2026-01-07', '2026-01-10'] },
    { name: 'yearly on the start date', rule: rule('FREQ=YEARLY', '2024-02-29'), from: '2024-01-01', to: '2028-12-31', dates: ['2024-02-29', '2028-02-29'] },
    { name: 'the 2nd Monday of March and September (yearly, ordinal within the month)', rule: rule('FREQ=YEARLY;BYMONTH=3,9;BYDAY=2MO', '2026-01-01'), from: '2026-01-01', to: '2026-12-31', dates: ['2026-03-09', '2026-09-14'] },
  ];
  for (const row of table) {
    it(row.name, () => {
      const results = underEveryProcessTimeZone(() => occurrencesBetween(row.rule, d(row.from), d(row.to)));
      for (const [zone, dates] of Object.entries(results)) expect(dates, zone).toEqual(row.dates);
    });
  }

  it('next occurrences look ahead past an empty stretch and stop where the rule ends', () => {
    expect(nextOccurrences(rule(isoWeekRrule(53, 'TH'), '2026-01-01'), d('2027-01-01'), 2)).toEqual(['2032-12-30', '2037-12-31']);
    expect(nextOccurrences(rule('FREQ=DAILY;COUNT=2', '2026-01-01'), d('2026-01-01'), 5)).toEqual(['2026-01-01', '2026-01-02']);
    expect(nextOccurrences(rule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30', '2026-01-01'), d('2026-01-01'), 1)).toEqual([]);
  });
});

describe('the time of an occurrence on the days of a daylight-saving change (T-022 C3)', () => {
  it('10:00 in Helsinki is 08:00 UTC in winter and 07:00 UTC in summer, the change days included, in every process time zone', () => {
    const results = underEveryProcessTimeZone(() =>
      ['2026-03-28', '2026-03-29', '2026-03-30', '2026-10-24', '2026-10-25', '2026-10-26'].map((day) => occurrenceInstant(d(day), '10:00', 'Europe/Helsinki').toISOString()),
    );
    for (const instants of Object.values(results)) {
      expect(instants).toEqual(['2026-03-28T08:00:00.000Z', '2026-03-29T07:00:00.000Z', '2026-03-30T07:00:00.000Z', '2026-10-24T07:00:00.000Z', '2026-10-25T08:00:00.000Z', '2026-10-26T08:00:00.000Z']);
    }
  });

  it('a time in the skipped hour moves forward; a repeated hour takes the earlier', () => {
    expect(occurrenceInstant(d('2026-03-29'), '03:30', 'Europe/Helsinki').toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(occurrenceInstant(d('2026-10-25'), '03:30', 'Europe/Helsinki').toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });
});

describe('RRULE parsing and the helpers (T-022 O2)', () => {
  it('refuses what the subset does not have, with a reason', () => {
    for (const bad of [
      '',
      'FREQ=HOURLY',
      'BYDAY=MO',
      'FREQ=DAILY;FREQ=WEEKLY',
      'FREQ=DAILY;BYHOUR=10',
      'FREQ=DAILY;COUNT=2;UNTIL=20260101',
      'FREQ=WEEKLY;BYDAY=2MO',
      'FREQ=MONTHLY;BYDAY=6MO',
      'FREQ=MONTHLY;BYWEEKNO=2',
      'FREQ=WEEKLY;BYMONTHDAY=1',
      'FREQ=MONTHLY;BYSETPOS=1',
      'FREQ=MONTHLY;BYMONTHDAY=0',
      'FREQ=MONTHLY;BYMONTH=13',
      'FREQ=DAILY;WKST=SU',
      'FREQ=DAILY;UNTIL=20260230',
      'freq=daily',
      `FREQ=DAILY;${'x'.repeat(500)}`,
    ]) {
      const r = parseRrule(bad);
      expect([bad, r.ok]).toEqual([bad, false]);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
    }
    expect(parseRrule('FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR;WKST=MO').ok).toBe(true);
  });

  it('each helper writes an RRULE and is recognised from it', () => {
    expect(nthWeekdayRrule(2, 'TU')).toBe('FREQ=MONTHLY;BYDAY=2TU');
    expect(rruleHelper(nthWeekdayRrule(-1, 'FR', 3))).toEqual({ kind: 'nth-weekday', n: -1, weekday: 'FR', months: 3 });
    expect(rruleHelper(FIRST_WORKING_DAY_RRULE)).toEqual({ kind: 'first-working-day' });
    expect(rruleHelper(isoWeekRrule(9, 'FR'))).toEqual({ kind: 'iso-week', week: 9, weekday: 'FR' });
    expect(rruleHelper('FREQ=DAILY')).toEqual({ kind: 'rrule' });
  });
});
