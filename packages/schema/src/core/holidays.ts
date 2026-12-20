// Finnish public holidays and the working days of a year (task T-022; spec § 3.3 "ISO week numbers
// and Finnish public holidays are computed in the workspace time zone", § 7 "Recurrence … Finnish
// public holidays are taken into account"). Every holiday is computed from its rule; no year is
// listed by hand. Pure functions over calendar dates: the caller turns "now" into the workspace's
// date first (`calendarDateIn`), so the server's time zone never moves a holiday.
//
// The list and the rules come from these sources, fetched on 2026-11-14 (docs/tasks/T-022.md, Log):
//
// | Source | What it gives |
// |---|---|
// | Kirkkolaki 652/2023, 1 luku 6 § (https://www.finlex.fi/fi/lainsaadanto/2023/652) | The church holidays: "joulupäivä, toinen joulupäivä, uudenvuodenpäivä, loppiainen, pitkäperjantai, pääsiäispäivä, toinen pääsiäispäivä, helatorstai, helluntai, juhannuspäivä ja pyhäinpäivä" |
// | Kirkkojärjestys 657/2023 (https://www.finlex.fi/fi/lainsaadanto/2023/657) | Their dates follow the custom of western Christianity, except Midsummer Day, "kesäkuun 19 päivää seuraavana lauantaina", and All Saints' Day, "lokakuun 30 päivää seuraavana lauantaina" |
// | Asetus liputuksesta Suomen lipulla 383/1978, 2 § (https://www.finlex.fi/fi/lainsaadanto/1978/383) | May Day "toukokuun 1. päivä" and Independence Day "joulukuun 6. päivä" |
// | Vuosilomalaki 162/2005 (https://www.finlex.fi/fi/lainsaadanto/2005/162) | Besides Sundays and the church holidays, Independence Day, Christmas Eve, Midsummer Eve, Easter Saturday and May Day are not counted as working days of annual leave |
// | University of Helsinki Almanac Office, "Liputus- ja juhlapäivät" (https://almanakka.helsinki.fi/fi/liputus-ja-juhlapaivat/) | The fixed dates 1.1., 6.1., 1.5., 6.12., 25.12., 26.12.; Good Friday "pääsiäispäivää edeltävä perjantai", Easter Monday "pääsiäispäivää seuraava maanantai", Ascension Day "39. päivä pääsiäisen jälkeen", Whit Sunday "7. sunnuntai pääsiäisestä", Midsummer Eve "juhannuspäivää edeltävä perjantai"; Easter Day is the Sunday after the first full moon after 21 March (22.3.–25.4.) |
// | Almanac Office, "Arkivapaat 2026" and "Arkivapaat 2027" (https://almanakka.helsinki.fi/ajankohtaista/arkivapaat-2026, …-2027) | Midsummer Eve and Christmas Eve are days off "useimmilla" (in most collective agreements); the weekday days off of each year, the expected values of the tests |
//
// A day off is a public holiday (the church holidays, May Day and Independence Day) or one of the
// two eves that the Almanac Office counts among the weekday days off (Midsummer Eve, Christmas Eve).
// Easter Saturday is always a Saturday, so it never removes a working day. A working day is a
// Monday to Friday that is not a day off.
import { addDays, type CalendarDate, isoWeekday } from './dates.ts';

export type FinnishHolidayKey =
  | 'new-years-day'
  | 'epiphany'
  | 'good-friday'
  | 'easter-day'
  | 'easter-monday'
  | 'may-day'
  | 'ascension-day'
  | 'whit-sunday'
  | 'midsummer-eve'
  | 'midsummer-day'
  | 'all-saints-day'
  | 'independence-day'
  | 'christmas-eve'
  | 'christmas-day'
  | 'boxing-day';

/** `church`: Kirkkolaki 1:6; `state`: May Day and Independence Day; `eve`: a day off by collective agreement. */
export type FinnishHolidayKind = 'church' | 'state' | 'eve';

export interface FinnishHoliday {
  key: FinnishHolidayKey;
  kind: FinnishHolidayKind;
  date: CalendarDate;
}

const date = (year: number, month: number, day: number): CalendarDate =>
  `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` as CalendarDate;

