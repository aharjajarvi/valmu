// The clock of a write (task T-054 C1): one reading for all the code that runs before it yields,
// a new reading after. Trap T1: the underlying clock moves 1 ms on each reading.
import { describe, expect, it } from 'vitest';
import { type Clock, writeClock } from '../../src/clock.ts';

function movingClock(): Clock {
  let n = 0;
  return { now: () => new Date(Date.parse('2026-01-15T09:00:00.000Z') + n++) };
}

describe('writeClock', () => {
  it('holds its first reading until the code yields, then reads again', async () => {
    const base = movingClock();
    const clock = writeClock(base);
    const a = clock.now().toISOString();
    expect(clock.now().toISOString()).toBe(a);
    // The same wrapper for the same clock: two write contexts of one request share the reading.
    expect(writeClock(base).now().toISOString()).toBe(a);
    await Promise.resolve();
    const b = clock.now().toISOString();
    expect(b > a).toBe(true);
    expect(clock.now().toISOString()).toBe(b);
  });

  it('a held reading is a copy: changing the returned date does not change the next reading', () => {
    const clock = writeClock(movingClock());
    const a = clock.now();
    a.setFullYear(2000);
    expect(clock.now().getFullYear()).toBe(2026);
  });
});
