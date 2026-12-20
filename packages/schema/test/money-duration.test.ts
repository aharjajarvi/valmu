// Money and durations (spec § 3.3 "Money and hours", § 12.5 "Dates and money"; task T-006 C4):
// integer cents and minutes, decimal comma and point, the duration forms, row and batch totals.
import { prng } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { Cents, hoursAmountCents, Minutes, parseAmount, parseDuration, prorateCents, sumCents } from '../src/index.ts';

describe('durations are integer minutes (T-006 C4)', () => {
  it('2,5h, 2.5h, 2h30 and 2:30 each parse to 150 minutes', () => {
    for (const text of ['2,5h', '2.5h', '2h30', '2:30']) expect(parseDuration(text), text).toBe(150);
  });

  it('accepts the common variants and rejects what is ambiguous or malformed', () => {
    const cases: [string, number | null][] = [
      ['2,5 h', 150],
      [' 2.5H ', 150],
      ['1h', 60],
      ['0,25h', 15],
      ['0,01h', 1], // 0.6 min rounds half up to 1
      ['0,0083h', 0], // 0.498 min rounds to 0
      ['2h 30min', 150],
      ['2h30m', 150],
      ['2h05', 125],
      ['0:45', 45],
      ['10:00', 600],
      ['90min', 90],
      ['90 m', 90],
      ['2', null], // hours or minutes? rejected
      ['2,5', null],
      ['2h60', null],
      ['2:60', null],
      ['2:5', null],
      ['-1h', null],
      ['2,5,0h', null],
      ['h', null],
      ['', null],
      ['1e3h', null],
    ];
    for (const [text, minutes] of cases) expect(parseDuration(text), text).toBe(minutes);
  });

  it('the result is an integer, never floating point', () => {
    for (const text of ['1,3333h', '0,1h', '7,77h']) {
      const m = parseDuration(text);
      expect(Number.isInteger(m), text).toBe(true);
      expect(Minutes.safeParse(m).success).toBe(true);
    }
    expect(Minutes.safeParse(1.5).success).toBe(false);
  });
});

describe('amounts are integer cents (T-006 C4)', () => {
  it('parses decimal comma and point into integer cents', () => {
    const cases: [string, number | null][] = [
      ['12,50', 1250],
      ['12.50', 1250],
      ['12,5', 1250],
      ['12', 1200],
      ['0,07', 7],
      ['-3,20', -320],
      ['1 234,56', 123456],
      ['1 234 567,8', 123456780],
      ['12,345', null],
      ['1.234,50', null],
      ['1,234.50', null],
      ['12 34', null],
      ['€12', null],
      ['1e3', null],
      ['', null],
    ];
    for (const [text, cents] of cases) expect(parseAmount(text), text).toBe(cents);
    // 0.1 + 0.2 in floating point is 0.30000000000000004; in cents it is exact.
    expect((parseAmount('0,1') ?? 0) + (parseAmount('0,2') ?? 0)).toBe(parseAmount('0,3'));
    expect(Cents.safeParse(12.5).success).toBe(false);
  });

  it('row amount = minutes × rate / 60, rounded half up to the cent per row', () => {
    expect(hoursAmountCents(150, 8000)).toBe(20000); // 2,5 h × 80,00 €
    expect(hoursAmountCents(1, 8000)).toBe(133); // 133,33… → 133
    expect(hoursAmountCents(1, 9000)).toBe(150);
    expect(hoursAmountCents(1, 30)).toBe(1); // 0,5 cent → 1
    expect(hoursAmountCents(1, 29)).toBe(0); // 0,483 cent → 0
    expect(hoursAmountCents(7, 9999)).toBe(1167); // 1166,55 → 1167
    expect(prorateCents(-1, 30, 60)).toBe(-1); // half away from zero
    expect(prorateCents(25, 45, 10)).toBe(113); // 2,5 km × 0,45 € = 112,5 → 113
    expect(() => hoursAmountCents(1.5, 100)).toThrow(/integer/);
    expect(() => prorateCents(1, 100, 0)).toThrow(/positive/);
  });

  it('a batch total is the sum of its rounded rows, for awkward durations and rates', () => {
    const random = prng(42);
    for (let batch = 0; batch < 200; batch++) {
      const rows = Array.from({ length: 1 + Math.floor(random() * 20) }, () => ({
        minutes: 1 + Math.floor(random() * 600),
        rate: 1 + Math.floor(random() * 20000),
      }));
      const amounts = rows.map((r) => hoursAmountCents(r.minutes, r.rate));
      const total = sumCents(amounts);
      expect(Number.isInteger(total)).toBe(true);
      expect(total).toBe(amounts.reduce((a, b) => a + b, 0));
      for (const [i, r] of rows.entries()) {
        // Each row is within half a cent of the exact value.
        expect(Math.abs((amounts[i] ?? 0) - (r.minutes * r.rate) / 60)).toBeLessThanOrEqual(0.5);
      }
    }
  });
});