/**
 * Easter Day of a year of the Gregorian calendar (the custom of western Christianity, Kirkkojärjestys
 * 657/2023): the Sunday after the ecclesiastical full moon on or after 21 March, computed with the
 * Gregorian computus (the epact and the solar and lunar corrections of the 1582 reform), between 22
 * March and 25 April. The tests check it against the Almanac Office for the years they cover.
 */
export function easterDay(year: number): CalendarDate {
  if (!Number.isInteger(year) || year < 1583 || year > 9999) throw new RangeError(`no Gregorian Easter for the year ${year}`);
  const golden = year % 19;
  const century = Math.floor(year / 100);
  const yearInCentury = year % 100;
  const leapCenturies = Math.floor(century / 4);
  const centuryRest = century % 4;
  const lunarCorrection = Math.floor((century + 8) / 25);
  const moonShift = Math.floor((century - lunarCorrection + 1) / 3);
  const epact = (19 * golden + century - leapCenturies - moonShift + 15) % 30;
  const leapYears = Math.floor(yearInCentury / 4);
  const yearRest = yearInCentury % 4;
  const toSunday = (32 + 2 * centuryRest + 2 * leapYears - epact - yearRest) % 7;
  const correction = Math.floor((golden + 11 * epact + 22 * toSunday) / 451);
  const month = Math.floor((epact + toSunday - 7 * correction + 114) / 31);
  const day = ((epact + toSunday - 7 * correction + 114) % 31) + 1;
  return date(year, month, day);
}

/** The first Saturday after `month`-`day` of the year (the Midsummer and All Saints' rules of Kirkkojärjestys 657/2023). */
function saturdayAfter(year: number, month: number, day: number): CalendarDate {
  const from = date(year, month, day);
  const ahead = (6 - isoWeekday(from) + 7) % 7 || 7;
  return addDays(from, ahead);
}

/** Every day off of a year, in date order. */
export function finnishHolidays(year: number): FinnishHoliday[] {
  const easter = easterDay(year);
  const midsummer = saturdayAfter(year, 6, 19);
  const list: FinnishHoliday[] = [
    { key: 'new-years-day', kind: 'church', date: date(year, 1, 1) },
    { key: 'epiphany', kind: 'church', date: date(year, 1, 6) },
    { key: 'good-friday', kind: 'church', date: addDays(easter, -2) },
    { key: 'easter-day', kind: 'church', date: easter },
    { key: 'easter-monday', kind: 'church', date: addDays(easter, 1) },
    { key: 'may-day', kind: 'state', date: date(year, 5, 1) },
    { key: 'ascension-day', kind: 'church', date: addDays(easter, 39) },
    { key: 'whit-sunday', kind: 'church', date: addDays(easter, 49) },
    { key: 'midsummer-eve', kind: 'eve', date: addDays(midsummer, -1) },
    { key: 'midsummer-day', kind: 'church', date: midsummer },
    { key: 'all-saints-day', kind: 'church', date: saturdayAfter(year, 10, 30) },
    { key: 'independence-day', kind: 'state', date: date(year, 12, 6) },
    { key: 'christmas-eve', kind: 'eve', date: date(year, 12, 24) },
    { key: 'christmas-day', kind: 'church', date: date(year, 12, 25) },
    { key: 'boxing-day', kind: 'church', date: date(year, 12, 26) },
  ];
  return list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

const cache = new Map<number, ReadonlySet<string>>();

function daysOff(year: number): ReadonlySet<string> {
  let set = cache.get(year);
  if (!set) {
    set = new Set(finnishHolidays(year).map((h) => h.date));
    cache.set(year, set);
  }
  return set;
}

/** The day off on `day`, or undefined. */
export function finnishHolidayOn(day: CalendarDate): FinnishHoliday | undefined {
  return finnishHolidays(Number(day.slice(0, 4))).find((h) => h.date === day);
}

/** True for a day off: a public holiday, Midsummer Eve or Christmas Eve. */
export function isFinnishDayOff(day: CalendarDate): boolean {
  return daysOff(Number(day.slice(0, 4))).has(day);
}

/** A Monday to Friday that is not a day off. */
export function isFinnishWorkingDay(day: CalendarDate): boolean {
  return isoWeekday(day) <= 5 && !isFinnishDayOff(day);
}
