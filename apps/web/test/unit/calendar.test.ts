// The date logic of the calendar (task T-030 C2; spec UC21, § 6.2 "the week starts on Monday and
// ISO week numbers are shown", § 3.3 "ISO week numbers … are computed in the workspace time zone").
// Trap T1: the week numbers are checked on the last and first days of every year 2000–2040 against
// a reference written from the ISO 8601 rule, not only in the middle of a year. Every grid is
// computed under the process time zones UTC, Helsinki and Los Angeles and must be identical, so a
// daylight-saving change cannot add or drop a day.
import { addDays, type CalendarDate, calendarDate, isoWeekday, type Task } from '@valmu/schema';
import { underEveryProcessTimeZone } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import {
  addMonths,
  calendarToday,
  monthWeeks,
  moveSelected,
  startOfIsoWeek,
  stepView,
  tasksByDate,
  visibleRange,
  weekOf,
} from '../../src/calendar/grid.ts';

const d = calendarDate;

/** ISO 8601 week by the ordinal-date rule: week = ⌊(ordinal − weekday + 10) / 7⌋, then the year edges. */
function referenceWeek(date: string): { year: number; week: number } {
  const [y, m, day] = date.split('-').map(Number) as [number, number, number];
  const ordinal = (Date.UTC(y, m - 1, day) - Date.UTC(y, 0, 1)) / 86_400_000 + 1;
  const weekday = new Date(Date.UTC(y, m - 1, day)).getUTCDay() || 7;
  const p = (year: number) => (year + Math.floor(year / 4) - Math.floor(year / 100) + Math.floor(year / 400)) % 7;
  const weeksIn = (year: number) => (p(year) === 4 || p(year - 1) === 3 ? 53 : 52);
  const week = Math.floor((ordinal - weekday + 10) / 7);
  if (week < 1) return { year: y - 1, week: weeksIn(y - 1) };
  if (week > weeksIn(y)) return { year: y + 1, week: 1 };
  return { year: y, week };
}

const iso = (n: number, w = 2) => String(n).padStart(w, '0');

