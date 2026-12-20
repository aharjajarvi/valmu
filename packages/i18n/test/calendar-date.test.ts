// A calendar date is shown as its own day whatever the time zone (task T-030, spec § 3.3 "Due
// dates … are plain calendar dates … They never shift"). `useDateLabel` of the client formatted
// noon UTC in the local zone, which is the next day at UTC+13 and more (Auckland in summer,
// Kiritimati at UTC+14). Every case runs with the process time zone set to the zone, and first
// proves that the zone took effect.
import { withProcessTimeZone } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { formatCalendarDate, formatDate } from '../src/index.ts';

/** Zones and the local day of noon UTC on 16 Jan 2026 there. */
const ZONES = [
  { zone: 'Pacific/Auckland', noonDay: 17 },
  { zone: 'Pacific/Kiritimati', noonDay: 17 },
  { zone: 'America/Los_Angeles', noonDay: 16 },
  { zone: 'Europe/Helsinki', noonDay: 16 },
] as const;

const DATES = [
  ['2026-01-16', '16.1.2026', '16 Jan 2026'],
  ['2026-03-29', '29.3.2026', '29 Mar 2026'],
  ['2026-10-25', '25.10.2026', '25 Oct 2026'],
  ['2026-12-31', '31.12.2026', '31 Dec 2026'],
  ['2027-01-01', '1.1.2027', '1 Jan 2027'],
] as const;

describe('T-030: a calendar date shows its own day in every time zone', () => {
  for (const { zone, noonDay } of ZONES) {
    it(`under ${zone}`, () => {
      withProcessTimeZone(zone, () => {
        // The zone is in effect: noon UTC of 16 Jan is local day `noonDay`.
        expect(new Date('2026-01-16T12:00:00.000Z').getDate()).toBe(noonDay);
        for (const [date, fi, en] of DATES) {
          expect(formatCalendarDate('fi', date), `${zone} ${date}`).toBe(fi);
          expect(formatCalendarDate('en', date), `${zone} ${date}`).toBe(en);
        }
        // The old way is one day late east of UTC+12.
        const old = formatDate('en', new Date('2026-01-16T12:00:00.000Z'));
        expect(old).toBe(noonDay === 17 ? '17 Jan 2026' : '16 Jan 2026');
      });
    });
  }
});