describe('C2: ISO 8601 week numbers at the change of the year (trap T1)', () => {
  it('the reference itself gives the known edges', () => {
    expect(referenceWeek('2020-12-31')).toEqual({ year: 2020, week: 53 });
    expect(referenceWeek('2024-12-30')).toEqual({ year: 2025, week: 1 });
    expect(referenceWeek('2027-01-03')).toEqual({ year: 2026, week: 53 });
  });

  it('the week of each of the last and first seven days of every year 2000–2040 is the ISO week', () => {
    const checked: string[] = [];
    for (let year = 2000; year <= 2040; year++) {
      const days = [
        ...Array.from({ length: 7 }, (_, i) => d(`${year}-12-${iso(25 + i)}`)),
        ...Array.from({ length: 7 }, (_, i) => d(`${year + 1}-01-${iso(1 + i)}`)),
      ];
      for (const day of days) {
        const week = weekOf(day);
        expect({ year: week.year, week: week.week }, day).toEqual(referenceWeek(day));
        checked.push(day);
      }
    }
    expect(checked).toHaveLength(41 * 14);
  });

  it('the years with a week 53 are exactly those of ISO 8601 (2004, 2009, 2015, 2020, 2026, 2032, 2037)', () => {
    const long: number[] = [];
    for (let year = 2000; year <= 2040; year++) if (weekOf(d(`${year}-12-28`)).week === 53) long.push(year);
    expect(long).toEqual([2004, 2009, 2015, 2020, 2026, 2032, 2037]);
  });

  it('the week across the end of 2026 is week 53 of 2026, Monday 28 Dec to Sunday 3 Jan', () => {
    const week = weekOf(d('2027-01-01'));
    expect(week).toEqual({ year: 2026, week: 53, days: ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'] });
    expect(monthWeeks(d('2026-12-10')).map((w) => w.week)).toEqual([49, 50, 51, 52, 53]);
    expect(monthWeeks(d('2027-01-10')).map((w) => [w.year, w.week])).toEqual([
      [2026, 53],
      [2027, 1],
      [2027, 2],
      [2027, 3],
      [2027, 4],
    ]);
  });

  it('a week that starts in December can be week 1 of the next year (30 Dec 2024)', () => {
    const weeks = monthWeeks(d('2024-12-01'));
    expect(weeks.at(-1)).toMatchObject({ year: 2025, week: 1, days: expect.arrayContaining(['2024-12-30', '2025-01-05']) });
    expect(monthWeeks(d('2021-01-15'))[0]).toMatchObject({ year: 2020, week: 53 });
  });
});

describe('C2: the grid of a month and a week starts on Monday', () => {
  it('every week of a month is Monday to Sunday, seven consecutive days', () => {
    for (let m = 1; m <= 24; m++) {
      for (const week of monthWeeks(addMonths(d('2026-01-15'), m - 1))) {
        expect(isoWeekday(week.days[0] as CalendarDate)).toBe(1);
        week.days.forEach((day, i) => {
          expect(day).toBe(addDays(week.days[0] as CalendarDate, i));
        });
      }
    }
  });

  it('a month that starts on a Sunday (March 2026) shows six weeks from Monday 23 Feb to Sunday 5 Apr', () => {
    expect(isoWeekday(d('2026-03-01'))).toBe(7);
    const weeks = monthWeeks(d('2026-03-17'));
    expect(weeks.map((w) => w.week)).toEqual([9, 10, 11, 12, 13, 14]);
    expect(weeks[0]?.days).toEqual(['2026-02-23', '2026-02-24', '2026-02-25', '2026-02-26', '2026-02-27', '2026-02-28', '2026-03-01']);
    expect(weeks.at(-1)?.days.at(-1)).toBe('2026-04-05');
    expect(visibleRange('month', d('2026-03-17'))).toEqual({ from: '2026-02-23', to: '2026-04-05' });
  });

  it('a month has four to six weeks: February 2027 starts on a Monday and has four', () => {
    expect(monthWeeks(d('2027-02-14')).map((w) => w.days[0])).toEqual(['2027-02-01', '2027-02-08', '2027-02-15', '2027-02-22']);
    expect(monthWeeks(d('2026-02-01'))).toHaveLength(5);
  });

  it('the week view is the ISO week of the selected day', () => {
    expect(visibleRange('week', d('2026-01-15'))).toEqual({ from: '2026-01-12', to: '2026-01-18' });
    expect(startOfIsoWeek(d('2026-01-18'))).toBe('2026-01-12');
    expect(startOfIsoWeek(d('2026-01-19'))).toBe('2026-01-19');
  });

  it('daylight-saving changes neither add nor drop a day, whatever the process time zone', () => {
    // Europe: 29 Mar and 25 Oct 2026; the USA: 8 Mar and 1 Nov 2026.
    const months = ['2026-03-10', '2026-10-10', '2026-11-10'].map(d);
    const results = underEveryProcessTimeZone(() =>
      months.map((m) => ({
        days: monthWeeks(m).flatMap((w) => w.days),
        week: weekOf(d('2026-03-29')).days,
        moved: [moveSelected(d('2026-03-28'), 'nextDay'), moveSelected(d('2026-10-25'), 'nextDay'), moveSelected(d('2026-11-01'), 'prevDay')],
      })),
    );
    const helsinki = results['Europe/Helsinki'];
    expect(results['UTC']).toEqual(helsinki);
    expect(results['America/Los_Angeles']).toEqual(helsinki);
    for (const r of helsinki ?? []) {
      expect(new Set(r.days).size).toBe(r.days.length);
      r.days.forEach((day, i) => {
        expect(day).toBe(addDays(r.days[0] as CalendarDate, i));
      });
      expect(r.week).toEqual(['2026-03-23', '2026-03-24', '2026-03-25', '2026-03-26', '2026-03-27', '2026-03-28', '2026-03-29']);
      expect(r.moved).toEqual(['2026-03-29', '2026-10-26', '2026-10-31']);
    }
  });
});

describe('"today" is the date of the injected clock in the workspace time zone', () => {
  it('differs from the process zone near midnight, and is the same under every process time zone', () => {
    const at = (instant: string) => new Date(instant);
    const results = underEveryProcessTimeZone(() => [
      calendarToday(at('2026-01-15T23:30:00.000Z'), 'Europe/Helsinki'),
      calendarToday(at('2026-01-15T23:30:00.000Z'), 'America/Los_Angeles'),
      calendarToday(at('2026-01-15T12:00:00.000Z'), 'Pacific/Auckland'),
      calendarToday(at('2026-01-15T12:00:00.000Z'), 'Pacific/Kiritimati'),
      // Daylight saving in Helsinki: 03:00 becomes 04:00 on 29 Mar; 04:00 becomes 03:00 on 25 Oct.
      calendarToday(at('2026-03-28T22:30:00.000Z'), 'Europe/Helsinki'),
      calendarToday(at('2026-03-29T21:30:00.000Z'), 'Europe/Helsinki'),
      calendarToday(at('2026-10-24T21:30:00.000Z'), 'Europe/Helsinki'),
      calendarToday(at('2026-10-25T21:30:00.000Z'), 'Europe/Helsinki'),
    ]);
    const expected = ['2026-01-16', '2026-01-15', '2026-01-16', '2026-01-16', '2026-03-29', '2026-03-30', '2026-10-25', '2026-10-25'];
    for (const zone of Object.keys(results)) expect(results[zone], zone).toEqual(expected);
  });
});

describe('moving the selected day', () => {
  it('by a day, a week and a month, across the end of a year', () => {
    expect(moveSelected(d('2026-12-31'), 'nextDay')).toBe('2027-01-01');
    expect(moveSelected(d('2027-01-01'), 'prevDay')).toBe('2026-12-31');
    expect(moveSelected(d('2026-12-28'), 'nextWeek')).toBe('2027-01-04');
    expect(moveSelected(d('2027-01-03'), 'prevWeek')).toBe('2026-12-27');
    expect(moveSelected(d('2026-12-15'), 'nextMonth')).toBe('2027-01-15');
    expect(moveSelected(d('2026-01-10'), 'prevMonth')).toBe('2025-12-10');
  });

  it('a month keeps the day, or takes the last day of a shorter month', () => {
    expect(addMonths(d('2026-01-31'), 1)).toBe('2026-02-28');
    expect(addMonths(d('2028-01-31'), 1)).toBe('2028-02-29');
    expect(addMonths(d('2026-03-31'), -1)).toBe('2026-02-28');
    expect(addMonths(d('2026-05-31'), 1)).toBe('2026-06-30');
    expect(addMonths(d('2026-01-15'), 24)).toBe('2028-01-15');
    expect(addMonths(d('2026-01-15'), -13)).toBe('2024-12-15');
  });

  it('previous and next are a month in the month view and a week in the week view', () => {
    expect(stepView('month', d('2026-01-15'), 1)).toBe('2026-02-15');
    expect(stepView('month', d('2026-01-15'), -1)).toBe('2025-12-15');
    expect(stepView('week', d('2026-01-15'), 1)).toBe('2026-01-22');
    expect(stepView('week', d('2026-01-15'), -1)).toBe('2026-01-08');
  });
});

describe('tasks by their due date', () => {
  const task = (id: string, dueDate: string | null, deletedAt: string | null = null): Task => ({
    id,
    containerId: '01KF0E44M0C0000000000000A1',
    parentTaskId: null,
    rank: 'm',
    title: id,
    bodyMd: null,
    status: 'todo',
    priority: null,
    dueDate,
    startDate: null,
    doneAt: null,
    sourceRef: null,
    ownerPersonId: null,
    waitingPersonId: null,
    waitingOrganizationId: null,
    waitingSince: null,
    siteId: null,
    needsPresence: false,
    recurringTemplateId: null,
    occurrenceDate: null,
    version: 1,
    createdAt: '2026-01-15T09:00:00.000Z',
    updatedAt: '2026-01-15T09:00:00.000Z',
    deletedAt,
  });

  it('groups by the stored date in the given order, without tasks that have no due date or are in the trash', () => {
    const byDate = tasksByDate([task('a', '2026-03-29'), task('b', null), task('c', '2026-03-29'), task('d', '2026-03-30', '2026-01-15T09:00:00.000Z'), task('e', '2026-03-30')]);
    expect([...byDate.entries()].map(([k, v]) => [k, v.map((t) => t.id)])).toEqual([
      ['2026-03-29', ['a', 'c']],
      ['2026-03-30', ['e']],
    ]);
  });
});
